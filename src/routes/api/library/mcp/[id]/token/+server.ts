import { json } from '@sveltejs/kit';
import { BadRequest, body, handler, NotFound, str } from '#lib/server/http.ts';
import { getMcpServer, setGatewayToken } from '#lib/server/store.ts';
import type { RequestHandler } from './$types';

function gateway(id: string) {
	const s = getMcpServer(id);
	if (!s) throw new NotFound('Gateway not found');
	if (s.kind !== 'gateway' || s.gateway?.identity !== 'personal') throw new BadRequest(`${s.name} doesn't take a token of your own`);
	return s;
}

/** Your own token for a gateway that asks each person for one; your sessions use it from their next start. */
export const PUT: RequestHandler = handler(async ({ params, request, locals }) => {
	if (!locals.user || locals.user.id === 'open') throw new BadRequest('Sign in to add a token of your own');
	gateway(params.id);
	const token = str(await body(request), 'token', { required: true, max: 4000 })!;
	setGatewayToken(params.id, locals.user.id, token);
	return json({ ok: true });
});

export const DELETE: RequestHandler = handler(({ params, locals }) => {
	if (!locals.user) throw new BadRequest('Not signed in');
	gateway(params.id);
	setGatewayToken(params.id, locals.user.id, null);
	return json({ ok: true });
});
