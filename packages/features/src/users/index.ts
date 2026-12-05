import type { AuthUser } from "@repo/db/operations/user-auth";
import {
	deleteAuthUserById,
	getAuthUserByEmail,
} from "@repo/db/operations/user-auth";
import type { PublicUser } from "@repo/db/operations/users";
import {
	deleteUserById,
	getUserById,
	upsertUser,
} from "@repo/db/operations/users";
import { withTransaction } from "@repo/db/transaction";

import { getNameParts } from "./name-parts";

export { getNameParts } from "./name-parts";
export type { AuthUser as Account, PublicUser as UserProfile };

/**
 * Writes the `public.users` profile with the names the user actually gave.
 *
 * This is the authoritative path: the sign-up form collects the two parts
 * separately, so nothing has to guess where a name divides. Call it with what
 * the form produced, never with a name that was split back apart.
 */
export async function provisionUser(user: {
	id: string;
	firstName: string;
	lastName: string;
}): Promise<void> {
	await upsertUser(user);
}

/**
 * Provisions from a better-auth account alone, deriving the name parts.
 *
 * The fallback, not the normal path. better-auth carries one `name`, so a
 * sign-up that did not come through the web form — the API mounts
 * better-auth's handler as a catch-all, and an OAuth provider would be the
 * same — leaves `getNameParts` to guess where it divides. The guess is wrong
 * for any two-word surname, which is why the form collects the parts itself
 * and `provisionUser` overwrites this.
 */
export async function provisionUserFromAuth(user: {
	id: string;
	name?: string | null;
	email?: string | null;
}): Promise<void> {
	await provisionUser({ id: user.id, ...getNameParts(user) });
}

export async function getUserProfile(
	userId: string,
): Promise<PublicUser | null> {
	return getUserById(userId);
}

export async function findAccountByEmail(
	email: string,
): Promise<AuthUser | null> {
	return getAuthUserByEmail(email);
}

/**
 * Removes the profile and the better-auth account together. The order is
 * forced by the FK: `public.users` references `user_auth.users` with
 * ON DELETE RESTRICT. One transaction, so a failure never leaves an account
 * without a profile.
 */
export async function deleteAccount(userId: string): Promise<void> {
	await withTransaction(async (tx) => {
		await deleteUserById(userId, tx);
		await deleteAuthUserById(userId, tx);
	});
}
