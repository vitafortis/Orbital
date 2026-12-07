import { json } from '@sveltejs/kit';
import { usableBy } from '#lib/access.ts';
import { body, handler } from '#lib/server/http.ts';
import { parseProfileInput } from '#lib/server/profile-input.ts';
import { createProfile, listProfiles } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/** The organization's profiles and your own rules. */
export const GET: RequestHandler = ({ locals }) => json(listProfiles().filter((p) => usableBy(locals.user?.id, p)));

/** Adds a profile: the organization's (admins), or your own rule (`personal`, and always for members). */
export const POST: RequestHandler = handler(async ({ request, locals }) => {
	const b = await body(request);
	const ownerId = locals.user?.role !== 'admin' || b.personal === true ? (locals.user?.id ?? null) : null;
	return json(createProfile(parseProfileInput(b, ownerId)), { status: 201 });
});
