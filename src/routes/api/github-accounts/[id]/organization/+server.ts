import { json } from '@sveltejs/kit';
import { handler, NotFound, requireAdmin } from '#lib/server/http.ts';
import { getGithubAccount, giveToOrganization } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/** Makes someone's own GitHub connection the organization's (admins): every member can then pick it. */
export const POST: RequestHandler = handler(({ params, locals }) => {
	requireAdmin(locals);
	if (!getGithubAccount(params.id)) throw new NotFound('GitHub connection not found');
	giveToOrganization('github', params.id);
	return json(getGithubAccount(params.id));
});
