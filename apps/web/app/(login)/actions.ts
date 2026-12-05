"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { $ZodFlattenedError } from "zod/v4/core";

import type { SignInCode, SignUpCode } from "@repo/features/auth";
import { signInWithEmail, signUpWithEmail } from "@repo/features/auth";

const signInSchema = z.object({
	email: z.string().trim().email("Enter a valid email address"),
	password: z
		.string()
		.min(8, "Password must be at least 8 characters")
		.max(100, "Password must be 100 characters or fewer"),
	redirect: z.string().optional(),
	priceId: z.string().optional(),
	inviteId: z.string().optional(),
});

/**
 * Sign-up asks for the name in two parts rather than one. Joining them is
 * lossless; splitting one field back apart is not, and a surname of two words
 * is common enough that guessing is the wrong default.
 */
const signUpSchema = signInSchema.extend({
	firstName: z
		.string()
		.trim()
		.min(1, "Enter your first name")
		.max(100, "First name must be 100 characters or fewer"),
	lastName: z
		.string()
		.trim()
		.min(1, "Enter your last name")
		.max(100, "Last name must be 100 characters or fewer"),
});

type LoginFormInput = z.output<typeof signInSchema>;
// Derived from the sign-up schema so both modes share one error shape: the
// sign-in form simply never populates the name keys.
type FieldErrors = $ZodFlattenedError<
	z.output<typeof signUpSchema>
>["fieldErrors"];

export type LoginActionState = {
	entryErrors?: FieldErrors;
	error?: string;
	email?: string;
	firstName?: string;
	lastName?: string;
};

type CookieOptions = {
	domain?: string;
	expires?: Date;
	httpOnly?: boolean;
	maxAge?: number;
	path?: string;
	priority?: "high" | "low" | "medium";
	sameSite?: "lax" | "none" | "strict";
	secure?: boolean;
};

function getPostAuthRedirect(input: LoginFormInput): string {
	const basePath = input.redirect?.startsWith("/")
		? input.redirect
		: "/dashboard";
	const url = new URL(basePath, "http://localhost");

	if (input.priceId) {
		url.searchParams.set("priceId", input.priceId);
	}

	if (input.inviteId) {
		url.searchParams.set("inviteId", input.inviteId);
	}

	return `${url.pathname}${url.search}`;
}

function parseSetCookieHeader(header: string): {
	name: string;
	value: string;
	options: CookieOptions;
} | null {
	const segments = header.split(";").map((segment) => segment.trim());
	const [cookiePair, ...attributes] = segments;

	if (!cookiePair) {
		return null;
	}

	const separatorIndex = cookiePair.indexOf("=");
	if (separatorIndex <= 0) {
		return null;
	}

	const name = cookiePair.slice(0, separatorIndex);
	const rawValue = cookiePair.slice(separatorIndex + 1);
	// Set-Cookie header values are URL-encoded; Next.js cookies().set re-encodes,
	// so decode here to avoid double-encoding (which breaks signature validation).
	let value = rawValue;
	try {
		value = decodeURIComponent(rawValue);
	} catch {
		value = rawValue;
	}
	const options: CookieOptions = {};

	for (const attribute of attributes) {
		const [rawKey, ...rawValueParts] = attribute.split("=");
		const key = rawKey?.toLowerCase();
		const rawValue = rawValueParts.join("=");

		switch (key) {
			case "domain":
				options.domain = rawValue;
				break;
			case "expires":
				if (rawValue) {
					options.expires = new Date(rawValue);
				}
				break;
			case "httponly":
				options.httpOnly = true;
				break;
			case "max-age": {
				const parsedMaxAge = Number.parseInt(rawValue, 10);
				if (!Number.isNaN(parsedMaxAge)) {
					options.maxAge = parsedMaxAge;
				}
				break;
			}
			case "path":
				options.path = rawValue;
				break;
			case "secure":
				options.secure = true;
				break;
			case "samesite": {
				const normalized = rawValue.toLowerCase();
				if (
					normalized === "lax" ||
					normalized === "none" ||
					normalized === "strict"
				) {
					options.sameSite = normalized;
				}
				break;
			}
			case "priority": {
				const normalized = rawValue.toLowerCase();
				if (
					normalized === "low" ||
					normalized === "medium" ||
					normalized === "high"
				) {
					options.priority = normalized;
				}
				break;
			}
			default:
				break;
		}
	}

	return { name, options, value };
}

function getSetCookieHeaders(responseHeaders: Headers): string[] {
	const headersWithGetSetCookie = responseHeaders as Headers & {
		getSetCookie?: () => string[];
	};

	if (typeof headersWithGetSetCookie.getSetCookie === "function") {
		return headersWithGetSetCookie.getSetCookie();
	}

	const fallbackSetCookie = responseHeaders.get("set-cookie");
	return fallbackSetCookie ? [fallbackSetCookie] : [];
}

/**
 * The session cookie better-auth minted is in the feature's response headers;
 * a server action has to copy it onto Next's own response explicitly.
 */
async function forwardAuthCookies(responseHeaders: Headers): Promise<void> {
	const cookieStore = await cookies();

	for (const header of getSetCookieHeaders(responseHeaders)) {
		const parsedCookie = parseSetCookieHeader(header);
		if (!parsedCookie) {
			continue;
		}

		if (Object.keys(parsedCookie.options).length > 0) {
			cookieStore.set(
				parsedCookie.name,
				parsedCookie.value,
				parsedCookie.options,
			);
			continue;
		}

		cookieStore.set(parsedCookie.name, parsedCookie.value);
	}
}

const FAILURE_MESSAGES: Record<SignInCode | SignUpCode, string> = {
	"invalid-credentials": "Incorrect email or password.",
	"email-taken": "An account with this email already exists. Sign in instead.",
	"invalid-password": "Password must be between 8 and 100 characters.",
	failed: "Something went wrong. Please try again.",
};

async function authenticateWithEmailPassword(
	mode: "signin" | "signup",
	formData: FormData,
): Promise<LoginActionState> {
	const rawFormData = Object.fromEntries(formData.entries());
	const asText = (value: FormDataEntryValue | undefined) =>
		typeof value === "string" ? value : "";

	// What the form keeps on screen when the submit comes back with errors.
	const submitted = {
		email: asText(rawFormData.email),
		firstName: asText(rawFormData.firstName),
		lastName: asText(rawFormData.lastName),
	};

	const requestHeaders = await headers();

	// Parsed per mode so the two name fields are required for a sign-up and
	// absent from a sign-in, and so `data` narrows to the right shape.
	if (mode === "signup") {
		const parsedForm = signUpSchema.safeParse(rawFormData);

		if (!parsedForm.success) {
			return {
				...submitted,
				entryErrors: z.flattenError(parsedForm.error).fieldErrors,
				error: "Please fix the errors and try again.",
			};
		}

		const { data } = parsedForm;
		const result = await signUpWithEmail(
			{
				email: data.email,
				password: data.password,
				firstName: data.firstName,
				lastName: data.lastName,
			},
			requestHeaders,
		);

		if (!result.ok) {
			return { ...submitted, error: FAILURE_MESSAGES[result.code] };
		}

		await forwardAuthCookies(result.value.headers);
		redirect(getPostAuthRedirect(data));
	}

	const parsedForm = signInSchema.safeParse(rawFormData);

	if (!parsedForm.success) {
		return {
			...submitted,
			entryErrors: z.flattenError(parsedForm.error).fieldErrors,
			error: "Please fix the errors and try again.",
		};
	}

	const { data } = parsedForm;
	const result = await signInWithEmail(
		{ email: data.email, password: data.password },
		requestHeaders,
	);

	if (!result.ok) {
		return { ...submitted, error: FAILURE_MESSAGES[result.code] };
	}

	await forwardAuthCookies(result.value.headers);
	redirect(getPostAuthRedirect(data));
}

export async function signIn(
	_: LoginActionState,
	formData: FormData,
): Promise<LoginActionState> {
	return authenticateWithEmailPassword("signin", formData);
}

export async function signUp(
	_: LoginActionState,
	formData: FormData,
): Promise<LoginActionState> {
	return authenticateWithEmailPassword("signup", formData);
}
