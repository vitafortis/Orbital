<script lang="ts">
	import '../app.css';
	import { repoLabel } from '#lib/launch.ts';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount, untrack } from 'svelte';
	import {
		ChevronRight,
		ListChecks,
		Plus,
		Moon,
		Sun,
		LogOut,
		Settings,
		PanelLeftClose,
		PanelLeftOpen,
		Menu,
		X
	} from '@lucide/svelte';
	import type { Session } from '#lib/types.ts';
	import Logo from '#lib/components/Logo.svelte';
	import SidebarOptions, { DEFAULT_VIEW, type SidebarView } from '#lib/components/SidebarOptions.svelte';
	import Shortcuts from '#lib/components/Shortcuts.svelte';
	import Toaster from '#lib/components/Toaster.svelte';
	import ConfirmHost from '#lib/components/ConfirmHost.svelte';
	import CommandPalette from '#lib/components/CommandPalette.svelte';
	import NeedsYou from '#lib/components/NeedsYou.svelte';
	import SessionRow from '#lib/components/SessionRow.svelte';
	import { api } from '#lib/client/api.ts';
	import { connectLive, pins, provideSessions, savePrefs, seedPins, session, sessions, setTheme, theme, togglePin } from '#lib/client/state.svelte.ts';
	import { displayState, sortByRecency } from '#lib/session-state.ts';
	import { canStartSessions } from '#lib/access.ts';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();

	// Seed the shared store from the server render; the live stream keeps it current.
	$effect.pre(() => {
		sessions.list = data.sessions;
		sessions.live = Object.fromEntries(data.live.map((l) => [l.id, l]));
		sessions.owners = data.owners;
		sessions.seeded = true;
		session.viewer = data.viewer;
	});
	const shown = provideSessions(() => data);

	$effect(() => {
		theme.value = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
	});

	const bare = $derived(page.url.pathname === '/login' || page.url.pathname === '/setup');
	const signedIn = $derived(data.auth === 'authenticated' || data.auth === 'disabled');

	onMount(() => {
		if (!signedIn) return;
		return connectLive();
	});

	let collapsed = $state(false);
	let drawer = $state(false);
	// The session page wants the whole width for its terminal.
	const onSession = $derived(page.url.pathname.startsWith('/s/'));

	$effect(() => {
		void page.url.pathname;
		drawer = false;
	});

	// What sessions are waiting on a person for, across all of them.
	const openTodos = $derived(Object.values(shown.live).reduce((n, l) => n + (l.todos?.length ?? 0), 0));

	// Pinned sessions stay on top of the sidebar (shared with the session page), and the view
	// options say what it lists: both kept with your user, the same in every browser.
	const pinned = $derived(pins.ids);
	let view = $state<SidebarView>({ ...DEFAULT_VIEW });
	let viewLoaded = false;
	$effect(() => {
		const prefs = untrack(() => data.prefs);
		seedPins(prefs);
		// This browser's view from before it was kept with you, if you have none kept yet.
		let local: Partial<SidebarView> = {};
		try {
			local = JSON.parse(localStorage.getItem('orb.sidebar') ?? '{}');
		} catch {}
		view = { ...DEFAULT_VIEW, ...(prefs?.sidebar ?? local) };
		viewLoaded = true;
	});
	// Saves the view when it changes; at first only if none was kept yet (this browser's, handed over).
	let savedView: string | null = null;
	$effect(() => {
		const v = JSON.stringify($state.snapshot(view));
		if (!viewLoaded || !data.prefs) return;
		const first = savedView === null;
		if (v === savedView || (first && untrack(() => data.prefs?.sidebar))) {
			savedView = v;
			return;
		}
		savedView = v;
		savePrefs({ sidebar: JSON.parse(v) });
	});
	const byName = (a: Session, b: Session) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });
	const ordered = $derived.by(() => {
		const all = view.sort === 'name' ? [...shown.list].sort(byName) : sortByRecency(shown.list, shown.live);
		return [...all.filter((s) => pinned.includes(s.id)), ...all.filter((s) => !pinned.includes(s.id))];
	});
	/** Whether the view options let a session in: pinned ones and the open one always. */
	function listed(s: Session): boolean {
		if (page.url.pathname === `/s/${s.id}`) return true;
		// Archived: out of the way (Sessions → Archived), pinned or not.
		if (s.archivedAt) return false;
		if (pinned.includes(s.id)) return true;
		if (view.show === 'online' && (s.status === 'stopped' || s.status === 'error')) return false;
		if (view.who === 'people' && s.linear) return false;
		if (view.who === 'mine' && !(s.ownerId && s.ownerId === data.viewer?.id)) return false;
		return true;
	}
	const visible = $derived(ordered.filter(listed));
	// Find a session: by name or repo, among all of them (view options aside).
	let query = $state('');
	const found = $derived.by(() => {
		const q = query.trim().toLowerCase();
		return q ? ordered.filter((s) => s.name.toLowerCase().includes(q) || repoLabel(s).toLowerCase().includes(q)) : visible;
	});
	// Pinned on top, in their own group; then the rest. Sessions that need someone also get a card.
	const pinnedRows = $derived(found.filter((s) => pinned.includes(s.id)));
	// The rest, online first; stopped ones in their own group, folded unless you open it (or search).
	const recentRows = $derived(found.filter((s) => !pinned.includes(s.id)));
	const onlineRows = $derived(recentRows.filter((s) => s.status !== 'stopped'));
	const offlineRows = $derived(recentRows.filter((s) => s.status === 'stopped'));
	let offlineOpen = $state(false);
	$effect(() => {
		try {
			offlineOpen = localStorage.getItem('orb.sidebar.offline') === 'open';
		} catch {}
	});
	function toggleOffline() {
		offlineOpen = !offlineOpen;
		try {
			localStorage.setItem('orb.sidebar.offline', offlineOpen ? 'open' : 'closed');
		} catch {}
	}
	const needsYou = $derived(shown.list.filter((s) => displayState(s, shown.live[s.id]) === 'waiting'));
	// What the view options leave out (archived sessions aren't counted: they have their own place).
	const hidden = $derived(ordered.filter((s) => !s.archivedAt).length - visible.filter((s) => !s.archivedAt).length);

	async function logout() {
		const r = await api.post<{ redirect: string | null }>('/api/auth/logout');
		if (r.redirect) location.href = r.redirect;
		else goto('/login');
	}

	function onkeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'b' && !onSession) {
			e.preventDefault();
			collapsed = !collapsed;
		}
	}
</script>

<svelte:head>
	<title>Orbital</title>
</svelte:head>

<svelte:window {onkeydown} />

{#snippet sidebar(compact: boolean)}
	<!-- Top: Orbital (the overview), To do and Settings as icons; then find and New. -->
	<div class="flex items-center gap-2 px-3.5 pt-3.5 pb-3 {compact ? 'flex-col' : ''}">
		<a href="/" class="flex items-center gap-2.5" title="All sessions">
			<Logo size={26} />
			{#if !compact}<span class="text-[0.9375rem] font-semibold tracking-tight">Orbital</span>{/if}
		</a>
		<span class="flex items-center gap-0.5 {compact ? 'flex-col' : 'ml-auto'}">
			<a href="/todo" class="relative grid size-8 place-items-center rounded-lg transition-colors {page.url.pathname.startsWith('/todo') ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'}" title={openTodos ? `To do: ${openTodos} for you` : 'To do'} aria-label={openTodos ? `To do, ${openTodos} for you` : 'To do'}>
				<ListChecks class="size-4" />
				{#if openTodos}<span class="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-warning px-1 text-[0.5625rem] font-semibold text-black tabular-nums">{openTodos}</span>{/if}
			</a>
			<a href="/settings" class="grid size-8 place-items-center rounded-lg transition-colors {page.url.pathname.startsWith('/settings') ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground'}" title="Settings" aria-label="Settings"><Settings class="size-4" /></a>
			{#if drawer}<button class="btn btn-ghost btn-icon btn-sm" aria-label="Close menu" onclick={() => (drawer = false)}><X /></button>{/if}
		</span>
	</div>

	<div class="flex gap-2 px-3 pb-3 {compact ? 'justify-center' : ''}">
		{#if !compact}
			<label for="find-session" class="sr-only">Find a session</label>
			<input id="find-session" class="input h-8 min-w-0 flex-1 text-[0.8125rem]" placeholder="Find a session…" autocomplete="off" bind:value={query} onkeydown={(e) => e.key === 'Escape' && (query = '')} />
		{/if}
		{#if canStartSessions(data.viewer)}<a href="/new" class="btn btn-primary btn-icon size-8 shrink-0" title="New session" aria-label="New session"><Plus /></a>{/if}
	</div>

	<div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-2 pt-1 pb-2" role="list" aria-label="Sessions">
		{#if !compact && !query}
			{#each needsYou.slice(0, 3) as s (s.id)}<NeedsYou {s} />{/each}
			{#if needsYou.length > 3}<a href="/" class="block px-2.5 text-xs text-warning hover:underline">{needsYou.length - 3} more need you</a>{/if}
		{/if}

		{#if pinnedRows.length}
			<div class="space-y-px">
				{#if !compact}<p class="px-2.5 pb-1 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground/80 uppercase">Pinned</p>{/if}
				{#each pinnedRows as s (s.id)}<SessionRow {s} pinned onpin={() => togglePin(s.id)} {compact} />{/each}
			</div>
		{/if}

		<div class="space-y-px">
			{#if !compact}
				<div class="flex items-center gap-1.5 px-2.5 pb-1">
					<a href="/" class="text-[0.6875rem] font-semibold tracking-wider text-muted-foreground/80 uppercase hover:text-foreground" title="All sessions">Online</a>
					{#if !sessions.connected && signedIn}<span class="text-[0.625rem] text-muted-foreground/70" title="Live updates reconnecting">· offline</span>{/if}
					{#if shown.list.length}<span class="ml-auto"><SidebarOptions bind:view /></span>{/if}
				</div>
			{/if}
			{#each onlineRows as s (s.id)}
				<SessionRow {s} pinned={false} onpin={() => togglePin(s.id)} {compact} />
			{:else}
				{#if !compact && recentRows.length}
					<p class="px-2.5 pb-1 text-xs text-muted-foreground">None running.</p>
				{:else if !compact && !pinnedRows.length}
					{#if query}
						<p class="px-2.5 py-3 text-xs text-muted-foreground">No session matches “{query}”.</p>
					{:else if hidden}
						<p class="px-2.5 py-3 text-xs text-muted-foreground">None match the view options.</p>
					{:else}
					<a href="/new" class="block w-full rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground">
						No sessions yet.<br /><span class="text-primary">Start one →</span>
					</a>
					{/if}
				{/if}
			{/each}
		</div>
		{#if offlineRows.length}
			<div class="space-y-px">
				{#if !compact}
					<button type="button" class="flex w-full items-center gap-1.5 px-2.5 pb-1 text-[0.6875rem] font-semibold tracking-wider text-muted-foreground/80 uppercase hover:text-foreground" aria-expanded={offlineOpen || !!query} onclick={toggleOffline}>
						<ChevronRight class="size-3 transition-transform {offlineOpen || query ? 'rotate-90' : ''}" />Offline · {offlineRows.length}
					</button>
				{/if}
				{#if offlineOpen || query || compact}
					{#each offlineRows as s (s.id)}<SessionRow {s} pinned={false} onpin={() => togglePin(s.id)} {compact} />{/each}
				{/if}
			</div>
		{/if}
		{#if hidden && !compact && !query}
			<!-- What the view options leave out: say so, so nothing seems lost. -->
			<p class="flex items-center justify-between gap-2 px-2.5 text-[0.6875rem] text-muted-foreground">
				<span>{hidden} more hidden</span>
				<button type="button" class="font-medium text-primary hover:underline" onclick={() => (view = { ...view, show: 'all', who: 'everyone' })}>Show all</button>
			</p>
		{/if}
	</div>

	{#if data.viewer && data.auth === 'authenticated' && !compact}
		<a href="/settings#account" title="My account" class="flex items-center gap-2.5 border-t border-border px-3 py-2.5 transition-colors hover:bg-accent/60">
			<span class="grid size-7 shrink-0 place-items-center rounded-full bg-primary-soft text-[0.6875rem] font-semibold text-primary uppercase">
				{(data.viewer.name ?? data.viewer.email).slice(0, 1)}
			</span>
			<div class="min-w-0 flex-1">
				<p class="truncate text-xs font-medium">{data.viewer.name ?? data.viewer.email}</p>
				{#if data.viewer.name}<p class="truncate text-[0.6875rem] text-muted-foreground">{data.viewer.email}</p>{/if}
			</div>
		</a>
	{/if}
	<div class="flex items-center gap-1 border-t border-border p-2 {compact ? 'flex-col' : ''}">
		<button class="btn btn-ghost btn-icon btn-sm max-md:hidden" title="Toggle sidebar (⌘B)" onclick={() => (collapsed = !collapsed)}>
			{#if compact}<PanelLeftOpen />{:else}<PanelLeftClose />{/if}
		</button>
		<button class="btn btn-ghost btn-icon btn-sm" title="Toggle theme" onclick={() => setTheme(theme.value === 'dark' ? 'light' : 'dark')}>
			{#if theme.value === 'dark'}<Sun />{:else}<Moon />{/if}
		</button>
		{#if !compact}
			<span class="ml-1 truncate font-mono text-[0.6875rem] text-muted-foreground/70" title="Orbital version">v{data.version}</span>
		{/if}
		{#if data.auth === 'authenticated'}
			<button class="btn btn-ghost btn-icon btn-sm {compact ? '' : 'ml-auto'}" title="Sign out" onclick={logout}><LogOut /></button>
		{/if}
	</div>
{/snippet}

{#if bare}
	{@render children()}
{:else}
	<div class="flex h-dvh overflow-hidden">
		<aside class="flex shrink-0 flex-col border-r border-border bg-surface transition-[width] duration-200 max-md:hidden {collapsed ? 'w-14' : 'w-64'}">
			{@render sidebar(collapsed)}
		</aside>

		{#if drawer}
			<button class="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm md:hidden" aria-label="Close menu" onclick={() => (drawer = false)}></button>
			<aside class="fixed inset-y-0 left-0 z-50 flex w-72 flex-col border-r border-border bg-surface shadow-surface-lg md:hidden">
				{@render sidebar(false)}
			</aside>
		{/if}

		<div class="flex min-w-0 flex-1 flex-col">
			<header class="flex h-12 shrink-0 items-center gap-2 border-b border-border bg-surface px-3 md:hidden">
				<button class="btn btn-ghost btn-icon btn-sm" aria-label="Menu" onclick={() => (drawer = true)}><Menu /></button>
				<a href="/" class="flex items-center gap-2"><Logo size={22} /><span class="text-sm font-semibold tracking-tight">Orbital</span></a>
				{#if canStartSessions(data.viewer)}<a href="/new" class="btn btn-ghost btn-icon btn-sm ml-auto" aria-label="New session"><Plus /></a>{/if}
			</header>
			<main class="relative min-h-0 min-w-0 flex-1 overflow-hidden">
				{@render children()}
			</main>
		</div>
	</div>
	<!-- ⌘K / Ctrl+K: jump to a session or page. -->
	<CommandPalette />
	<Shortcuts sessions={visible} />
{/if}

<Toaster />
<ConfirmHost />
