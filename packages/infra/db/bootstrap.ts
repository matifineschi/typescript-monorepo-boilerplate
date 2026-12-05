import { readdirSync } from "node:fs";

/**
 * Regenerates the initial migration from the schema.
 *
 * `migrations/` is not committed. A migration generated from this template's
 * schema belongs to whatever project adopts the template, not to the template,
 * so `src/schema/*.ts` is the source of truth and the SQL is a local artefact.
 * Every clone runs this once; a schema change after that goes through the
 * ordinary `db:generate`.
 *
 * This is a wrapper rather than a bare `drizzle-kit generate` for one reason:
 * drizzle-kit's generate path wraps its whole body in `catch (e) {
 * console.error(e) }` with no rethrow, so it exits 0 whether it wrote a
 * migration or failed to load the schema. By exit code, success and failure
 * are indistinguishable, and a CI step calling it directly is a step that
 * cannot fail. The file check at the end is what turns that into a failure.
 */

const MIGRATIONS = new URL("./migrations/", import.meta.url);

function sqlFiles(): string[] {
	try {
		return readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"));
	} catch {
		return [];
	}
}

if (sqlFiles().length > 0) {
	console.log(
		"migrations/ already holds a migration — nothing to bootstrap.\n" +
			"Changed the schema? Run `db:generate` instead.",
	);
	process.exit(0);
}

const generated = Bun.spawnSync(
	["drizzle-kit", "generate", "--config=drizzle.config.ts", "--name=init"],
	{ stdio: ["inherit", "inherit", "inherit"] },
);

if (generated.exitCode !== 0 || sqlFiles().length === 0) {
	console.error(
		"\nBootstrap produced no migration. Read drizzle-kit's output above:\n" +
			"it exits 0 on failure, so the error is printed but never signalled.",
	);
	process.exit(1);
}
