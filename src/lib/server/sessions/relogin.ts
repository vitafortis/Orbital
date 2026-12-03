/**
 * After a model account signs in again, its running sessions still hold the old, ended sign-in
 * (the agent reads it when it starts), so they keep failing. Orbital restarts the agent in
 * each of them, continuing the newest conversation. A session whose agent is working is left
 * to finish, and restarted once it isn't. Only sign-in accounts: a key is in the container's
 * environment, which takes a Stop and Start.
 */
import { ACCOUNT_KINDS } from '#lib/providers.ts';
import type { SessionLive } from '#lib/types.ts';
import { getAccount, listSessions } from '../store.ts';
import { relaunchAgent } from './runtime.ts';

/** Sessions waiting for their agent to stop working before the restart. */
const pending = new Set<string>();

type Relaunch = (id: string, launch: { mode: 'continue' }) => Promise<unknown>;

async function restart(id: string, name: string, relaunch: Relaunch): Promise<boolean> {
	try {
		await relaunch(id, { mode: 'continue' });
		console.log(`[orbital] restarted the agent in ${name}: its account signed in again`);
		return true;
	} catch (err) {
		console.error(`[orbital] couldn't restart the agent in ${name} after its account signed in again:`, err instanceof Error ? err.message : err);
		return false;
	}
}

/**
 * The account just signed in again: restart its running sessions' agents now, or (working)
 * once they're done. `state` is each session's live state. What was restarted and deferred.
 */
export async function refreshAfterSignIn(
	accountId: string,
	state: (id: string) => SessionLive['state'] | undefined,
	relaunch: Relaunch = relaunchAgent
): Promise<{ restarted: string[]; later: string[] }> {
	const a = getAccount(accountId);
	const out = { restarted: [] as string[], later: [] as string[] };
	if (!a || !ACCOUNT_KINDS[a.kind].signIn) return out;
	for (const s of listSessions()) {
		if (s.accountId !== accountId || s.status !== 'running') continue;
		if (state(s.id) === 'working') {
			pending.add(s.id);
			out.later.push(s.name);
		} else if (await restart(s.id, s.name, relaunch)) out.restarted.push(s.name);
	}
	return out;
}

/** From the live poll: restart the sessions that were waiting, now that their agent isn't working. */
export async function restartPending(live: Pick<SessionLive, 'id' | 'status' | 'state'>[], relaunch: Relaunch = relaunchAgent) {
	for (const l of live) {
		if (!pending.has(l.id)) continue;
		if (l.status !== 'running') pending.delete(l.id); // stopped meanwhile: its next start signs in anyway
		else if (l.state !== 'working') {
			pending.delete(l.id);
			await restart(l.id, listSessions().find((s) => s.id === l.id)?.name ?? l.id, relaunch);
		}
	}
}
