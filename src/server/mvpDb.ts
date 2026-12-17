import crypto from "node:crypto";
import { getDb } from "./telemetryDb.ts";
import type { DbClient } from "./dbClient.ts";

export const GUEST_TRIAL_LIMIT = 3;
export const GUEST_ASSIST_LIMIT = 5;
export const USER_DAILY_AI_LIMIT = 10;
export const USER_TRIAL_DAYS = 7;
export const USER_TRIAL_DAILY_BATCH_LIMIT = 10;
export const USER_TRIAL_DAILY_VOICE_LIMIT = 10;
export const USER_TRIAL_DAILY_ASSIST_LIMIT = 20;
export const USER_DAILY_ASSIST_LIMIT = 10;
export const FREEWRITE_EVAL_POINT_COST = 2;
export const DEFAULT_SEED_INVITE_CODE = "NATIVEFLOW-BETA";

export interface ServerUserProfile {
  id: string;
  email: string;
  name: string;
  avatar: string;
  dailyGoal: number;
  streak: number;
  lastActiveDate: string | null;
  inviteCodeUsed: string | null;
  paidAiCredits: number;
  createdAt: string;
}

export interface QuotaStatus {
  mode: "guest" | "user";
  used: number;
  limit: number;
  remaining: number;
  resetLabel: string;
  trialActive: boolean;
  trialDaysLeft: number;
  paidCredits: number;
  batchUsed: number;
  batchLimit: number;
  batchRemaining: number;
  voiceUsed: number;
  voiceLimit: number;
  voiceRemaining: number;
  assistUsed: number;
  assistLimit: number;
  assistRemaining: number;
}

let mvpTablesInitPromise: Promise<DbClient> | null = null;

export async function ensureMvpTables(): Promise<DbClient> {
  if (mvpTablesInitPromise) return mvpTablesInitPromise;

  mvpTablesInitPromise = (async () => {
    const db = await getDb();

    await db.executeMultiple(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        name TEXT NOT NULL,
        avatar TEXT NOT NULL DEFAULT '🦊',
        daily_goal INTEGER NOT NULL DEFAULT 5,
        streak INTEGER NOT NULL DEFAULT 0,
        last_active_date TEXT,
        invite_code_used TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at
        ON user_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS invite_codes (
        code TEXT PRIMARY KEY,
        note TEXT NOT NULL DEFAULT '',
        max_uses INTEGER NOT NULL DEFAULT 50,
        used_count INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_expressions (
        normalized_key TEXT PRIMARY KEY,
        prompt_version TEXT NOT NULL,
        expression TEXT NOT NULL,
        register TEXT NOT NULL DEFAULT '日常生活',
        payload_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_cards (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        expression TEXT NOT NULL,
        card_json TEXT NOT NULL,
        starred INTEGER NOT NULL DEFAULT 0,
        repetition INTEGER NOT NULL DEFAULT 0,
        interval_days INTEGER NOT NULL DEFAULT 1,
        ease_factor REAL NOT NULL DEFAULT 2.5,
        next_review_date TEXT NOT NULL,
        last_reviewed_at TEXT,
        review_history_json TEXT NOT NULL DEFAULT '[]',
        mastery_stage TEXT NOT NULL DEFAULT 'new',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_user_cards_user_id ON user_cards(user_id);

      CREATE TABLE IF NOT EXISTS sentence_attempts (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        card_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'single_review',
        prompt_scenario TEXT NOT NULL DEFAULT '',
        user_sentence TEXT NOT NULL,
        score INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'natural',
        is_grammatically_correct INTEGER NOT NULL DEFAULT 1,
        is_collocation_natural INTEGER NOT NULL DEFAULT 1,
        is_sentence_complete INTEGER NOT NULL DEFAULT 1,
        missing_parts_json TEXT NOT NULL DEFAULT '[]',
        feedback TEXT NOT NULL DEFAULT '',
        native_alternative TEXT NOT NULL DEFAULT '',
        alternative_analysis TEXT NOT NULL DEFAULT '',
        praise_points_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );

      CREATE INDEX IF NOT EXISTS idx_sentence_attempts_user_card
        ON sentence_attempts(user_id, card_id);

      CREATE TABLE IF NOT EXISTS ai_quota_usage (
        subject_key TEXT NOT NULL,
        usage_date TEXT NOT NULL,
        used_count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (subject_key, usage_date)
      );

      CREATE TABLE IF NOT EXISTS word_lookup_cache (
        cache_key TEXT PRIMARY KEY,
        word_key TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_word_lookup_word_key
        ON word_lookup_cache(word_key);

      CREATE TABLE IF NOT EXISTS global_scenarios_cache (
        cache_key TEXT PRIMARY KEY,
        expression TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_sentence_words_cache (
        cache_key TEXT PRIMARY KEY,
        sentence_preview TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS global_align_highlight_cache (
        cache_key TEXT PRIMARY KEY,
        zh_highlight TEXT NOT NULL,
        hit_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credit_codes (
        code TEXT PRIMARY KEY,
        credits INTEGER NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS credit_code_redemptions (
        code TEXT NOT NULL,
        user_id TEXT NOT NULL,
        credits_granted INTEGER NOT NULL,
        redeemed_at TEXT NOT NULL,
        PRIMARY KEY (code, user_id)
      );
    `);

    // Safe migration for existing databases: add paid_ai_credits column on users if absent
    try {
      await db.execute(
        "ALTER TABLE users ADD COLUMN paid_ai_credits INTEGER NOT NULL DEFAULT 0"
      );
    } catch {
      // Column already exists
    }

    // Seed one default closed-beta invite code ONLY if invite_codes table is empty
    const countRow = await db.queryGet<{ cnt?: number }>(
      "SELECT COUNT(*) as cnt FROM invite_codes"
    );
    if (Number(countRow?.cnt || 0) === 0) {
      await db.execute(
        `INSERT OR IGNORE INTO invite_codes (code, note, max_uses, used_count, is_active, created_at)
         VALUES (?, ?, ?, 0, 1, ?)`,
        [
          DEFAULT_SEED_INVITE_CODE,
          "首批内测默认邀请码（可在后台停用或新建）",
          50,
          new Date().toISOString(),
        ]
      );
    }

    return db;
  })().catch((err) => {
    mvpTablesInitPromise = null;
    throw err;
  });

  return mvpTablesInitPromise;
}

// ============================================================================
// Password Hashing, User Sessions & Auth Rate Limiting
// ============================================================================

const USER_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const AUTH_RATE_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX_ATTEMPTS = 20;
const authAttemptsByIp = new Map<string, { count: number; resetAt: number }>();

function hashSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, "hex");
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function checkAuthRateLimit(ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const entry = authAttemptsByIp.get(ip);
  if (!entry || now > entry.resetAt) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= AUTH_MAX_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordAuthFailure(ip: string): void {
  const now = Date.now();
  const entry = authAttemptsByIp.get(ip);
  if (!entry || now > entry.resetAt) {
    authAttemptsByIp.set(ip, { count: 1, resetAt: now + AUTH_RATE_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearAuthFailures(ip: string): void {
  authAttemptsByIp.delete(ip);
}

export async function createUserSession(
  userId: string
): Promise<{ token: string; expiresAt: string }> {
  const db = await ensureMvpTables();
  const nowIso = new Date().toISOString();
  await db.execute("DELETE FROM user_sessions WHERE expires_at <= ?", [nowIso]);

  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + USER_SESSION_TTL_MS).toISOString();

  await db.execute(
    `INSERT INTO user_sessions (token_hash, user_id, expires_at, created_at)
     VALUES (?, ?, ?, ?)`,
    [tokenHash, userId, expiresAt, nowIso]
  );

  return { token, expiresAt };
}

export async function verifyUserSessionToken(
  token: string | null | undefined
): Promise<string | null> {
  if (!token || typeof token !== "string") return null;
  const db = await ensureMvpTables();
  const tokenHash = hashSessionToken(token);
  const row = await db.queryGet<{ user_id?: string; expires_at?: string }>(
    "SELECT user_id, expires_at FROM user_sessions WHERE token_hash = ?",
    [tokenHash]
  );

  if (!row?.user_id || !row?.expires_at) return null;

  if (row.expires_at <= new Date().toISOString()) {
    await db.execute("DELETE FROM user_sessions WHERE token_hash = ?", [tokenHash]);
    return null;
  }

  return String(row.user_id);
}

export async function revokeUserSessionToken(
  token: string | null | undefined
): Promise<void> {
  if (!token || typeof token !== "string") return;
  const db = await ensureMvpTables();
  await db.execute("DELETE FROM user_sessions WHERE token_hash = ?", [
    hashSessionToken(token),
  ]);
}

export function isValidYmd(str: unknown): str is string {
  if (typeof str !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const [y, m, d] = str.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function resolveTrustedStudyDate(requestedDate?: string): string {
  const utcToday = new Date().toISOString().slice(0, 10);
  if (!isValidYmd(requestedDate)) return utcToday;
  const minAllowed = shiftYmd(utcToday, -1);
  const maxAllowed = shiftYmd(utcToday, 1);
  if (requestedDate >= minAllowed && requestedDate <= maxAllowed) {
    return requestedDate;
  }
  return utcToday;
}

export function getEffectiveStreak(
  streak: number,
  lastActiveDate: string | null,
  todayStr?: string
): number {
  const safeStreak = Math.max(0, Math.round(Number(streak || 0)));
  if (safeStreak <= 0 || !lastActiveDate || !isValidYmd(lastActiveDate)) return 0;
  const today = isValidYmd(todayStr) ? todayStr : new Date().toISOString().slice(0, 10);
  const yesterday = shiftYmd(today, -1);
  if (lastActiveDate >= yesterday) {
    return safeStreak;
  }
  return 0;
}

function mapUserRow(row: any): ServerUserProfile {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    avatar: String(row.avatar || "🦊"),
    dailyGoal: Number(row.daily_goal || 5),
    streak: Math.max(0, Number(row.streak ?? 0)),
    lastActiveDate: row.last_active_date ? String(row.last_active_date) : null,
    inviteCodeUsed: row.invite_code_used ? String(row.invite_code_used) : null,
    paidAiCredits: Math.max(0, Number(row.paid_ai_credits ?? 0)),
    createdAt: String(row.created_at),
  };
}

export async function getUserById(userId: string): Promise<ServerUserProfile | null> {
  const db = await ensureMvpTables();
  const row = await db.queryGet(
    `SELECT id, email, name, avatar, daily_goal, streak, last_active_date, invite_code_used, paid_ai_credits, created_at
     FROM users WHERE id = ?`,
    [userId]
  );
  return row ? mapUserRow(row) : null;
}

export async function recordUserStudyCheckIn(
  userId: string,
  requestedDate?: string
): Promise<{
  user: ServerUserProfile;
  streak: number;
  lastActiveDate: string;
  incremented: boolean;
} | null> {
  const db = await ensureMvpTables();
  const current = await getUserById(userId);
  if (!current) return null;

  const today = resolveTrustedStudyDate(requestedDate);
  const yesterday = shiftYmd(today, -1);
  const prevDate =
    current.lastActiveDate && isValidYmd(current.lastActiveDate)
      ? current.lastActiveDate
      : null;

  let nextStreak = current.streak;
  let nextDate = today;
  let incremented = false;

  if (prevDate === today) {
    nextStreak = Math.max(1, current.streak);
    nextDate = today;
    incremented = current.streak < 1;
  } else if (prevDate === yesterday) {
    nextStreak = Math.max(1, current.streak) + 1;
    nextDate = today;
    incremented = true;
  } else if (prevDate && prevDate > today) {
    nextStreak = Math.max(1, current.streak);
    nextDate = prevDate;
    incremented = false;
  } else {
    nextStreak = 1;
    nextDate = today;
    incremented = true;
  }

  if (nextStreak !== current.streak || nextDate !== current.lastActiveDate) {
    await db.execute("UPDATE users SET streak = ?, last_active_date = ? WHERE id = ?", [
      nextStreak,
      nextDate,
      userId,
    ]);
  }

  const updated = (await getUserById(userId))!;
  return {
    user: updated,
    streak: updated.streak,
    lastActiveDate: updated.lastActiveDate || nextDate,
    incremented,
  };
}

export async function registerBetaUser(params: {
  email: string;
  name: string;
  password: string;
  avatar?: string;
  inviteCode: string;
}): Promise<
  | { ok: true; user: ServerUserProfile; token: string }
  | { ok: false; error: string; status: number }
> {
  const db = await ensureMvpTables();
  const email = params.email.trim().toLowerCase();
  const name = params.name.trim().slice(0, 40);
  const password = params.password;
  const avatar = (params.avatar || "🦊").trim().slice(0, 8) || "🦊";
  const code = params.inviteCode.trim().toUpperCase();

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) {
    return { ok: false, error: "请输入有效的邮箱地址", status: 400 };
  }
  if (!name) {
    return { ok: false, error: "请输入学习昵称", status: 400 };
  }
  if (!password || password.length < 6 || password.length > 128) {
    return { ok: false, error: "密码长度需在 6 至 128 位之间", status: 400 };
  }
  if (!code) {
    return { ok: false, error: "请输入内测邀请码", status: 400 };
  }

  const existing = await db.queryGet("SELECT id FROM users WHERE email = ?", [email]);
  if (existing) {
    return { ok: false, error: "该邮箱已注册，请直接登录", status: 409 };
  }

  const inviteRow = await db.queryGet<{
    code: string;
    max_uses: number;
    used_count: number;
    is_active: number;
  }>("SELECT code, max_uses, used_count, is_active FROM invite_codes WHERE code = ?", [code]);

  if (!inviteRow) {
    return { ok: false, error: "内测邀请码无效，请核对后重试", status: 400 };
  }
  if (Number(inviteRow.is_active) !== 1) {
    return { ok: false, error: "该内测邀请码已停用", status: 400 };
  }
  if (Number(inviteRow.used_count) >= Number(inviteRow.max_uses)) {
    return { ok: false, error: "该内测邀请码名额已用完", status: 400 };
  }

  const userId = `u_${crypto.randomBytes(10).toString("hex")}`;
  const nowIso = new Date().toISOString();
  const passwordHash = hashPassword(password);

  try {
    const txOutcome = await db.transaction(async (tx) => {
      const consumeRes = await tx.execute(
        `UPDATE invite_codes
         SET used_count = used_count + 1
         WHERE code = ? AND is_active = 1 AND used_count < max_uses`,
        [code]
      );

      if (!consumeRes.changes) {
        return { ok: false as const, error: "邀请码已失效或名额已满", status: 400 };
      }

      await tx.execute(
        `INSERT INTO users
          (id, email, password_hash, name, avatar, daily_goal, streak, last_active_date, invite_code_used, created_at)
         VALUES (?, ?, ?, ?, ?, 5, 0, NULL, ?, ?)`,
        [userId, email, passwordHash, name, avatar, code, nowIso]
      );

      return { ok: true as const };
    });

    if (!txOutcome.ok) {
      return txOutcome;
    }
  } catch (err: any) {
    if (String(err?.message || "").includes("UNIQUE")) {
      return { ok: false, error: "该邮箱已注册，请直接登录", status: 409 };
    }
    throw err;
  }

  const user = (await getUserById(userId))!;
  const { token } = await createUserSession(userId);
  return { ok: true, user, token };
}

export async function loginBetaUser(params: {
  email: string;
  password: string;
}): Promise<
  { ok: true; user: ServerUserProfile; token: string } | { ok: false; error: string }
> {
  const db = await ensureMvpTables();
  const email = params.email.trim().toLowerCase();
  const password = params.password || "";

  if (!email || !password) {
    return { ok: false, error: "请输入邮箱和密码" };
  }

  const row = await db.queryGet(
    `SELECT id, email, password_hash, name, avatar, daily_goal, streak, last_active_date, invite_code_used, paid_ai_credits, created_at
     FROM users WHERE email = ?`,
    [email]
  );

  if (!row || !verifyPasswordHash(password, String(row.password_hash))) {
    return { ok: false, error: "邮箱或密码不正确" };
  }

  const user = mapUserRow(row);
  const { token } = await createUserSession(user.id);
  return { ok: true, user, token };
}

export async function updateBetaUserProfile(
  userId: string,
  updates: { name?: string; avatar?: string; dailyGoal?: number }
): Promise<ServerUserProfile | null> {
  const db = await ensureMvpTables();
  const current = await getUserById(userId);
  if (!current) return null;

  const nextName =
    typeof updates.name === "string" && updates.name.trim()
      ? updates.name.trim().slice(0, 40)
      : current.name;
  const nextAvatar =
    typeof updates.avatar === "string" && updates.avatar.trim()
      ? updates.avatar.trim().slice(0, 8)
      : current.avatar;
  const nextGoal =
    typeof updates.dailyGoal === "number" && updates.dailyGoal >= 1 && updates.dailyGoal <= 50
      ? Math.round(updates.dailyGoal)
      : current.dailyGoal;

  await db.execute(
    `UPDATE users
     SET name = ?, avatar = ?, daily_goal = ?
     WHERE id = ?`,
    [nextName, nextAvatar, nextGoal, userId]
  );

  return getUserById(userId);
}

// ============================================================================
// Quota Enforcement & 7-Day Trial + Permanent Paid Credits Engine
// ============================================================================

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function computeUserTrialStatus(createdAtIso?: string | null): {
  trialActive: boolean;
  trialDaysLeft: number;
} {
  if (!createdAtIso) return { trialActive: false, trialDaysLeft: 0 };
  const createdMs = Date.parse(createdAtIso);
  if (!Number.isFinite(createdMs)) return { trialActive: false, trialDaysLeft: 0 };
  const windowMs = USER_TRIAL_DAYS * 24 * 60 * 60 * 1000;
  const remainingMs = createdMs + windowMs - Date.now();
  if (remainingMs <= 0) {
    return { trialActive: false, trialDaysLeft: 0 };
  }
  const trialDaysLeft = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)));
  return { trialActive: true, trialDaysLeft };
}

async function getQuotaRowCount(subjectKey: string, usageDate: string): Promise<number> {
  const db = await ensureMvpTables();
  const row = await db.queryGet<{ used_count?: number }>(
    "SELECT used_count FROM ai_quota_usage WHERE subject_key = ? AND usage_date = ?",
    [subjectKey, usageDate]
  );
  return Number(row?.used_count || 0);
}

async function incrementQuotaRow(
  subjectKey: string,
  usageDate: string,
  delta = 1
): Promise<void> {
  const safeDelta = Math.max(1, Math.round(delta));
  const db = await ensureMvpTables();
  const nowIso = new Date().toISOString();
  await db.execute(
    `INSERT INTO ai_quota_usage (subject_key, usage_date, used_count, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(subject_key, usage_date)
     DO UPDATE SET used_count = used_count + ?, updated_at = excluded.updated_at`,
    [subjectKey, usageDate, safeDelta, nowIso, safeDelta]
  );
}

async function deductUserPaidCredits(userId: string, amount: number): Promise<boolean> {
  const safeAmount = Math.max(1, Math.round(amount));
  const db = await ensureMvpTables();
  const res = await db.execute(
    `UPDATE users
     SET paid_ai_credits = paid_ai_credits - ?
     WHERE id = ? AND paid_ai_credits >= ?`,
    [safeAmount, userId, safeAmount]
  );
  return (res.changes || 0) > 0;
}

export async function getQuotaStatus(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
}): Promise<QuotaStatus> {
  if (params.userId) {
    const today = getUtcDateKey();
    const [user, used, batchUsed, voiceUsed, assistUsed] = await Promise.all([
      getUserById(params.userId),
      getQuotaRowCount(`user:${params.userId}`, today),
      getQuotaRowCount(`user_batch:${params.userId}`, today),
      getQuotaRowCount(`user_voice:${params.userId}`, today),
      getQuotaRowCount(`user_assist:${params.userId}`, today),
    ]);

    const { trialActive, trialDaysLeft } = computeUserTrialStatus(user?.createdAt);
    const paidCredits = Math.max(0, Number(user?.paidAiCredits || 0));
    const mainLimit = trialActive ? USER_DAILY_AI_LIMIT : 0;
    const batchLimit = trialActive ? USER_TRIAL_DAILY_BATCH_LIMIT : 0;
    const voiceLimit = trialActive ? USER_TRIAL_DAILY_VOICE_LIMIT : 0;
    const assistLimit = trialActive
      ? USER_TRIAL_DAILY_ASSIST_LIMIT
      : USER_DAILY_ASSIST_LIMIT;

    return {
      mode: "user",
      used,
      limit: mainLimit,
      remaining: Math.max(0, mainLimit - used),
      resetLabel: trialActive
        ? "首周体验每日 00:00 UTC 自动刷新"
        : "7 天体验期已结束，使用永久额度包扣点",
      trialActive,
      trialDaysLeft,
      paidCredits,
      batchUsed,
      batchLimit,
      batchRemaining: Math.max(0, batchLimit - batchUsed),
      voiceUsed,
      voiceLimit,
      voiceRemaining: Math.max(0, voiceLimit - voiceUsed),
      assistUsed,
      assistLimit,
      assistRemaining: Math.max(0, assistLimit - assistUsed),
    };
  }

  const vKey = `guest_vid:${(params.visitorId || "anonymous").slice(0, 80)}`;
  const ipKey = `guest_ip:${(params.ip || "unknown").slice(0, 64)}`;
  const assistVKey = `guest_assist_vid:${(params.visitorId || "anonymous").slice(0, 80)}`;
  const assistIpKey = `guest_assist_ip:${(params.ip || "unknown").slice(0, 64)}`;
  const [usedByVid, usedByIp, assistUsedVid, assistUsedIp] = await Promise.all([
    getQuotaRowCount(vKey, "guest_trial"),
    getQuotaRowCount(ipKey, "guest_trial"),
    getQuotaRowCount(assistVKey, "guest_assist"),
    getQuotaRowCount(assistIpKey, "guest_assist"),
  ]);
  const used = Math.max(usedByVid, usedByIp);
  const assistUsed = Math.max(assistUsedVid, assistUsedIp);

  return {
    mode: "guest",
    used,
    limit: GUEST_TRIAL_LIMIT,
    remaining: Math.max(0, GUEST_TRIAL_LIMIT - used),
    resetLabel: `游客免费完整体验上限 ${GUEST_TRIAL_LIMIT} 次`,
    trialActive: false,
    trialDaysLeft: 0,
    paidCredits: 0,
    batchUsed: 0,
    batchLimit: 0,
    batchRemaining: 0,
    voiceUsed: 0,
    voiceLimit: 0,
    voiceRemaining: 0,
    assistUsed,
    assistLimit: GUEST_ASSIST_LIMIT,
    assistRemaining: Math.max(0, GUEST_ASSIST_LIMIT - assistUsed),
  };
}

export async function checkCanConsumeAiQuota(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
  cost?: number;
}): Promise<
  | { allowed: true; quota: QuotaStatus; source: "daily" | "paid" | "guest" }
  | {
      allowed: false;
      code: "GUEST_TRIAL_EXCEEDED" | "DAILY_QUOTA_EXCEEDED" | "PAID_CREDITS_REQUIRED";
      error: string;
      quota: QuotaStatus;
    }
> {
  const quota = await getQuotaStatus(params);
  const requiredPoints = Math.max(1, Math.floor(params.cost ?? 1));

  if (quota.mode === "guest") {
    if (quota.remaining > 0) {
      return { allowed: true, quota, source: "guest" };
    }
    return {
      allowed: false,
      code: "GUEST_TRIAL_EXCEEDED",
      error: `您已完成 ${GUEST_TRIAL_LIMIT} 次游客完整 AI 体验！凭内测邀请码注册登录后，前 ${USER_TRIAL_DAYS} 天可享每日 ${USER_DAILY_AI_LIMIT} 点免费 AI 额度（旗舰造句精批 2 点/次，录入/补全/语音 1 点/次）。`,
      quota,
    };
  }

  if (quota.remaining >= requiredPoints) {
    return { allowed: true, quota, source: "daily" };
  }

  if (quota.remaining + quota.paidCredits >= requiredPoints) {
    return { allowed: true, quota, source: "paid" };
  }

  if (quota.trialActive) {
    return {
      allowed: false,
      code: "DAILY_QUOTA_EXCEEDED",
      error:
        requiredPoints > 1 && quota.remaining > 0
          ? `旗舰模型自由造句精批需消耗 ${requiredPoints} 点，当前首周今日剩余 ${quota.remaining} 点、永久额度包 ${quota.paidCredits} 点不足（明日自动刷新，您也可兑换永久额度包继续使用）。`
          : `首周今日 ${USER_DAILY_AI_LIMIT} 点免费 AI 额度已用完（明日自动刷新）。您可兑换永久 AI 额度包继续使用，或免费使用选词填空、意群拼句与翻卡速记。`,
      quota,
    };
  }

  return {
    allowed: false,
    code: "PAID_CREDITS_REQUIRED",
    error:
      requiredPoints > 1 && quota.paidCredits > 0
        ? `旗舰模型自由造句精批需消耗 ${requiredPoints} 点，当前永久额度包仅剩 ${quota.paidCredits} 点，请兑换永久额度包继续使用（基础翻卡、选词填空与缓存命中永久免费）。`
        : `注册满 ${USER_TRIAL_DAYS} 天免费体验期已结束，继续使用实时 AI 功能需消耗永久额度包点数（基础翻卡、选词填空与命中共享缓存永久免费）。请兑换永久额度包。`,
    quota,
  };
}

export async function consumeAiQuota(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
  cost?: number;
}): Promise<QuotaStatus> {
  const pointsToConsume = Math.max(1, Math.floor(params.cost ?? 1));

  if (params.userId) {
    const today = getUtcDateKey();
    const [user, currentUsed] = await Promise.all([
      getUserById(params.userId),
      getQuotaRowCount(`user:${params.userId}`, today),
    ]);
    const { trialActive } = computeUserTrialStatus(user?.createdAt);
    const freeRemaining = trialActive
      ? Math.max(0, USER_DAILY_AI_LIMIT - currentUsed)
      : 0;
    const fromFree = Math.min(freeRemaining, pointsToConsume);
    const fromPaid = pointsToConsume - fromFree;

    if (fromFree > 0) {
      await incrementQuotaRow(`user:${params.userId}`, today, fromFree);
    }
    if (fromPaid > 0) {
      await deductUserPaidCredits(params.userId, fromPaid);
    }
  } else {
    const vKey = `guest_vid:${(params.visitorId || "anonymous").slice(0, 80)}`;
    const ipKey = `guest_ip:${(params.ip || "unknown").slice(0, 64)}`;
    await Promise.all([
      incrementQuotaRow(vKey, "guest_trial", 1),
      incrementQuotaRow(ipKey, "guest_trial", 1),
    ]);
  }
  return getQuotaStatus(params);
}

// #3 Batch / One-click / Detail Re-enrich Quota:
// - Guest: 0 uncached words allowed (cache hits remain free)
// - Registered User (First 7 days): up to 10 uncached words/day free + overflow from paidAiCredits
// - Registered User (After 7 days): 0 free uncached words/day; consumes paidAiCredits
export async function checkBatchEnrichAllowance(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
  requestedUncachedCount: number;
}): Promise<
  | {
      allowed: true;
      allowedCount: number;
      freeAllowance: number;
      paidAllowance: number;
      quota: QuotaStatus;
    }
  | {
      allowed: false;
      code: "GUEST_BATCH_FORBIDDEN" | "BATCH_QUOTA_EXCEEDED" | "PAID_CREDITS_REQUIRED";
      error: string;
      quota: QuotaStatus;
    }
> {
  const quota = await getQuotaStatus(params);
  const requested = Math.max(0, Math.round(params.requestedUncachedCount));
  if (requested === 0) {
    return { allowed: true, allowedCount: 0, freeAllowance: 0, paidAllowance: 0, quota };
  }

  if (quota.mode === "guest") {
    return {
      allowed: false,
      code: "GUEST_BATCH_FORBIDDEN",
      error: `游客模式不支持批量/一键 AI 补全未缓存词条（命中公共词库仍免费）。注册登录后前 ${USER_TRIAL_DAYS} 天每日可免费补全 ${USER_TRIAL_DAILY_BATCH_LIMIT} 个新词。`,
      quota,
    };
  }

  const freeAvail = quota.batchRemaining;
  const paidAvail = quota.paidCredits;
  const totalAvail = freeAvail + paidAvail;

  if (totalAvail <= 0) {
    if (quota.trialActive) {
      return {
        allowed: false,
        code: "BATCH_QUOTA_EXCEEDED",
        error: `首周今日 ${USER_TRIAL_DAILY_BATCH_LIMIT} 个未缓存词 AI 补全额度已用完（命中公共词库缓存仍免费）。明日自动刷新，或兑换 AI 额度包继续补全。`,
        quota,
      };
    }
    return {
      allowed: false,
      code: "PAID_CREDITS_REQUIRED",
      error: `注册满 ${USER_TRIAL_DAYS} 天后，未命中公共缓存的新词批量/一键 AI 补全需使用付费 AI 额度包（命中共享词库仍永久免费）。请先在右上角兑换额度包，或关闭 AI 补全以纯文本导入。`,
      quota,
    };
  }

  const allowedCount = Math.min(requested, totalAvail);
  const freeAllowance = Math.min(allowedCount, freeAvail);
  const paidAllowance = Math.max(0, allowedCount - freeAllowance);

  return {
    allowed: true,
    allowedCount,
    freeAllowance,
    paidAllowance,
    quota,
  };
}

export async function consumeBatchEnrichQuota(params: {
  userId: string;
  count: number;
}): Promise<QuotaStatus> {
  const safeCount = Math.max(0, Math.round(params.count));
  if (safeCount > 0) {
    const today = getUtcDateKey();
    const user = await getUserById(params.userId);
    const { trialActive } = computeUserTrialStatus(user?.createdAt);
    const currentBatchUsed = await getQuotaRowCount(`user_batch:${params.userId}`, today);
    const freeLeft = trialActive
      ? Math.max(0, USER_TRIAL_DAILY_BATCH_LIMIT - currentBatchUsed)
      : 0;
    const consumeFromFree = Math.min(safeCount, freeLeft);
    const consumeFromPaid = Math.max(0, safeCount - consumeFromFree);

    if (consumeFromFree > 0) {
      await incrementQuotaRow(`user_batch:${params.userId}`, today, consumeFromFree);
    }
    if (consumeFromPaid > 0) {
      await deductUserPaidCredits(params.userId, consumeFromPaid);
    }
  }
  return getQuotaStatus({ userId: params.userId });
}

// #6 Voice Transcription Quota:
// - Guest: forbidden (0)
// - Registered User (First 7 days): up to 10/day free + overflow from paidAiCredits
// - Registered User (After 7 days): 0 free/day; consumes 1 paidAiCredit per transcription
export async function checkCanConsumeVoiceQuota(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
}): Promise<
  | { allowed: true; quota: QuotaStatus; source: "trial_daily" | "paid" }
  | {
      allowed: false;
      code: "GUEST_VOICE_FORBIDDEN" | "VOICE_QUOTA_EXCEEDED" | "PAID_CREDITS_REQUIRED";
      error: string;
      quota: QuotaStatus;
    }
> {
  const quota = await getQuotaStatus(params);

  if (quota.mode === "guest") {
    return {
      allowed: false,
      code: "GUEST_VOICE_FORBIDDEN",
      error: `语音转写仅对注册用户开放（注册后前 ${USER_TRIAL_DAYS} 天每日免费 ${USER_TRIAL_DAILY_VOICE_LIMIT} 次）。请先登录，或直接键盘输入。`,
      quota,
    };
  }

  if (quota.voiceRemaining > 0) {
    return { allowed: true, quota, source: "trial_daily" };
  }

  if (quota.paidCredits > 0) {
    return { allowed: true, quota, source: "paid" };
  }

  if (quota.trialActive) {
    return {
      allowed: false,
      code: "VOICE_QUOTA_EXCEEDED",
      error: `今日 ${USER_TRIAL_DAILY_VOICE_LIMIT} 次免费语音转写已用完（明日刷新），您可直接键盘输入，或兑换 AI 额度包继续使用语音输入。`,
      quota,
    };
  }

  return {
    allowed: false,
    code: "PAID_CREDITS_REQUIRED",
    error: `首周免费语音体验已结束，继续使用语音转写需使用 AI 额度包（每次消耗 1 点）。您仍可直接键盘输入，或在右上角菜单兑换额度包。`,
    quota,
  };
}

export async function consumeVoiceQuota(params: { userId: string }): Promise<QuotaStatus> {
  const today = getUtcDateKey();
  const user = await getUserById(params.userId);
  const { trialActive } = computeUserTrialStatus(user?.createdAt);
  const currentVoiceUsed = await getQuotaRowCount(`user_voice:${params.userId}`, today);
  if (trialActive && currentVoiceUsed < USER_TRIAL_DAILY_VOICE_LIMIT) {
    await incrementQuotaRow(`user_voice:${params.userId}`, today, 1);
  } else {
    await deductUserPaidCredits(params.userId, 1);
  }
  return getQuotaStatus({ userId: params.userId });
}

// #7 Word Lookup & #8 Highlight Align Anti-Abuse Quota (uncached calls only; cache hits remain free):
// - Guest: up to 5 lifetime uncached lookups/alignments
// - Registered User (First 7 days): up to 20/day free + overflow from paidAiCredits
// - Registered User (After 7 days): 0/day free; consumes 1 paidAiCredit per uncached call
export async function checkCanConsumeAssistQuota(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
}): Promise<
  | { allowed: true; quota: QuotaStatus; source: "trial_daily" | "paid" | "guest" }
  | {
      allowed: false;
      code: "GUEST_ASSIST_EXCEEDED" | "ASSIST_QUOTA_EXCEEDED" | "PAID_CREDITS_REQUIRED";
      error: string;
      quota: QuotaStatus;
    }
> {
  const quota = await getQuotaStatus(params);

  if (quota.assistRemaining > 0) {
    return {
      allowed: true,
      quota,
      source: quota.mode === "guest" ? "guest" : "trial_daily",
    };
  }

  if (quota.mode === "user" && quota.paidCredits > 0) {
    return { allowed: true, quota, source: "paid" };
  }

  if (quota.mode === "guest") {
    return {
      allowed: false,
      code: "GUEST_ASSIST_EXCEEDED",
      error: `游客实时划词/对齐体验已达上限（${GUEST_ASSIST_LIMIT} 次，命中公共词典缓存仍免费）。注册登录后首周每日享 ${USER_TRIAL_DAILY_ASSIST_LIMIT} 次免费额度。`,
      quota,
    };
  }

  if (quota.trialActive) {
    return {
      allowed: false,
      code: "ASSIST_QUOTA_EXCEEDED",
      error: `首周今日 ${USER_TRIAL_DAILY_ASSIST_LIMIT} 次免费划词/对齐额度已用完（命中公共缓存仍免费，明日刷新），您也可在右上角兑换永久 AI 额度包继续使用。`,
      quota,
    };
  }

  return {
    allowed: false,
    code: "ASSIST_QUOTA_EXCEEDED",
    error: `今日 ${USER_DAILY_ASSIST_LIMIT} 次免费划词/对齐额度已用完（命中公共缓存仍免费，明日刷新），继续使用需消耗永久 AI 额度包，可在右上角头像中兑换额度包。`,
    quota,
  };
}

export async function consumeAssistQuota(params: {
  userId?: string | null;
  visitorId?: string | null;
  ip?: string | null;
}): Promise<QuotaStatus> {
  if (params.userId) {
    const today = getUtcDateKey();
    const [user, currentAssistUsed] = await Promise.all([
      getUserById(params.userId),
      getQuotaRowCount(`user_assist:${params.userId}`, today),
    ]);
    const { trialActive } = computeUserTrialStatus(user?.createdAt);
    const dailyAssistLimit = trialActive
      ? USER_TRIAL_DAILY_ASSIST_LIMIT
      : USER_DAILY_ASSIST_LIMIT;
    if (currentAssistUsed < dailyAssistLimit) {
      await incrementQuotaRow(`user_assist:${params.userId}`, today, 1);
    } else {
      await deductUserPaidCredits(params.userId, 1);
    }
  } else {
    const assistVKey = `guest_assist_vid:${(params.visitorId || "anonymous").slice(0, 80)}`;
    const assistIpKey = `guest_assist_ip:${(params.ip || "unknown").slice(0, 64)}`;
    await Promise.all([
      incrementQuotaRow(assistVKey, "guest_assist", 1),
      incrementQuotaRow(assistIpKey, "guest_assist", 1),
    ]);
  }
  return getQuotaStatus(params);
}

// ============================================================================
// Persistent Global Expression Dictionary Cache (0-Token Cross-User Reuse)
// ============================================================================

export async function getGlobalCachedExpression(
  normalizedKey: string,
  promptVersion: string
): Promise<any | null> {
  try {
    const db = await ensureMvpTables();
    const row = await db.queryGet<{ payload_json?: string }>(
      `SELECT payload_json FROM global_expressions
       WHERE normalized_key = ? AND prompt_version = ?`,
      [normalizedKey, promptVersion]
    );

    if (!row?.payload_json) return null;
    const parsed = JSON.parse(row.payload_json);

    void db
      .execute(
        `UPDATE global_expressions
         SET hit_count = hit_count + 1, updated_at = ?
         WHERE normalized_key = ?`,
        [new Date().toISOString(), normalizedKey]
      )
      .catch(() => {});

    return parsed;
  } catch (err) {
    console.warn("Failed reading global expression cache:", err);
    return null;
  }
}

export async function saveGlobalCachedExpression(
  normalizedKey: string,
  promptVersion: string,
  payload: any
): Promise<void> {
  try {
    const db = await ensureMvpTables();
    const nowIso = new Date().toISOString();
    const expression = String(payload?.expression || normalizedKey).slice(0, 120);
    const register = String(payload?.register || "日常生活").slice(0, 32);
    const payloadJson = JSON.stringify(payload);

    await db.execute(
      `INSERT INTO global_expressions
        (normalized_key, prompt_version, expression, register, payload_json, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(normalized_key)
       DO UPDATE SET
         prompt_version = excluded.prompt_version,
         expression = excluded.expression,
         register = excluded.register,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [normalizedKey, promptVersion, expression, register, payloadJson, nowIso, nowIso]
    );
  } catch (err) {
    console.warn("Failed saving global expression cache:", err);
  }
}

// ============================================================================
// Cloud-Synced User Cards & Sentence Attempts (Strict user_id Ownership)
// ============================================================================

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function getUserCardsWithSentences(userId: string): Promise<any[]> {
  const db = await ensureMvpTables();
  const [cardRows, attemptRows] = await Promise.all([
    db.queryAll(
      `SELECT id, expression, card_json, starred, repetition, interval_days, ease_factor,
              next_review_date, last_reviewed_at, review_history_json, mastery_stage, created_at
       FROM user_cards
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
      [userId]
    ),
    db.queryAll(
      `SELECT id, card_id, prompt_scenario, user_sentence, score, status,
              is_grammatically_correct, is_collocation_natural, is_sentence_complete,
              missing_parts_json, feedback, native_alternative, alternative_analysis,
              praise_points_json, created_at
       FROM sentence_attempts
       WHERE user_id = ?
       ORDER BY created_at DESC, rowid DESC`,
      [userId]
    ),
  ]);

  const attemptsByCard = new Map<string, any[]>();
  for (const row of attemptRows) {
    const list = attemptsByCard.get(row.card_id) || [];
    list.push({
      id: row.id,
      sentence: row.user_sentence,
      promptScenario: row.prompt_scenario || undefined,
      score: Number(row.score || 0),
      status: row.status || "natural",
      isGrammaticallyCorrect: Number(row.is_grammatically_correct) === 1,
      isCollocationNatural: Number(row.is_collocation_natural) === 1,
      isSentenceComplete: Number(row.is_sentence_complete) === 1,
      missingParts: safeParseJson<string[]>(row.missing_parts_json, []),
      feedback: row.feedback || "",
      nativeAlternative: row.native_alternative || "",
      alternativeAnalysis: row.alternative_analysis || "",
      praisePoints: safeParseJson<string[]>(row.praise_points_json, []),
      createdAt: row.created_at,
    });
    attemptsByCard.set(row.card_id, list);
  }

  return cardRows.map((row) => {
    const snapshot = safeParseJson<Record<string, any>>(row.card_json, {});
    return {
      ...snapshot,
      id: row.id,
      expression: row.expression,
      starred: Number(row.starred) === 1,
      repetition: Number(row.repetition || 0),
      intervalDays: Number(row.interval_days || 1),
      easeFactor: Number(row.ease_factor || 2.5),
      nextReviewDate: row.next_review_date,
      lastReviewedAt: row.last_reviewed_at || null,
      reviewHistory: safeParseJson<any[]>(row.review_history_json, []),
      masteryStage: row.mastery_stage || "new",
      createdAt: row.created_at,
      userSentences: attemptsByCard.get(row.id) || [],
    };
  });
}

export async function upsertUserCard(userId: string, card: any): Promise<void> {
  const db = await ensureMvpTables();
  if (!card || typeof card.id !== "string" || !card.id.trim()) return;

  const nowIso = new Date().toISOString();
  const todayStr = nowIso.slice(0, 10);
  const { userSentences, ...cardWithoutSentences } = card;
  if (Array.isArray(cardWithoutSentences.examples)) {
    cardWithoutSentences.examples = cardWithoutSentences.examples.slice(0, 24);
  }

  await db.execute(
    `INSERT INTO user_cards
      (id, user_id, expression, card_json, starred, repetition, interval_days, ease_factor,
       next_review_date, last_reviewed_at, review_history_json, mastery_stage, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, id)
     DO UPDATE SET
       expression = excluded.expression,
       card_json = excluded.card_json,
       starred = excluded.starred,
       repetition = excluded.repetition,
       interval_days = excluded.interval_days,
       ease_factor = excluded.ease_factor,
       next_review_date = excluded.next_review_date,
       last_reviewed_at = excluded.last_reviewed_at,
       review_history_json = excluded.review_history_json,
       mastery_stage = excluded.mastery_stage,
       updated_at = excluded.updated_at`,
    [
      String(card.id).slice(0, 120),
      userId,
      String(card.expression || "").slice(0, 160),
      JSON.stringify(cardWithoutSentences),
      card.starred ? 1 : 0,
      Number(card.repetition || 0),
      Number(card.intervalDays || 1),
      Number(card.easeFactor || 2.5),
      String(card.nextReviewDate || todayStr).slice(0, 32),
      card.lastReviewedAt ? String(card.lastReviewedAt).slice(0, 32) : null,
      JSON.stringify(Array.isArray(card.reviewHistory) ? card.reviewHistory.slice(-50) : []),
      String(card.masteryStage || "new").slice(0, 32),
      String(card.createdAt || todayStr).slice(0, 32),
      nowIso,
    ]
  );

  if (Array.isArray(userSentences)) {
    for (const rec of userSentences) {
      await upsertSentenceAttempt(userId, String(card.id), rec);
    }
  }
}

export async function deleteUserCard(userId: string, cardId: string): Promise<boolean> {
  const db = await ensureMvpTables();
  await db.execute("DELETE FROM sentence_attempts WHERE user_id = ? AND card_id = ?", [
    userId,
    cardId,
  ]);
  const res = await db.execute("DELETE FROM user_cards WHERE user_id = ? AND id = ?", [
    userId,
    cardId,
  ]);
  return Number(res.changes || 0) > 0;
}

export async function upsertSentenceAttempt(
  userId: string,
  cardId: string,
  record: any
): Promise<{ isNew: boolean }> {
  const db = await ensureMvpTables();
  if (!record || typeof record.id !== "string" || !record.sentence) {
    return { isNew: false };
  }

  const recId = String(record.id).slice(0, 140);
  const existing = await db.queryGet(
    "SELECT id FROM sentence_attempts WHERE user_id = ? AND id = ?",
    [userId, recId]
  );

  const mode = String(record.promptScenario || "").includes("多词串联")
    ? "combo"
    : "single_review";
  const createdAt = String(record.createdAt || new Date().toISOString().slice(0, 10)).slice(
    0,
    32
  );

  await db.execute(
    `INSERT INTO sentence_attempts
      (id, user_id, card_id, mode, prompt_scenario, user_sentence, score, status,
       is_grammatically_correct, is_collocation_natural, is_sentence_complete,
       missing_parts_json, feedback, native_alternative, alternative_analysis,
       praise_points_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, id)
     DO UPDATE SET
       prompt_scenario = excluded.prompt_scenario,
       user_sentence = excluded.user_sentence,
       score = excluded.score,
       status = excluded.status,
       is_grammatically_correct = excluded.is_grammatically_correct,
       is_collocation_natural = excluded.is_collocation_natural,
       is_sentence_complete = excluded.is_sentence_complete,
       missing_parts_json = excluded.missing_parts_json,
       feedback = excluded.feedback,
       native_alternative = excluded.native_alternative,
       alternative_analysis = excluded.alternative_analysis,
       praise_points_json = excluded.praise_points_json`,
    [
      recId,
      userId,
      String(cardId).slice(0, 120),
      mode,
      String(record.promptScenario || "").slice(0, 400),
      String(record.sentence || "").slice(0, 2000),
      Math.max(0, Math.min(100, Math.round(Number(record.score || 0)))),
      String(record.status || "natural").slice(0, 32),
      record.isGrammaticallyCorrect === false ? 0 : 1,
      record.isCollocationNatural === false ? 0 : 1,
      record.isSentenceComplete === false ? 0 : 1,
      JSON.stringify(Array.isArray(record.missingParts) ? record.missingParts.slice(0, 10) : []),
      String(record.feedback || "").slice(0, 1500),
      String(record.nativeAlternative || "").slice(0, 1500),
      String(record.alternativeAnalysis || "").slice(0, 1500),
      JSON.stringify(Array.isArray(record.praisePoints) ? record.praisePoints.slice(0, 10) : []),
      createdAt,
    ]
  );

  return { isNew: !existing };
}

export async function syncLocalCardsToUser(
  userId: string,
  localCards: any[],
  localStreak?: number,
  localLastActiveDate?: string | null
): Promise<{
  cards: any[];
  syncedCardsCount: number;
  syncedSentencesCount: number;
  user: ServerUserProfile | null;
}> {
  const db = await ensureMvpTables();
  const existingCards = await getUserCardsWithSentences(userId);
  const existingMap = new Map(existingCards.map((c) => [c.id, c]));

  let syncedCardsCount = 0;
  let syncedSentencesCount = 0;

  if (Array.isArray(localCards)) {
    for (const localCard of localCards.slice(0, 300)) {
      if (!localCard || typeof localCard.id !== "string" || !localCard.expression) continue;
      const cloudCard = existingMap.get(localCard.id);

      if (!cloudCard) {
        await upsertUserCard(userId, localCard);
        syncedCardsCount += 1;
        syncedSentencesCount += Array.isArray(localCard.userSentences)
          ? localCard.userSentences.length
          : 0;
      } else {
        if (Number(localCard.repetition || 0) > Number(cloudCard.repetition || 0)) {
          await upsertUserCard(userId, { ...localCard, userSentences: undefined });
        }
        if (Array.isArray(localCard.userSentences)) {
          for (const rec of localCard.userSentences) {
            const { isNew } = await upsertSentenceAttempt(userId, localCard.id, rec);
            if (isNew) syncedSentencesCount += 1;
          }
        }
      }
    }
  }

  // Merge guest's genuine calendar-day streak if they actually studied before signing up
  if (
    typeof localStreak === "number" &&
    localStreak > 0 &&
    isValidYmd(localLastActiveDate)
  ) {
    const trustedDate = resolveTrustedStudyDate(localLastActiveDate);
    if (trustedDate === localLastActiveDate) {
      const user = await getUserById(userId);
      if (user) {
        const cloudDate = user.lastActiveDate;
        const safeLocalStreak = Math.min(3650, Math.round(localStreak));
        if (!cloudDate || localLastActiveDate > cloudDate) {
          const nextStreak =
            cloudDate && shiftYmd(localLastActiveDate, -1) === cloudDate
              ? Math.max(user.streak + 1, safeLocalStreak)
              : Math.max(user.streak, safeLocalStreak);
          await db.execute("UPDATE users SET streak = ?, last_active_date = ? WHERE id = ?", [
            nextStreak,
            localLastActiveDate,
            userId,
          ]);
        } else if (localLastActiveDate === cloudDate && safeLocalStreak > user.streak) {
          await db.execute("UPDATE users SET streak = ? WHERE id = ?", [
            safeLocalStreak,
            userId,
          ]);
        }
      }
    }
  }

  const [cards, user] = await Promise.all([
    getUserCardsWithSentences(userId),
    getUserById(userId),
  ]);

  return {
    cards,
    syncedCardsCount,
    syncedSentencesCount,
    user,
  };
}

// ============================================================================
// Admin Beta Management Queries (Invite Codes, Users, Global Cache Stats)
// ============================================================================

export async function getAdminBetaOverview() {
  const db = await ensureMvpTables();
  const today = getUtcDateKey();

  const [
    invites,
    creditCodes,
    userRows,
    cacheAgg,
    topCached,
    scenariosCacheAgg,
    sentenceCacheAgg,
    alignCacheAgg,
  ] = await Promise.all([
    db.queryAll(
      `SELECT code, note, max_uses, used_count, is_active, created_at
       FROM invite_codes
       ORDER BY created_at DESC`
    ),
    db.queryAll(
      `SELECT code, credits, note, max_uses, used_count, is_active, created_at
       FROM credit_codes
       ORDER BY created_at DESC`
    ),
    db.queryAll(
      `SELECT
         u.id, u.email, u.name, u.avatar, u.streak, u.invite_code_used, u.paid_ai_credits, u.last_active_date, u.created_at,
         (SELECT COUNT(*) FROM user_cards uc WHERE uc.user_id = u.id) AS card_count,
         (SELECT COUNT(*) FROM sentence_attempts sa WHERE sa.user_id = u.id) AS sentence_count,
         COALESCE((SELECT q.used_count FROM ai_quota_usage q WHERE q.subject_key = ('user:' || u.id) AND q.usage_date = ?), 0) AS today_ai_used,
         COALESCE((SELECT q.used_count FROM ai_quota_usage q WHERE q.subject_key = ('user_batch:' || u.id) AND q.usage_date = ?), 0) AS today_batch_used,
         COALESCE((SELECT q.used_count FROM ai_quota_usage q WHERE q.subject_key = ('user_voice:' || u.id) AND q.usage_date = ?), 0) AS today_voice_used,
         COALESCE((SELECT q.used_count FROM ai_quota_usage q WHERE q.subject_key = ('user_assist:' || u.id) AND q.usage_date = ?), 0) AS today_assist_used
       FROM users u
       ORDER BY u.created_at DESC
       LIMIT 200`,
      [today, today, today, today]
    ),
    db.queryGet<{ total_cached?: number; total_hits?: number }>(
      `SELECT COUNT(*) AS total_cached, COALESCE(SUM(hit_count), 0) AS total_hits
       FROM global_expressions`
    ),
    db.queryAll(
      `SELECT expression, register, prompt_version, hit_count, updated_at
       FROM global_expressions
       ORDER BY hit_count DESC, updated_at DESC
       LIMIT 20`
    ),
    db.queryGet<{ total_cached?: number; total_hits?: number }>(
      `SELECT COUNT(*) AS total_cached, COALESCE(SUM(hit_count), 0) AS total_hits
       FROM global_scenarios_cache`
    ),
    db.queryGet<{ total_cached?: number; total_hits?: number }>(
      `SELECT COUNT(*) AS total_cached, COALESCE(SUM(hit_count), 0) AS total_hits
       FROM global_sentence_words_cache`
    ),
    db.queryGet<{ total_cached?: number; total_hits?: number }>(
      `SELECT COUNT(*) AS total_cached, COALESCE(SUM(hit_count), 0) AS total_hits
       FROM global_align_highlight_cache`
    ),
  ]);

  return {
    limits: {
      guestTrialLimit: GUEST_TRIAL_LIMIT,
      guestAssistLimit: GUEST_ASSIST_LIMIT,
      userDailyAiLimit: USER_DAILY_AI_LIMIT,
      userTrialDays: USER_TRIAL_DAYS,
      userTrialDailyBatchLimit: USER_TRIAL_DAILY_BATCH_LIMIT,
      userTrialDailyVoiceLimit: USER_TRIAL_DAILY_VOICE_LIMIT,
      userTrialDailyAssistLimit: USER_TRIAL_DAILY_ASSIST_LIMIT,
    },
    invites: invites.map((i) => ({
      code: String(i.code),
      note: String(i.note || ""),
      maxUses: Number(i.max_uses || 0),
      usedCount: Number(i.used_count || 0),
      isActive: Number(i.is_active) === 1,
      createdAt: String(i.created_at),
    })),
    creditCodes: creditCodes.map((c) => ({
      code: String(c.code),
      credits: Number(c.credits || 0),
      note: String(c.note || ""),
      maxUses: Number(c.max_uses || 0),
      usedCount: Number(c.used_count || 0),
      isActive: Number(c.is_active) === 1,
      createdAt: String(c.created_at),
    })),
    users: userRows.map((u) => {
      const trial = computeUserTrialStatus(String(u.created_at));
      return {
        id: String(u.id),
        email: String(u.email),
        name: String(u.name),
        avatar: String(u.avatar || "🦊"),
        streak: Math.max(0, Number(u.streak ?? 0)),
        inviteCodeUsed: u.invite_code_used ? String(u.invite_code_used) : null,
        paidAiCredits: Math.max(0, Number(u.paid_ai_credits ?? 0)),
        trialActive: trial.trialActive,
        trialDaysLeft: trial.trialDaysLeft,
        lastActiveDate: u.last_active_date ? String(u.last_active_date) : null,
        createdAt: String(u.created_at),
        cardCount: Number(u.card_count || 0),
        sentenceCount: Number(u.sentence_count || 0),
        todayAiUsed: Number(u.today_ai_used || 0),
        todayBatchUsed: Number(u.today_batch_used || 0),
        todayVoiceUsed: Number(u.today_voice_used || 0),
        todayAssistUsed: Number(u.today_assist_used || 0),
      };
    }),
    globalCache: {
      totalCachedExpressions: Number(cacheAgg?.total_cached || 0),
      totalCacheHitsSaved:
        Number(cacheAgg?.total_hits || 0) +
        Number(scenariosCacheAgg?.total_hits || 0) +
        Number(sentenceCacheAgg?.total_hits || 0) +
        Number(alignCacheAgg?.total_hits || 0),
      totalCachedScenarios: Number(scenariosCacheAgg?.total_cached || 0),
      totalScenarioHitsSaved: Number(scenariosCacheAgg?.total_hits || 0),
      totalCachedSentences: Number(sentenceCacheAgg?.total_cached || 0),
      totalSentenceHitsSaved: Number(sentenceCacheAgg?.total_hits || 0),
      totalCachedAlignHighlights: Number(alignCacheAgg?.total_cached || 0),
      topExpressions: topCached.map((c) => ({
        expression: String(c.expression),
        register: String(c.register || "日常生活"),
        promptVersion: String(c.prompt_version || ""),
        hitCount: Number(c.hit_count || 0),
        updatedAt: String(c.updated_at),
      })),
    },
  };
}

export async function createInviteCode(params: {
  code?: string;
  maxUses?: number;
  note?: string;
}): Promise<{ ok: true; invite: any } | { ok: false; error: string }> {
  const db = await ensureMvpTables();
  const rawCode = (params.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const code =
    rawCode.length >= 4
      ? rawCode.slice(0, 32)
      : `NF-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

  const maxUses = Math.max(1, Math.min(10000, Math.round(Number(params.maxUses) || 20)));
  const note = String(params.note || "").trim().slice(0, 120);
  const nowIso = new Date().toISOString();

  const existing = await db.queryGet("SELECT code FROM invite_codes WHERE code = ?", [code]);
  if (existing) {
    return { ok: false, error: `邀请码 ${code} 已存在，请换一个名称` };
  }

  await db.execute(
    `INSERT INTO invite_codes (code, note, max_uses, used_count, is_active, created_at)
     VALUES (?, ?, ?, 0, 1, ?)`,
    [code, note, maxUses, nowIso]
  );

  return {
    ok: true,
    invite: {
      code,
      note,
      maxUses,
      usedCount: 0,
      isActive: true,
      createdAt: nowIso,
    },
  };
}

export async function updateInviteCode(
  code: string,
  updates: { isActive?: boolean; maxUses?: number }
): Promise<boolean> {
  const db = await ensureMvpTables();
  const cleanCode = code.trim().toUpperCase();
  const row = await db.queryGet<{ code: string; max_uses: number; is_active: number }>(
    "SELECT code, max_uses, is_active FROM invite_codes WHERE code = ?",
    [cleanCode]
  );
  if (!row) return false;

  const nextActive =
    typeof updates.isActive === "boolean"
      ? updates.isActive
        ? 1
        : 0
      : Number(row.is_active);
  const nextMaxUses =
    typeof updates.maxUses === "number" && updates.maxUses >= 1 && updates.maxUses <= 10000
      ? Math.round(updates.maxUses)
      : Number(row.max_uses);

  await db.execute("UPDATE invite_codes SET is_active = ?, max_uses = ? WHERE code = ?", [
    nextActive,
    nextMaxUses,
    cleanCode,
  ]);
  return true;
}

// ============================================================================
// Persistent Cross-User Word Lookup Cache (Instant <1ms repeated lookups)
// ============================================================================

export async function getCachedWordLookup(cacheKey: string): Promise<any | null> {
  try {
    const db = await ensureMvpTables();
    const row = await db.queryGet<{ payload_json?: string }>(
      "SELECT payload_json FROM word_lookup_cache WHERE cache_key = ?",
      [cacheKey]
    );
    if (!row?.payload_json) return null;
    await db.execute(
      "UPDATE word_lookup_cache SET hit_count = hit_count + 1, updated_at = ? WHERE cache_key = ?",
      [new Date().toISOString(), cacheKey]
    );
    return JSON.parse(row.payload_json);
  } catch {
    return null;
  }
}

export async function saveCachedWordLookup(
  cacheKey: string,
  wordKey: string,
  payload: any
): Promise<void> {
  try {
    const db = await ensureMvpTables();
    const nowIso = new Date().toISOString();
    await db.execute(
      `INSERT INTO word_lookup_cache (cache_key, word_key, payload_json, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [cacheKey, wordKey.toLowerCase(), JSON.stringify(payload), nowIso, nowIso]
    );
  } catch {
    // non-fatal cache write failure
  }
}

// ============================================================================
// Persistent Cross-User Caches for #4 Scenarios & #5 Sentence Breakdown
// ============================================================================

export async function getCachedScenarios(cacheKey: string): Promise<any[] | null> {
  try {
    const db = await ensureMvpTables();
    const row = await db.queryGet<{ payload_json?: string }>(
      "SELECT payload_json FROM global_scenarios_cache WHERE cache_key = ?",
      [cacheKey]
    );
    if (!row?.payload_json) return null;
    const parsed = JSON.parse(row.payload_json);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    void db
      .execute(
        "UPDATE global_scenarios_cache SET hit_count = hit_count + 1, updated_at = ? WHERE cache_key = ?",
        [new Date().toISOString(), cacheKey]
      )
      .catch(() => {});
    return parsed;
  } catch {
    return null;
  }
}

export async function saveCachedScenarios(
  cacheKey: string,
  expression: string,
  items: any[]
): Promise<void> {
  try {
    const db = await ensureMvpTables();
    const nowIso = new Date().toISOString();
    await db.execute(
      `INSERT INTO global_scenarios_cache (cache_key, expression, payload_json, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [cacheKey, expression.slice(0, 120), JSON.stringify(items), nowIso, nowIso]
    );
  } catch {
    // non-fatal cache write failure
  }
}

export async function getCachedSentenceWords(cacheKey: string): Promise<any | null> {
  try {
    const db = await ensureMvpTables();
    const row = await db.queryGet<{ payload_json?: string }>(
      "SELECT payload_json FROM global_sentence_words_cache WHERE cache_key = ?",
      [cacheKey]
    );
    if (!row?.payload_json) return null;
    const parsed = JSON.parse(row.payload_json);
    void db
      .execute(
        "UPDATE global_sentence_words_cache SET hit_count = hit_count + 1, updated_at = ? WHERE cache_key = ?",
        [new Date().toISOString(), cacheKey]
      )
      .catch(() => {});
    return parsed;
  } catch {
    return null;
  }
}

export async function saveCachedSentenceWords(
  cacheKey: string,
  sentencePreview: string,
  payload: any
): Promise<void> {
  try {
    const db = await ensureMvpTables();
    const nowIso = new Date().toISOString();
    await db.execute(
      `INSERT INTO global_sentence_words_cache (cache_key, sentence_preview, payload_json, hit_count, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at`,
      [cacheKey, sentencePreview.slice(0, 180), JSON.stringify(payload), nowIso, nowIso]
    );
  } catch {
    // non-fatal cache write failure
  }
}

export async function getCachedAlignHighlight(cacheKey: string): Promise<string | null> {
  try {
    const db = await ensureMvpTables();
    const row = await db.queryGet<{ zh_highlight?: string }>(
      "SELECT zh_highlight FROM global_align_highlight_cache WHERE cache_key = ?",
      [cacheKey]
    );
    if (!row || typeof row.zh_highlight !== "string") return null;
    await db.execute(
      "UPDATE global_align_highlight_cache SET hit_count = hit_count + 1, updated_at = ? WHERE cache_key = ?",
      [new Date().toISOString(), cacheKey]
    );
    return row.zh_highlight;
  } catch {
    return null;
  }
}

export async function saveCachedAlignHighlight(
  cacheKey: string,
  zhHighlight: string
): Promise<void> {
  try {
    const db = await ensureMvpTables();
    const nowIso = new Date().toISOString();
    await db.execute(
      `INSERT INTO global_align_highlight_cache (cache_key, zh_highlight, hit_count, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET
         zh_highlight = excluded.zh_highlight,
         updated_at = excluded.updated_at`,
      [cacheKey, zhHighlight.slice(0, 64), nowIso, nowIso]
    );
  } catch {
    // non-fatal cache write failure
  }
}

// ============================================================================
// Paid AI Credit Pack Codes & Redemption (Permanent Never-Expiring Credits)
// ============================================================================

export async function createCreditCode(params: {
  code?: string;
  credits?: number;
  maxUses?: number;
  note?: string;
}): Promise<{ ok: true; creditCode: any } | { ok: false; error: string }> {
  const db = await ensureMvpTables();
  const rawCode = (params.code || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  const code =
    rawCode.length >= 4
      ? rawCode.slice(0, 32)
      : `PL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

  const credits = Math.max(10, Math.min(100000, Math.round(Number(params.credits) || 300)));
  const maxUses = Math.max(1, Math.min(10000, Math.round(Number(params.maxUses) || 1)));
  const note = String(params.note || "").trim().slice(0, 120);
  const nowIso = new Date().toISOString();

  const existing = await db.queryGet("SELECT code FROM credit_codes WHERE code = ?", [code]);
  if (existing) {
    return { ok: false, error: `额度兑换码 ${code} 已存在，请换一个名称` };
  }

  await db.execute(
    `INSERT INTO credit_codes (code, credits, note, max_uses, used_count, is_active, created_at)
     VALUES (?, ?, ?, ?, 0, 1, ?)`,
    [code, credits, note, maxUses, nowIso]
  );

  return {
    ok: true,
    creditCode: {
      code,
      credits,
      note,
      maxUses,
      usedCount: 0,
      isActive: true,
      createdAt: nowIso,
    },
  };
}

export async function updateCreditCode(
  code: string,
  updates: { isActive?: boolean; maxUses?: number }
): Promise<boolean> {
  const db = await ensureMvpTables();
  const cleanCode = code.trim().toUpperCase();
  const row = await db.queryGet<{ code: string; max_uses: number; is_active: number }>(
    "SELECT code, max_uses, is_active FROM credit_codes WHERE code = ?",
    [cleanCode]
  );
  if (!row) return false;

  const nextActive =
    typeof updates.isActive === "boolean"
      ? updates.isActive
        ? 1
        : 0
      : Number(row.is_active);
  const nextMaxUses =
    typeof updates.maxUses === "number" && updates.maxUses >= 1 && updates.maxUses <= 10000
      ? Math.round(updates.maxUses)
      : Number(row.max_uses);

  await db.execute("UPDATE credit_codes SET is_active = ?, max_uses = ? WHERE code = ?", [
    nextActive,
    nextMaxUses,
    cleanCode,
  ]);
  return true;
}

export async function redeemCreditCode(params: {
  userId: string;
  code: string;
}): Promise<
  | { ok: true; creditsAdded: number; quota: QuotaStatus }
  | { ok: false; error: string; status?: number }
> {
  const db = await ensureMvpTables();
  const cleanCode = params.code.trim().toUpperCase();
  if (!cleanCode || cleanCode.length < 4) {
    return { ok: false, error: "请输入有效的 AI 额度兑换码", status: 400 };
  }

  const nowIso = new Date().toISOString();
  const outcome = await db.transaction(async (tx) => {
    const codeRow = await tx.queryGet<{
      code: string;
      credits: number;
      max_uses: number;
      used_count: number;
      is_active: number;
    }>("SELECT code, credits, max_uses, used_count, is_active FROM credit_codes WHERE code = ?", [
      cleanCode,
    ]);

    if (!codeRow) {
      return { ok: false as const, error: "兑换码不存在，请检查拼写", status: 404 };
    }
    if (Number(codeRow.is_active) !== 1) {
      return { ok: false as const, error: "该兑换码已停用", status: 400 };
    }

    const alreadyRedeemed = await tx.queryGet(
      "SELECT code FROM credit_code_redemptions WHERE code = ? AND user_id = ?",
      [cleanCode, params.userId]
    );
    if (alreadyRedeemed) {
      return { ok: false as const, error: "您的账号已核销过该兑换码，无法重复领取", status: 409 };
    }

    const updateCodeRes = await tx.execute(
      `UPDATE credit_codes
       SET used_count = used_count + 1
       WHERE code = ? AND is_active = 1 AND used_count < max_uses`,
      [cleanCode]
    );
    if ((updateCodeRes.changes || 0) === 0) {
      return { ok: false as const, error: "该兑换码已被领完", status: 400 };
    }

    const creditsAdded = Math.max(1, Number(codeRow.credits || 0));
    await tx.execute(
      `INSERT INTO credit_code_redemptions (code, user_id, credits_granted, redeemed_at)
       VALUES (?, ?, ?, ?)`,
      [cleanCode, params.userId, creditsAdded, nowIso]
    );
    await tx.execute("UPDATE users SET paid_ai_credits = paid_ai_credits + ? WHERE id = ?", [
      creditsAdded,
      params.userId,
    ]);

    return { ok: true as const, creditsAdded };
  });

  if (!outcome.ok) {
    return outcome;
  }

  const quota = await getQuotaStatus({ userId: params.userId });
  return { ok: true, creditsAdded: outcome.creditsAdded, quota };
}

export async function grantUserPaidCredits(
  userId: string,
  creditsDelta: number
): Promise<{ ok: true; paidAiCredits: number } | { ok: false; error: string }> {
  const db = await ensureMvpTables();
  const safeDelta = Math.round(Number(creditsDelta) || 0);
  if (safeDelta < 1 || safeDelta > 100000) {
    return { ok: false, error: "充值额度需在 1 ~ 100,000 之间" };
  }
  const res = await db.execute(
    "UPDATE users SET paid_ai_credits = paid_ai_credits + ? WHERE id = ?",
    [safeDelta, userId]
  );
  if ((res.changes || 0) === 0) {
    return { ok: false, error: "用户不存在" };
  }
  const updated = await getUserById(userId);
  return { ok: true, paidAiCredits: updated?.paidAiCredits || 0 };
}

