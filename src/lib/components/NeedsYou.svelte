<script lang="ts">
	import { page } from '$app/state';
	import { canControl } from '#lib/access.ts';
	import { sendToSession } from '#lib/client/sessions.ts';
	import { useSessions } from '#lib/client/state.svelte.ts';
	import { findQuestion } from '#lib/pane.ts';
	import type { Session } from '#lib/types.ts';

	/**
	 * A session waiting on a person, at the top of the sidebar: what it asks, and the answer
	 * right here when it's a yes/no permission prompt ("1. Yes"), else Open. Amber is for this
	 * and nothing else.
	 */
	let { s }: { s: Session } = $props();

	const shown = useSessions();
	const question = $derived(findQuestion(shown.live[s.id]?.tail ?? []));
	const yes = $derived(question?.options.find((o) => o.n === 1 && /^yes\b/i.test(o.label)));
	const control = $derived(canControl(page.data.viewer, s));
	let busy = $state(false);

	async function allow() {
		busy = true;
		await sendToSession(s, { keys: ['1'] });
		busy = false;
	}
</script>

<div class="mx-1 flex flex-col gap-1.5 rounded-xl border border-warning/35 bg-warning/8 px-3 py-2.5">
	<span class="text-[0.6875rem] font-semibold tracking-wider text-warning uppercase">Needs you</span>
	<a href="/s/{s.id}" class="truncate text-[0.8125rem] font-medium text-foreground hover:underline">{s.name}</a>
	{#if question}<p class="line-clamp-2 text-xs text-muted-foreground" title={question.title}>{question.title}</p>{/if}
	<div class="mt-0.5 flex gap-1.5">
		{#if yes && control}
			<button type="button" class="h-7 rounded-md bg-warning px-3 text-xs font-semibold text-black disabled:opacity-60" disabled={busy} title={yes.label} onclick={allow}>Allow</button>
		{/if}
		<a href="/s/{s.id}" class="btn btn-secondary btn-sm h-7">Open</a>
	</div>
</div>
