import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dataDir = mkdtempSync(join(tmpdir(), 'orb-test-'));
process.env.ORB_DATA_DIR = dataDir;
process.env.ORB_SESSIONS_DIR = join(dataDir, 'sessions');
process.env.ORB_SECRET_KEY = 'test-key';
const store = await import('#lib/server/store.ts');
const { writeSessionMcp } = await import('#lib/server/sessions/mcp.ts');
const { ensureDirs, metaDir } = await import('#lib/server/sessions/storage.ts');
const { NOTION_PACKAGE } = await import('#lib/mcp.ts');
const orbital = { type: 'stdio', command: 'node', args: ['/session/.orb/orb-mcp.mjs'] };

const base = { command: null, args: [], url: null, notion: null, accountIds: [] as string[], enabled: true };

test('Library servers become the session\'s --mcp-config, secrets included, for the accounts they\'re for', () => {
	const notion = store.createMcpServer({ ...base, name: 'notion', kind: 'notion', notion: { bot: 'Orbital', workspace: 'Armistice' } }, { token: 'ntn_secret' });
	store.createMcpServer({ ...base, name: 'sentry', kind: 'http', url: 'https://mcp.sentry.dev/mcp', accountIds: ['acct-b'] }, { headers: { Authorization: 'Bearer s' } });
	store.createMcpServer({ ...base, name: 'local', kind: 'stdio', command: 'uvx', args: ['mcp-server-fetch'], enabled: false }, {});

	// The browser never sees a secret's value.
	assert.deepEqual(store.getMcpServer(notion.id)?.secretKeys, ['token']);
	assert.doesNotMatch(JSON.stringify(store.listMcpServers()), /ntn_secret|Bearer s/);

	ensureDirs('sessions/s1/.orb');
	assert.equal(writeSessionMcp('s1', 'acct-a'), '/session/.orb/mcp.json');
	const file = join(metaDir('s1'), 'mcp.json');
	assert.equal(statSync(file).mode & 0o777, 0o600);
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
		mcpServers: { notion: { type: 'stdio', command: 'npx', args: ['-y', NOTION_PACKAGE], env: { NOTION_TOKEN: 'ntn_secret' } }, orbital }
	});
	assert.ok(existsSync(join(metaDir('s1'), 'orb-mcp.mjs')));

	writeSessionMcp('s1', 'acct-b');
	assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8')).mcpServers), ['notion', 'sentry', 'orbital']);

	// Nothing from the Library for the account: Orbital's own To do tool still.
	store.updateMcpServer(notion.id, { ...base, name: 'notion', kind: 'notion', notion: null, accountIds: ['acct-b'] });
	writeSessionMcp('s1', 'acct-a');
	assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { mcpServers: { orbital } });
	// Updating without secrets keeps them.
	assert.deepEqual(store.getMcpSecrets(notion.id), { token: 'ntn_secret' });
});

test('a gateway: one per model account, told who is calling as it asks', async () => {
	const { mcpConfig, mcpEntry } = await import('#lib/mcp.ts');
	const base = { id: 'g', name: 'tools', kind: 'gateway' as const, command: null, args: [], url: 'https://gw.ironclad.test/mcp', notion: null, secretKeys: [], accountIds: ['ironclad'], enabled: true, createdAt: '' };
	const shared = { headers: { 'X-Gateway-Key': 'org-secret' } };
	const nathan = { email: 'nathan@ironclad.test', token: 'tok-n' };

	const none = { ...base, gateway: { identity: 'none' as const, header: 'Authorization' } };
	assert.deepEqual(mcpEntry(none, shared, nathan), { type: 'http', url: base.url, headers: { 'X-Gateway-Key': 'org-secret' } });

	const email = { ...base, gateway: { identity: 'email' as const, header: 'X-Orbital-User' } };
	assert.equal(mcpEntry(email, shared, nathan)?.type === 'http' && (mcpEntry(email, shared, nathan) as { headers: Record<string, string> }).headers['X-Orbital-User'], 'nathan@ironclad.test');
	assert.deepEqual((mcpEntry(email, shared, null) as { headers: Record<string, string> }).headers, { 'X-Gateway-Key': 'org-secret' }, 'a shared session: nobody');

	const personal = { ...base, gateway: { identity: 'personal' as const, header: 'Authorization' } };
	assert.equal((mcpEntry(personal, shared, nathan) as { headers: Record<string, string> }).headers.Authorization, 'Bearer tok-n');
	assert.equal(mcpEntry(personal, shared, { email: 'x@y', token: null }), null, 'no token of theirs, no shared one: left out, not called as nobody');
	assert.equal((mcpEntry(personal, { headers: { Authorization: 'Bearer org' } }, null) as { headers: Record<string, string> }).headers.Authorization, 'Bearer org', 'falls back to a shared Authorization');

	// Ironclad's sessions get it; Personal's don't.
	assert.deepEqual(Object.keys(mcpConfig([{ server: none, secrets: shared }], 'ironclad').mcpServers), ['tools']);
	assert.deepEqual(Object.keys(mcpConfig([{ server: none, secrets: shared }], 'personal').mcpServers), []);
});
