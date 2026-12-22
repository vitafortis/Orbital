import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { loginsInProgress } from '#lib/server/accounts.ts';
import { deviceFlowEnabled } from '#lib/server/github.ts';
import { othersOwn } from '#lib/server/owned.ts';
import { getNotionConnection, listAccounts, listAwsLogins, listAwsProfiles, listGithubAccounts, listMcpServers, listProfiles, myGatewayTokens } from '#lib/server/store.ts';

/**
 * Your own accounts for everyone who starts sessions; the organization's (and that other people
 * have their own) for admins only.
 */
export const load: PageServerLoad = async ({ locals }) => {
	// Viewers don't start sessions, so they have nothing of their own to sign in.
	if (locals.user?.role === 'viewer') redirect(303, '/settings');
	const me = locals.user?.id ?? null;
	const admin = locals.user?.role === 'admin';
	const mine = <T extends { ownerId: string | null }>(x: T) => (x.ownerId ? x.ownerId === me : admin);
	return {
		// Sign-ins left open, e.g. while the person was on the provider's page in another tab.
		signingIn: await loginsInProgress(),
		accounts: listAccounts().filter(mine),
		profiles: admin ? listProfiles() : [],
		githubAccounts: listGithubAccounts().filter(mine),
		deviceFlow: deviceFlowEnabled(),
		awsLogins: admin ? listAwsLogins() : [],
		awsProfiles: admin ? listAwsProfiles() : [],
		othersOwn: othersOwn(locals.user),
		myNotion: me ? (getNotionConnection(me) ?? null) : null,
		// Gateways that take each person's own token, and which you've added yours to.
		gateways: listMcpServers()
			.filter((s) => s.kind === 'gateway' && s.enabled && s.gateway?.identity === 'personal')
			.map((s) => ({ id: s.id, name: s.name, url: s.url, accounts: s.accountIds.map((id) => listAccounts().find((a) => a.id === id)?.name ?? 'a removed account') })),
		myGatewayTokens: me ? myGatewayTokens(me) : {},
		// Which MCP servers each organization account's sessions get, when they're limited to some.
		mcpByAccount: admin
			? Object.fromEntries(listAccounts().map((a) => [a.id, listMcpServers().filter((s) => s.enabled && s.accountIds.includes(a.id)).map((s) => ({ name: s.name, kind: s.kind }))]))
			: {}
	};
};
