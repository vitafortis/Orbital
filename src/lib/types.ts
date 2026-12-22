/** The terminal agent a session runs. */
export type Agent = 'claude' | 'codex' | 'gemini';

/** How a model account connects; see ACCOUNT_KINDS in providers.ts. */
export type AccountKind =
	| 'subscription'
	| 'token'
	| 'api_key'
	| 'bedrock'
	| 'vertex'
	| 'foundry'
	| 'gateway'
	| 'chatgpt'
	| 'openai_api_key'
	| 'google'
	| 'gemini_api_key';

export interface ModelAccount {
	id: string;
	name: string;
	kind: AccountKind;
	agent: Agent;
	/** Non-secret settings: region, project, base URL, model pins… */
	config: Record<string, string>;
	/** Which secret fields are stored (their values never leave the server). */
	secrets: string[];
	/** From the agent's own status check, once signed in. */
	email: string | null;
	plan: string | null;
	status: 'signed_in' | 'signed_out' | 'unknown';
	checkedAt: string | null;
	/** One person's own (a sign-in to their plan): only they see it and their sessions use it. Null: the organization's. */
	ownerId: string | null;
	createdAt: string;
}

/** A preset of account, model and permissions, picked automatically for matching repos. */
export interface Profile {
	id: string;
	name: string;
	accountId: string;
	model: string | null;
	permissionMode: PermissionMode;
	/** owner/name patterns: "acme/*", "acme/api", "*". */
	repos: string[];
	/** AWS profiles sessions on these repos get. */
	awsProfileIds: string[];
	position: number;
}

/** A sign-in to AWS IAM Identity Center (SSO). Orbital keeps its token; sessions never see it. */
export interface AwsLogin {
	id: string;
	label: string | null;
	/** The AWS access portal URL, e.g. https://acme.awsapps.com/start. */
	startUrl: string;
	/** Where Identity Center runs, e.g. us-east-1. */
	ssoRegion: string;
	/** Until when Orbital can get credentials without signing in again. */
	expiresAt: string | null;
	/** Whether it can renew itself when that time comes. */
	renewable: boolean;
	createdAt: string;
}

/** One account and role through an AWS sign-in: what a session's credentials can do. */
export interface AwsProfile {
	id: string;
	/** The profile name inside sessions (AWS_PROFILE, Terraform's profile), e.g. prod-readonly. */
	name: string;
	loginId: string;
	accountId: string;
	accountName: string | null;
	roleName: string;
	/** Default region for commands, e.g. eu-west-1. */
	region: string;
	createdAt: string;
}

export interface GithubAccount {
	id: string;
	/** What the user called this token, e.g. "Work org"; several tokens can share a login. */
	label: string | null;
	login: string;
	name: string | null;
	avatarUrl: string | null;
	/** A personal access token, a sign-in (an OAuth or GitHub App's device flow), or a GitHub App installation. */
	kind: 'pat' | 'oauth' | 'app';
	scopes: string | null;
	/** When the token runs out; Orbital renews it before then when it can (`renews`). */
	expiresAt: string | null;
	renews: boolean;
	/** Why the last renewal failed, until one works. */
	renewError: string | null;
	/** A GitHub App installation's permissions, as GitHub granted them with its last token. */
	permissions: Record<string, string> | null;
	/** Organizations the token can see. */
	orgs: string[];
	/**
	 * A fine-grained token's resource owner: the user (a personal token) or the organization (an
	 * org token) it was made for, as seen from the repos it lists; null until known, and for
	 * classic tokens and sign-ins, which reach whatever their user can.
	 */
	resourceOwner: string | null;
	/** One person's own (their GitHub sign-in or token): only they see it and their sessions use it. Null: the organization's. */
	ownerId: string | null;
	createdAt: string;
}

/**
 * An MCP server in the Library, given to Claude sessions (--mcp-config): Notion through an
 * integration token, or any server by command or URL. Secrets stay on the server; the browser
 * only sees which keys are set.
 */
export type McpKind = 'notion' | 'stdio' | 'http' | 'gateway';

/**
 * How an MCP gateway (one URL in front of many tools: n8n, Slack, Jira…) knows who is calling:
 * nobody in particular (its shared headers only); the session owner's email in a header the
 * gateway trusts alongside its shared token; or each person's own token for it, which they add
 * under Accounts → Yours, sent in a header (`Authorization: Bearer …` by default).
 */
export type GatewayIdentity = 'none' | 'email' | 'personal';
export interface McpServer {
	id: string;
	/** The server's name in Claude Code ("notion"): letters, digits, "-" and "_". */
	name: string;
	kind: McpKind;
	/** stdio: the command and its arguments. */
	command: string | null;
	args: string[];
	/** http: the server's URL. */
	url: string | null;
	/** A gateway: how it knows who's calling, and the header that carries it. */
	gateway: { identity: GatewayIdentity; header: string } | null;
	/** Notion: the integration and workspace the token belongs to, as Notion reported them. */
	notion: { bot: string | null; workspace: string | null } | null;
	/** Names of the environment variables (stdio) or headers (http) set, without their values. */
	secretKeys: string[];
	/** The Claude accounts whose sessions get it; empty for all of them. */
	accountIds: string[];
	enabled: boolean;
	createdAt: string;
}

/** An MCP server's secrets: the Notion token, a stdio server's environment, an http server's headers. */
export interface McpSecrets {
	token?: string;
	env?: Record<string, string>;
	headers?: Record<string, string>;
}

/** What one GitHub token gets for a repository, for picking the token a session uses. */
export interface TokenAccess {
	accountId: string;
	/** GitHub returned the repository for this token. */
	ok: boolean;
	/** The highest level in the `permissions` GitHub returned for the repository with this token. */
	access: 'admin' | 'maintain' | 'write' | 'triage' | 'read' | null;
	kind: 'fine-grained' | 'classic' | 'sign-in' | 'app' | 'unknown';
	/** A classic token's or sign-in's scopes, as GitHub reports them. */
	scopes: string | null;
	/** When the token expires, as GitHub reports it. */
	expires: string | null;
	/** How many repositories the token lists. */
	sees: { repos: number; private: number } | null;
	/** Why GitHub didn't return the repository, when it didn't. */
	reason: string | null;
}

export interface GithubRepo {
	fullName: string;
	owner: string;
	name: string;
	private: boolean;
	defaultBranch: string;
	description: string | null;
	pushedAt: string | null;
	url: string;
}

export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'bypassPermissions';

export const PERMISSION_MODES: { value: PermissionMode; label: string; hint: string }[] = [
	{ value: 'default', label: 'Ask', hint: 'Claude asks before edits and commands' },
	{ value: 'acceptEdits', label: 'Accept edits', hint: 'File edits go through; commands still ask' },
	{ value: 'plan', label: 'Plan', hint: 'Read-only until you approve a plan' },
	{ value: 'auto', label: 'Auto', hint: 'A classifier approves safe actions' },
	{ value: 'bypassPermissions', label: 'Bypass', hint: 'No prompts. The container is the sandbox' }
];

export type SessionStatus = 'starting' | 'running' | 'stopped' | 'error';

/** What started a session: a person with a task, a skill or command, or a Linear issue. */
export type SessionKind = 'task' | 'skill' | 'linear';

/** A pull request opened from the session's branch, found on GitHub. */
export interface SessionPr {
	number: number;
	url: string;
	state: 'open' | 'closed' | 'merged' | 'draft';
}

export interface LinearRef {
	issueId: string;
	identifier: string;
	url: string;
}

export interface Session {
	id: string;
	name: string;
	/** The Orbital user who started it (their personal connections, e.g. Notion, go with it); null for automations and older sessions. */
	ownerId: string | null;
	/**
	 * The organization's: every member can start, stop and type into it; only admins change its
	 * accounts. It uses the organization's accounts only. Sessions without an owner are shared.
	 */
	shared: boolean;
	/** Its owner lets everyone watch it, whatever Sign-in & users says about other people's sessions. */
	watchable: boolean;
	/** Put away: stopped, kept (expiry doesn't delete it), and out of the sidebar and the lists. Starting it brings it back. */
	archivedAt: string | null;
	/** Docker container name: orbital-<repo>, with -2, -3… for more sessions on one repo. */
	containerName: string;
	kind: SessionKind;
	/** The skill or command it was started with, e.g. "/code-review 234". */
	skill: string | null;
	/** A pull request checked out at the first start. */
	checkoutPr: number | null;
	/** Follows the session's account. */
	agent: Agent;
	pr: SessionPr | null;
	linear: LinearRef | null;
	/** Empty for a session started without a repo, in an empty folder. */
	repoUrl: string;
	/** owner/name for GitHub repos, null for other URLs. */
	repoFullName: string | null;
	/** Folder name under /workspace. */
	repoDir: string;
	baseBranch: string | null;
	newBranch: string | null;
	accountId: string;
	githubAccountId: string | null;
	/** AWS profiles whose short-lived credentials the session gets. */
	awsProfileIds: string[];
	model: string | null;
	permissionMode: PermissionMode;
	remoteControl: boolean;
	/** The folder under /workspace it works in, set when it was made (see Settings.workFolder); null: its repo's name. */
	workFolder: string | null;
	/** Its own expiry, instead of the defaults in Settings → General: hours idle, days stopped; 0 never; null the default. */
	idleStopHours: number | null;
	deleteStoppedDays: number | null;
	status: SessionStatus;
	containerId: string | null;
	error: string | null;
	/** The claude.ai/code link Remote Control printed, once seen. */
	rcUrl: string | null;
	createdAt: string;
	lastStartedAt: string | null;
	stoppedAt: string | null;
}

export interface SessionInput {
	name: string;
	kind: SessionKind;
	skill: string | null;
	checkoutPr: number | null;
	repoUrl: string;
	repoFullName: string | null;
	baseBranch: string | null;
	newBranch: string | null;
	accountId: string;
	githubAccountId: string | null;
	awsProfileIds: string[];
	model: string | null;
	permissionMode: PermissionMode;
	remoteControl: boolean;
	prompt: string | null;
	/** Its own expiry (see Session); null or absent: the default. */
	idleStopHours?: number | null;
	deleteStoppedDays?: number | null;
}

/** What Claude is doing right now, read from the terminal. */
export type PaneState = 'working' | 'waiting' | 'idle' | 'shell' | 'starting' | 'unknown';

export interface Todo {
	content: string;
	status: 'pending' | 'in_progress' | 'completed';
}

/** A short, cheap summary of the newest conversation, read from its transcript. */
export interface TranscriptSummary {
	conversationId: string;
	title: string | null;
	lastPrompt: string | null;
	lastReply: string | null;
	lastTool: string | null;
	messages: number;
	updatedAt: string;
	todos: Todo[];
}

/** One turn of a conversation, for the Read tab: your prompt, then what the agent said and ran. */
export type ReadPart = { kind: 'text'; text: string } | { kind: 'tools'; tools: string[] };
export interface ReadTurn {
	prompt: string | null;
	at: string | null;
	parts: ReadPart[];
}

/** A conversation for the Read tab. */
export interface ReadConversation {
	conversationId: string;
	updatedAt: string;
	turns: ReadTurn[];
}

export interface Conversation {
	id: string;
	title: string | null;
	firstPrompt: string | null;
	updatedAt: string;
	messages: number;
	bytes: number;
}

export interface GitState {
	branch: string | null;
	ahead: number;
	behind: number;
	changed: number;
	insertions: number;
	deletions: number;
}

/**
 * Something a person has to do for a session: a login, a command to run on their own machine
 * or in the Shell tab, an approval. The agent adds them (Orbital's add_todo_for_user tool), or
 * you do.
 */
export type TodoWhere = 'your-machine' | 'session-shell' | 'browser' | 'other';
export interface TodoItem {
	id: string;
	sessionId: string;
	title: string;
	/** The exact command, if there is one. */
	command: string | null;
	where: TodoWhere;
	why: string | null;
	source: 'agent' | 'you';
	at: string;
	doneAt: string | null;
}

/** What Orbital itself knows needs a person, with where to fix it. */
export interface SystemTodo {
	id: string;
	title: string;
	why: string;
	href: string;
}

/** What a session runs as, for its page: each account's name, and whether it's its owner's own (not the organization's). */
export interface RunsAs {
	model: { name: string; kind: AccountKind; own: boolean } | null;
	github: { name: string; login: string; own: boolean } | null;
	/** Its owner's own Notion goes with it. */
	notion: boolean;
	aws: string[];
}

/** Everything the overview and session page show live, per session. */
export interface SessionLive {
	id: string;
	status: SessionStatus;
	state: PaneState;
	/** The last lines of the terminal, plain text. */
	tail: string[];
	rcUrl: string | null;
	/** Links on screen (wrapped ones joined), newest last. */
	links: string[];
	summary: TranscriptSummary | null;
	git: GitState | null;
	/** An AI summary, if one was asked for. */
	aiSummary: { text: string; at: string } | null;
	/** The AWS credentials it was given. */
	aws: SessionAws[];
	/** Its To do items still open. */
	todos: TodoItem[];
	/** When expiry will stop it (running and idle) or delete it (stopped), if set. */
	stopsAt: string | null;
	deletesAt: string | null;
	at: string;
}

/** One AWS profile's credentials in a session: until when they're good, or why there are none. */
export interface SessionAws {
	profileId: string;
	name: string;
	expiresAt: string | null;
	error: string | null;
}

export interface GithubPull {
	number: number;
	title: string;
	author: string | null;
	draft: boolean;
	headRef: string;
	/** owner/name the branch lives in (a fork, for outside contributions). */
	headRepo: string | null;
	updatedAt: string;
	url: string;
}

/** A skill or slash command a session can start with. */
/**
 * A skill in the Library, installed into the Claude accounts' skills at each launch: written in
 * Orbital, or a skill folder in a GitHub repo, fetched from its default branch (or a named one),
 * so a pull request under review can't change the skill reviewing it.
 */
export interface LibrarySkill {
	id: string;
	/** The command: /name. */
	name: string;
	description: string;
	source: 'here' | 'repo';
	/** Written here: the SKILL.md. */
	body: string | null;
	/** From a repo: owner/name, a branch (null for the default one), the skill's folder (or one .md file), and the GitHub connection to read it with. */
	repo: string | null;
	ref: string | null;
	path: string | null;
	githubAccountId: string | null;
	/** The Claude accounts whose sessions get it; empty for all of them. */
	accountIds: string[];
	enabled: boolean;
	/** From a repo: the last fetch, the commit it came from and how many files, or why it failed. */
	synced: { sha: string | null; at: string; files: number; error: string | null } | null;
	createdAt: string;
	updatedAt: string;
}

export interface SkillOption {
	command: string;
	description: string;
	/** Where it comes from: Claude Code itself, the Library, or the account's own skills and commands. */
	source: 'built-in' | 'library' | 'account';
	/** Takes a pull request number. */
	takesPr?: boolean;
}

export interface LinearTeam {
	id: string;
	key: string;
	name: string;
}

export interface LinearRule {
	id: string;
	name: string;
	teamId: string;
	teamKey: string;
	/** null: the account, model and permissions below; "auto": the profile matching the repo; else a profile id. */
	profileId: string | null;
	/** Issues with this label start a session. */
	label: string;
	repo: string;
	githubAccountId: string | null;
	baseBranch: string | null;
	accountId: string;
	model: string | null;
	permissionMode: PermissionMode;
	/** First message; {identifier} {title} {description} {url} {branch} are filled in. */
	prompt: string;
	/** Comment on the issue when a session starts and when its PR opens. */
	comment: boolean;
	/** Move the issue to the team's first "started" state. */
	moveToStarted: boolean;
	/** Its sessions' expiry, instead of the automation defaults in Settings → General; null: those defaults. */
	idleStopHours: number | null;
	deleteStoppedDays: number | null;
	enabled: boolean;
	createdAt: string;
	lastCheckedAt: string | null;
	lastError: string | null;
}

export interface LinearRun {
	ruleId: string;
	issueId: string;
	identifier: string;
	title: string;
	url: string;
	sessionId: string | null;
	status: 'started' | 'skipped' | 'error';
	error: string | null;
	createdAt: string;
}

export interface Settings {
	sessionImage: string;
	/** For Codex and Gemini sessions: an image that also has those CLIs. */
	agentsImage: string;
	/** Docker network for session containers (blank: Docker's default bridge). */
	network: string;
	/** Per-container limits; 0 means none. */
	memoryMb: number;
	cpus: number;
	/**
	 * Expiry, to keep sessions short-lived: stop one idle this many hours, delete one stopped
	 * this many days; 0 means never. For sessions people start, then for those automations
	 * start (a Linear rule); a rule or a session can set its own.
	 */
	idleStopHours: number;
	deleteStoppedDays: number;
	autoIdleStopHours: number;
	autoDeleteStoppedDays: number;
	defaultModel: string;
	defaultPermissionMode: PermissionMode;
	defaultRemoteControl: boolean;
	/**
	 * The folder new Claude sessions work in, under /workspace: the Claude app and claude.ai
	 * group Remote Control sessions by its name, so one name keeps them together ("Orbital").
	 * Empty: each in a folder named after its repo, as before.
	 */
	workFolder: string;
	/** Extra KEY=value lines passed to every session container. */
	extraEnv: string;
	/** How Orbital is reached from a browser: links in Linear comments, the SSO callback. */
	publicUrl: string;
	/** A GitHub OAuth app (device flow enabled) for "Sign in with GitHub". */
	githubClientId: string;
	/** The app's client secret is stored (encrypted, never sent back): needed to renew expiring sign-ins. */
	githubClientSecretSet?: boolean;
}

export interface Viewer {
	id: string;
	email: string;
	name: string | null;
	role: UserRole;
	/** Admins manage sign-in, users, accounts and the Library. */
	admin: boolean;
	/** A higher role for a while: until when. */
	tempUntil: string | null;
	/** The role they've asked the admins for, while the request is open. */
	asked: UserRole | null;
}

/** Admin: everything. Member: starts sessions and controls their own. Viewer: looks, changes nothing. */
export type UserRole = 'admin' | 'member' | 'viewer';
/** local: the email and password made at setup; oidc and proxy: signed in through SSO. */
export type UserSource = 'local' | 'oidc' | 'proxy';

export interface User {
	id: string;
	email: string;
	name: string | null;
	/** What they may do now: their role, or a higher one an admin gave them for a while. */
	role: UserRole;
	/** Their lasting role. */
	baseRole: UserRole;
	/** Set by an admin by hand: sign-in rules no longer change it. */
	rolePinned: boolean;
	/** SSO users: the rule that gave them their role at their last sign-in. */
	roleRule: string | null;
	/** A higher role for a while, and until when. */
	tempRole: UserRole | null;
	tempUntil: string | null;
	/** Can sign in with a password. */
	hasPassword: boolean;
	/** A single sign-on identity is linked: they can sign in with SSO. */
	ssoLinked: boolean;
	/** How they first came: made here with a password, or by signing in through SSO. */
	source: UserSource;
	createdAt: string;
	lastLoginAt: string | null;
}

/** Someone asking the admins for more access. */
export interface AccessRequest {
	id: string;
	userId: string;
	email: string;
	name: string | null;
	role: UserRole;
	note: string | null;
	at: string;
}

/** Sign-in settings, managed under Settings → Sign-in. */
export interface AuthSettings {
	/** Off: anyone who can reach Orbital uses it as the admin, e.g. behind a proxy that already signs people in. */
	required: boolean;
	/** Show the email and password form. The local admin can always use /login?local. */
	passwordForm: boolean;
	oidc: {
		enabled: boolean;
		/** The provider's issuer URL; its /.well-known/openid-configuration is read from there. */
		issuer: string;
		clientId: string;
		/** Whether a client secret is stored (it never leaves the server). */
		hasSecret: boolean;
		scopes: string;
		/** On the button: "Sign in with {label}". */
		label: string;
		/** The claim listing the user's groups. */
		groupsClaim: string;
	};
	/** Forward auth: a reverse proxy (Authelia, Authentik, oauth2-proxy…) signs people in and passes headers. */
	proxy: {
		enabled: boolean;
		emailHeader: string;
		nameHeader: string;
		groupsHeader: string;
		/** Only requests from these addresses or CIDR ranges are trusted to set the headers. */
		trustedProxies: string[];
		/** Where Sign out goes, to end the proxy's session too. */
		logoutUrl: string;
	};
	/**
	 * Who may sign in through SSO, and with which role: admins, then members, then everyone else
	 * allowed in gets `defaultRole`. Emails, @domains, or * for anyone. The rules decide an SSO
	 * user's role at every sign-in, so taking someone out of a group takes effect.
	 */
	access: {
		allowedEmails: string[];
		allowedGroups: string[];
		adminEmails: string[];
		adminGroups: string[];
		memberEmails: string[];
		memberGroups: string[];
		defaultRole: 'member' | 'viewer';
		/**
		 * What members and viewers see of someone else's (unshared) session: everything, read-only
		 * (`watch`); its name, repo and state (`names`); or nothing (`hidden`).
		 */
		othersSessions?: OthersSessions;
	};
}

export type OthersSessions = 'watch' | 'names' | 'hidden';
