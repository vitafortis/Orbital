import { json } from '@sveltejs/kit';
import { body, handler, NotFound } from '#lib/server/http.ts';
import { parseProfileInput } from '#lib/server/profile-input.ts';
import { deleteProfile, getProfile, updateProfile } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

export const PUT: RequestHandler = handler(async ({ params, request }) => {
	const p = getProfile(params.id);
	if (!p) throw new NotFound('Profile not found');
	// Whose it is doesn't change.
	updateProfile(params.id, parseProfileInput(await body(request), p.ownerId));
	return json(getProfile(params.id));
});

/** Linear rules that used it fall back to their own account and model. */
export const DELETE: RequestHandler = handler(async ({ params }) => {
	if (!deleteProfile(params.id)) throw new NotFound('Profile not found');
	return json({ ok: true });
});
