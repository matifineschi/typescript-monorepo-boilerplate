import { eq } from "drizzle-orm";

import { type DbOrTx, db, schema } from "../client";

/** The names are decided by the caller; this layer only stores them. */
type PublicUserProvisionInput = {
	id: string;
	firstName: string;
	lastName: string;
};

export type PublicUser = {
	id: string;
	firstName: string;
	lastName: string;
	mobile: string | null;
};

/**
 * Writes the profile row, creating it or overwriting the names it already has.
 *
 * An upsert rather than an insert because one sign-up provisions twice. The
 * better-auth `user.create.after` hook runs first and can only derive names
 * from the single `name` better-auth carries, so it writes a best guess; the
 * sign-up flow then calls this again with what the form actually collected.
 * The second write has to win, which `onConflictDoNothing` would not allow.
 *
 * That also covers the hook firing more than once for the same id across
 * retries — the repeat is a no-op write rather than a duplicate-key error.
 *
 * The trailing `executor` is the repo's convention for every operation: it
 * defaults to the pool, and `withTransaction` from `@repo/db/transaction` is
 * what passes something else.
 */
export async function upsertUser(
	input: PublicUserProvisionInput,
	executor: DbOrTx = db,
): Promise<void> {
	await executor
		.insert(schema.users)
		.values({
			id: input.id,
			firstName: input.firstName,
			lastName: input.lastName,
		})
		.onConflictDoUpdate({
			target: schema.users.id,
			set: {
				firstName: input.firstName,
				lastName: input.lastName,
			},
		});
}

export async function getUserById(
	id: string,
	executor: DbOrTx = db,
): Promise<PublicUser | null> {
	const [user] = await executor
		.select({
			id: schema.users.id,
			firstName: schema.users.firstName,
			lastName: schema.users.lastName,
			mobile: schema.users.mobile,
		})
		.from(schema.users)
		.where(eq(schema.users.id, id))
		.limit(1);

	return user ?? null;
}

export async function deleteUserById(
	id: string,
	executor: DbOrTx = db,
): Promise<void> {
	await executor.delete(schema.users).where(eq(schema.users.id, id));
}
