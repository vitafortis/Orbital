<script lang="ts">
	import { page } from '$app/state';
	import { Archive, ArchiveRestore, CircleStop, MoreHorizontal, Pin, PinOff, Play, Trash2, Users } from '@lucide/svelte';
	import Menu, { type MenuItem } from './Menu.svelte';
	import StateDot from './StateDot.svelte';
	import { canChangeSetup, canControl } from '#lib/access.ts';
	import { ago } from '#lib/client/format.ts';
	import { archiveSession, deleteSession, startSession, stopSession } from '#lib/client/sessions.ts';
	import { useSessions } from '#lib/client/state.svelte.ts';
	import { repoLabel } from '#lib/launch.ts';
	import { displayState } from '#lib/session-state.ts';
	import type { Session } from '#lib/types.ts';

	/**
	 * One session in the sidebar: its state as a dot, its name, and one short fact on the right
	 * (needs you, working, failed, its pull request, or how long ago). Hovering swaps the fact
	 * for Pin and a ⋯ menu (Pin, Start or Stop, Archive, Delete), which a right-click opens too;
	 * P pins the focused row, E archives it. `compact`: the collapsed sidebar, a dot only.
	 */
	let { s, pinned, onpin, compact = false }: { s: Session; pinned: boolean; onpin: () => void; compact?: boolean } = $props();

	const shown = useSessions();
	const live = $derived(shown.live[s.id]);
	const shows = $derived(displayState(s, live));
	const active = $derived(page.url.pathname === `/s/${s.id}`);
	const viewer = $derived(page.data.viewer);
	const owner = $derived(s.ownerId && s.ownerId !== viewer?.id ? shown.owners[s.ownerId] : undefined);
	const running = $derived(s.status === 'running' || s.status === 'starting');

	/** The one fact on the right. */
	const fact = $derived.by((): { text: string; tone: string } => {
		switch (shows) {
			case 'waiting':
				return { text: 'needs you', tone: 'text-warning' };
			case 'working':
				return { text: 'working', tone: 'text-primary' };
			case 'starting':
				return { text: 'starting', tone: 'text-primary/80' };
			case 'error':
				return { text: 'failed', tone: 'text-danger' };
		}
		if (s.pr?.state === 'open') return { text: `PR #${s.pr.number}`, tone: 'text-success' };
		const at = live?.summary?.updatedAt ?? s.stoppedAt ?? s.lastStartedAt ?? s.createdAt;
		return { text: ago(at), tone: 'text-muted-foreground' };
	});

	let menuOpen = $state(false);
	const items = $derived<MenuItem[]>([
		{ label: pinned ? 'Unpin' : 'Pin to the top', icon: pinned ? PinOff : Pin, onclick: onpin },
		...(canControl(viewer, s) ? [running ? { label: 'Stop', hint: 'Keeps the repo and conversations', icon: CircleStop, onclick: () => void stopSession(s) } : { label: 'Start', hint: 'Continue the newest conversation', icon: Play, onclick: () => void startSession(s) }] : []),
		// Archive keeps it, out of the way; deleting asks first, and from the session's own page goes back to the overview.
		...(canChangeSetup(viewer, s)
			? [
					s.archivedAt ? { label: 'Unarchive', icon: ArchiveRestore, onclick: () => void archiveSession(s, false) } : { label: 'Archive', hint: 'Stop it and keep it, out of the sidebar', icon: Archive, onclick: () => void archiveSession(s) },
					'separator' as const,
					{ label: 'Delete…', icon: Trash2, danger: true, onclick: () => void deleteSession(s, active ? '/' : '') }
				]
			: [])
	]);

	function onkeydown(e: KeyboardEvent) {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === 'p') {
			e.preventDefault();
			onpin();
		} else if (e.key === 'e' && !s.archivedAt && canChangeSetup(viewer, s)) {
			e.preventDefault();
			void archiveSession(s);
		}
	}
</script>

<div class="group relative" role="listitem">
	<a
		href="/s/{s.id}"
		title="{s.name} — {repoLabel(s)}"
		aria-current={active ? 'page' : undefined}
		class="flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] transition-colors {compact ? 'justify-center' : 'pr-2'} {active
			? 'bg-accent font-medium text-foreground'
			: menuOpen
				? 'bg-accent/70 text-foreground'
				: 'text-foreground/85 hover:bg-accent/70 hover:text-foreground'}"
		oncontextmenu={(e) => {
			if (compact) return;
			e.preventDefault();
			menuOpen = true;
		}}
		{onkeydown}
	>
		<StateDot state={shows} />
		{#if !compact}
			<span class="min-w-0 flex-1 truncate {s.status === 'stopped' ? 'text-muted-foreground' : ''}">{s.name}</span>
			<!-- Whose: shared (everyone's), or someone else's initial. -->
			{#if s.shared}<span class="shrink-0 text-muted-foreground" title="Shared with everyone"><Users class="size-3" /></span>
			{:else if owner}<span class="grid size-4 shrink-0 place-items-center rounded-full bg-primary-soft text-[0.5625rem] font-semibold text-primary uppercase" title="{owner}'s session">{owner.slice(0, 1)}</span>{/if}
			<span class="shrink-0 text-[0.6875rem] {fact.tone} {menuOpen ? 'invisible' : 'group-focus-within:invisible group-hover:invisible'}">{fact.text}</span>
		{/if}
	</a>
	{#if !compact}
		<!-- On hover (or with the menu open): Pin and ⋯ in place of the fact. -->
		<div class="absolute top-1 right-1 flex items-center gap-0.5 {menuOpen ? '' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}">
			<button
				type="button"
				class="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
				title={pinned ? 'Unpin (P)' : 'Pin to the top (P)'}
				aria-label={pinned ? `Unpin ${s.name}` : `Pin ${s.name}`}
				aria-pressed={pinned}
				onclick={onpin}
			>
				{#if pinned}<PinOff class="size-3.5" />{:else}<Pin class="size-3.5" />{/if}
			</button>
			<Menu {items} bind:open={menuOpen}>
				{#snippet trigger({ toggle })}
					<button type="button" class="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground {menuOpen ? 'bg-accent text-foreground' : ''}" aria-label="More for {s.name}" aria-haspopup="menu" aria-expanded={menuOpen} onclick={toggle}>
						<MoreHorizontal class="size-3.5" />
					</button>
				{/snippet}
			</Menu>
		</div>
	{/if}
</div>
