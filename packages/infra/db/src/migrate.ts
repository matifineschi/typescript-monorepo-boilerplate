import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

import { childLogger } from "@repo/logger";
import { ensureError } from "@repo/utils/error";

import { databaseEnv } from "./env";

/**
 * Applies pending migrations, then exits. This is the release step.
 *
 * Why this exists alongside `db:migrate`: the runtime images contain only each
 * app's bundled output — no repo, no `node_modules`, no drizzle-kit — so a
 * platform that runs its pre-deploy command *inside the application image*
 * cannot run a drizzle-kit script. This entry point bundles with `bun build`
 * the way an app does, and needs nothing at runtime but the `.sql` files
 * beside it, because `drizzle-orm`'s migrator reads the folder directly.
 *
 * `migrations/` is resolved relative to this module, and `src/migrate.ts` and
 * `dist/migrate.js` sit one level below the package root either way, so the
 * same `../migrations` works from source and from the bundle. Preserve that
 * shape in an image: the bundle in a directory, the folder beside it.
 *
 * Safe to run from several services at once — see the advisory lock below.
 *
 * Deliberately does **not** import `./client`. That module caches its pool on
 * `globalThis` and sizes it for a long-lived server; a release step wants a
 * couple of connections and a clean exit.
 */

const migrationsFolder = fileURLToPath(
	new URL("../migrations", import.meta.url),
);

/**
 * One key for every process migrating this database.
 *
 * `drizzle-orm`'s migrator takes no lock of its own. It runs `CREATE SCHEMA IF
 * NOT EXISTS drizzle`, creates its bookkeeping table, reads the last applied
 * migration *outside* the transaction, and only then opens one. Two processes
 * therefore read the same starting point and both apply the same DDL. In
 * practice they do not even reach the DDL: concurrent `CREATE SCHEMA /
 * CREATE TABLE IF NOT EXISTS` raise unique violations on `pg_namespace` and
 * `pg_type`, because those statements check the catalog rather than hold it.
 * Nor would a double application be caught afterwards — the migrations table
 * has no unique constraint on `hash`.
 *
 * That matters because a schema change touches `packages/infra/db`, which
 * every service watches, so a deploy that migrates is usually a deploy of
 * *all* the services at once. With the lock, each one waits its turn and all
 * but the first find nothing to apply; without it, the release step is a race
 * most of the participants lose.
 *
 * Advisory locks are already scoped to the current database, so a constant key
 * is right. `| 0` narrows the digest to a signed 32-bit int: the driver sends a
 * JS number, so staying inside int4 avoids both a bigint parameter it cannot
 * serialize and a silent precision loss above 2^53.
 */
const LOCK_KEY =
	Number.parseInt(
		createHash("sha256").update("@repo/db:migrate").digest("hex").slice(0, 8),
		16,
	) | 0;

const log = childLogger({ module: "db-migrate" });

function connect(suffix: string): postgres.Sql {
	return postgres(databaseEnv.DATABASE_URL, {
		connect_timeout: databaseEnv.DATABASE_CONNECT_TIMEOUT,
		connection: {
			application_name: `${databaseEnv.DATABASE_APP_NAME}-migrate-${suffix}`,
		},
		// No idle timeout to race a long migration: this process does one thing
		// and exits.
		idle_timeout: 0,
		max: 1,
		onnotice: () => {},
	});
}

async function sqlFileCount(): Promise<number> {
	// Absent and empty mean the same thing here and have the same remedy.
	// Anything else — a permissions fault — is re-thrown as itself.
	const names = await readdir(migrationsFolder).catch((error: unknown) => {
		const { code } = ensureError(error) as NodeJS.ErrnoException;
		if (code === "ENOENT") return [] as string[];
		throw error;
	});

	return names.filter((name) => name.endsWith(".sql")).length;
}

/**
 * An empty folder is a failure, not a no-op.
 *
 * `drizzle-kit migrate` against an absent folder writes an empty journal,
 * applies nothing and exits 0. The release step then "succeeds", the app boots
 * against a database with no tables, and the first request is what tells you.
 * Since `migrations/` is git-ignored in this template, that is the likeliest
 * way to get a deploy wrong, so it fails loudly with the remedy in the message.
 */
if ((await sqlFileCount()) === 0) {
	log.error(
		{ migrationsFolder },
		"No migrations to apply. Run `bun run --filter @repo/db db:bootstrap`, commit the SQL, then rebuild",
	);
	process.exit(1);
}

// Two clients, not one pooled connection. The migrator opens a transaction,
// and a single-connection pool that is already holding the lock has nothing
// left to give it — the process would wait on itself.
const lockSql = connect("lock");
const migrationSql = connect("run");

let failed = false;

try {
	await lockSql`select pg_advisory_lock(${LOCK_KEY}::bigint)`;

	try {
		await migrate(drizzle(migrationSql), { migrationsFolder });
		log.info("Migrations applied");
	} finally {
		await lockSql`select pg_advisory_unlock(${LOCK_KEY}::bigint)`;
	}
} catch (error) {
	log.error({ err: error }, "Migration failed");
	failed = true;
}

await Promise.all([
	migrationSql.end({ timeout: 5 }),
	lockSql.end({ timeout: 5 }),
]);

if (failed) process.exit(1);
