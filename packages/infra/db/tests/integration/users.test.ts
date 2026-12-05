import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import {
	createAuthUser,
	deleteAuthUserById,
} from "../../src/operations/user-auth";
import {
	deleteUserById,
	getUserById,
	upsertUser,
} from "../../src/operations/users";

/**
 * Runs against the real Postgres in docker-compose.
 *
 * Note: this test connects as the `postgres` superuser, which is also the table
 * owner, so the `users_all_own` RLS policy is bypassed entirely. A green run
 * here is NOT evidence that RLS works — see packages/infra/db/README.md.
 */
const RUN = Date.now().toString(36);
const AUTH_USER_ID = crypto.randomUUID();
const email = `db-users-${RUN}@example.test`;

/** FK order matters: public.users references user_auth.users with ON DELETE RESTRICT. */
async function cleanup() {
	await deleteUserById(AUTH_USER_ID);
	await deleteAuthUserById(AUTH_USER_ID);
}

beforeAll(async () => {
	await cleanup();
	await createAuthUser({ id: AUTH_USER_ID, name: "Ada Lovelace", email });
});

afterAll(cleanup);

describe("user provisioning", () => {
	test("creates the public row", async () => {
		await upsertUser({
			id: AUTH_USER_ID,
			firstName: "Ada",
			lastName: "Lovelace",
		});

		expect(await getUserById(AUTH_USER_ID)).toEqual({
			id: AUTH_USER_ID,
			firstName: "Ada",
			lastName: "Lovelace",
			mobile: null,
		});
	});

	/**
	 * The real subject of this file. One sign-up provisions twice — the
	 * better-auth hook writes a derived guess, then the sign-up flow writes what
	 * the form collected — and the hook itself can fire twice for one id across
	 * retries. So a repeat call must neither throw on the duplicate primary key
	 * nor leave the earlier names in place.
	 */
	test("overwrites the names on a repeat call", async () => {
		await upsertUser({
			id: AUTH_USER_ID,
			firstName: "Ada",
			lastName: "King Lovelace",
		});

		expect(await getUserById(AUTH_USER_ID)).toMatchObject({
			firstName: "Ada",
			lastName: "King Lovelace",
		});
	});

	test("returns null for an unknown id", async () => {
		expect(await getUserById(crypto.randomUUID())).toBeNull();
	});

	test("deletes the public row", async () => {
		await deleteUserById(AUTH_USER_ID);
		expect(await getUserById(AUTH_USER_ID)).toBeNull();

		// Re-create so afterAll's FK-ordered cleanup still has the shape it expects.
		await upsertUser({
			id: AUTH_USER_ID,
			firstName: "Ada",
			lastName: "Lovelace",
		});
	});
});
