/**
 * Guesses the name parts from a better-auth account's single `name`.
 *
 * Only for sign-ups that never touched the web form — it collects the two
 * parts separately, so nothing there has to guess. `name` may be absent, blank
 * or a single word, and every branch here is a case better-auth can actually
 * produce.
 *
 * The guess is lossy by construction: everything after the first word becomes
 * the surname, so "Ada King Lovelace" is right and a two-word first name is
 * not. There is no splitting rule that works for every name, which is the
 * reason the form asks.
 */
export function getNameParts(input: {
	name?: string | null;
	email?: string | null;
}): {
	firstName: string;
	lastName: string;
} {
	const trimmedName = input.name?.trim();
	const fallbackFromEmail = input.email?.split("@")[0]?.trim();
	const normalized = trimmedName || fallbackFromEmail || "User";
	const [firstName, ...rest] = normalized.split(/\s+/).filter(Boolean);

	return {
		firstName: firstName || "User",
		lastName: rest.join(" ") || "User",
	};
}
