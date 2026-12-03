import { json } from '@sveltejs/kit';
import { BadRequest, body, handler, NotFound, requireLastingAdmin, str } from '#lib/server/http.ts';
import { refreshSessionNotion } from '#lib/server/sessions/notion.ts';
import { getUser, mergeUser } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/**
 * Merges this user into another (`into`), who gets their sessions, own accounts and the rest
 * (see mergeUser); this user is removed. For one person who ended up as two.
 */
export const POST: RequestHandler = handler(async ({ params, request, locals }) => {
	requireLastingAdmin(locals);
	if (!getUser(params.id)) throw new NotFound('User not found');
	const into = str(await body(request), 'into', { required: true })!;
	if (!getUser(into)) throw new BadRequest('Pick the user to merge into');
	const result = mergeUser(params.id, into);
	// Their running sessions now go with the other user's Notion.
	refreshSessionNotion(into);
	return json({ ...result, signedOut: params.id === locals.user?.id });
});
