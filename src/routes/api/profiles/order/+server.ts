import { json } from '@sveltejs/kit';
import { BadRequest, body, Forbidden, handler } from '#lib/server/http.ts';
import { listProfiles, reorderProfiles } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/**
 * Sets one list's matching order: {ids: [...]}, every profile of that list once. The lists are
 * the organization's (admins) and each person's own rules.
 */
export const PUT: RequestHandler = handler(async ({ request, locals }) => {
	const b = await body(request);
	const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === 'string') : [];
	const all = listProfiles();
	const owner = all.find((p) => p.id === ids[0])?.ownerId ?? null;
	if (owner ? owner !== locals.user?.id : locals.user?.role !== 'admin') throw new Forbidden('Only an admin can reorder the organization’s profiles');
	const known = new Set(all.filter((p) => p.ownerId === owner).map((p) => p.id));
	if (ids.length !== known.size || !ids.every((id) => known.has(id)) || new Set(ids).size !== ids.length) throw new BadRequest('List every profile once');
	reorderProfiles(ids);
	return json(listProfiles().filter((p) => p.ownerId === owner));
});
