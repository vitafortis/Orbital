<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, tick, untrack } from 'svelte';
	import { ChevronDown, CircleAlert, FolderPlus, GitBranch, GitPullRequest, KeyRound, Layers, ListChecks, LoaderCircle, Radio, Rocket, SlidersHorizontal, Wand } from '@lucide/svelte';
	import AskAccess from '#lib/components/AskAccess.svelte';
	import ExpiryFields from '#lib/components/ExpiryFields.svelte';
	import AgentBadge from '#lib/components/AgentBadge.svelte';
	import AwsProfilePicker from '#lib/components/AwsProfilePicker.svelte';
	import BrandIcon from '#lib/components/BrandIcon.svelte';
	import Combobox, { type ComboOption } from '#lib/components/Combobox.svelte';
	import PageHeader from '#lib/components/PageHeader.svelte';
	import ModelPicker from '#lib/components/ModelPicker.svelte';
	import { modelGroups, modelLabel } from '#lib/models.ts';
	import RepoPicker from '#lib/components/RepoPicker.svelte';
	import Switch from '#lib/components/Switch.svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { upsertSession } from '#lib/client/state.svelte.ts';
	import { canStartSessions } from '#lib/access.ts';
	import { parseRepo, slugify } from '#lib/launch.ts';
	import { ago, githubKind, githubLabel } from '#lib/client/format.ts';
	import { matchProfile } from '#lib/profiles.ts';
	import { GITHUB_ACCESS_LABEL, githubAccess } from '#lib/github-access.ts';
	import { ACCOUNT_KINDS, AGENT_LABEL, AGENT_PERMISSION_MODES, fitPermissionMode } from '#lib/providers.ts';
	import { PERMISSION_MODES, type GithubAccount, type GithubPull, type GithubRepo, type PermissionMode, type Session, type SkillOption, type TokenAccess } from '#lib/types.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	// Form fields start from the loaded values (preferring a signed-in account) and are edited locally.
	const initial = untrack(() => ({
		account: (data.accounts.find((a) => a.status === 'signed_in') ?? data.accounts[0])?.id ?? '',
		settings: data.settings,
		// /new?mode=skill&command=/code-review&repo=owner/name&pr=12 prefills the form.
		mode: page.url.searchParams.get('mode') === 'skill' ? ('skill' as const) : ('task' as const),
		command: page.url.searchParams.get('command') ?? '/code-review',
		repo: page.url.searchParams.get('repo') ?? '',
		pr: Number(page.url.searchParams.get('pr')) || null
	}));
	let mode = $state<'task' | 'skill'>(initial.mode);
	let command = $state(initial.command);
	let args = $state('');
	let argsTouched = $state(false);
	let skills = $state<SkillOption[]>([]);
	let pulls = $state<GithubPull[]>([]);
	let checkoutPr = $state<number | null>(initial.pr);
	let accountId = $state(initial.account);
	// The GitHub token follows the repo: the best one that can open it (see repoAccess), or the one picked.
	let githubAccountId = $state('');
	let repo = $state(initial.repo);
	let picked = $state<GithubRepo | null>(null);
	let awsProfileIds = $state<string[]>([]);
	let branches = $state<string[]>([]);
	let baseBranch = $state('');
	let newBranch = $state('');
	let name = $state('');
	let nameTouched = $state(false);
	let prompt = $state('');
	let model = $state(initial.settings.defaultModel);
	let permissionMode = $state<PermissionMode>(initial.settings.defaultPermissionMode);
	let remoteControl = $state(initial.settings.defaultRemoteControl);
	let shared = $state(false);
	let expIdle = $state<number | null>(null);
	let expDelete = $state<number | null>(null);
	let busy = $state(false);
	let error = $state('');

	const account = $derived(data.accounts.find((a) => a.id === accountId));
	const agent = $derived(account?.agent ?? 'claude');
	const agentName = $derived(agent === 'claude' ? 'Claude' : AGENT_LABEL[agent]);
	const github = $derived(data.githubAccounts.find((a) => a.id === githubAccountId) ?? null);
	// An existing repo; a new one, created on GitHub when the session starts; or none, an empty
	// folder (git initialised) named after the session.
	let source = $state<'existing' | 'github' | 'none'>('existing');
	const noRepo = $derived(source === 'none');
	const creating = $derived(source === 'github');
	// A new repo's owner: a token's user or one of its orgs, or an organization typed in. The orgs
	// are asked of GitHub again on "New on GitHub": a fine-grained token often can't list its
	// organization, which then only shows up through the repos the token can open.
	let orgsByToken = $state<Record<string, string[]>>({});
	let findingOwners = $state(false);
	const tokenOrgs = (a: GithubAccount) => orgsByToken[a.id] ?? a.orgs;
	// What a token can create under: an org token only its org, a personal one only its user.
	function tokenOwners(a: GithubAccount): string[] {
		const k = githubKind(a);
		if (k.org) return [k.org];
		if (a.resourceOwner) return [a.login];
		return [a.login, ...tokenOrgs(a)];
	}
	const owners = $derived(data.githubAccounts.flatMap((a) => tokenOwners(a).map((o) => ({ key: `${a.id}/${o}`, accountId: a.id, owner: o, label: data.githubAccounts.length > 1 ? `${o} · ${githubLabel(a)}` : o }))));
	const OTHER_OWNER = 'other';
	let ownerKey = $state('');
	let ownerTouched = false;
	let otherOwner = $state('');
	let otherToken = $state(untrack(() => data.githubAccounts[0]?.id ?? ''));
	let newRepo = $state('');
	let newPrivate = $state(true);
	const newOwner = $derived(
		ownerKey === OTHER_OWNER
			? /^[A-Za-z0-9-]{1,39}$/.test(otherOwner.trim())
				? { accountId: otherToken, owner: otherOwner.trim() }
				: null
			: (owners.find((o) => o.key === ownerKey) ?? null)
	);
	const OWNER_MEMORY = 'orb.newRepoOwner';
	/** The owner used last time; else a fine-grained token's organization (such a token is usually made for one); else the first token's user. */
	function defaultOwner(): string {
		let kept = '';
		try {
			kept = localStorage.getItem(OWNER_MEMORY) ?? '';
		} catch {}
		if (owners.some((o) => o.key === kept)) return kept;
		const org = data.githubAccounts.find((a) => githubKind(a).org);
		if (org) return `${org.id}/${githubKind(org).org}`;
		const fine = data.githubAccounts.find((a) => a.kind === 'pat' && a.scopes === null && !a.resourceOwner && tokenOrgs(a).length);
		return fine ? `${fine.id}/${tokenOrgs(fine)[0]}` : (owners[0]?.key ?? '');
	}
	$effect(() => {
		void owners;
		if (!ownerTouched) ownerKey = untrack(defaultOwner);
	});
	function pickOwner(key: string) {
		ownerTouched = true;
		// Another organization starts with the token of the owner chosen before.
		if (key === OTHER_OWNER && newOwner) otherToken = newOwner.accountId;
		ownerKey = key;
	}
	let ownersAsked = false;
	$effect(() => {
		if (!creating || ownersAsked) return;
		ownersAsked = true;
		findingOwners = true;
		api.get<{ accountId: string; orgs: string[] }[]>('/api/github/owners').then(
			(r) => {
				orgsByToken = Object.fromEntries(r.map((x) => [x.accountId, x.orgs]));
				findingOwners = false;
			},
			() => (findingOwners = false)
		);
	});
	const newRepoValid = $derived(/^[A-Za-z0-9._-]{1,100}$/.test(newRepo) && !/^\.+$/.test(newRepo));
	let noRepoToken = $state(untrack(() => data.githubAccounts[0]?.id ?? ''));
	const parsed = $derived(noRepo ? null : parseRepo(repo));

	// Which tokens can open the repo: asked of GitHub once the repo is named, each token in turn.
	let access = $state<{ repo: string; tokens: TokenAccess[] | null; error: string } | null>(null);
	let tokenPicked = $state(false);
	let showTokens = $state(false);
	const usable = $derived(access?.tokens?.filter((t) => t.ok) ?? []);
	const accessReady = $derived(!parsed?.fullName || !data.githubAccounts.length || (access?.repo === parsed.fullName && !!access.tokens));
	$effect(() => {
		const full = parsed?.fullName ?? null;
		tokenPicked = false;
		showTokens = false;
		githubAccountId = '';
		access = null;
		if (!full || !data.githubAccounts.length) return;
		access = { repo: full, tokens: null, error: '' };
		const ctrl = new AbortController();
		const t = setTimeout(() => {
			api.get<{ tokens: TokenAccess[] }>(`/api/github/access?repo=${encodeURIComponent(full)}`, ctrl.signal).then(
				(r) => {
					access = { repo: full, tokens: r.tokens, error: '' };
					const ok = r.tokens.filter((x) => x.ok);
					// The repo's rule (profile) names one: that, if it can open the repo. Else your last
					// pick for this repo, else the stricter one.
					const ruled = untrack(() => profile?.githubAccountId);
					const kept = untrack(() => recall().repos?.[full]?.token);
					const pick = ok.find((x) => x.accountId === ruled) ?? ok.find((x) => x.accountId === kept);
					githubAccountId = (pick ?? ok[0])?.accountId ?? '';
					tokenPicked = !!pick && pick !== ok[0];
				},
				(err) => {
					if (!ctrl.signal.aborted) access = { repo: full, tokens: [], error: errorMessage(err) };
				}
			);
		}, 300);
		return () => {
			clearTimeout(t);
			ctrl.abort();
		};
	});
	const ghAccount = (id: string) => data.githubAccounts.find((a) => a.id === id);
	const KIND_LABEL: Record<TokenAccess['kind'], string> = { 'fine-grained': 'Fine-grained token', classic: 'Classic token', 'sign-in': 'GitHub sign-in', app: 'GitHub App', unknown: 'Token' };
	function facts(t: TokenAccess): string[] {
		return [
			ghAccount(t.accountId) ? githubKind(ghAccount(t.accountId)!).label : KIND_LABEL[t.kind],
			ghAccount(t.accountId) && githubAccess(ghAccount(t.accountId)!) ? GITHUB_ACCESS_LABEL[githubAccess(ghAccount(t.accountId)!)!].toLowerCase() : '',
			t.access ? `GitHub reports ${t.access} access` : '',
			t.kind !== 'fine-grained' && t.scopes ? `scopes: ${t.scopes}` : '',
			t.sees ? `lists ${t.sees.repos} repo${t.sees.repos === 1 ? '' : 's'} (${t.sees.private} private)` : '',
			t.expires ? `expires ${t.expires.split(' ')[0]}` : t.kind === 'fine-grained' || t.kind === 'classic' ? 'no expiry reported' : ''
		].filter(Boolean);
	}
	const rcAvailable = $derived(!!account && !!ACCOUNT_KINDS[account.kind].remoteControl);
	const permissionModes = $derived(PERMISSION_MODES.filter((m) => AGENT_PERMISSION_MODES[agent].includes(m.value)));
	const AGENTS = ['claude', 'codex', 'gemini'] as const;

	// Profiles: "auto" uses the first one matching the repo. Picking (or matching) a profile
	// fills in its account, model and permissions, which can still be changed by hand.
	let profileChoice = $state<string>('auto');
	// A new repo matches as owner/name too, so "armistice-group/*" picks its account for one.
	const matched = $derived(creating ? (newOwner ? matchProfile(data.profiles, `${newOwner.owner}/${newRepo}`) : null) : parsed ? matchProfile(data.profiles, parsed.fullName ?? parsed.url) : null);
	const profile = $derived(profileChoice === 'auto' ? matched : (data.profiles.find((p) => p.id === profileChoice) ?? null));
	let appliedProfile: string | null = null;
	$effect(() => {
		const p = profile;
		if ((p?.id ?? null) === appliedProfile) return;
		appliedProfile = p?.id ?? null;
		// AWS access comes only from the repo's profile, or by hand: a different repo starts with none.
		awsProfileIds = (p?.awsProfileIds ?? []).filter((id) => data.awsProfiles.some((a) => a.id === id));
		// Its GitHub connection, once GitHub has said it can open the repo.
		if (p?.githubAccountId && untrack(() => usable).some((t) => t.accountId === p.githubAccountId)) {
			githubAccountId = p.githubAccountId;
			tokenPicked = true;
		}
		if (!p || !data.accounts.some((a) => a.id === p.accountId)) return;
		accountId = p.accountId;
		model = p.model ?? '';
		permissionMode = p.permissionMode;
	});

	// Another agent: keep the permission mode to one it has, and drop Claude's model aliases.
	let lastAgent = untrack(() => agent);
	$effect(() => {
		const a = agent;
		if (a === lastAgent) return;
		lastAgent = a;
		untrack(() => {
			permissionMode = fitPermissionMode(a, permissionMode);
			if (profile?.accountId !== accountId && (a !== 'claude' || !modelGroups('claude', null).some((g) => g.options.some((o) => o.value === model)))) model = '';
		});
	});

	const skill = $derived(skills.find((o) => o.command === command));

	// Name follows the repo, branch, skill and PR until edited by hand.
	$effect(() => {
		if (nameTouched) return;
		if (creating) name = newRepo;
		else if (!parsed) name = noRepo ? name : '';
		else if (mode === 'skill') name = `${parsed.dir} ${command.replace(/^\//, '')}${checkoutPr ? ` #${checkoutPr}` : ''}`;
		else name = checkoutPr ? `${parsed.dir} #${checkoutPr}` : newBranch ? `${parsed.dir} · ${newBranch}` : parsed.dir;
	});

	// Skills that take a PR get its number, unless arguments were typed by hand.
	$effect(() => {
		if (argsTouched) return;
		args = mode === 'skill' && skill?.takesPr && checkoutPr ? String(checkoutPr) : '';
	});

	$effect(() => {
		const q = accountId ? `?account=${accountId}` : '';
		api.get<SkillOption[]>(`/api/skills${q}`).then(
			(list) => (skills = list),
			() => {}
		);
	});

	$effect(() => {
		const full = parsed?.fullName;
		pulls = [];
		if (!full || !accessReady) return;
		const ctrl = new AbortController();
		const q = new URLSearchParams({ repo: full, ...(github ? { account: github.id } : {}) });
		api.get<GithubPull[]>(`/api/github/pulls?${q}`, ctrl.signal).then(
			(p) => (pulls = p),
			() => {}
		);
		return () => ctrl.abort();
	});

	$effect(() => {
		const full = parsed?.fullName;
		branches = [];
		if (!full || !accessReady) return;
		baseBranch = picked?.fullName === full ? picked.defaultBranch : '';
		const ctrl = new AbortController();
		const q = new URLSearchParams({ repo: full, ...(github ? { account: github.id } : {}) });
		api.get<string[]>(`/api/github/branches?${q}`, ctrl.signal).then(
			(b) => (branches = b),
			() => {}
		);
		return () => ctrl.abort();
	});

	// The pull request and branch boxes: typed, with suggestions, for repos with many of either.
	let prText = $state('');
	let prError = $state('');
	const prOption = (p: GithubPull): ComboOption => ({
		value: String(p.number),
		label: `#${p.number} ${p.title}`,
		detail: [p.author, p.headRef, p.draft ? 'draft' : ''].filter(Boolean).join(' · '),
		meta: ago(p.updatedAt)
	});
	const prOptions = $derived(pulls.map(prOption));
	const branchOptions = $derived(branches.map((b) => ({ value: b, label: b })));
	const repoQuery = () => new URLSearchParams({ repo: parsed?.fullName ?? '', ...(github ? { account: github.id } : {}) });
	async function searchPrs(q: string, signal: AbortSignal): Promise<ComboOption[]> {
		const found = await api.get<GithubPull[]>(`/api/github/pulls?${repoQuery()}&search=${encodeURIComponent(q)}`, signal);
		return found.map(prOption);
	}
	async function searchBranchNames(q: string, signal: AbortSignal): Promise<ComboOption[]> {
		const found = await api.get<string[]>(`/api/github/branches?${repoQuery()}&search=${encodeURIComponent(q)}`, signal);
		return found.map((b) => ({ value: b, label: b }));
	}
	function pickPr(o: ComboOption) {
		checkoutPr = Number(o.value);
		prText = o.label;
		prError = '';
	}
	function clearPr() {
		checkoutPr = null;
		prText = '';
		prError = '';
	}
	// A number typed and left without picking: look it up, so "1234" then Tab works.
	$effect(() => {
		const n = /^#?(\d{1,9})$/.exec(prText.trim())?.[1];
		if (!n || checkoutPr || !parsed?.fullName) return;
		// After a pause, so "1" on the way to "1234" isn't taken for #1.
		const ctrl = new AbortController();
		const t = setTimeout(() => {
			const known = pulls.find((p) => p.number === Number(n));
			if (known) return pickPr(prOption(known));
			api.get<GithubPull[]>(`/api/github/pulls?${repoQuery()}&search=${n}`, ctrl.signal).then(
				(r) => (r[0] ? pickPr(prOption(r[0])) : (prError = `No pull request #${n} in ${parsed?.fullName}.`)),
				() => {}
			);
		}, 600);
		return () => {
			clearTimeout(t);
			ctrl.abort();
		};
	});
	// Another repo: start over; a pull request asked for in the address (?pr=) shows as its number.
	$effect(() => {
		void parsed?.fullName;
		untrack(() => {
			prText = checkoutPr ? `#${checkoutPr}` : '';
			prError = '';
		});
	});

	function suggestBranch() {
		newBranch = `claude/${slugify(prompt.split('\n')[0] || name || 'work', 32)}`;
	}

	// Account, profile, model, permissions and Remote Control fold into one line; it opens by
	// itself when something there needs a look.
	let showOptions = $state(false);
	const mustShowOptions = $derived(
		!data.accounts.length || (!!account && ACCOUNT_KINDS[account.kind].signIn === true && account.status === 'signed_out') || (mode === 'skill' && agent !== 'claude')
	);
	const optionsOpen = $derived(showOptions || mustShowOptions);
	const optionsSummary = $derived(
		[
			account ? `${account.name} · ${AGENT_LABEL[account.agent]}` : 'No account',
			profile ? `profile ${profile.name}` : null,
			model ? modelLabel(model) : 'default model',
			`${PERMISSION_MODES.find((m) => m.value === permissionMode)?.label ?? permissionMode} permissions`,
			rcAvailable && remoteControl ? 'Remote Control' : null
		]
			.filter(Boolean)
			.join(' · ')
	);

	// The last choices, in this browser: a new session starts from them, and from what the
	// picked repo used last time (a matching profile still wins).
	// `token`: the GitHub token picked by hand for the repo, over the one chosen for it.
	type Choices = { token?: string; account: string; model: string; permissionMode: PermissionMode; remoteControl: boolean };
	const MEMORY = 'orb.newSession';
	function recall(): { last?: Choices; repos?: Record<string, Choices> } {
		try {
			return JSON.parse(localStorage.getItem(MEMORY) ?? '{}');
		} catch {
			return {};
		}
	}
	async function applyChoices(c: Choices) {
		const acct = data.accounts.find((a) => a.id === c.account);
		if (!acct) return;
		accountId = acct.id;
		// After the account's agent has settled, so its model and permissions stick.
		await tick();
		model = c.model;
		permissionMode = fitPermissionMode(acct.agent, c.permissionMode);
		remoteControl = c.remoteControl;
	}
	function remember(fullName: string | null) {
		const c: Choices = { ...(tokenPicked ? { token: githubAccountId } : {}), account: accountId, model, permissionMode, remoteControl };
		const m = recall();
		const repos = { ...(m.repos ?? {}), ...(fullName ? { [fullName]: c } : {}) };
		const keep = Object.fromEntries(Object.entries(repos).slice(-50));
		try {
			localStorage.setItem(MEMORY, JSON.stringify({ last: c, repos: keep }));
		} catch {}
	}
	onMount(() => {
		const last = recall().last;
		if (last) void applyChoices(last);
	});
	let recalledFor: string | null = null;
	$effect(() => {
		const full = parsed?.fullName ?? null;
		if (!full || full === recalledFor || profile) return;
		recalledFor = full;
		const c = untrack(() => recall().repos?.[full]);
		if (c) void applyChoices(c);
	});

	async function submit(e: SubmitEvent) {
		e.preventDefault();
		busy = true;
		error = '';
		try {
			let token = (noRepo ? noRepoToken : githubAccountId) || null;
			let full = parsed?.fullName ?? null;
			const made = creating && !!newOwner;
			if (made && newOwner) {
				const r = await api.post<GithubRepo>('/api/github/repos', { githubAccountId: newOwner.accountId, owner: newOwner.owner, name: newRepo, private: newPrivate });
				try {
					localStorage.setItem(OWNER_MEMORY, `${newOwner.accountId}/${newOwner.owner}`);
				} catch {}
				// From here it's an existing repo, so trying again doesn't create it twice.
				source = 'existing';
				repo = full = r.fullName;
				picked = r;
				token = newOwner.accountId;
			}
			const s = await api.post<Session>('/api/sessions', {
				name: name || undefined,
				kind: mode,
				command: mode === 'skill' ? command : undefined,
				args: mode === 'skill' ? args : undefined,
				repo: noRepo ? '' : (full ?? repo),
				accountId,
				githubAccountId: token,
				checkoutPr: noRepo || made ? null : checkoutPr,
				baseBranch: noRepo || made || checkoutPr ? null : baseBranch || null,
				newBranch: noRepo || made ? null : newBranch || null,
				prompt: prompt || null,
				model: model || null,
				permissionMode,
				remoteControl: rcAvailable && remoteControl,
				awsProfileIds,
				shared,
				idleStopHours: expIdle,
				deleteStoppedDays: expDelete
			});
			remember(full);
			upsertSession(s);
			goto(`/s/${s.id}`);
		} catch (err) {
			error = errorMessage(err);
			busy = false;
		}
	}
</script>

<svelte:head><title>New session · Orbital</title></svelte:head>

<div class="h-full overflow-y-auto">
	<PageHeader title="New session" description="Clone a repo into its own container and start Claude Code, Codex or Gemini there." />

	{#if !canStartSessions(page.data.viewer)}
		<div class="max-w-xl px-4 sm:px-8">
			<div class="card p-4 text-[0.8125rem]">
				<p class="font-medium">You have view-only access</p>
				<p class="mt-1 text-muted-foreground">You can watch sessions and read their conversations, but not start one. An admin can make you a member.</p>
				<div class="mt-3"><AskAccess /></div>
			</div>
		</div>
	{:else}
	<form class="max-w-3xl space-y-3 px-4 pb-8 sm:px-8 xl:max-w-7xl" onsubmit={submit}>
		<div class="grid gap-2 sm:grid-cols-2">
			{#each [{ value: 'task', icon: ListChecks, title: 'Work on a task', body: 'Start the agent with a message, or at the prompt.' }, { value: 'skill', icon: Wand, title: 'Run a skill', body: 'Start with a skill or command, e.g. /code-review on a pull request.' }] as m (m.value)}
				<button
					type="button"
					class="flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors {mode === m.value ? 'border-primary/60 bg-primary-soft' : 'border-border bg-card hover:bg-accent/40'}"
					onclick={() => (mode = m.value as 'task' | 'skill')}
				>
					<m.icon class="mt-0.5 size-4 shrink-0 {mode === m.value ? 'text-primary' : 'text-muted-foreground'}" />
					<span>
						<span class="block text-[0.8125rem] font-medium">{m.title}</span>
						<span class="block text-xs text-muted-foreground">{m.body}</span>
					</span>
				</button>
			{/each}
		</div>

		{#if !data.accounts.length}
			<div class="card flex items-start gap-3 border-warning/40 p-3.5">
				<KeyRound class="mt-0.5 size-4 shrink-0 text-warning" />
				<div class="text-[0.8125rem]">
					<p class="font-medium">Connect a model account first</p>
					<p class="mt-0.5 text-muted-foreground">Sessions run as one of your accounts: a Claude login or key, Claude on your cloud, OpenAI or Google.</p>
					<a href="/settings/accounts?add=model" class="btn btn-primary btn-sm mt-3">Add a model account</a>
				</div>
			</div>
		{/if}

		<!-- Side by side on wide screens: the repo on the left, the session on the right. -->
		<div class="space-y-3 xl:grid xl:grid-cols-2 xl:items-start xl:gap-4 xl:space-y-0">
		<section class="card space-y-3 p-4">
			<div class="flex items-center justify-between gap-3">
				<h2 class="text-[0.9375rem] font-semibold tracking-tight">Repository</h2>
				<div class="flex rounded-lg border border-border bg-background p-0.5 text-xs">
					{#each [{ value: 'existing', label: 'Existing' }, { value: 'github', label: 'New on GitHub' }, { value: 'none', label: 'No repo' }] as o (o.value)}
						{#if o.value !== 'github' || data.githubAccounts.length}
							<button type="button" class="rounded-md px-2.5 py-1 {source === o.value ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground'}" onclick={() => (source = o.value as typeof source)}>{o.label}</button>
						{/if}
					{/each}
				</div>
			</div>
			{#if creating}
				<div class="grid gap-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
					<div>
						<label class="label" for="owner">Owner</label>
						<select id="owner" class="input" bind:value={() => ownerKey, (v) => pickOwner(v)}>
							{#each owners as o (o.key)}<option value={o.key}>{o.label}</option>{/each}
							<option value={OTHER_OWNER}>Another organization…</option>
						</select>
						{#if findingOwners}<p class="mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground"><LoaderCircle class="size-3 animate-spin" />Looking for your tokens' organizations…</p>{/if}
					</div>
					<div>
						<label class="label" for="newrepo">Name</label>
						<input id="newrepo" class="input font-mono text-[0.8125rem]" placeholder="my-project" autocomplete="off" spellcheck="false" bind:value={newRepo} />
						{#if newRepo && !newRepoValid}<p class="mt-1.5 text-xs text-danger">Letters, digits, ".", "-" and "_".</p>{/if}
					</div>
				</div>
				{#if ownerKey === OTHER_OWNER}
					<div class="grid gap-3 sm:grid-cols-[minmax(0,14rem)_1fr]">
						<div>
							<label class="label" for="otherowner">Organization</label>
							<input id="otherowner" class="input font-mono text-[0.8125rem]" placeholder="my-org" autocomplete="off" spellcheck="false" bind:value={otherOwner} />
							{#if otherOwner && !newOwner}<p class="mt-1.5 text-xs text-danger">Letters, digits and "-".</p>{/if}
						</div>
						{#if data.githubAccounts.length > 1}
							<div>
								<label class="label" for="othertoken">Created with</label>
								<select id="othertoken" class="input" bind:value={otherToken}>
									{#each data.githubAccounts as a (a.id)}<option value={a.id}>{githubLabel(a)} ({a.ownerId ? 'yours' : githubKind(a).label})</option>{/each}
								</select>
							</div>
						{/if}
					</div>
				{/if}
				<div class="flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
					<div class="min-w-0 flex-1 text-[0.8125rem]">
						<p class="font-medium">Private</p>
						<p class="text-xs text-muted-foreground">{newPrivate ? 'Only you and people you add can see it.' : 'Anyone can see it.'}</p>
					</div>
					<Switch checked={newPrivate} label="Private" onchange={(v) => (newPrivate = v)} />
				</div>
				<p class="text-xs text-muted-foreground">Created on GitHub{newOwner ? ` as ${newOwner.owner}/${newRepo || '…'}` : ''} when the session starts, with a README as its first commit. {agentName} works on its default branch.</p>
			{:else if noRepo}
				<div class="flex items-start gap-2.5 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">
					<FolderPlus class="mt-0.5 size-4 shrink-0" />
					<p>
						An empty folder named after the session, with git initialised: for a new project. To put it on GitHub, ask the agent, or run
						<code class="font-mono text-foreground">gh repo create &lt;name&gt; --private --source . --push</code> in the Shell tab.
					</p>
				</div>
				{#if data.githubAccounts.length}
					<div>
						<label class="label flex items-center gap-1.5" for="nrgh"><BrandIcon brand="github" class="size-3.5" />GitHub token <span class="font-normal text-muted-foreground/70">(for gh and pushing)</span></label>
						<select id="nrgh" class="input" bind:value={noRepoToken}>
							{#each data.githubAccounts as a (a.id)}<option value={a.id}>{githubLabel(a)} ({a.ownerId ? 'yours' : githubKind(a).label})</option>{/each}
							<option value="">None</option>
						</select>
					</div>
				{/if}
			{:else}
				<div>
					<RepoPicker logins={[...new Set(data.githubAccounts.map((a) => a.login))]} bind:value={repo} onpick={(r) => (picked = r)} />
					{#if repo && !parsed}<p class="mt-1.5 text-xs text-danger">Enter owner/name, or an https git URL.</p>{/if}
					{#if !data.githubAccounts.length}
						<p class="mt-1.5 text-xs text-muted-foreground">Public repos and git URLs only. <a href="/settings/accounts?add=github" class="text-primary hover:underline">Add a GitHub token</a> for private ones and pushing.</p>
					{:else if access}
						<div class="mt-2 text-xs">
							{#if !access.tokens}
								<p class="flex items-center gap-1.5 text-muted-foreground"><LoaderCircle class="size-3.5 animate-spin" />Checking which GitHub token can open {access.repo}…</p>
							{:else if access.error}
								<p class="text-danger">{access.error}</p>
							{:else if !usable.length}
								<p class="font-medium text-danger">None of your GitHub tokens can open {access.repo}.</p>
								<ul class="mt-1 space-y-1">
									{#each access.tokens as t (t.accountId)}
										{@const a = ghAccount(t.accountId)}
										<li class="text-muted-foreground"><span class="font-medium text-foreground">{a ? githubLabel(a) : 'Token'}</span>: {t.reason} <a class="text-primary hover:underline" href="/settings/accounts?check={t.accountId}&repo={encodeURIComponent(access.repo)}#github">What GitHub answers →</a></li>
									{/each}
								</ul>
							{:else}
								{@const using = access.tokens.find((t) => t.accountId === githubAccountId)}
								<button type="button" class="flex w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-left text-muted-foreground" aria-expanded={showTokens} onclick={() => (showTokens = !showTokens)}>
									<BrandIcon brand="github" class="size-3.5 shrink-0" />
									<span>Using <span class="font-medium text-foreground">{github ? githubLabel(github) : 'a token'}</span></span>
									<span>· {profile?.githubAccountId && profile.githubAccountId === githubAccountId ? `from ${profile.ownerId ? 'your rule' : 'the profile'} ${profile.name}` : usable.length === 1 ? 'the only token that can open it' : tokenPicked ? 'picked by you' : `stricter of ${usable.length} that can open it`}</span>
									{#if usable.length > 1 || access.tokens.length > 1}<span class="inline-flex items-center text-primary">{showTokens ? 'Hide' : usable.length > 1 ? 'Change' : 'Details'}<ChevronDown class="size-3.5 transition-transform {showTokens ? 'rotate-180' : ''}" /></span>{/if}
								</button>
								{#if !showTokens && using}<p class="mt-0.5 pl-5 text-[0.6875rem] text-muted-foreground/80">{facts(using).join(' · ')}</p>{/if}
								{#if profile?.githubAccountId && !usable.some((t) => t.accountId === profile.githubAccountId)}
									<p class="mt-0.5 pl-5 text-[0.6875rem] text-warning">{profile.name}'s GitHub connection, {ghAccount(profile.githubAccountId) ? githubLabel(ghAccount(profile.githubAccountId)!) : 'one that’s gone'}, can't open this repo, so another is used.</p>
								{/if}
								{#if github && githubAccess(github) === 'read'}
									<p class="mt-1 pl-5 text-xs text-warning">This connection can only read: the session can clone and review pull requests, but not push, open PRs or comment. {agentName} is told so.</p>
								{:else if github && githubAccess(github) === 'review'}
									<p class="mt-1 pl-5 text-xs text-warning">This connection can review and comment on pull requests, but not push. {agentName} is told so.</p>
								{/if}
								{#if showTokens}
									<ul class="mt-2 space-y-1.5">
										{#each access.tokens as t (t.accountId)}
											{@const a = ghAccount(t.accountId)}
											<li>
												<label class="flex items-start gap-2.5 rounded-lg border px-3 py-2 {t.ok ? 'cursor-pointer' : 'opacity-60'} {t.accountId === githubAccountId ? 'border-primary/60 bg-primary-soft' : 'border-border'}">
													<input
														type="radio"
														name="token"
														class="mt-0.5"
														value={t.accountId}
														disabled={!t.ok}
														checked={t.accountId === githubAccountId}
														onchange={() => {
															githubAccountId = t.accountId;
															tokenPicked = t.accountId !== usable[0]?.accountId;
														}}
													/>
													<span class="min-w-0 flex-1">
														<span class="block text-[0.8125rem] font-medium text-foreground">{a ? githubLabel(a) : 'Token'}{#if t === usable[0]}<span class="ml-1.5 badge badge-primary">stricter</span>{/if}</span>
														<span class="block text-[0.6875rem] text-muted-foreground">{t.ok ? facts(t).join(' · ') : t.reason}</span>
													</span>
												</label>
											</li>
										{/each}
									</ul>
									<p class="mt-1.5 text-[0.6875rem] text-muted-foreground/80">Preferred: tokens GitHub reports write access for (sessions push), then fine-grained before classic, less access before more, fewer repos before more. "Access" is the permissions field GitHub returns for this repo with each token.</p>
								{/if}
							{/if}
						</div>
					{/if}
				</div>
				{#if parsed?.fullName}
					<div>
						<label class="label flex items-center justify-between" for="pr">
							<span>Check out a pull request <span class="font-normal text-muted-foreground/70">(optional)</span></span>
							{#if checkoutPr || prText}<button type="button" class="text-primary hover:underline" onclick={clearPr}>No pull request</button>{/if}
						</label>
						<Combobox
							id="pr"
							bind:value={prText}
							options={prOptions}
							placeholder={pulls.length ? `A number, or words from the title, author or branch · ${pulls.length}${pulls.length === 100 ? '+' : ''} open` : 'A number, or words from the title'}
							icon={GitPullRequest}
							search={searchPrs}
							onpick={(o) => pickPr(o)}
							oninput={() => {
								checkoutPr = null;
								prError = '';
							}}
						/>
						{#if prError}<p class="mt-1.5 text-xs text-danger">{prError}</p>{/if}
					</div>
				{/if}
				<div class="grid gap-3 sm:grid-cols-2">
					<div class={checkoutPr ? 'pointer-events-none opacity-50' : ''}>
						<label class="label" for="base">Start from branch {#if checkoutPr}<span class="font-normal">(the PR's)</span>{/if}</label>
						<Combobox
							id="base"
							bind:value={baseBranch}
							options={branchOptions}
							placeholder={branches.length ? `Default branch · type to find one of ${branches.length}${branches.length >= 1000 ? '+' : ''}` : 'Default branch'}
							icon={GitBranch}
							mono
							search={branches.length >= 1000 ? searchBranchNames : undefined}
							onpick={(o) => (baseBranch = o.value)}
						/>
					</div>
					<div>
						<label class="label flex items-center justify-between" for="nb">
							<span>New branch <span class="font-normal text-muted-foreground/70">(optional)</span></span>
							<button type="button" class="text-primary hover:underline" onclick={suggestBranch}>Suggest</button>
						</label>
						<div class="relative">
							<GitBranch class="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
							<input id="nb" class="input pl-9 font-mono text-[0.8125rem]" placeholder="claude/fix-login" bind:value={newBranch} />
						</div>
					</div>
				</div>
			{/if}
		</section>

		<section class="card space-y-3 p-4">
			<h2 class="text-[0.9375rem] font-semibold tracking-tight">Session</h2>
			<div>
				<label class="label" for="name">Name</label>
				<input id="name" class="input" placeholder={noRepo ? 'Also the folder name, e.g. invoice-parser' : 'Named after the repo'} required={noRepo} bind:value={name} oninput={() => (nameTouched = true)} />
			</div>
			{#if mode === 'skill'}
				<div>
					<span class="label">Skill</span>
					<div class="grid gap-2 sm:grid-cols-2">
						{#each skills as o (o.command)}
							<button
								type="button"
								class="flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors {command === o.command ? 'border-primary/60 bg-primary-soft' : 'border-border hover:bg-accent/40'}"
								onclick={() => (command = o.command)}
							>
								<span class="min-w-0">
									<span class="flex items-center gap-1.5 font-mono text-[0.8125rem] font-medium">{o.command}{#if o.source === 'account'}<span class="badge">yours</span>{:else if o.source === 'library'}<span class="badge badge-primary">Library</span>{/if}</span>
									{#if o.description}<span class="line-clamp-3 text-xs text-muted-foreground" title={o.description}>{o.description}</span>{/if}
								</span>
							</button>
						{/each}
					</div>
				</div>
				<div class="grid gap-3 sm:grid-cols-[14rem_1fr]">
					<div>
						<label class="label" for="cmd">Command</label>
						<input id="cmd" class="input font-mono text-[0.8125rem]" placeholder="/code-review" bind:value={command} spellcheck="false" />
					</div>
					<div>
						<label class="label" for="args">Arguments <span class="font-normal text-muted-foreground/70">(optional)</span></label>
						<input id="args" class="input font-mono text-[0.8125rem]" placeholder={skill?.takesPr ? 'PR number' : ''} bind:value={args} oninput={() => (argsTouched = true)} />
					</div>
				</div>
				<p class="-mt-1 text-xs text-muted-foreground">
					Claude starts with <code class="rounded bg-muted px-1 py-0.5 font-mono text-foreground">{command}{args ? ` ${args}` : ''}</code>. A repo's own skills work too: type their name.
				</p>
			{:else}
				<div>
					<label class="label" for="prompt">First message <span class="font-normal text-muted-foreground/70">(optional)</span></label>
					<textarea id="prompt" class="input h-auto min-h-20 py-2 leading-relaxed" rows="3" placeholder="What should {agentName} work on? Leave empty to start at the prompt." bind:value={prompt}></textarea>
				</div>
			{/if}
			{#if mode === 'skill' && agent !== 'claude'}
				<p class="flex items-start gap-1.5 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
					<CircleAlert class="mt-px size-3.5 shrink-0" /><span>Skills run in Claude Code. Pick a Claude account for this session.</span>
				</p>
			{/if}
			{#if data.awsProfiles.length}
				<div>
					<span class="label flex items-center gap-1.5"><BrandIcon brand="bedrock" class="size-3.5" />AWS <span class="font-normal text-muted-foreground/70">(optional)</span></span>
					<AwsProfilePicker profiles={data.awsProfiles} value={awsProfileIds} onchange={(ids) => (awsProfileIds = ids)} />
					<p class="mt-1 text-xs text-muted-foreground">Short-lived credentials for each profile's account and role, renewed while the session runs.</p>
					{#if account?.kind === 'bedrock' && awsProfileIds.length}<p class="mt-1 text-xs text-warning">Claude on Bedrock puts AWS_REGION (and its keys, if it uses keys) in the environment, which the AWS CLI prefers to profiles: use --profile with each name.</p>{/if}
				</div>
			{/if}
			<!-- Account, profile, model, permissions and Remote Control: one line until changed. -->
			<button type="button" class="flex w-full items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2 text-left text-[0.8125rem] transition-colors hover:bg-accent/40" aria-expanded={optionsOpen} onclick={() => (showOptions = !showOptions)}>
				<SlidersHorizontal class="size-4 shrink-0 text-muted-foreground" />
				<span class="min-w-0 flex-1 truncate">{optionsSummary}</span>
				<span class="text-xs text-muted-foreground">{optionsOpen ? 'Hide' : 'Change'}</span>
				<ChevronDown class="size-4 shrink-0 text-muted-foreground transition-transform {optionsOpen ? 'rotate-180' : ''}" />
			</button>
			{#if optionsOpen}
				<div class="space-y-3 rounded-lg border border-border p-3">
					<div>
						<label class="label flex items-center justify-between" for="acct"><span>Account</span>{#if account}<AgentBadge agent={account.agent} />{/if}</label>
						<select id="acct" class="input" bind:value={accountId} required>
							{#each AGENTS as ag (ag)}
								{@const list = data.accounts.filter((a) => a.agent === ag)}
								{#if list.length}
									<optgroup label={AGENT_LABEL[ag]}>
										{#each list as a (a.id)}
											<option value={a.id}>{a.name} · {ACCOUNT_KINDS[a.kind].label}{a.ownerId ? ' · yours' : ''}{a.status === 'signed_out' ? (ACCOUNT_KINDS[a.kind].signIn ? ' (not signed in)' : ' (not working)') : ''}</option>
										{/each}
									</optgroup>
								{/if}
							{/each}
						</select>
						{#if account && ACCOUNT_KINDS[account.kind].signIn && account.status === 'signed_out'}
							<p class="mt-1.5 flex items-start gap-1.5 text-xs text-warning">
								<CircleAlert class="mt-px size-3.5 shrink-0" /><span>Not signed in yet. <a class="underline" href="/settings/accounts">Sign in</a>{#if agent === 'claude'}, or run <code class="font-mono">/login</code> in the session's terminal{/if}.</span>
							</p>
						{/if}
					</div>
				{#if data.profiles.length}
					<div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-border bg-surface px-3 py-2 text-[0.8125rem]">
						<Layers class="size-4 shrink-0 text-primary" />
						<label for="profile" class="font-medium">Profile</label>
						<select id="profile" class="input h-8 w-auto min-w-48 text-xs" bind:value={profileChoice}>
							<option value="auto">Match the repo{matched ? `: ${matched.name}${matched.ownerId ? ' (your rule)' : ''}` : ''}</option>
							{#each data.profiles as p (p.id)}<option value={p.id}>{p.name}{p.ownerId ? ' · yours' : ''}</option>{/each}
							<option value="none">None</option>
						</select>
						<span class="text-xs text-muted-foreground">
							{#if profile}Fills in the account, model and permissions below.{:else if profileChoice === 'auto'}{parsed ? 'No profile matches this repo.' : 'Pick a repo to match.'}{/if}
						</span>
					</div>
				{/if}
				<div class="grid gap-3 sm:grid-cols-[16rem_1fr]">
					<div>
						<label class="label" for="model">Model</label>
						<ModelPicker id="model" bind:value={model} {agent} kind={account?.kind} />
					</div>
					<div>
						<span class="label">Permissions</span>
						<div class="flex flex-wrap gap-1.5">
							{#each permissionModes as m (m.value)}
								<button
									type="button"
									class="btn btn-sm {permissionMode === m.value ? 'btn-primary' : 'btn-secondary'}"
									title={m.hint}
									onclick={() => (permissionMode = m.value)}>{m.label}</button
								>
							{/each}
						</div>
						<p class="mt-1.5 text-xs text-muted-foreground">{PERMISSION_MODES.find((m) => m.value === permissionMode)?.hint}</p>
					</div>
				</div>
				<div class="flex items-start gap-3 rounded-lg border border-border bg-surface px-3 py-2.5">
					<Radio class="mt-0.5 size-4 shrink-0 text-primary" />
					<div class="min-w-0 flex-1 text-[0.8125rem]">
						<p class="font-medium">Remote Control</p>
						<p class="text-xs text-muted-foreground">
							{#if rcAvailable}
								Also continue this session from claude.ai/code and the Claude app, under the session's name.
							{:else}
								{agent === 'claude' ? "Needs a Claude subscription login. Tokens, API keys and cloud providers can't use Remote Control." : 'Remote Control is a Claude Code feature.'}
							{/if}
						</p>
					</div>
					<Switch checked={rcAvailable && remoteControl} disabled={!rcAvailable} label="Remote Control" onchange={(v) => (remoteControl = v)} />
				</div>
				<!-- Its own expiry, e.g. a quick look that should go away soon; empty follows Settings → General. -->
				<div>
					<p class="mb-1.5 text-[0.8125rem] font-medium">Expiry <span class="font-normal text-muted-foreground">· empty: the defaults</span></p>
					<ExpiryFields id="new-exp" bind:idleStopHours={expIdle} bind:deleteStoppedDays={expDelete} defaults={{ idleStopHours: data.settings.idleStopHours, deleteStoppedDays: data.settings.deleteStoppedDays }} />
				</div>
				{#if page.data.viewer?.admin}
					<!-- Shared: the organization's. Every member can run it; only admins change its accounts. -->
					<div class="flex items-center gap-3">
						<div class="min-w-0 flex-1 text-[0.8125rem]">
							<p class="font-medium">Shared with everyone</p>
							<p class="text-xs {shared && (account?.ownerId || github?.ownerId) ? 'text-warning' : 'text-muted-foreground'}">
								{shared && (account?.ownerId || github?.ownerId) ? "A shared session uses the organization's accounts only: pick one of those above." : 'Every member can start, stop and type into it; only admins change what it runs as.'}
							</p>
						</div>
						<Switch checked={shared} label="Shared with everyone" onchange={(v) => (shared = v)} />
					</div>
				{/if}
				</div>
			{/if}
		</section>
		</div>

		{#if error}<p class="rounded-lg bg-danger/10 px-3 py-2 text-[0.8125rem] text-danger">{error}</p>{/if}
		<div class="flex items-center justify-end gap-2">
			<a href="/" class="btn btn-ghost">Cancel</a>
			<button class="btn btn-primary" disabled={busy || (noRepo ? !name.trim() : creating ? !(newOwner && newRepoValid) : !parsed) || !accountId || (mode === 'skill' && (!command.startsWith('/') || agent !== 'claude'))}>
				{#if busy}<LoaderCircle class="animate-spin" />{:else}<Rocket />{/if}{mode === 'skill' ? 'Run skill' : 'Start session'}
			</button>
		</div>
	</form>
	{/if}
</div>
