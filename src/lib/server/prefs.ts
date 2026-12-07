/**
 * What a person sets for themselves in the sidebar, kept with their user so every browser they
 * sign in to shows the same: the sessions they pinned, and the sidebar's view options. Before
 * this they lived in each browser (localStorage), which a browser uploads once (`adopted`).
 */
import { getKv, setKv } from './store.ts';
import type { UserPrefs } from '#lib/types.ts';

const EMPTY: UserPrefs = { pins: [], sidebar: null, adopted: false };
const key = (userId: string) => `prefs:${userId}`;

export const getPrefs = (userId: string): UserPrefs => ({ ...EMPTY, ...getKv<Partial<UserPrefs>>(key(userId), {}) });

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VIEW = { show: ['all', 'online'], who: ['everyone', 'people', 'mine'], sort: ['recent', 'name'] } as const;

/** Applies what a browser sent: pins (session ids), sidebar view options, and that it uploaded its own. */
export function savePrefs(userId: string, b: Record<string, unknown>): UserPrefs {
	const p = getPrefs(userId);
	if (Array.isArray(b.pins)) p.pins = [...new Set(b.pins.filter((x): x is string => typeof x === 'string' && ID.test(x)))].slice(0, 200);
	if (b.sidebar && typeof b.sidebar === 'object') {
		const v = b.sidebar as Record<string, unknown>;
		const pick = <K extends keyof typeof VIEW>(k: K) => ((VIEW[k] as readonly string[]).includes(v[k] as string) ? (v[k] as (typeof VIEW)[K][number]) : undefined);
		p.sidebar = { show: pick('show') ?? 'all', who: pick('who') ?? 'everyone', sort: pick('sort') ?? 'recent' };
	}
	if (b.adopted === true) p.adopted = true;
	setKv(key(userId), p);
	return p;
}
