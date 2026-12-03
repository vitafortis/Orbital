import { json } from '@sveltejs/kit';
import { handler, NotFound, requireAdmin } from '#lib/server/http.ts';
import { getAccount, giveToOrganization } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/** Makes someone's own model account the organization's (admins): every member can then pick it. */
export const POST: RequestHandler = handler(({ params, locals }) => {
	requireAdmin(locals);
	if (!getAccount(params.id)) throw new NotFound('Model account not found');
	giveToOrganization('model', params.id);
	return json(getAccount(params.id));
});
