import { DatabaseSync } from 'node:sqlite';
import { BadRequest } from './http.ts';
import { chmodSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.ts';
import { decrypt, encrypt } from './crypto.ts';
import { slugify } from '#lib/launch.ts';
import { DEFAULT_REPLY_STYLE, type ReplyStyle } from '#lib/mcp.ts';
import { ACCOUNT_KINDS, kindAgent } from '#lib/providers.ts';
import type {
	AccessRequest,
	ModelAccount,
	AccountKind,
	AwsLogin,
	AwsProfile,
	GithubAccount,
	LinearRef,
	LinearRule,
	LibrarySkill,
	LinearRun,
	McpSecrets,
	McpServer,
	PermissionMode,
	Profile,
	Session,
	SessionInput,
	SessionKind,
	SessionPr,
	SessionStatus,
	Settings,
	User,
	UserRole,
	UserSource
} from '#lib/types.ts';

let handle: DatabaseSync | undefined;

/** Takes over the database from before the rename to Orbital (cc-modern.db and its WAL files). */
function adoptLegacyDb(dbPath: string) {
	const legacy = join(config.dataDir, 'cc-modern.db');
	if (existsSync(dbPath) || !existsSync(legacy)) return;
	for (const suffix of ['', '-wal', '-shm']) if (existsSync(legacy + suffix)) renameSync(legacy + suffix, dbPath + suffix);
}

/** Opens the store on first use, so importing this module (e.g. during build) has no side effects. */
function db(): DatabaseSync {
	if (handle) return handle;
	mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
	const dbPath = join(config.dataDir, 'orbital.db');
	adoptLegacyDb(dbPath);
	handle = new DatabaseSync(dbPath);
	try {
		chmodSync(dbPath, 0o600);
	} catch {
		// Best effort — some mounted volumes don't support chmod.
	}
	handle.exec(`
		PRAGMA journal_mode = WAL;
		PRAGMA foreign_keys = ON;

		CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			email TEXT NOT NULL UNIQUE COLLATE NOCASE,
			name TEXT,
			password_hash TEXT NOT NULL,
			created_at TEXT NOT NULL,
			last_login_at TEXT
		);

		CREATE TABLE IF NOT EXISTS auth_sessions (
			token_hash TEXT PRIMARY KEY,
			user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			expires_at INTEGER NOT NULL
		);

		CREATE TABLE IF NOT EXISTS kv (
			key TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS claude_accounts (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			kind TEXT NOT NULL,
			secret TEXT,
			email TEXT,
			plan TEXT,
			status TEXT NOT NULL DEFAULT 'unknown',
			checked_at TEXT,
			created_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS github_accounts (
			id TEXT PRIMARY KEY,
			login TEXT NOT NULL,
			name TEXT,
			avatar_url TEXT,
			kind TEXT NOT NULL,
			secret TEXT NOT NULL,
			scopes TEXT,
			orgs TEXT NOT NULL DEFAULT '[]',
			git_name TEXT,
			git_email TEXT,
			created_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS sessions (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			repo_url TEXT NOT NULL,
			repo_full_name TEXT,
			repo_dir TEXT NOT NULL,
			base_branch TEXT,
			new_branch TEXT,
			claude_account_id TEXT NOT NULL REFERENCES claude_accounts(id),
			github_account_id TEXT REFERENCES github_accounts(id) ON DELETE SET NULL,
			model TEXT,
			permission_mode TEXT NOT NULL DEFAULT 'default',
			remote_control INTEGER NOT NULL DEFAULT 1,
			status TEXT NOT NULL DEFAULT 'stopped',
			container_id TEXT,
			error TEXT,
			rc_url TEXT,
			created_at TEXT NOT NULL,
			last_started_at TEXT,
			stopped_at TEXT
		);
	`);
	migrate(handle);
	return handle;
}

function migrate(h: DatabaseSync) {
	const cols = new Set((h.prepare(`SELECT name FROM pragma_table_info('sessions')`).all() as { name: string }[]).map((c) => c.name));
	const add = (name: string, def: string) => {
		if (!cols.has(name)) h.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${def}`);
	};
	add('container_name', 'TEXT');
	add('kind', `TEXT NOT NULL DEFAULT 'task'`);
	add('skill', 'TEXT');
	add('checkout_pr', 'INTEGER');
	add('pr_number', 'INTEGER');
	add('pr_url', 'TEXT');
	add('pr_state', 'TEXT');
	add('linear_issue_id', 'TEXT');
	add('linear_identifier', 'TEXT');
	add('linear_url', 'TEXT');
	const ghCols = new Set((h.prepare(`SELECT name FROM pragma_table_info('github_accounts')`).all() as { name: string }[]).map((c) => c.name));
	if (!ghCols.has('label')) h.exec('ALTER TABLE github_accounts ADD COLUMN label TEXT');
	if (!ghCols.has('resource_owner')) h.exec('ALTER TABLE github_accounts ADD COLUMN resource_owner TEXT');
	if (!ghCols.has('renewal')) h.exec('ALTER TABLE github_accounts ADD COLUMN renewal TEXT');
	if (!ghCols.has('expires_at')) h.exec('ALTER TABLE github_accounts ADD COLUMN expires_at TEXT');
	if (!ghCols.has('renew_error')) h.exec('ALTER TABLE github_accounts ADD COLUMN renew_error TEXT');
	if (!ghCols.has('permissions')) h.exec('ALTER TABLE github_accounts ADD COLUMN permissions TEXT');
	const accountCols = new Set((h.prepare(`SELECT name FROM pragma_table_info('claude_accounts')`).all() as { name: string }[]).map((c) => c.name));
	if (!accountCols.has('config')) h.exec(`ALTER TABLE claude_accounts ADD COLUMN config TEXT NOT NULL DEFAULT '{}'`);
	h.exec(`
		CREATE TABLE IF NOT EXISTS profiles (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			account_id TEXT NOT NULL REFERENCES claude_accounts(id) ON DELETE CASCADE,
			model TEXT,
			permission_mode TEXT NOT NULL DEFAULT 'default',
			repos TEXT NOT NULL DEFAULT '[]',
			position INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);
	`);
	h.exec(`
		CREATE TABLE IF NOT EXISTS linear_rules (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL,
			team_id TEXT NOT NULL,
			team_key TEXT NOT NULL,
			label TEXT NOT NULL,
			repo TEXT NOT NULL,
			github_account_id TEXT REFERENCES github_accounts(id) ON DELETE SET NULL,
			base_branch TEXT,
			claude_account_id TEXT NOT NULL REFERENCES claude_accounts(id),
			model TEXT,
			permission_mode TEXT NOT NULL DEFAULT 'default',
			prompt TEXT NOT NULL,
			comment INTEGER NOT NULL DEFAULT 1,
			move_to_started INTEGER NOT NULL DEFAULT 1,
			enabled INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL,
			last_checked_at TEXT,
			last_error TEXT
		);

		CREATE TABLE IF NOT EXISTS linear_runs (
			rule_id TEXT NOT NULL REFERENCES linear_rules(id) ON DELETE CASCADE,
			issue_id TEXT NOT NULL,
			identifier TEXT NOT NULL,
			title TEXT NOT NULL,
			url TEXT NOT NULL,
			session_id TEXT,
			status TEXT NOT NULL,
			error TEXT,
			created_at TEXT NOT NULL,
			PRIMARY KEY (rule_id, issue_id)
		);
	`);
	const userCols = new Set((h.prepare(`SELECT name FROM pragma_table_info('users')`).all() as { name: string }[]).map((c) => c.name));
	// Everyone before sign-in settings existed was a local admin.
	if (!userCols.has('role')) h.exec(`ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'`);
	if (!userCols.has('source')) h.exec(`ALTER TABLE users ADD COLUMN source TEXT NOT NULL DEFAULT 'local'`);
	for (const t of ['claude_accounts', 'github_accounts']) {
		const c = new Set((h.prepare(`SELECT name FROM pragma_table_info('${t}')`).all() as { name: string }[]).map((x) => x.name));
		// No owner: the organization's, as everything was before people had their own.
		if (!c.has('owner_id')) h.exec(`ALTER TABLE ${t} ADD COLUMN owner_id TEXT`);
	}
	if (!userCols.has('role_pinned')) h.exec('ALTER TABLE users ADD COLUMN role_pinned INTEGER NOT NULL DEFAULT 0');
	if (!userCols.has('role_rule')) h.exec('ALTER TABLE users ADD COLUMN role_rule TEXT');
	if (!userCols.has('temp_role')) h.exec('ALTER TABLE users ADD COLUMN temp_role TEXT');
	if (!userCols.has('temp_until')) h.exec('ALTER TABLE users ADD COLUMN temp_until TEXT');
	// The single sign-on identity linked to a user (the provider's issuer and subject), so a new
	// email at the provider is the same person, and a password account can sign in with SSO too.
	if (!userCols.has('sso_subject')) h.exec('ALTER TABLE users ADD COLUMN sso_subject TEXT');
	h.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_sso_subject ON users (sso_subject) WHERE sso_subject IS NOT NULL');
	h.exec(`
		CREATE TABLE IF NOT EXISTS access_requests (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
			role TEXT NOT NULL,
			note TEXT,
			created_at TEXT NOT NULL
		);
	`);
	const ruleCols = new Set((h.prepare(`SELECT name FROM pragma_table_info('linear_rules')`).all() as { name: string }[]).map((c) => c.name));
	if (!ruleCols.has('profile_id')) h.exec('ALTER TABLE linear_rules ADD COLUMN profile_id TEXT');
	add('aws_profiles', `TEXT NOT NULL DEFAULT '[]'`);
	add('owner_id', 'TEXT');
	// Sessions from before anyone signed in (no owner, or "open" while sign-in was off) are the
	// organization's: shared.
	if (!cols.has('shared')) h.exec(`ALTER TABLE sessions ADD COLUMN shared INTEGER NOT NULL DEFAULT 0; UPDATE sessions SET shared = 1 WHERE owner_id IS NULL OR owner_id = 'open';`);
	add('watchable', 'INTEGER NOT NULL DEFAULT 0');
	add('archived_at', 'TEXT');
	// The folder it works in, when not its repo's name (Settings → General → Work folder).
	add('work_folder', 'TEXT');
	// A session's (and a rule's) own expiry; null: the defaults.
	add('idle_stop_hours', 'REAL');
	add('delete_stopped_days', 'REAL');
	if (!ruleCols.has('idle_stop_hours')) h.exec('ALTER TABLE linear_rules ADD COLUMN idle_stop_hours REAL');
	if (!ruleCols.has('delete_stopped_days')) h.exec('ALTER TABLE linear_rules ADD COLUMN delete_stopped_days REAL');
	const profileCols = new Set((h.prepare(`SELECT name FROM pragma_table_info('profiles')`).all() as { name: string }[]).map((c) => c.name));
	if (!profileCols.has('aws_profiles')) h.exec(`ALTER TABLE profiles ADD COLUMN aws_profiles TEXT NOT NULL DEFAULT '[]'`);
	h.exec(`
		CREATE TABLE IF NOT EXISTS aws_logins (
			id TEXT PRIMARY KEY,
			label TEXT,
			start_url TEXT NOT NULL,
			sso_region TEXT NOT NULL,
			secret TEXT NOT NULL,
			expires_at TEXT,
			renewable INTEGER NOT NULL DEFAULT 0,
			created_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS aws_profiles (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			login_id TEXT NOT NULL REFERENCES aws_logins(id) ON DELETE CASCADE,
			account_id TEXT NOT NULL,
			account_name TEXT,
			role_name TEXT NOT NULL,
			region TEXT NOT NULL,
			created_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS library_skills (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			description TEXT NOT NULL DEFAULT '',
			source TEXT NOT NULL,
			body TEXT,
			repo TEXT,
			ref TEXT,
			path TEXT,
			github_account_id TEXT,
			accounts TEXT NOT NULL DEFAULT '[]',
			enabled INTEGER NOT NULL DEFAULT 1,
			synced TEXT,
			files TEXT,
			created_at TEXT NOT NULL,
			updated_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS notion_connections (
			user_id TEXT PRIMARY KEY,
			secret TEXT NOT NULL,
			expires_at TEXT,
			renew_error TEXT,
			created_at TEXT NOT NULL
		);

		CREATE TABLE IF NOT EXISTS mcp_servers (
			id TEXT PRIMARY KEY,
			name TEXT NOT NULL UNIQUE,
			kind TEXT NOT NULL,
			config TEXT NOT NULL DEFAULT '{}',
			secret TEXT,
			accounts TEXT NOT NULL DEFAULT '[]',
			enabled INTEGER NOT NULL DEFAULT 1,
			created_at TEXT NOT NULL
		);

		-- Each person's own token for a gateway that asks for one, encrypted.
		CREATE TABLE IF NOT EXISTS mcp_user_tokens (
			server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
			user_id TEXT NOT NULL,
			secret TEXT NOT NULL,
			created_at TEXT NOT NULL,
			PRIMARY KEY (server_id, user_id)
		);
	`);
}

type Row = Record<string, unknown>;
const now = () => new Date().toISOString();

// ── key/value and settings ─────────────────────────────────────────────

export function getKv<T>(key: string, fallback: T): T {
	const r = db().prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
	return r ? (JSON.parse(r.value) as T) : fallback;
}

export function setKv(key: string, value: unknown) {
	db()
		.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
		.run(key, JSON.stringify(value));
}

export function defaultSettings(): Settings {
	return {
		sessionImage: config.sessionImage,
		agentsImage: config.agentsImage,
		network: config.sessionNetwork,
		memoryMb: 0,
		idleStopHours: 0,
		deleteStoppedDays: 0,
		autoIdleStopHours: 0,
		autoDeleteStoppedDays: 0,
		cpus: 0,
		defaultModel: '',
		defaultPermissionMode: 'default',
		defaultRemoteControl: true,
		workFolder: 'Orbital',
		extraEnv: '',
		publicUrl: '',
		githubClientId: config.githubClientId ?? ''
	};
}

// Images saved in Settings before the rename to Orbital: the old names are no longer published,
// and their scripts expect the CCM_ variables, so sessions on them would exit at once.
const RENAMED_IMAGE = /^ghcr\.io\/vitafortis\/cc-modern-session(?=[:@]|$)/;

export function getSettings(): Settings {
	const s = { ...defaultSettings(), ...getKv<Partial<Settings>>('settings', {}) };
	return {
		...s,
		sessionImage: s.sessionImage.replace(RENAMED_IMAGE, 'ghcr.io/vitafortis/orbital-session'),
		agentsImage: s.agentsImage.replace(RENAMED_IMAGE, 'ghcr.io/vitafortis/orbital-session'),
		githubClientSecretSet: !!getKv<string | null>(GITHUB_CLIENT_SECRET, null)
	};
}

export function saveSettings({ githubClientSecretSet: _, ...settings }: Settings) {
	setKv('settings', settings);
}

// ── users and sign-in sessions ─────────────────────────────────────────

const RANK: Record<UserRole, number> = { viewer: 0, member: 1, admin: 2 };

function toUser(r: Row): User {
	const baseRole = (r.role as UserRole) ?? 'admin';
	const tempRole = (r.temp_role as UserRole) ?? null;
	const tempUntil = (r.temp_until as string) ?? null;
	// A higher role for a while: over once its time is up, without anyone having to undo it.
	const temp = tempRole && tempUntil && Date.parse(tempUntil) > Date.now() && RANK[tempRole] > RANK[baseRole];
	return {
		id: r.id as string,
		email: r.email as string,
		name: (r.name as string) ?? null,
		role: temp ? tempRole : baseRole,
		baseRole,
		rolePinned: !!r.role_pinned,
		roleRule: (r.role_rule as string) ?? null,
		tempRole: temp ? tempRole : null,
		tempUntil: temp ? tempUntil : null,
		hasPassword: !!r.password_hash,
		ssoLinked: !!r.sso_subject,
		source: (r.source as UserSource) ?? 'local',
		createdAt: r.created_at as string,
		lastLoginAt: (r.last_login_at as string) ?? null
	};
}

export function listUsers(): User[] {
	return (db().prepare('SELECT * FROM users ORDER BY source, created_at').all() as Row[]).map(toUser);
}

export function getUser(id: string): User | undefined {
	const r = db().prepare('SELECT * FROM users WHERE id = ?').get(id) as Row | undefined;
	return r ? toUser(r) : undefined;
}

/** Admins with a lasting role (a role for a while doesn't keep Orbital administered). */
export function countAdmins(): number {
	return (db().prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get() as { n: number }).n;
}

/**
 * An SSO user, as signed in: created on first sign-in, and their role set by the sign-in rules
 * every time, unless an admin set it by hand (and a local account's role is only changed by
 * hand). `rule` is why the rules give that role. A local user with the same email becomes
 * that user: the provider vouched for the address.
 */
export function upsertExternalUser(input: { email: string; name: string | null; source: 'oidc' | 'proxy'; role: UserRole; rule?: string; subject?: string }): User {
	// The linked identity first: the same person, even with a new email at the provider.
	const bySubject = input.subject ? findUserBySsoSubject(input.subject) : undefined;
	if (bySubject && bySubject.email.toLowerCase() !== input.email.trim().toLowerCase()) {
		const taken = findUserByEmail(input.email);
		if (taken && taken.id !== bySubject.id) throw new BadRequest(`Your email at the provider is now ${input.email}, which another Orbital user has. An admin can sort it out under Sign-in & users.`);
		updateUser(bySubject.id, { email: input.email });
	}
	const existing = bySubject ?? findUserByEmail(input.email);
	if (existing && input.subject && !bySubject) {
		// The same email, signed in through SSO: link it, unless it's linked to someone else's.
		if (existing.ssoLinked) throw new BadRequest(`${input.email} is linked to another single sign-on account in Orbital. An admin can unlink it under Sign-in & users.`);
		linkSso(existing.id, input.subject);
	}
	if (existing) {
		if (input.name && input.name !== existing.name) updateUser(existing.id, { name: input.name });
		if (existing.source !== 'local') {
			db().prepare('UPDATE users SET role_rule = ? WHERE id = ?').run(`${input.role}, by ${input.rule ?? 'the sign-in rules'}`, existing.id);
			if (!existing.rolePinned && existing.baseRole !== input.role) db().prepare('UPDATE users SET role = ? WHERE id = ?').run(input.role, existing.id);
		}
		return getUser(existing.id)!;
	}
	const id = randomUUID();
	// No password: an empty hash never verifies.
	db()
		.prepare('INSERT INTO users (id, email, name, password_hash, role, source, role_rule, sso_subject, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.email.trim(), input.name, '', input.role, input.source, `${input.role}, by ${input.rule ?? 'the sign-in rules'}`, input.subject ?? null, now());
	return getUser(id)!;
}

/** An admin's choice: for SSO users it stays (`pinned`) until they go back to the sign-in rules. */
export function setUserRole(id: string, role: UserRole, pinned = true) {
	db().prepare('UPDATE users SET role = ?, role_pinned = ? WHERE id = ?').run(role, pinned ? 1 : 0, id);
	// Whatever they asked for is settled.
	db().prepare('DELETE FROM access_requests WHERE user_id = ?').run(id);
}

/** Back to the sign-in rules: the role they gave at the last sign-in, until the next one. */
export function unpinUserRole(id: string) {
	const u = getUser(id);
	const fromRules = /^(admin|member|viewer)\b/.exec(u?.roleRule ?? '')?.[1] as UserRole | undefined;
	db().prepare('UPDATE users SET role_pinned = 0, role = COALESCE(?, role) WHERE id = ?').run(fromRules ?? null, id);
}

/** A higher role until `until`; null takes it away. */
export function setTempRole(id: string, role: UserRole | null, until: string | null) {
	db().prepare('UPDATE users SET temp_role = ?, temp_until = ? WHERE id = ?').run(role, role ? until : null, id);
	if (role) db().prepare('DELETE FROM access_requests WHERE user_id = ?').run(id);
}

export function listAccessRequests(): AccessRequest[] {
	return (
		db()
			.prepare('SELECT r.*, u.email, u.name FROM access_requests r JOIN users u ON u.id = r.user_id ORDER BY r.created_at')
			.all() as Row[]
	).map((r) => ({ id: r.id as string, userId: r.user_id as string, email: r.email as string, name: (r.name as string) ?? null, role: r.role as UserRole, note: (r.note as string) ?? null, at: r.created_at as string }));
}

/** One open request per person: asking again replaces it. */
export function requestAccess(userId: string, role: UserRole, note: string | null) {
	db()
		.prepare('INSERT INTO access_requests (id, user_id, role, note, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET role = excluded.role, note = excluded.note, created_at = excluded.created_at')
		.run(randomUUID(), userId, role, note, now());
}

export function deleteAccessRequest(userId: string) {
	db().prepare('DELETE FROM access_requests WHERE user_id = ?').run(userId);
}

export function deleteUser(id: string): boolean {
	return db().prepare('DELETE FROM users WHERE id = ?').run(id).changes > 0;
}

export function countUsers(): number {
	return (db().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
}

export function findUserByEmail(email: string): User | undefined {
	const r = db().prepare('SELECT * FROM users WHERE email = ?').get(email.trim()) as Row | undefined;
	return r ? toUser(r) : undefined;
}

export function findUserBySsoSubject(subject: string): User | undefined {
	const r = db().prepare('SELECT * FROM users WHERE sso_subject = ?').get(subject) as Row | undefined;
	return r ? toUser(r) : undefined;
}

/** Links a single sign-on identity to a user; null unlinks it. */
export function linkSso(userId: string, subject: string | null) {
	db().prepare('UPDATE users SET sso_subject = ? WHERE id = ?').run(subject, userId);
}

/** Lasting admins who can sign in with a password: the way in when single sign-on is down. */
export function countPasswordAdmins(): number {
	return (db().prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND password_hash != ''`).get() as { n: number }).n;
}

export function getPasswordHash(userId: string): string | undefined {
	const r = db().prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
	return r?.password_hash;
}

export function createUser(input: { email: string; name?: string | null; passwordHash: string }): User {
	const id = randomUUID();
	db()
		.prepare('INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
		.run(id, input.email.trim(), input.name ?? null, input.passwordHash, now());
	return findUserByEmail(input.email)!;
}


export function updateUser(id: string, patch: { name?: string | null; email?: string; passwordHash?: string }) {
	if (patch.name !== undefined) db().prepare('UPDATE users SET name = ? WHERE id = ?').run(patch.name, id);
	if (patch.email !== undefined) db().prepare('UPDATE users SET email = ? WHERE id = ?').run(patch.email.trim(), id);
	if (patch.passwordHash !== undefined) db().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(patch.passwordHash, id);
}

export function touchUserLogin(id: string) {
	db().prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), id);
}

export function createAuthSession(tokenHash: string, userId: string, ttlMs: number) {
	const t = Date.now();
	db().prepare('DELETE FROM auth_sessions WHERE expires_at < ?').run(t);
	db().prepare('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, t + ttlMs);
}

export function authSessionUser(tokenHash: string): User | undefined {
	const r = db()
		.prepare('SELECT u.* FROM auth_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?')
		.get(tokenHash, Date.now()) as Row | undefined;
	return r ? toUser(r) : undefined;
}

export function deleteAuthSession(tokenHash: string) {
	db().prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteUserAuthSessions(userId: string, except?: string) {
	db().prepare('DELETE FROM auth_sessions WHERE user_id = ? AND token_hash != ?').run(userId, except ?? '');
}

// ── Claude accounts ────────────────────────────────────────────────────

// Model accounts. (The table keeps its first name, from when every account was a Claude one.)

/** Secrets are stored as one encrypted JSON object; early accounts stored a bare token or key. */
function readSecrets(r: Row): Record<string, string> {
	if (!r.secret) return {};
	const plain = decrypt(r.secret as string, `claude:${r.id}`);
	try {
		const v = JSON.parse(plain);
		if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, string>;
	} catch {}
	return r.kind === 'token' ? { token: plain } : { apiKey: plain };
}

function toAccount(r: Row): ModelAccount {
	const kind = r.kind as AccountKind;
	return {
		id: r.id as string,
		name: r.name as string,
		kind,
		agent: kindAgent(kind),
		config: JSON.parse((r.config as string) || '{}'),
		secrets: Object.keys(readSecrets(r)),
		email: (r.email as string) ?? null,
		plan: (r.plan as string) ?? null,
		status: (r.status as ModelAccount['status']) ?? 'unknown',
		checkedAt: (r.checked_at as string) ?? null,
		ownerId: (r.owner_id as string) ?? null,
		createdAt: r.created_at as string
	};
}

export function listAccounts(): ModelAccount[] {
	return (db().prepare('SELECT * FROM claude_accounts ORDER BY created_at').all() as Row[]).map(toAccount);
}

export function getAccount(id: string): ModelAccount | undefined {
	const r = db().prepare('SELECT * FROM claude_accounts WHERE id = ?').get(id) as Row | undefined;
	return r ? toAccount(r) : undefined;
}

export function getAccountSecrets(id: string): Record<string, string> {
	const r = db().prepare('SELECT id, kind, secret FROM claude_accounts WHERE id = ?').get(id) as Row | undefined;
	return r ? readSecrets(r) : {};
}

const sealSecrets = (id: string, secrets: Record<string, string>) =>
	Object.keys(secrets).length ? encrypt(JSON.stringify(secrets), `claude:${id}`) : null;

/** `ownerId`: one person's own; null for the organization's. */
export function createAccount(input: { name: string; kind: AccountKind; config: Record<string, string>; secrets: Record<string, string>; ownerId?: string | null }): ModelAccount {
	const id = randomUUID();
	// Sign-in accounts start signed out; the others are checked after saving.
	const status = ACCOUNT_KINDS[input.kind].signIn ? 'signed_out' : 'unknown';
	db()
		.prepare('INSERT INTO claude_accounts (id, name, kind, config, secret, status, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.name, input.kind, JSON.stringify(input.config), sealSecrets(id, input.secrets), status, input.ownerId ?? null, now());
	return getAccount(id)!;
}

/** Renames, replaces settings, and replaces the secrets given (empty ones are kept as they were). */
export function updateAccount(id: string, patch: { name?: string; config?: Record<string, string>; secrets?: Record<string, string> }) {
	if (patch.name !== undefined) db().prepare('UPDATE claude_accounts SET name = ? WHERE id = ?').run(patch.name, id);
	if (patch.config !== undefined) db().prepare('UPDATE claude_accounts SET config = ? WHERE id = ?').run(JSON.stringify(patch.config), id);
	if (patch.secrets !== undefined) {
		const merged = { ...getAccountSecrets(id), ...Object.fromEntries(Object.entries(patch.secrets).filter(([, v]) => v)) };
		db().prepare('UPDATE claude_accounts SET secret = ? WHERE id = ?').run(sealSecrets(id, merged), id);
	}
}

export function setAccountStatus(id: string, s: { status: ModelAccount['status']; email?: string | null; plan?: string | null }) {
	db()
		.prepare('UPDATE claude_accounts SET status = ?, email = ?, plan = ?, checked_at = ? WHERE id = ?')
		.run(s.status, s.email ?? null, s.plan ?? null, now(), id);
}

export function deleteAccount(id: string): boolean {
	return db().prepare('DELETE FROM claude_accounts WHERE id = ?').run(id).changes > 0;
}

// ── GitHub accounts ────────────────────────────────────────────────────

function toGithubAccount(r: Row): GithubAccount {
	return {
		id: r.id as string,
		label: (r.label as string) ?? null,
		login: r.login as string,
		name: (r.name as string) ?? null,
		avatarUrl: (r.avatar_url as string) ?? null,
		kind: r.kind as GithubAccount['kind'],
		scopes: (r.scopes as string) ?? null,
		orgs: JSON.parse((r.orgs as string) || '[]'),
		resourceOwner: (r.resource_owner as string) ?? null,
		expiresAt: (r.expires_at as string) ?? null,
		renews: !!r.renewal,
		renewError: (r.renew_error as string) ?? null,
		permissions: r.permissions ? (JSON.parse(r.permissions as string) as Record<string, string>) : null,
		ownerId: (r.owner_id as string) ?? null,
		createdAt: r.created_at as string
	};
}

export function listGithubAccounts(): GithubAccount[] {
	return (db().prepare('SELECT * FROM github_accounts ORDER BY created_at').all() as Row[]).map(toGithubAccount);
}

export function getGithubAccount(id: string): GithubAccount | undefined {
	const r = db().prepare('SELECT * FROM github_accounts WHERE id = ?').get(id) as Row | undefined;
	return r ? toGithubAccount(r) : undefined;
}

export function getGithubToken(id: string): string | undefined {
	const r = db().prepare('SELECT secret FROM github_accounts WHERE id = ?').get(id) as { secret: string } | undefined;
	return r ? decrypt(r.secret, `github:${id}`) : undefined;
}

/**
 * How a connection gets its next token: a sign-in's refresh token, or a GitHub App's key and
 * installation (installation tokens last an hour).
 */
export type GithubRenewal =
	| { kind: 'refresh'; refreshToken: string; refreshExpiresAt: string | null }
	| { kind: 'app'; appId: string; privateKey: string; installationId: number };

export function getGithubRenewal(id: string): GithubRenewal | null {
	const r = db().prepare('SELECT renewal FROM github_accounts WHERE id = ?').get(id) as { renewal: string | null } | undefined;
	return r?.renewal ? (JSON.parse(decrypt(r.renewal, `github-renewal:${id}`)) as GithubRenewal) : null;
}

/** A renewed token (and, for a sign-in, its new refresh token). */
export function setGithubToken(id: string, token: string, expiresAt: string | null, renewal?: GithubRenewal | null) {
	db().prepare('UPDATE github_accounts SET secret = ?, expires_at = ?, renew_error = NULL WHERE id = ?').run(encrypt(token, `github:${id}`), expiresAt, id);
	if (renewal !== undefined) db().prepare('UPDATE github_accounts SET renewal = ? WHERE id = ?').run(renewal ? encrypt(JSON.stringify(renewal), `github-renewal:${id}`) : null, id);
}

export function setGithubPermissions(id: string, permissions: Record<string, string> | null) {
	db().prepare('UPDATE github_accounts SET permissions = ? WHERE id = ?').run(permissions ? JSON.stringify(permissions) : null, id);
}

export function setGithubRenewError(id: string, error: string | null) {
	db().prepare('UPDATE github_accounts SET renew_error = ? WHERE id = ?').run(error, id);
}

const GITHUB_CLIENT_SECRET = 'githubClientSecret';

/** The GitHub app's client secret, which GitHub asks for to renew a sign-in. */
export function getGithubClientSecret(): string | null {
	const sealed = getKv<string | null>(GITHUB_CLIENT_SECRET, null);
	return sealed ? decrypt(sealed, 'github-client-secret') : null;
}

export function setGithubClientSecret(secret: string | null) {
	setKv(GITHUB_CLIENT_SECRET, secret ? encrypt(secret, 'github-client-secret') : null);
}

export function getGitIdentity(id: string): { name: string; email: string } | undefined {
	const r = db().prepare('SELECT git_name, git_email FROM github_accounts WHERE id = ?').get(id) as Row | undefined;
	return r?.git_name && r.git_email ? { name: r.git_name as string, email: r.git_email as string } : undefined;
}

export type GithubAccountInput = {
	login: string;
	name: string | null;
	avatarUrl: string | null;
	kind: GithubAccount['kind'];
	token: string;
	scopes: string | null;
	orgs: string[];
	gitName: string;
	gitEmail: string;
	expiresAt?: string | null;
	renewal?: GithubRenewal | null;
};

/**
 * Saves a token. Several tokens can sign in as the same login (one per org, say), so a new
 * one is added unless it's the same token again, or another GitHub sign-in for the login
 * (which replaces the last). `replace` overwrites that connection with whatever user the
 * new token is for, keeping its id, so sessions and automations using it keep it.
 */
export function upsertGithubAccount(input: GithubAccountInput, opts: { label?: string | null; replace?: string; ownerId?: string | null } = {}): GithubAccount {
	let id = opts.replace;
	if (!id) {
		const app = input.renewal?.kind === 'app' ? input.renewal : null;
		// Only among the same owner's: someone else's sign-in as the same login stays theirs.
		const same = (db().prepare('SELECT id, kind FROM github_accounts WHERE login = ? COLLATE NOCASE AND owner_id IS ?').all(input.login, opts.ownerId ?? null) as { id: string; kind: string }[]).find((r) => {
			// An app installation is the same connection again; tokens change every hour.
			if (app) {
				const had = r.kind === 'app' ? getGithubRenewal(r.id) : null;
				return had?.kind === 'app' && had.appId === app.appId && had.installationId === app.installationId;
			}
			return (input.kind === 'oauth' && r.kind === 'oauth') || getGithubToken(r.id) === input.token;
		});
		id = same?.id;
	}
	const existing = !!id && !!getGithubAccount(id);
	id ??= randomUUID();
	const secret = encrypt(input.token, `github:${id}`);
	if (existing) {
		db()
			.prepare(
				'UPDATE github_accounts SET login = ?, name = ?, avatar_url = ?, kind = ?, secret = ?, scopes = ?, orgs = ?, git_name = ?, git_email = ? WHERE id = ?'
			)
			.run(input.login, input.name, input.avatarUrl, input.kind, secret, input.scopes, JSON.stringify(input.orgs), input.gitName, input.gitEmail, id);
		if (opts.label !== undefined) setGithubLabel(id, opts.label);
	} else {
		db()
			.prepare(
				`INSERT INTO github_accounts (id, label, login, name, avatar_url, kind, secret, scopes, orgs, git_name, git_email, owner_id, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(id, opts.label ?? null, input.login, input.name, input.avatarUrl, input.kind, secret, input.scopes, JSON.stringify(input.orgs), input.gitName, input.gitEmail, opts.ownerId ?? null, now());
	}
	setGithubToken(id, input.token, input.expiresAt ?? null, input.renewal ?? null);
	return getGithubAccount(id)!;
}

export function setGithubLabel(id: string, label: string | null) {
	db().prepare('UPDATE github_accounts SET label = ? WHERE id = ?').run(label || null, id);
}

export function setGithubResourceOwner(id: string, owner: string | null) {
	db().prepare('UPDATE github_accounts SET resource_owner = ? WHERE id = ?').run(owner, id);
}

export function setGithubOrgs(id: string, orgs: string[]) {
	db().prepare('UPDATE github_accounts SET orgs = ? WHERE id = ?').run(JSON.stringify(orgs), id);
}

export function deleteGithubAccount(id: string): boolean {
	return db().prepare('DELETE FROM github_accounts WHERE id = ?').run(id).changes > 0;
}

// ── sessions ───────────────────────────────────────────────────────────

function toSession(r: Row): Session {
	return {
		id: r.id as string,
		name: r.name as string,
		ownerId: (r.owner_id as string) ?? null,
		shared: !!r.shared,
		watchable: !!r.watchable,
		archivedAt: (r.archived_at as string) ?? null,
		workFolder: (r.work_folder as string) ?? null,
		repoUrl: r.repo_url as string,
		repoFullName: (r.repo_full_name as string) ?? null,
		repoDir: r.repo_dir as string,
		baseBranch: (r.base_branch as string) ?? null,
		newBranch: (r.new_branch as string) ?? null,
		accountId: r.claude_account_id as string,
		githubAccountId: (r.github_account_id as string) ?? null,
		awsProfileIds: JSON.parse((r.aws_profiles as string) || '[]'),
		model: (r.model as string) ?? null,
		permissionMode: r.permission_mode as PermissionMode,
		remoteControl: !!r.remote_control,
		// Sessions from before container names were stored keep their original name.
		containerName: (r.container_name as string) || `ccm-${slugify(r.name as string, 30)}-${(r.id as string).slice(0, 8)}`,
		kind: ((r.kind as string) || 'task') as SessionKind,
		skill: (r.skill as string) ?? null,
		checkoutPr: (r.checkout_pr as number) ?? null,
		agent: kindAgent(r.account_kind as AccountKind | null),
		pr: r.pr_number ? { number: r.pr_number as number, url: r.pr_url as string, state: r.pr_state as SessionPr['state'] } : null,
		linear: r.linear_issue_id
			? { issueId: r.linear_issue_id as string, identifier: r.linear_identifier as string, url: r.linear_url as string }
			: null,
		status: r.status as SessionStatus,
		containerId: (r.container_id as string) ?? null,
		error: (r.error as string) ?? null,
		rcUrl: (r.rc_url as string) ?? null,
		createdAt: r.created_at as string,
		lastStartedAt: (r.last_started_at as string) ?? null,
		stoppedAt: (r.stopped_at as string) ?? null,
		idleStopHours: (r.idle_stop_hours as number) ?? null,
		deleteStoppedDays: (r.delete_stopped_days as number) ?? null
	};
}

// The agent follows the account's kind.
const SESSION_SELECT = 'SELECT s.*, a.kind AS account_kind FROM sessions s LEFT JOIN claude_accounts a ON a.id = s.claude_account_id';

export function listSessions(): Session[] {
	return (db().prepare(`${SESSION_SELECT} ORDER BY COALESCE(s.last_started_at, s.created_at) DESC`).all() as Row[]).map(toSession);
}

export function getSession(id: string): Session | undefined {
	const r = db().prepare(`${SESSION_SELECT} WHERE s.id = ?`).get(id) as Row | undefined;
	return r ? toSession(r) : undefined;
}

export function sessionsUsingAccount(id: string): number {
	return (db().prepare('SELECT COUNT(*) AS n FROM sessions WHERE claude_account_id = ?').get(id) as { n: number }).n;
}

export function containerNamesInUse(): Set<string> {
	return new Set(listSessions().map((s) => s.containerName));
}

export function createSession(
	id: string,
	input: Omit<SessionInput, 'prompt'> & { repoDir: string; containerName: string; linear?: LinearRef | null; ownerId?: string | null; shared?: boolean; workFolder?: string | null }
): Session {
	db()
		.prepare(
			`INSERT INTO sessions (id, name, repo_url, repo_full_name, repo_dir, base_branch, new_branch, claude_account_id,
				github_account_id, model, permission_mode, remote_control, status, created_at,
				container_name, kind, skill, checkout_pr, linear_issue_id, linear_identifier, linear_url, aws_profiles, owner_id, shared,
				idle_stop_hours, delete_stopped_days, work_folder)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'stopped', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
		)
		.run(
			id,
			input.name,
			input.repoUrl,
			input.repoFullName,
			input.repoDir,
			input.baseBranch,
			input.newBranch,
			input.accountId,
			input.githubAccountId,
			input.model,
			input.permissionMode,
			input.remoteControl ? 1 : 0,
			now(),
			input.containerName,
			input.kind,
			input.skill,
			input.checkoutPr,
			input.linear?.issueId ?? null,
			input.linear?.identifier ?? null,
			input.linear?.url ?? null,
			JSON.stringify(input.awsProfileIds ?? []),
			input.ownerId ?? null,
			// Automations' sessions (no owner), and those started with sign-in off, are shared.
			input.shared || !input.ownerId || input.ownerId === 'open' ? 1 : 0,
			input.idleStopHours ?? null,
			input.deleteStoppedDays ?? null,
			input.workFolder ?? null
		);
	return getSession(id)!;
}

export function setSessionPr(id: string, pr: SessionPr | null) {
	db()
		.prepare('UPDATE sessions SET pr_number = ?, pr_url = ?, pr_state = ? WHERE id = ?')
		.run(pr?.number ?? null, pr?.url ?? null, pr?.state ?? null, id);
}

export function setSessionContainerName(id: string, name: string) {
	db().prepare('UPDATE sessions SET container_name = ? WHERE id = ?').run(name, id);
}

/** Fields that can change after creation; they apply from the next launch. */
/** Archives the session (now), or brings it back (null). */
export function setSessionArchived(id: string, archived: boolean) {
	db().prepare('UPDATE sessions SET archived_at = ? WHERE id = ?').run(archived ? now() : null, id);
}

export function setSessionOwner(id: string, ownerId: string | null) {
	db().prepare('UPDATE sessions SET owner_id = ? WHERE id = ?').run(ownerId, id);
}

export function updateSession(
	id: string,
	patch: Partial<Pick<Session, 'name' | 'model' | 'permissionMode' | 'remoteControl' | 'accountId' | 'githubAccountId' | 'awsProfileIds' | 'shared' | 'watchable' | 'idleStopHours' | 'deleteStoppedDays'>>
) {
	const cols: Record<string, string> = {
		idleStopHours: 'idle_stop_hours',
		deleteStoppedDays: 'delete_stopped_days',
		shared: 'shared',
		watchable: 'watchable',
		name: 'name',
		model: 'model',
		permissionMode: 'permission_mode',
		remoteControl: 'remote_control',
		accountId: 'claude_account_id',
		githubAccountId: 'github_account_id',
		awsProfileIds: 'aws_profiles'
	};
	for (const [k, v] of Object.entries(patch)) {
		if (v === undefined || !cols[k]) continue;
		db()
			.prepare(`UPDATE sessions SET ${cols[k]} = ? WHERE id = ?`)
			.run(typeof v === 'boolean' ? (v ? 1 : 0) : Array.isArray(v) ? JSON.stringify(v) : (v as string | null), id);
	}
}

export function setSessionState(
	id: string,
	s: { status: SessionStatus; containerId?: string | null; error?: string | null; started?: boolean; stopped?: boolean }
) {
	const cur = getSession(id);
	if (!cur) return;
	db()
		.prepare('UPDATE sessions SET status = ?, container_id = ?, error = ?, last_started_at = ?, stopped_at = ? WHERE id = ?')
		.run(
			s.status,
			s.containerId === undefined ? cur.containerId : s.containerId,
			s.error === undefined ? cur.error : s.error,
			s.started ? now() : cur.lastStartedAt,
			s.stopped ? now() : s.started ? null : cur.stoppedAt,
			id
		);
}

export function setSessionRcUrl(id: string, url: string | null) {
	db().prepare('UPDATE sessions SET rc_url = ? WHERE id = ?').run(url, id);
}

export function deleteSession(id: string): boolean {
	return db().prepare('DELETE FROM sessions WHERE id = ?').run(id).changes > 0;
}

// ── Linear ─────────────────────────────────────────────────────────────

export function getLinearKey(): string | undefined {
	const v = getKv<string | null>('linear:key', null);
	return v ? decrypt(v, 'linear') : undefined;
}

export function setLinearKey(key: string | null) {
	setKv('linear:key', key ? encrypt(key, 'linear') : null);
}

function toRule(r: Row): LinearRule {
	return {
		id: r.id as string,
		name: r.name as string,
		teamId: r.team_id as string,
		teamKey: r.team_key as string,
		profileId: (r.profile_id as string) ?? null,
		label: r.label as string,
		repo: r.repo as string,
		githubAccountId: (r.github_account_id as string) ?? null,
		baseBranch: (r.base_branch as string) ?? null,
		accountId: r.claude_account_id as string,
		model: (r.model as string) ?? null,
		permissionMode: r.permission_mode as PermissionMode,
		prompt: r.prompt as string,
		comment: !!r.comment,
		moveToStarted: !!r.move_to_started,
		enabled: !!r.enabled,
		idleStopHours: (r.idle_stop_hours as number) ?? null,
		deleteStoppedDays: (r.delete_stopped_days as number) ?? null,
		createdAt: r.created_at as string,
		lastCheckedAt: (r.last_checked_at as string) ?? null,
		lastError: (r.last_error as string) ?? null
	};
}

export type LinearRuleInput = Omit<LinearRule, 'id' | 'createdAt' | 'lastCheckedAt' | 'lastError'>;

export function listLinearRules(): LinearRule[] {
	return (db().prepare('SELECT * FROM linear_rules ORDER BY created_at').all() as Row[]).map(toRule);
}

export function getLinearRule(id: string): LinearRule | undefined {
	const r = db().prepare('SELECT * FROM linear_rules WHERE id = ?').get(id) as Row | undefined;
	return r ? toRule(r) : undefined;
}

const RULE_COLS = [
	['name', 'name'],
	['team_id', 'teamId'],
	['team_key', 'teamKey'],
	['profile_id', 'profileId'],
	['label', 'label'],
	['repo', 'repo'],
	['github_account_id', 'githubAccountId'],
	['base_branch', 'baseBranch'],
	['claude_account_id', 'accountId'],
	['model', 'model'],
	['permission_mode', 'permissionMode'],
	['prompt', 'prompt'],
	['comment', 'comment'],
	['move_to_started', 'moveToStarted'],
	['idle_stop_hours', 'idleStopHours'],
	['delete_stopped_days', 'deleteStoppedDays'],
	['enabled', 'enabled']
] as const;

const ruleValues = (input: LinearRuleInput) =>
	RULE_COLS.map(([, k]) => {
		const v = input[k];
		return typeof v === 'boolean' ? (v ? 1 : 0) : v;
	});

export function createLinearRule(input: LinearRuleInput): LinearRule {
	const id = randomUUID();
	db()
		.prepare(`INSERT INTO linear_rules (id, ${RULE_COLS.map(([c]) => c).join(', ')}, created_at) VALUES (?, ${RULE_COLS.map(() => '?').join(', ')}, ?)`)
		.run(id, ...ruleValues(input), now());
	return getLinearRule(id)!;
}

export function updateLinearRule(id: string, input: LinearRuleInput) {
	db()
		.prepare(`UPDATE linear_rules SET ${RULE_COLS.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ?`)
		.run(...ruleValues(input), id);
}

export function setLinearRuleChecked(id: string, error: string | null) {
	db().prepare('UPDATE linear_rules SET last_checked_at = ?, last_error = ? WHERE id = ?').run(now(), error, id);
}

export function deleteLinearRule(id: string): boolean {
	return db().prepare('DELETE FROM linear_rules WHERE id = ?').run(id).changes > 0;
}

function toRun(r: Row): LinearRun {
	return {
		ruleId: r.rule_id as string,
		issueId: r.issue_id as string,
		identifier: r.identifier as string,
		title: r.title as string,
		url: r.url as string,
		sessionId: (r.session_id as string) ?? null,
		status: r.status as LinearRun['status'],
		error: (r.error as string) ?? null,
		createdAt: r.created_at as string
	};
}

export function listLinearRuns(limit = 50): LinearRun[] {
	return (db().prepare(`SELECT * FROM linear_runs WHERE status != 'skipped' ORDER BY created_at DESC LIMIT ?`).all(limit) as Row[]).map(toRun);
}

export function linearRunForSession(sessionId: string): LinearRun | undefined {
	const r = db().prepare('SELECT * FROM linear_runs WHERE session_id = ?').get(sessionId) as Row | undefined;
	return r ? toRun(r) : undefined;
}

export function hasLinearRun(ruleId: string, issueId: string): boolean {
	return !!db().prepare('SELECT 1 FROM linear_runs WHERE rule_id = ? AND issue_id = ?').get(ruleId, issueId);
}

export function recordLinearRun(run: Omit<LinearRun, 'createdAt'>) {
	db()
		.prepare(
			`INSERT INTO linear_runs (rule_id, issue_id, identifier, title, url, session_id, status, error, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(rule_id, issue_id) DO UPDATE SET session_id = excluded.session_id, status = excluded.status, error = excluded.error`
		)
		.run(run.ruleId, run.issueId, run.identifier, run.title, run.url, run.sessionId, run.status, run.error, now());
}

// ── profiles ───────────────────────────────────────────────────────────

function toProfile(r: Row): Profile {
	return {
		id: r.id as string,
		name: r.name as string,
		accountId: r.account_id as string,
		model: (r.model as string) ?? null,
		permissionMode: r.permission_mode as PermissionMode,
		repos: JSON.parse((r.repos as string) || '[]'),
		awsProfileIds: JSON.parse((r.aws_profiles as string) || '[]'),
		position: r.position as number
	};
}

export type ProfileInput = Omit<Profile, 'id' | 'position'>;

export function listProfiles(): Profile[] {
	return (db().prepare('SELECT * FROM profiles ORDER BY position, created_at').all() as Row[]).map(toProfile);
}

export function getProfile(id: string): Profile | undefined {
	const r = db().prepare('SELECT * FROM profiles WHERE id = ?').get(id) as Row | undefined;
	return r ? toProfile(r) : undefined;
}

export function createProfile(input: ProfileInput): Profile {
	const id = randomUUID();
	const position = ((db().prepare('SELECT MAX(position) AS p FROM profiles').get() as { p: number | null }).p ?? -1) + 1;
	db()
		.prepare('INSERT INTO profiles (id, name, account_id, model, permission_mode, repos, aws_profiles, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.name, input.accountId, input.model, input.permissionMode, JSON.stringify(input.repos), JSON.stringify(input.awsProfileIds ?? []), position, now());
	return getProfile(id)!;
}

export function updateProfile(id: string, input: ProfileInput) {
	db()
		.prepare('UPDATE profiles SET name = ?, account_id = ?, model = ?, permission_mode = ?, repos = ?, aws_profiles = ? WHERE id = ?')
		.run(input.name, input.accountId, input.model, input.permissionMode, JSON.stringify(input.repos), JSON.stringify(input.awsProfileIds ?? []), id);
}

/** Profiles are matched in this order: the first whose patterns match a repo wins. */
export function reorderProfiles(ids: string[]) {
	const stmt = db().prepare('UPDATE profiles SET position = ? WHERE id = ?');
	ids.forEach((id, i) => stmt.run(i, id));
}

export function deleteProfile(id: string): boolean {
	return db().prepare('DELETE FROM profiles WHERE id = ?').run(id).changes > 0;
}

// ── AWS sign-ins and profiles ──────────────────────────────────────────

/** What Orbital keeps for an AWS sign-in, encrypted: its OIDC client and tokens. */
export type AwsLoginSecret = {
	clientId: string;
	clientSecret: string;
	clientExpiresAt: string | null;
	accessToken: string;
	refreshToken: string | null;
};

function toAwsLogin(r: Row): AwsLogin {
	return {
		id: r.id as string,
		label: (r.label as string) ?? null,
		startUrl: r.start_url as string,
		ssoRegion: r.sso_region as string,
		expiresAt: (r.expires_at as string) ?? null,
		renewable: !!r.renewable,
		createdAt: r.created_at as string
	};
}

export function listAwsLogins(): AwsLogin[] {
	return (db().prepare('SELECT * FROM aws_logins ORDER BY created_at').all() as Row[]).map(toAwsLogin);
}

export function getAwsLogin(id: string): AwsLogin | undefined {
	const r = db().prepare('SELECT * FROM aws_logins WHERE id = ?').get(id) as Row | undefined;
	return r ? toAwsLogin(r) : undefined;
}

export function getAwsLoginSecret(id: string): AwsLoginSecret | undefined {
	const r = db().prepare('SELECT secret FROM aws_logins WHERE id = ?').get(id) as { secret: string } | undefined;
	return r ? (JSON.parse(decrypt(r.secret, `aws:${id}`)) as AwsLoginSecret) : undefined;
}

/** Saves a sign-in; the same portal again (by start URL) refreshes the saved one. */
export function saveAwsLogin(input: { label: string | null; startUrl: string; ssoRegion: string; expiresAt: string; secret: AwsLoginSecret }): AwsLogin {
	const same = db().prepare('SELECT id FROM aws_logins WHERE start_url = ? AND sso_region = ?').get(input.startUrl, input.ssoRegion) as { id: string } | undefined;
	const id = same?.id ?? randomUUID();
	const secret = encrypt(JSON.stringify(input.secret), `aws:${id}`);
	if (same) {
		db()
			.prepare('UPDATE aws_logins SET secret = ?, expires_at = ?, renewable = ?, label = COALESCE(?, label) WHERE id = ?')
			.run(secret, input.expiresAt, input.secret.refreshToken ? 1 : 0, input.label, id);
	} else {
		db()
			.prepare('INSERT INTO aws_logins (id, label, start_url, sso_region, secret, expires_at, renewable, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
			.run(id, input.label, input.startUrl, input.ssoRegion, secret, input.expiresAt, input.secret.refreshToken ? 1 : 0, now());
	}
	return getAwsLogin(id)!;
}

/** After a renewal: the new tokens and when they run out. */
export function setAwsLoginTokens(id: string, secret: AwsLoginSecret, expiresAt: string) {
	db()
		.prepare('UPDATE aws_logins SET secret = ?, expires_at = ?, renewable = ? WHERE id = ?')
		.run(encrypt(JSON.stringify(secret), `aws:${id}`), expiresAt, secret.refreshToken ? 1 : 0, id);
}

export function setAwsLoginLabel(id: string, label: string | null) {
	db().prepare('UPDATE aws_logins SET label = ? WHERE id = ?').run(label || null, id);
}

/** Deletes the sign-in and, with it, its profiles. */
export function deleteAwsLogin(id: string): boolean {
	db().prepare('DELETE FROM aws_profiles WHERE login_id = ?').run(id);
	return db().prepare('DELETE FROM aws_logins WHERE id = ?').run(id).changes > 0;
}

function toAwsProfile(r: Row): AwsProfile {
	return {
		id: r.id as string,
		name: r.name as string,
		loginId: r.login_id as string,
		accountId: r.account_id as string,
		accountName: (r.account_name as string) ?? null,
		roleName: r.role_name as string,
		region: r.region as string,
		createdAt: r.created_at as string
	};
}

export function listAwsProfiles(): AwsProfile[] {
	return (db().prepare('SELECT * FROM aws_profiles ORDER BY name').all() as Row[]).map(toAwsProfile);
}

export function getAwsProfile(id: string): AwsProfile | undefined {
	const r = db().prepare('SELECT * FROM aws_profiles WHERE id = ?').get(id) as Row | undefined;
	return r ? toAwsProfile(r) : undefined;
}

export type AwsProfileInput = Omit<AwsProfile, 'id' | 'createdAt'>;

export function createAwsProfile(input: AwsProfileInput): AwsProfile {
	const id = randomUUID();
	db()
		.prepare('INSERT INTO aws_profiles (id, name, login_id, account_id, account_name, role_name, region, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.name, input.loginId, input.accountId, input.accountName, input.roleName, input.region, now());
	return getAwsProfile(id)!;
}

export function updateAwsProfile(id: string, input: AwsProfileInput) {
	db()
		.prepare('UPDATE aws_profiles SET name = ?, login_id = ?, account_id = ?, account_name = ?, role_name = ?, region = ? WHERE id = ?')
		.run(input.name, input.loginId, input.accountId, input.accountName, input.roleName, input.region, id);
}

export function deleteAwsProfile(id: string): boolean {
	return db().prepare('DELETE FROM aws_profiles WHERE id = ?').run(id).changes > 0;
}

// ── Library: MCP servers ───────────────────────────────────────────────

const mcpSecrets = (r: Row): McpSecrets => (r.secret ? (JSON.parse(decrypt(r.secret as string, `mcp:${r.id}`)) as McpSecrets) : {});

function toMcpServer(r: Row): McpServer {
	const c = JSON.parse((r.config as string) || '{}') as { command?: string; args?: string[]; url?: string; notion?: McpServer['notion']; gateway?: McpServer['gateway'] };
	const sec = mcpSecrets(r);
	return {
		id: r.id as string,
		name: r.name as string,
		kind: r.kind as McpServer['kind'],
		command: c.command ?? null,
		args: c.args ?? [],
		url: c.url ?? null,
		notion: c.notion ?? null,
		gateway: r.kind === 'gateway' ? (c.gateway ?? { identity: 'none', header: 'Authorization' }) : null,
		secretKeys: [...(sec.token ? ['token'] : []), ...Object.keys(sec.env ?? {}), ...Object.keys(sec.headers ?? {})],
		accountIds: JSON.parse((r.accounts as string) || '[]'),
		enabled: !!r.enabled,
		createdAt: r.created_at as string
	};
}

export function listMcpServers(): McpServer[] {
	return (db().prepare('SELECT * FROM mcp_servers ORDER BY name').all() as Row[]).map(toMcpServer);
}

export function getMcpServer(id: string): McpServer | undefined {
	const r = db().prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
	return r ? toMcpServer(r) : undefined;
}

export function getMcpSecrets(id: string): McpSecrets {
	const r = db().prepare('SELECT id, secret FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
	return r ? mcpSecrets(r) : {};
}

export type McpServerInput = Pick<McpServer, 'name' | 'kind' | 'command' | 'args' | 'url' | 'notion' | 'accountIds' | 'enabled' | 'gateway'>;

const mcpConfig = (i: McpServerInput) =>
	JSON.stringify({ command: i.command ?? undefined, args: i.args.length ? i.args : undefined, url: i.url ?? undefined, notion: i.notion ?? undefined, gateway: i.gateway ?? undefined });
const sealMcp = (id: string, s: McpSecrets) => (s.token || Object.keys(s.env ?? {}).length || Object.keys(s.headers ?? {}).length ? encrypt(JSON.stringify(s), `mcp:${id}`) : null);

export function createMcpServer(input: McpServerInput, secrets: McpSecrets): McpServer {
	const id = randomUUID();
	db()
		.prepare('INSERT INTO mcp_servers (id, name, kind, config, secret, accounts, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.name, input.kind, mcpConfig(input), sealMcp(id, secrets), JSON.stringify(input.accountIds), input.enabled ? 1 : 0, now());
	return getMcpServer(id)!;
}

/** Updates a server; `secrets`, when given, replaces them all. */
export function updateMcpServer(id: string, input: McpServerInput, secrets?: McpSecrets) {
	db()
		.prepare('UPDATE mcp_servers SET name = ?, kind = ?, config = ?, accounts = ?, enabled = ? WHERE id = ?')
		.run(input.name, input.kind, mcpConfig(input), JSON.stringify(input.accountIds), input.enabled ? 1 : 0, id);
	if (secrets) db().prepare('UPDATE mcp_servers SET secret = ? WHERE id = ?').run(sealMcp(id, secrets), id);
}

export function deleteMcpServer(id: string): boolean {
	return db().prepare('DELETE FROM mcp_servers WHERE id = ?').run(id).changes > 0;
}

/** A person's own token for a gateway (null removes it). */
export function setGatewayToken(serverId: string, userId: string, token: string | null) {
	if (!token) {
		db().prepare('DELETE FROM mcp_user_tokens WHERE server_id = ? AND user_id = ?').run(serverId, userId);
		return;
	}
	db()
		.prepare('INSERT INTO mcp_user_tokens (server_id, user_id, secret, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(server_id, user_id) DO UPDATE SET secret = excluded.secret, created_at = excluded.created_at')
		.run(serverId, userId, encrypt(token, `mcp-user:${serverId}:${userId}`), now());
}

export function getGatewayToken(serverId: string, userId: string): string | null {
	const r = db().prepare('SELECT secret FROM mcp_user_tokens WHERE server_id = ? AND user_id = ?').get(serverId, userId) as { secret: string } | undefined;
	return r ? decrypt(r.secret, `mcp-user:${serverId}:${userId}`) : null;
}

/** The gateways a person has added their token for, and when. */
export function myGatewayTokens(userId: string): Record<string, string> {
	const rows = db().prepare('SELECT server_id, created_at FROM mcp_user_tokens WHERE user_id = ?').all(userId) as Row[];
	return Object.fromEntries(rows.map((r) => [r.server_id as string, r.created_at as string]));
}

// ── Library: reply style ───────────────────────────────────────────────

export function getReplyStyle(): ReplyStyle {
	const v = getKv<Partial<ReplyStyle>>('replyStyle', {});
	return { enabled: v.enabled !== false, text: v.text?.trim() || DEFAULT_REPLY_STYLE };
}

export function setReplyStyle(style: ReplyStyle) {
	setKv('replyStyle', { enabled: style.enabled, text: style.text.trim() === DEFAULT_REPLY_STYLE ? '' : style.text.trim() });
}

// ── personal connections: Notion ───────────────────────────────────────

/** A person's Notion sign-in (Notion's hosted MCP server, through OAuth): sessions they start act as them. */
export type NotionConnection = { userId: string; expiresAt: string | null; renewError: string | null; createdAt: string };
type NotionSecret = { accessToken: string; refreshToken: string | null; clientId: string };

export function getNotionConnection(userId: string): NotionConnection | undefined {
	const r = db().prepare('SELECT user_id, expires_at, renew_error, created_at FROM notion_connections WHERE user_id = ?').get(userId) as Row | undefined;
	return r ? { userId: r.user_id as string, expiresAt: (r.expires_at as string) ?? null, renewError: (r.renew_error as string) ?? null, createdAt: r.created_at as string } : undefined;
}

export function listNotionConnections(): NotionConnection[] {
	return (db().prepare('SELECT user_id FROM notion_connections').all() as Row[]).map((r) => getNotionConnection(r.user_id as string)!);
}

export function getNotionSecret(userId: string): NotionSecret | undefined {
	const r = db().prepare('SELECT secret FROM notion_connections WHERE user_id = ?').get(userId) as { secret: string } | undefined;
	return r ? (JSON.parse(decrypt(r.secret, `notion:${userId}`)) as NotionSecret) : undefined;
}

export function saveNotionConnection(userId: string, secret: NotionSecret, expiresAt: string | null) {
	db()
		.prepare(
			`INSERT INTO notion_connections (user_id, secret, expires_at, renew_error, created_at) VALUES (?, ?, ?, NULL, ?)
			 ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, expires_at = excluded.expires_at, renew_error = NULL`
		)
		.run(userId, encrypt(JSON.stringify(secret), `notion:${userId}`), expiresAt, now());
}

export function setNotionRenewError(userId: string, error: string | null) {
	db().prepare('UPDATE notion_connections SET renew_error = ? WHERE user_id = ?').run(error, userId);
}

export function deleteNotionConnection(userId: string): boolean {
	return db().prepare('DELETE FROM notion_connections WHERE user_id = ?').run(userId).changes > 0;
}

// ── Library: skills ────────────────────────────────────────────────────

function toLibrarySkill(r: Row): LibrarySkill {
	return {
		id: r.id as string,
		name: r.name as string,
		description: r.description as string,
		source: r.source as LibrarySkill['source'],
		body: (r.body as string) ?? null,
		repo: (r.repo as string) ?? null,
		ref: (r.ref as string) ?? null,
		path: (r.path as string) ?? null,
		githubAccountId: (r.github_account_id as string) ?? null,
		accountIds: JSON.parse((r.accounts as string) || '[]'),
		enabled: !!r.enabled,
		synced: r.synced ? JSON.parse(r.synced as string) : null,
		createdAt: r.created_at as string,
		updatedAt: r.updated_at as string
	};
}

export function listLibrarySkills(): LibrarySkill[] {
	return (db().prepare('SELECT * FROM library_skills ORDER BY name').all() as Row[]).map(toLibrarySkill);
}

export function getLibrarySkill(id: string): LibrarySkill | undefined {
	const r = db().prepare('SELECT * FROM library_skills WHERE id = ?').get(id) as Row | undefined;
	return r ? toLibrarySkill(r) : undefined;
}

export type LibrarySkillInput = Pick<LibrarySkill, 'name' | 'description' | 'source' | 'body' | 'repo' | 'ref' | 'path' | 'githubAccountId' | 'accountIds' | 'enabled'>;

export function createLibrarySkill(input: LibrarySkillInput): LibrarySkill {
	const id = randomUUID();
	const t = now();
	db()
		.prepare('INSERT INTO library_skills (id, name, description, source, body, repo, ref, path, github_account_id, accounts, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
		.run(id, input.name, input.description, input.source, input.body, input.repo, input.ref, input.path, input.githubAccountId, JSON.stringify(input.accountIds), input.enabled ? 1 : 0, t, t);
	return getLibrarySkill(id)!;
}

export function updateLibrarySkill(id: string, input: LibrarySkillInput) {
	db()
		.prepare('UPDATE library_skills SET name = ?, description = ?, source = ?, body = ?, repo = ?, ref = ?, path = ?, github_account_id = ?, accounts = ?, enabled = ?, updated_at = ? WHERE id = ?')
		.run(input.name, input.description, input.source, input.body, input.repo, input.ref, input.path, input.githubAccountId, JSON.stringify(input.accountIds), input.enabled ? 1 : 0, now(), id);
}

export function deleteLibrarySkill(id: string): boolean {
	return db().prepare('DELETE FROM library_skills WHERE id = ?').run(id).changes > 0;
}

/** A repo skill's fetched files (path → base64), and how the fetch went. */
export function setLibrarySkillFiles(id: string, synced: NonNullable<LibrarySkill['synced']>, files?: Record<string, string>) {
	db().prepare('UPDATE library_skills SET synced = ? WHERE id = ?').run(JSON.stringify(synced), id);
	if (files) db().prepare('UPDATE library_skills SET files = ? WHERE id = ?').run(JSON.stringify(files), id);
}

export function setLibrarySkillDescription(id: string, description: string) {
	db().prepare('UPDATE library_skills SET description = ? WHERE id = ?').run(description, id);
}

export function getLibrarySkillFiles(id: string): Record<string, string> {
	const r = db().prepare('SELECT files FROM library_skills WHERE id = ?').get(id) as { files: string | null } | undefined;
	return r?.files ? (JSON.parse(r.files) as Record<string, string>) : {};
}

// ── merging users ──────────────────────────────────────────────────────

export type MergeResult = { sessions: number; accounts: number; github: number; notion: boolean; sso: boolean; password: boolean; role: UserRole };

/**
 * Merges one user into another, for one person who ended up as two (a password account and a
 * single sign-on one with another email, say): `into` gets `from`'s sessions, own model
 * accounts and GitHub connections; their Notion, single sign-on link and password where it
 * has none of its own; and the higher of their lasting roles. Then `from` is removed. All or
 * nothing.
 */
export function mergeUser(fromId: string, intoId: string): MergeResult {
	const from = getUser(fromId);
	const into = getUser(intoId);
	if (!from || !into) throw new BadRequest('User not found');
	if (from.id === into.id) throw new BadRequest('Pick another user to merge into');
	const h = db();
	const moved = (table: string) => Number(h.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id = ?`).run(into.id, from.id).changes);
	const RANK: Record<UserRole, number> = { viewer: 0, member: 1, admin: 2 };
	h.exec('BEGIN');
	try {
		const result: MergeResult = { sessions: moved('sessions'), accounts: moved('claude_accounts'), github: moved('github_accounts'), notion: false, sso: false, password: false, role: into.baseRole };
		// Notion's tokens are sealed per person: open with the old, seal with the new.
		const notion = getNotionConnection(from.id);
		if (notion && !getNotionConnection(into.id)) {
			const secret = getNotionSecret(from.id);
			if (secret) {
				saveNotionConnection(into.id, secret, notion.expiresAt);
				result.notion = true;
			}
		}
		if (from.ssoLinked && !into.ssoLinked) {
			const subject = (h.prepare('SELECT sso_subject FROM users WHERE id = ?').get(from.id) as { sso_subject: string }).sso_subject;
			linkSso(from.id, null);
			linkSso(into.id, subject);
			result.sso = true;
		}
		if (from.hasPassword && !into.hasPassword) {
			h.prepare('UPDATE users SET password_hash = (SELECT password_hash FROM users WHERE id = ?) WHERE id = ?').run(from.id, into.id);
			result.password = true;
		}
		if (RANK[from.baseRole] > RANK[into.baseRole]) {
			// Set by hand, so the sign-in rules don't take it back at the next sign-in.
			h.prepare('UPDATE users SET role = ?, role_pinned = 1 WHERE id = ?').run(from.baseRole, into.id);
			result.role = from.baseRole;
		}
		h.prepare('DELETE FROM users WHERE id = ?').run(from.id);
		h.exec('COMMIT');
		return result;
	} catch (err) {
		h.exec('ROLLBACK');
		throw err;
	}
}

/** Hands someone's own model account or GitHub connection to the organization. */
export function giveToOrganization(what: 'model' | 'github', id: string): boolean {
	return db().prepare(`UPDATE ${what === 'model' ? 'claude_accounts' : 'github_accounts'} SET owner_id = NULL WHERE id = ?`).run(id).changes > 0;
}
