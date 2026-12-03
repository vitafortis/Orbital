import { json } from '@sveltejs/kit';
import { canChangeSetup } from '#lib/access.ts';
import { body, Forbidden, handler, NotFound } from '#lib/server/http.ts';
import { pokeLive } from '#lib/server/sessions/live.ts';
import { stopSession } from '#lib/server/sessions/runtime.ts';
import { getSession, setSessionArchived } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

/**
 * Archives the session ({archived: true}), stopping it first if it runs, or brings it back
 * ({archived: false}). Everything is kept, and expiry doesn't delete it. Whoever may delete it
 * may archive it: its owner, or an admin for a shared one.
 */
export const POST: RequestHandler = handler(async ({ params, request, locals }) => {
	const s = getSession(params.id);
	if (!s) throw new NotFound('Session not found');
	if (!canChangeSetup(locals.user, s)) throw new Forbidden(s.shared ? 'Only an admin can archive a shared session' : 'Only the person who started this session (or an admin) can archive it');
	const archived = (await body(request)).archived !== false;
	if (archived && (s.status === 'running' || s.status === 'starting')) await stopSession(s.id);
	setSessionArchived(s.id, archived);
	pokeLive();
	return json(getSession(s.id));
});
