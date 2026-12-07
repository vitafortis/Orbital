import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ORB_DATA_DIR = mkdtempSync(join(tmpdir(), 'orb-test-'));
process.env.ORB_SECRET_KEY = 'test-key';
const { apiDenied, canChangeSetup, canControl, canSeeSession, canWatch } = await import('#lib/access.ts');
const accessForRules = await import('#lib/server/auth-config.ts');
const { accessFor, defaultAuthSettings } = accessForRules;
const store = await import('#lib/server/store.ts');

const admin = { id: 'a', role: 'admin' as const };
const member = { id: 'm', role: 'member' as const };
const viewer = { id: 'v', role: 'viewer' as const };
const owners: Record<string, { ownerId: string | null; shared?: boolean; watchable?: boolean }> = {
	mine: { ownerId: 'm' },
	theirs: { ownerId: 'x' },
	open: { ownerId: 'x', watchable: true },
	automation: { ownerId: null, shared: true },
	'my-claude': { ownerId: 'm' },
	'their-claude': { ownerId: 'x' },
	'org-claude': { ownerId: null }
};
type Who = { id: string; role: 'admin' | 'member' | 'viewer' };
const deny = (who: Who, method: string, path: string, others: 'watch' | 'names' | 'hidden' = 'watch') => apiDenied(who, method, path, (_what, id) => owners[id], others);

test('sessions: admins control all, members their own and shared ones, viewers none', () => {
	assert.equal(canControl(admin, { ownerId: 'x', shared: false }), true);
	assert.equal(canControl(member, { ownerId: 'm', shared: false }), true);
	assert.equal(canControl(member, { ownerId: 'x', shared: false }), false);
	assert.equal(canControl(member, { ownerId: null, shared: true }), true, 'shared (automations, from before sign-in): members run them');
	assert.equal(canControl(viewer, { ownerId: 'v', shared: false }), false);
	assert.equal(canControl(viewer, { ownerId: null, shared: true }), false);
	assert.equal(canControl(null, { ownerId: 'm', shared: false }), false);
});

test("shared sessions: members run them, admins change what they run as; others' by what Sign-in & users says", () => {
	const shared = { ownerId: 'x', shared: true };
	assert.equal(canChangeSetup(member, shared), false);
	assert.equal(canChangeSetup(admin, shared), true);
	assert.equal(canChangeSetup(member, { ownerId: 'm', shared: false }), true);
	// What people see of someone else's session.
	const theirs = { ownerId: 'x', shared: false };
	assert.equal(canWatch(member, theirs, 'names'), false);
	assert.equal(canSeeSession(member, theirs, 'names'), true);
	assert.equal(canSeeSession(viewer, theirs, 'hidden'), false);
	assert.equal(canWatch(viewer, { ...theirs, watchable: true }, 'hidden'), true, 'its owner let everyone watch');
	assert.equal(canWatch(viewer, shared, 'hidden'), true, "shared ones are everyone's");
	assert.equal(canWatch(admin, theirs, 'hidden'), true);
	assert.match(deny(member, 'GET', '/api/sessions/theirs/conversations', 'names')!, /haven't shared it/);
	assert.equal(deny(member, 'GET', '/api/sessions/open/conversations', 'names'), null);
	assert.equal(deny(member, 'POST', '/api/sessions/automation/stop', 'names'), null, 'members run shared sessions');
	assert.match(deny(viewer, 'POST', '/api/sessions/automation/stop', 'names')!, /view-only/);
});

test('the API: reads for everyone signed in; changes by role', () => {
	for (const who of [admin, member, viewer]) assert.equal(deny(who, 'GET', '/api/sessions/theirs/conversations'), null);
	// Viewers: nothing but their own account.
	assert.match(deny(viewer, 'POST', '/api/sessions')!, /view-only/);
	assert.match(deny(viewer, 'POST', '/api/sessions/mine/stop')!, /view-only/);
	assert.equal(deny(viewer, 'PUT', '/api/account'), null);
	assert.equal(deny(viewer, 'POST', '/api/auth/logout'), null);
	// Members: start sessions, change their own, not others' or the shared settings.
	assert.equal(deny(member, 'POST', '/api/sessions'), null);
	for (const p of ['/api/sessions/mine/stop', '/api/sessions/mine/send', '/api/sessions/mine/attachments', '/api/sessions/mine/todos/t1']) assert.equal(deny(member, 'POST', p), null, p);
	for (const p of ['/api/sessions/theirs/send', '/api/sessions/theirs/stop']) assert.match(deny(member, 'POST', p)!, /isn't your session/, p);
	assert.match(deny(member, 'DELETE', '/api/sessions/theirs')!, /isn't your session/);
	assert.equal(deny(member, 'POST', '/api/sessions/nope/stop'), null, 'no such session: the endpoint says so');
	for (const p of ['/api/github-accounts/apps', '/api/linear/rules', '/api/library/skills', '/api/settings']) assert.match(deny(member, 'POST', p)!, /Only an admin/, p);
	assert.equal(deny(member, 'POST', '/api/notion/connect'), null, 'their own Notion');
	assert.equal(deny(member, 'POST', '/api/github/repos'), null, 'a new repo for a session');
	// Admins: everything.
	for (const p of ['/api/sessions/theirs/send', '/api/settings', '/api/users/u1']) assert.equal(deny(admin, 'PATCH', p), null, p);
});

test('SSO rules give each person a role, and it follows the rules at every sign-in', () => {
	const access = { ...defaultAuthSettings().access, adminGroups: ['appsec'], memberGroups: ['eng'], defaultRole: 'viewer' as const };
	assert.deepEqual(accessFor(access, 'a@ironclad.com', ['appsec', 'eng']), { allowed: true, role: 'admin' });
	assert.deepEqual(accessFor(access, 'e@ironclad.com', ['eng']), { allowed: true, role: 'member' });
	assert.deepEqual(accessFor(access, 'p@ironclad.com', ['sales']), { allowed: true, role: 'viewer' });
	assert.deepEqual(accessFor({ ...access, allowedGroups: ['eng'] }, 'p@ironclad.com', ['sales']), { allowed: false, role: 'viewer' });
	// Before this setting existed: everyone allowed in was a member.
	assert.equal(accessFor(defaultAuthSettings().access, 'x@y.z', []).role, 'member');

	const u = store.upsertExternalUser({ email: 'e@ironclad.com', name: 'E', source: 'oidc', role: 'member' });
	assert.equal(u.role, 'member');
	assert.equal(store.upsertExternalUser({ email: 'e@ironclad.com', name: 'E', source: 'oidc', role: 'viewer' }).role, 'viewer', 'out of the group: down to viewer');
	assert.equal(store.upsertExternalUser({ email: 'e@ironclad.com', name: 'E', source: 'oidc', role: 'admin' }).role, 'admin');
});

test("people's own accounts: theirs to use and change; admins can only remove them", () => {
	assert.equal(deny(member, 'POST', '/api/model-accounts'), null, 'adds their own');
	assert.equal(deny(member, 'POST', '/api/github/device'), null, 'signs in to GitHub as themselves');
	assert.equal(deny(member, 'POST', '/api/model-accounts/my-claude/login'), null);
	assert.equal(deny(member, 'DELETE', '/api/model-accounts/my-claude'), null);
	assert.match(deny(member, 'PATCH', '/api/model-accounts/org-claude')!, /organization's/);
	assert.match(deny(member, 'GET', '/api/github-accounts/their-claude/repos')!, /someone else's/, 'not even a read');
	assert.match(deny(admin, 'POST', '/api/model-accounts/their-claude/login')!, /someone else's/, "admins don't use people's own sign-ins");
	assert.equal(deny(admin, 'DELETE', '/api/model-accounts/their-claude'), null, 'but can remove them');
	assert.match(deny(viewer, 'POST', '/api/model-accounts')!, /view-only/);
});

test("sessions use the organization's accounts and their owner's own; members see only names of the organization's", async () => {
	const { accountsFor, accountForSession, requireOrgAccount } = await import('#lib/server/owned.ts');
	const org = store.createAccount({ name: 'Bedrock', kind: 'bedrock', config: { region: 'us-east-1' }, secrets: {} });
	const mine = store.createAccount({ name: 'My Max', kind: 'subscription', config: {}, secrets: {}, ownerId: 'm' });
	const theirs = store.createAccount({ name: 'Their Max', kind: 'subscription', config: {}, secrets: {}, ownerId: 'x' });
	const seen = accountsFor(member).map((a) => a.id);
	assert.ok(seen.includes(org.id) && seen.includes(mine.id) && !seen.includes(theirs.id));
	assert.deepEqual(accountsFor(member).find((a) => a.id === org.id)!.config, {}, "the organization's settings are for admins");
	assert.equal(accountsFor(admin).find((a) => a.id === org.id)!.config.region, 'us-east-1');
	assert.ok(!accountsFor(admin).some((a) => a.id === theirs.id), "admins don't get people's own either");
	assert.equal(accountForSession(mine.id, 'm').id, mine.id);
	assert.throws(() => accountForSession(theirs.id, 'm'), /someone else's/);
	assert.throws(() => accountForSession(mine.id, null), /someone else's/, 'automations: the organization only');
	assert.throws(() => requireOrgAccount(mine), /profiles and automations/);
});

test('a role set by hand stays through sign-ins, until the admin goes back to the rules', () => {
	const { whyRole } = accessForRules;
	const access = { ...defaultAuthSettings().access, adminGroups: ['appsec'], memberEmails: ['@eng.ironclad.com'], defaultRole: 'viewer' as const };
	assert.equal(whyRole(access, 'x@ironclad.com', ['appsec']), 'admin rule: group appsec');
	assert.equal(whyRole(access, 'x@eng.ironclad.com', []), 'member rule: @eng.ironclad.com');
	assert.equal(whyRole(access, 'x@ironclad.com', []), 'the default role');

	const u = store.upsertExternalUser({ email: 'pm@ironclad.com', name: 'P', source: 'oidc', role: 'viewer', rule: 'the default role' });
	assert.equal(u.roleRule, 'viewer, by the default role');
	store.setUserRole(u.id, 'member');
	const again = store.upsertExternalUser({ email: 'pm@ironclad.com', name: 'P', source: 'oidc', role: 'viewer', rule: 'the default role' });
	assert.equal(again.role, 'member', 'set by hand: the sign-in left it');
	assert.equal(again.rolePinned, true);
	store.unpinUserRole(u.id);
	assert.equal(store.getUser(u.id)!.role, 'viewer', 'back to what the rules said');
});

test('a role for a while: higher only, and it ends on its own', () => {
	const u = store.upsertExternalUser({ email: 'temp@ironclad.com', name: null, source: 'oidc', role: 'member' });
	store.requestAccess(u.id, 'admin', 'Rotating the GitHub App key');
	assert.equal(store.listAccessRequests()[0]?.note, 'Rotating the GitHub App key');
	store.setTempRole(u.id, 'admin', new Date(Date.now() + 3600_000).toISOString());
	const now = store.getUser(u.id)!;
	assert.deepEqual([now.role, now.baseRole, now.tempRole], ['admin', 'member', 'admin']);
	assert.equal(store.listAccessRequests().length, 0, 'approved: the request is settled');
	store.setTempRole(u.id, 'admin', new Date(Date.now() - 1000).toISOString());
	assert.deepEqual([store.getUser(u.id)!.role, store.getUser(u.id)!.tempRole], ['member', null], 'its time is up');
	store.setTempRole(u.id, 'viewer', new Date(Date.now() + 3600_000).toISOString());
	assert.equal(store.getUser(u.id)!.role, 'member', 'never lower than their own role');
	assert.equal(deny({ id: u.id, role: 'viewer' }, 'POST', '/api/access-request'), null, 'anyone may ask');
});

test('single sign-on links by the provider’s ID: a new email there is the same person', () => {
	const sub = 'https://idp.ironclad.com#00u1abc';
	const u = store.upsertExternalUser({ email: 'sam@ironclad.com', name: 'Sam', source: 'oidc', role: 'member', subject: sub });
	assert.equal(u.ssoLinked, true);
	assert.equal(u.hasPassword, false);
	const renamed = store.upsertExternalUser({ email: 'sam.lee@ironclad.com', name: 'Sam', source: 'oidc', role: 'member', subject: sub });
	assert.equal(renamed.id, u.id, 'the same user');
	assert.equal(renamed.email, 'sam.lee@ironclad.com', 'with the email the provider has now');

	// A password account signing in with SSO under the same email: linked, and keeps its password.
	const local = store.createUser({ email: 'ops@ironclad.com', passwordHash: 'x' });
	const linked = store.upsertExternalUser({ email: 'ops@ironclad.com', name: null, source: 'oidc', role: 'member', subject: 'https://idp.ironclad.com#00u2' });
	assert.equal(linked.id, local.id);
	assert.deepEqual([linked.hasPassword, linked.ssoLinked], [true, true]);
	// Another SSO identity with that email doesn't take it over.
	assert.throws(() => store.upsertExternalUser({ email: 'ops@ironclad.com', name: null, source: 'oidc', role: 'member', subject: 'https://idp.ironclad.com#00u3' }), /linked to another/);
	// Nor can a renamed identity take an email someone else has.
	assert.throws(() => store.upsertExternalUser({ email: 'ops@ironclad.com', name: null, source: 'oidc', role: 'member', subject: sub }), /another Orbital user/);
});

test('merging one person who ended up as two: the kept user gets everything, the other goes', () => {
	const local = store.createUser({ email: 'nathan@armistice.test', passwordHash: 'h' });
	store.setUserRole(local.id, 'admin', false);
	const sso = store.upsertExternalUser({ email: 'nathan@ironclad.test', name: 'Nathan', source: 'oidc', role: 'member', subject: 'https://idp#n1' });
	const acct = store.createAccount({ name: 'My Max', kind: 'subscription', config: {}, secrets: {}, ownerId: local.id });
	const r = store.mergeUser(local.id, sso.id);
	assert.deepEqual([r.accounts, r.password, r.sso, r.role], [1, true, false, 'admin']);
	assert.equal(store.getUser(local.id), undefined, 'removed');
	const kept = store.getUser(sso.id)!;
	assert.deepEqual([kept.baseRole, kept.rolePinned, kept.hasPassword, kept.ssoLinked], ['admin', true, true, true]);
	assert.equal(store.getAccount(acct.id)!.ownerId, sso.id);
	assert.throws(() => store.mergeUser(sso.id, sso.id), /another user/);
	store.giveToOrganization('model', acct.id);
	assert.equal(store.getAccount(acct.id)!.ownerId, null);
	assert.equal(deny(admin, 'POST', '/api/model-accounts/their-claude/organization'), null, 'admins hand people’s own to the organization');
	assert.match(deny(member, 'POST', '/api/model-accounts/their-claude/organization')!, /someone else's/);
});

test("a shared session never acts as someone's own GitHub sign-in", async () => {
	const { sessionGithub } = await import('#lib/server/sessions/github.ts');
	const { systemPromptFor, SHARED_NO_GITHUB } = await import('#lib/server/sessions/runtime.ts');
	const input = { login: 'sam', name: 'Sam', avatarUrl: null, kind: 'pat' as const, token: 'ghp_x', scopes: 'repo', orgs: [], gitName: 'Sam', gitEmail: 'sam@users.noreply.github.com' };
	const own = store.upsertGithubAccount(input, { ownerId: 'm' });
	const org = store.upsertGithubAccount({ ...input, login: 'orbital-bot', token: 'ghs_y' });
	assert.equal(sessionGithub({ githubAccountId: own.id, shared: false })?.id, own.id, 'its owner’s session: theirs');
	assert.equal(sessionGithub({ githubAccountId: own.id, shared: true }), undefined, 'shared: not used');
	assert.equal(sessionGithub({ githubAccountId: org.id, shared: true })?.id, org.id);
	assert.ok(systemPromptFor({ githubAccountId: own.id, shared: true })?.includes(SHARED_NO_GITHUB), 'the agent is told not to ask for anyone’s own');
	assert.ok(!systemPromptFor({ githubAccountId: org.id, shared: true })?.includes(SHARED_NO_GITHUB));
});

test("your own rules: matched before the organization's, may use your own accounts, only yours to change", async () => {
	const { matchProfile } = await import('#lib/profiles.ts');
	const { parseProfileInput } = await import('#lib/server/profile-input.ts');
	const org = { repos: ['vitafortis/*'], position: 0, ownerId: null, name: 'org' };
	const mine = { repos: ['vitafortis/*'], position: 5, ownerId: 'm', name: 'mine' };
	assert.equal(matchProfile([org, mine], 'vitafortis/orbital')?.name, 'mine', 'your rule first');
	assert.equal(matchProfile([org, mine], 'acme/api'), null);

	const myPlan = store.createAccount({ name: 'Personal', kind: 'subscription', config: {}, secrets: {}, ownerId: 'm' });
	const input = { login: 'nathan', name: 'N', avatarUrl: null, kind: 'pat' as const, token: 'ghp_vf', scopes: 'repo', orgs: [], gitName: 'N', gitEmail: 'n@users.noreply.github.com' };
	const myToken = store.upsertGithubAccount(input, { label: 'vitafortis', ownerId: 'm' });
	const rule = parseProfileInput({ name: 'vitafortis', repos: 'vitafortis/*', accountId: myPlan.id, githubAccountId: myToken.id }, 'm');
	assert.deepEqual([rule.ownerId, rule.githubAccountId], ['m', myToken.id]);
	assert.throws(() => parseProfileInput({ name: 'x', repos: '*', accountId: myPlan.id }, null), /profiles and automations/, "the organization's can't use someone's own");
	assert.throws(() => parseProfileInput({ name: 'x', repos: '*', accountId: myPlan.id }, 'x'), /someone else's/, "nor can another person's rule");

	assert.equal(deny(member, 'POST', '/api/profiles'), null, 'members add their own rules');
	assert.equal(deny(member, 'PUT', '/api/profiles/order'), null);
});
