import { json } from '@sveltejs/kit';
import { BadRequest, body, handler } from '#lib/server/http.ts';
import { getPrefs, savePrefs } from '#lib/server/prefs.ts';
import type { RequestHandler } from './$types';

/** Your sidebar: pinned sessions and view options, the same in every browser you sign in to. */
export const GET: RequestHandler = handler(({ locals }) => {
	if (!locals.user) throw new BadRequest('Not signed in');
	return json(getPrefs(locals.user.id));
});

export const PUT: RequestHandler = handler(async ({ locals, request }) => {
	if (!locals.user) throw new BadRequest('Not signed in');
	return json(savePrefs(locals.user.id, await body(request)));
});
