import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.ORB_DATA_DIR = mkdtempSync(join(tmpdir(), 'orb-test-'));
process.env.ORB_SECRET_KEY = 'test-key';
const store = await import('#lib/server/store.ts');
const { refreshAfterSignIn, restartPending } = await import('#lib/server/sessions/relogin.ts');

const session = (name: string, accountId: string) => {
	const s = store.createSession(crypto.randomUUID(), {
		name, kind: 'task', skill: null, checkoutPr: null, repoUrl: '', repoFullName: null, repoDir: name, baseBranch: null, newBranch: null,
		accountId, githubAccountId: null, awsProfileIds: [], model: null, permissionMode: 'default', remoteControl: false, containerName: `orbital-${name}`
	});
	store.setSessionState(s.id, { status: 'running', containerId: 'c', error: null, started: true });
	return s.id;
};

test("signed in again: its running sessions' agents restart, working ones once they're done", async () => {
	const plan = store.createAccount({ name: 'Max', kind: 'subscription', config: {}, secrets: {} });
	const other = store.createAccount({ name: 'Other', kind: 'subscription', config: {}, secrets: {} });
	const key = store.createAccount({ name: 'Key', kind: 'api_key', config: {}, secrets: { apiKey: 'sk' } });
	const idle = session('idle', plan.id);
	const busy = session('busy', plan.id);
	session('elsewhere', other.id);
	const stopped = session('stopped', plan.id);
	store.setSessionState(stopped, { status: 'stopped', error: null });

	const restarted: string[] = [];
	const relaunch = async (id: string) => void restarted.push(id);
	const r = await refreshAfterSignIn(plan.id, (id) => (id === busy ? 'working' : 'idle'), relaunch);
	assert.deepEqual(r, { restarted: ['idle'], later: ['busy'] });
	assert.deepEqual(restarted, [idle], 'not the other account’s, not the stopped one');

	await restartPending([{ id: busy, status: 'running', state: 'working' }], relaunch);
	assert.deepEqual(restarted, [idle], 'still working: waits');
	await restartPending([{ id: busy, status: 'running', state: 'idle' }], relaunch);
	assert.deepEqual(restarted, [idle, busy], 'done working: restarted, once');
	await restartPending([{ id: busy, status: 'running', state: 'idle' }], relaunch);
	assert.equal(restarted.length, 2);

	assert.deepEqual(await refreshAfterSignIn(key.id, () => 'idle', relaunch), { restarted: [], later: [] }, 'a key is in the environment: no restart helps');
});
