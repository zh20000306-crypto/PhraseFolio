import crypto from "node:crypto";
import { getDbClient, type DbClient } from "./dbClient.ts";

export type TelemetryEventType =
  | "review_session_started"
  | "review_card_shown"
  | "review_card_completed"
  | "review_batch_completed"
  | "sentence_prompt_shown"
  | "sentence_submitted"
  | "combo_prompt_shown"
  | "combo_submitted"
  | "card_added";

export type TelemetryMode = "lite" | "flashcard" | "combo" | "add";
export type AnalyticsRange = "today" | "7d" | "30d" | "all";

export const ALLOWED_EVENT_TYPES = new Set<TelemetryEventType>([
  "review_session_started",
  "review_card_shown",
  "review_card_completed",
  "review_batch_completed",
  "sentence_prompt_shown",
  "sentence_submitted",
  "combo_prompt_shown",
  "combo_submitted",
  "card_added",
]);

export const ALLOWED_MODES = new Set<TelemetryMode>([
  "lite",
  "flashcard",
  "combo",
  "add",
]);

export interface LearningEventInput {
  sessionId: string;
  visitorId: string;
  eventType: TelemetryEventType;
  mode: TelemetryMode;
  cardId?: string | null;
  meta?: Record<string, unknown> | null;
}

export interface AiRequestLogInput {
  endpoint: string;
  modelUsed: string;
  cacheHit: boolean;
  status: "success" | "error";
  httpStatus: number;
  latencyMs: number;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  errorMessage?: string | null;
  visitorId?: string | null;
}

let telemetryTablesInitPromise: Promise<DbClient> | null = null;

export async function getDb(): Promise<DbClient> {
  if (telemetryTablesInitPromise) return telemetryTablesInitPromise;

  telemetryTablesInitPromise = (async () => {
    const db = getDbClient();

    await db.executeMultiple(`
      CREATE TABLE IF NOT EXISTS admin_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash TEXT PRIMARY KEY,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires_at
        ON admin_sessions(expires_at);

      CREATE TABLE IF NOT EXISTS learning_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        visitor_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        mode TEXT NOT NULL,
        card_id TEXT,
        meta_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_learning_events_created_at ON learning_events(created_at);
      CREATE INDEX IF NOT EXISTS idx_learning_events_event_type ON learning_events(event_type);
      CREATE INDEX IF NOT EXISTS idx_learning_events_session_id ON learning_events(session_id);

      CREATE TABLE IF NOT EXISTS ai_request_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        endpoint TEXT NOT NULL,
        model_used TEXT NOT NULL,
        cache_hit INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        http_status INTEGER NOT NULL,
        latency_ms INTEGER NOT NULL,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        visitor_id TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_logs_created_at ON ai_request_logs(created_at);
      CREATE INDEX IF NOT EXISTS idx_ai_logs_endpoint ON ai_request_logs(endpoint);
      CREATE INDEX IF NOT EXISTS idx_ai_logs_status ON ai_request_logs(status);
    `);

    return db;
  })().catch((err) => {
    telemetryTablesInitPromise = null;
    throw err;
  });

  return telemetryTablesInitPromise;
}

// ============================================================================
// Admin Passcode & Persistent Hashed Bearer Sessions (Cloud Run safe)
// ============================================================================

const SESSION_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours

const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_LOGIN_ATTEMPTS = 10;
const loginAttemptsByIp = new Map<string, { count: number; resetAt: number }>();

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE || "").trim();
}

function hashAdminSessionToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function hashPasscode(passcode: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(passcode, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPasscodeHash(passcode: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const expected = Buffer.from(keyHex, "hex");
    const actual = crypto.scryptSync(passcode, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function timingSafeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

async function getStoredPasscodeHash(): Promise<string | null> {
  const db = await getDb();
  const row = await db.queryGet<{ value?: string }>(
    "SELECT value FROM admin_settings WHERE key = ?",
    ["admin_passcode_hash"]
  );
  return typeof row?.value === "string" && row.value.length > 0 ? row.value : null;
}

export function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const entry = loginAttemptsByIp.get(ip);
  if (!entry || now > entry.resetAt) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  if (entry.count >= MAX_LOGIN_ATTEMPTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedLoginAttempt(ip: string): void {
  const now = Date.now();
  const entry = loginAttemptsByIp.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttemptsByIp.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearFailedLoginAttempts(ip: string): void {
  loginAttemptsByIp.delete(ip);
}

export async function getAdminAuthStatus(): Promise<{
  configuredByEnv: boolean;
  needsSetup: boolean;
}> {
  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    return { configuredByEnv: true, needsSetup: false };
  }
  const stored = await getStoredPasscodeHash();
  return { configuredByEnv: false, needsSetup: !stored };
}

export async function claimInitialAdminPasscode(
  passcode: string
): Promise<{ ok: boolean; error?: string }> {
  if (getEnvPasscode().length > 0) {
    return { ok: false, error: "环境变量已配置管理员口令，请直接登录" };
  }
  const trimmed = passcode.trim();
  if (trimmed.length < 6 || trimmed.length > 128) {
    return { ok: false, error: "管理员口令长度需在 6 至 128 位之间" };
  }

  const db = await getDb();
  const hashed = hashPasscode(trimmed);
  const nowIso = new Date().toISOString();
  const result = await db.execute(
    "INSERT OR IGNORE INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?)",
    ["admin_passcode_hash", hashed, nowIso]
  );

  if (!result.changes) {
    return { ok: false, error: "管理员口令已完成初始化，请直接登录" };
  }
  return { ok: true };
}

export async function verifyAdminPasscode(passcode: string): Promise<boolean> {
  const trimmed = passcode.trim();
  if (!trimmed) return false;

  const envPasscode = getEnvPasscode();
  if (envPasscode.length > 0) {
    return timingSafeCompareStrings(trimmed, envPasscode);
  }

  const stored = await getStoredPasscodeHash();
  if (!stored) return false;
  return verifyPasscodeHash(trimmed, stored);
}

export async function createAdminSession(): Promise<{ token: string; expiresAt: string }> {
  const db = await getDb();
  const nowIso = new Date().toISOString();
  await db.execute("DELETE FROM admin_sessions WHERE expires_at <= ?", [nowIso]);

  const token = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashAdminSessionToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

  await db.execute(
    `INSERT INTO admin_sessions (token_hash, expires_at, created_at)
     VALUES (?, ?, ?)`,
    [tokenHash, expiresAt, nowIso]
  );

  return { token, expiresAt };
}

export async function verifyAdminSessionToken(
  token: string | undefined | null
): Promise<boolean> {
  if (!token) return false;
  const db = await getDb();
  const tokenHash = hashAdminSessionToken(token);
  const row = await db.queryGet<{ expires_at?: string }>(
    "SELECT expires_at FROM admin_sessions WHERE token_hash = ?",
    [tokenHash]
  );
  if (!row?.expires_at) return false;
  if (row.expires_at <= new Date().toISOString()) {
    await db.execute("DELETE FROM admin_sessions WHERE token_hash = ?", [tokenHash]);
    return false;
  }
  return true;
}

export async function revokeAdminSessionToken(
  token: string | undefined | null
): Promise<void> {
  if (!token) return;
  const db = await getDb();
  await db.execute("DELETE FROM admin_sessions WHERE token_hash = ?", [
    hashAdminSessionToken(token),
  ]);
}

// ============================================================================
// Telemetry Writes
// ============================================================================

function safeTruncate(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

export async function recordLearningEvent(input: LearningEventInput): Promise<void> {
  try {
    const db = await getDb();
    const sessionId = safeTruncate(input.sessionId, 80) || "unknown_session";
    const visitorId = safeTruncate(input.visitorId, 80) || "anonymous";
    const cardId = input.cardId ? safeTruncate(input.cardId, 160) : null;

    let metaJson: string | null = null;
    if (input.meta && typeof input.meta === "object") {
      try {
        const serialized = JSON.stringify(input.meta);
        metaJson = serialized.length <= 1000 ? serialized : serialized.slice(0, 1000);
      } catch {
        metaJson = null;
      }
    }

    await db.execute(
      `INSERT INTO learning_events
        (session_id, visitor_id, event_type, mode, card_id, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        sessionId,
        visitorId,
        input.eventType,
        input.mode,
        cardId,
        metaJson,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.error("Failed to record learning event:", err);
  }
}

export async function recordAiRequestLog(input: AiRequestLogInput): Promise<void> {
  try {
    const db = await getDb();
    const endpoint = safeTruncate(input.endpoint, 80) || "unknown";
    const modelUsed = safeTruncate(input.modelUsed, 80) || "unknown";
    const status = input.status === "error" ? "error" : "success";
    const httpStatus = Number.isFinite(input.httpStatus) ? Math.round(input.httpStatus) : 200;
    const latencyMs = Math.max(0, Math.round(Number(input.latencyMs) || 0));
    const promptTokens = Math.max(0, Math.round(Number(input.promptTokens) || 0));
    const outputTokens = Math.max(0, Math.round(Number(input.outputTokens) || 0));
    const totalTokens = Math.max(
      0,
      Math.round(Number(input.totalTokens) || promptTokens + outputTokens)
    );
    const errorMessage = input.errorMessage ? safeTruncate(input.errorMessage, 300) : null;
    const visitorId = input.visitorId ? safeTruncate(input.visitorId, 80) : null;

    await db.execute(
      `INSERT INTO ai_request_logs
        (endpoint, model_used, cache_hit, status, http_status, latency_ms,
         prompt_tokens, output_tokens, total_tokens, error_message, visitor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        endpoint,
        modelUsed,
        input.cacheHit ? 1 : 0,
        status,
        httpStatus,
        latencyMs,
        promptTokens,
        outputTokens,
        totalTokens,
        errorMessage,
        visitorId,
        new Date().toISOString(),
      ]
    );
  } catch (err) {
    console.error("Failed to record AI request log:", err);
  }
}

// ============================================================================
// Analytics Queries
// ============================================================================

function getRangeSinceIso(range: AnalyticsRange): string | null {
  const now = new Date();
  if (range === "today") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    return start.toISOString();
  }
  if (range === "7d") {
    return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
  }
  if (range === "30d") {
    return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  }
  return null;
}

function calcPercentile(sortedNumbers: number[], p: number): number {
  if (sortedNumbers.length === 0) return 0;
  const idx = Math.min(
    sortedNumbers.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedNumbers.length) - 1)
  );
  return sortedNumbers[idx];
}

export const USD_TO_CNY_RATE = 7.25;

// Reference Gemini API pricing rates (USD per 1M tokens)
function resolveModelPricingPerMillion(
  modelUsed: string,
  endpoint: string,
  cacheHit: boolean
): { inputPer1M: number; outputPer1M: number } {
  if (cacheHit) return { inputPer1M: 0, outputPer1M: 0 };
  const m = String(modelUsed || "").toLowerCase();
  const ep = String(endpoint || "").toLowerCase();
  if (
    ep === "tts" ||
    m.includes("cache") ||
    m.includes("coalesced") ||
    m.includes("edge-tts") ||
    m.includes("youdao")
  ) {
    return { inputPer1M: 0, outputPer1M: 0 };
  }
  if (m.includes("flash-lite") || m.includes("lite")) {
    return { inputPer1M: 0.3, outputPer1M: 2.5 };
  }
  if (m.includes("transcribe")) {
    return { inputPer1M: 2.0, outputPer1M: 12.0 };
  }
  if (m.includes("3.6-flash") || m.includes("3.8-flash")) {
    return { inputPer1M: 0.75, outputPer1M: 3.75 };
  }
  if (m.includes("neon") || m.includes("pro")) {
    return { inputPer1M: 2.0, outputPer1M: 12.0 };
  }
  // Quality tier: gemini-4-hydrogen ($1.50 input / $7.50 output incl. thinking tokens)
  return { inputPer1M: 1.5, outputPer1M: 7.5 };
}

export function estimateAiCostUsd(params: {
  modelUsed: string;
  endpoint: string;
  cacheHit: boolean;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
}): number {
  if (params.cacheHit) return 0;
  const { inputPer1M, outputPer1M } = resolveModelPricingPerMillion(
    params.modelUsed,
    params.endpoint,
    params.cacheHit
  );
  if (inputPer1M === 0 && outputPer1M === 0) return 0;
  const prompt = Math.max(0, Number(params.promptTokens || 0));
  const rawOutput = Math.max(0, Number(params.outputTokens || 0));
  const total = Math.max(0, Number(params.totalTokens || 0));
  // Thinking tokens (if present) are included in total_tokens and billed at output rate
  const billedOutput = Math.max(rawOutput, Math.max(0, total - prompt));
  return (prompt * inputPer1M + billedOutput * outputPer1M) / 1_000_000;
}

function roundCost(value: number): number {
  return Number(value.toFixed(6));
}

export async function getAnalyticsOverview(range: AnalyticsRange = "7d") {
  const db = await getDb();
  const sinceIso = getRangeSinceIso(range);

  type EventRow = {
    session_id: string;
    visitor_id: string;
    event_type: string;
    mode: string;
    card_id: string | null;
    created_at: string;
  };

  type AiRow = {
    endpoint: string;
    model_used: string;
    cache_hit: number;
    status: string;
    http_status: number;
    latency_ms: number;
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    created_at: string;
  };

  const [eventRows, aiRows] = await Promise.all([
    sinceIso
      ? db.queryAll<EventRow>(
          `SELECT session_id, visitor_id, event_type, mode, card_id, created_at
           FROM learning_events
           WHERE created_at >= ?
           ORDER BY created_at ASC`,
          [sinceIso]
        )
      : db.queryAll<EventRow>(
          `SELECT session_id, visitor_id, event_type, mode, card_id, created_at
           FROM learning_events
           ORDER BY created_at ASC`
        ),
    sinceIso
      ? db.queryAll<AiRow>(
          `SELECT endpoint, model_used, cache_hit, status, http_status, latency_ms,
                  prompt_tokens, output_tokens, total_tokens, created_at
           FROM ai_request_logs
           WHERE created_at >= ?
           ORDER BY created_at ASC`,
          [sinceIso]
        )
      : db.queryAll<AiRow>(
          `SELECT endpoint, model_used, cache_hit, status, http_status, latency_ms,
                  prompt_tokens, output_tokens, total_tokens, created_at
           FROM ai_request_logs
           ORDER BY created_at ASC`
        ),
  ]);

  // --- Learning Funnel Aggregation ---
  const uniqueVisitors = new Set<string>();
  const startedSessions = new Set<string>();
  const completedSessions = new Set<string>();
  const batchCompletedSessions = new Set<string>();

  const promptExposureKeys = new Set<string>();
  const promptSubmittedKeys = new Set<string>();

  let totalCardsShown = 0;
  let totalCardsCompleted = 0;
  let totalSentencePromptShown = 0;
  let totalSentenceSubmitted = 0;
  let singleLiteSubmitted = 0;
  let comboSubmitted = 0;
  let cardsAdded = 0;

  const modeStatsMap: Record<
    "lite" | "flashcard" | "combo",
    {
      startedSessions: Set<string>;
      completedSessions: Set<string>;
      cardsShown: number;
      cardsCompleted: number;
      submissions: number;
    }
  > = {
    lite: {
      startedSessions: new Set(),
      completedSessions: new Set(),
      cardsShown: 0,
      cardsCompleted: 0,
      submissions: 0,
    },
    flashcard: {
      startedSessions: new Set(),
      completedSessions: new Set(),
      cardsShown: 0,
      cardsCompleted: 0,
      submissions: 0,
    },
    combo: {
      startedSessions: new Set(),
      completedSessions: new Set(),
      cardsShown: 0,
      cardsCompleted: 0,
      submissions: 0,
    },
  };

  const dailyMap = new Map<
    string,
    {
      date: string;
      aiRequests: number;
      aiErrors: number;
      totalTokens: number;
      estimatedCostUsd: number;
      estimatedCostCny: number;
      reviewStarted: number;
      reviewCompleted: number;
      sentenceSubmitted: number;
    }
  >();

  const ensureDay = (iso: string) => {
    const day = iso.slice(0, 10);
    let item = dailyMap.get(day);
    if (!item) {
      item = {
        date: day,
        aiRequests: 0,
        aiErrors: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        estimatedCostCny: 0,
        reviewStarted: 0,
        reviewCompleted: 0,
        sentenceSubmitted: 0,
      };
      dailyMap.set(day, item);
    }
    return item;
  };

  for (const ev of eventRows) {
    uniqueVisitors.add(ev.visitor_id);
    const day = ensureDay(ev.created_at);
    const modeKey =
      ev.mode === "lite" || ev.mode === "flashcard" || ev.mode === "combo"
        ? ev.mode
        : null;

    if (ev.event_type === "review_session_started") {
      startedSessions.add(ev.session_id);
      day.reviewStarted += 1;
      if (modeKey) modeStatsMap[modeKey].startedSessions.add(ev.session_id);
    } else if (ev.event_type === "review_card_shown") {
      startedSessions.add(ev.session_id);
      totalCardsShown += 1;
      if (modeKey) {
        modeStatsMap[modeKey].startedSessions.add(ev.session_id);
        modeStatsMap[modeKey].cardsShown += 1;
      }
    } else if (ev.event_type === "review_card_completed") {
      startedSessions.add(ev.session_id);
      completedSessions.add(ev.session_id);
      totalCardsCompleted += 1;
      day.reviewCompleted += 1;
      if (modeKey) {
        modeStatsMap[modeKey].startedSessions.add(ev.session_id);
        modeStatsMap[modeKey].completedSessions.add(ev.session_id);
        modeStatsMap[modeKey].cardsCompleted += 1;
      }
    } else if (ev.event_type === "review_batch_completed") {
      startedSessions.add(ev.session_id);
      completedSessions.add(ev.session_id);
      batchCompletedSessions.add(ev.session_id);
      if (modeKey) {
        modeStatsMap[modeKey].startedSessions.add(ev.session_id);
        modeStatsMap[modeKey].completedSessions.add(ev.session_id);
      }
    } else if (
      ev.event_type === "sentence_prompt_shown" ||
      ev.event_type === "combo_prompt_shown"
    ) {
      totalSentencePromptShown += 1;
      const key = `${ev.session_id}::${ev.card_id || "default"}`;
      promptExposureKeys.add(key);
      if (modeKey) {
        modeStatsMap[modeKey].startedSessions.add(ev.session_id);
        if (ev.event_type === "combo_prompt_shown") {
          modeStatsMap[modeKey].cardsShown += 1;
        }
      }
    } else if (
      ev.event_type === "sentence_submitted" ||
      ev.event_type === "combo_submitted"
    ) {
      totalSentenceSubmitted += 1;
      day.sentenceSubmitted += 1;
      const key = `${ev.session_id}::${ev.card_id || "default"}`;
      promptExposureKeys.add(key);
      promptSubmittedKeys.add(key);
      if (ev.event_type === "sentence_submitted") {
        singleLiteSubmitted += 1;
      } else {
        comboSubmitted += 1;
      }
      if (modeKey) {
        modeStatsMap[modeKey].submissions += 1;
      }
    } else if (ev.event_type === "card_added") {
      cardsAdded += 1;
    }
  }

  const reviewSessionsStarted = startedSessions.size;
  const reviewSessionsCompleted = completedSessions.size;
  const reviewCompletionRate =
    reviewSessionsStarted > 0
      ? Number(((reviewSessionsCompleted / reviewSessionsStarted) * 100).toFixed(1))
      : null;

  const uniquePromptsExposed = promptExposureKeys.size;
  const uniquePromptsSubmitted = promptSubmittedKeys.size;
  const sentenceSubmissionRate =
    uniquePromptsExposed > 0
      ? Number(((uniquePromptsSubmitted / uniquePromptsExposed) * 100).toFixed(1))
      : null;

  // --- AI Requests Aggregation ---
  let totalAiRequests = 0;
  let successAiRequests = 0;
  let errorAiRequests = 0;
  let cacheHitRequests = 0;
  let latencySum = 0;
  let uncachedLatencySum = 0;
  let uncachedCount = 0;
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalTokens = 0;
  let totalEstimatedCostUsd = 0;
  const allLatencies: number[] = [];
  const uncachedLatencies: number[] = [];

  const endpointMap = new Map<
    string,
    {
      endpoint: string;
      totalRequests: number;
      successCount: number;
      errorCount: number;
      cacheHits: number;
      latencySum: number;
      latencies: number[];
      promptTokens: number;
      outputTokens: number;
      totalTokens: number;
      estimatedCostUsd: number;
    }
  >();

  for (const row of aiRows) {
    totalAiRequests += 1;
    const isSuccess = row.status === "success";
    const isCache = Number(row.cache_hit) === 1;
    if (isSuccess) successAiRequests += 1;
    else errorAiRequests += 1;
    if (isCache) cacheHitRequests += 1;

    const latencyMs = Number(row.latency_ms || 0);
    const pTokens = Number(row.prompt_tokens || 0);
    const oTokens = Number(row.output_tokens || 0);
    const tTokens = Number(row.total_tokens || 0);
    const rowCostUsd = estimateAiCostUsd({
      modelUsed: row.model_used,
      endpoint: row.endpoint,
      cacheHit: isCache,
      promptTokens: pTokens,
      outputTokens: oTokens,
      totalTokens: tTokens,
    });

    latencySum += latencyMs;
    allLatencies.push(latencyMs);
    if (!isCache) {
      uncachedCount += 1;
      uncachedLatencySum += latencyMs;
      uncachedLatencies.push(latencyMs);
    }

    totalPromptTokens += pTokens;
    totalOutputTokens += oTokens;
    totalTokens += tTokens;
    totalEstimatedCostUsd += rowCostUsd;

    const day = ensureDay(row.created_at);
    day.aiRequests += 1;
    if (!isSuccess) day.aiErrors += 1;
    day.totalTokens += tTokens;
    day.estimatedCostUsd += rowCostUsd;
    day.estimatedCostCny += rowCostUsd * USD_TO_CNY_RATE;

    let ep = endpointMap.get(row.endpoint);
    if (!ep) {
      ep = {
        endpoint: row.endpoint,
        totalRequests: 0,
        successCount: 0,
        errorCount: 0,
        cacheHits: 0,
        latencySum: 0,
        latencies: [],
        promptTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      };
      endpointMap.set(row.endpoint, ep);
    }
    ep.totalRequests += 1;
    if (isSuccess) ep.successCount += 1;
    else ep.errorCount += 1;
    if (isCache) ep.cacheHits += 1;
    ep.latencySum += latencyMs;
    ep.latencies.push(latencyMs);
    ep.promptTokens += pTokens;
    ep.outputTokens += oTokens;
    ep.totalTokens += tTokens;
    ep.estimatedCostUsd += rowCostUsd;
  }

  allLatencies.sort((a, b) => a - b);
  uncachedLatencies.sort((a, b) => a - b);

  const aiSuccessRate =
    totalAiRequests > 0
      ? Number(((successAiRequests / totalAiRequests) * 100).toFixed(1))
      : null;
  const cacheHitRate =
    totalAiRequests > 0
      ? Number(((cacheHitRequests / totalAiRequests) * 100).toFixed(1))
      : null;

  const endpoints = Array.from(endpointMap.values())
    .map((ep) => {
      ep.latencies.sort((a, b) => a - b);
      return {
        endpoint: ep.endpoint,
        totalRequests: ep.totalRequests,
        successCount: ep.successCount,
        errorCount: ep.errorCount,
        successRate:
          ep.totalRequests > 0
            ? Number(((ep.successCount / ep.totalRequests) * 100).toFixed(1))
            : 0,
        cacheHits: ep.cacheHits,
        cacheHitRate:
          ep.totalRequests > 0
            ? Number(((ep.cacheHits / ep.totalRequests) * 100).toFixed(1))
            : 0,
        avgLatencyMs:
          ep.totalRequests > 0 ? Math.round(ep.latencySum / ep.totalRequests) : 0,
        p95LatencyMs: calcPercentile(ep.latencies, 95),
        promptTokens: ep.promptTokens,
        outputTokens: ep.outputTokens,
        totalTokens: ep.totalTokens,
        estimatedCostUsd: roundCost(ep.estimatedCostUsd),
        estimatedCostCny: roundCost(ep.estimatedCostUsd * USD_TO_CNY_RATE),
      };
    })
    .sort((a, b) => b.totalRequests - a.totalRequests);

  const modeBreakdown = (["lite", "flashcard", "combo"] as const).map((mode) => {
    const stat = modeStatsMap[mode];
    const started = stat.startedSessions.size;
    const completed = stat.completedSessions.size;
    return {
      mode,
      startedSessions: started,
      completedSessions: completed,
      completionRate: started > 0 ? Number(((completed / started) * 100).toFixed(1)) : null,
      cardsShown: stat.cardsShown,
      cardsCompleted: stat.cardsCompleted,
      submissions: stat.submissions,
    };
  });

  const dailyTrend = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-14)
    .map((d) => ({
      ...d,
      estimatedCostUsd: roundCost(d.estimatedCostUsd),
      estimatedCostCny: roundCost(d.estimatedCostCny),
    }));

  const totalEstimatedCostCny = totalEstimatedCostUsd * USD_TO_CNY_RATE;

  return {
    range,
    generatedAt: new Date().toISOString(),
    learning: {
      uniqueVisitors: uniqueVisitors.size,
      reviewSessionsStarted,
      reviewSessionsCompleted,
      batchCompletedSessions: batchCompletedSessions.size,
      reviewCompletionRate,
      totalCardsShown,
      totalCardsCompleted,
      uniquePromptsExposed,
      uniquePromptsSubmitted,
      totalSentencePromptShown,
      totalSentenceSubmitted,
      sentenceSubmissionRate,
      singleLiteSubmitted,
      comboSubmitted,
      cardsAdded,
      modeBreakdown,
    },
    ai: {
      totalRequests: totalAiRequests,
      successCount: successAiRequests,
      errorCount: errorAiRequests,
      successRate: aiSuccessRate,
      cacheHits: cacheHitRequests,
      cacheHitRate,
      avgLatencyMs: totalAiRequests > 0 ? Math.round(latencySum / totalAiRequests) : 0,
      avgUncachedLatencyMs:
        uncachedCount > 0 ? Math.round(uncachedLatencySum / uncachedCount) : 0,
      p95LatencyMs: calcPercentile(allLatencies, 95),
      p95UncachedLatencyMs: calcPercentile(uncachedLatencies, 95),
      totalPromptTokens,
      totalOutputTokens,
      totalTokens,
      avgTokensPerUncachedReq:
        uncachedCount > 0 ? Math.round(totalTokens / uncachedCount) : 0,
      estimatedCostUsd: roundCost(totalEstimatedCostUsd),
      estimatedCostCny: roundCost(totalEstimatedCostCny),
      avgCostCnyPerUncachedReq:
        uncachedCount > 0 ? roundCost(totalEstimatedCostCny / uncachedCount) : 0,
      usdToCnyRate: USD_TO_CNY_RATE,
      endpoints,
    },
    dailyTrend,
  };
}

export async function getAiRequestLogs(options: {
  range?: AnalyticsRange;
  endpoint?: string;
  status?: "all" | "success" | "error";
  cacheFilter?: "all" | "live" | "cache";
  limit?: number;
}) {
  const db = await getDb();
  const conditions: string[] = [];
  const params: Array<string | number> = [];

  const sinceIso = getRangeSinceIso(options.range || "7d");
  if (sinceIso) {
    conditions.push("created_at >= ?");
    params.push(sinceIso);
  }
  if (options.endpoint && options.endpoint !== "all") {
    conditions.push("endpoint = ?");
    params.push(options.endpoint);
  }
  if (options.status === "success" || options.status === "error") {
    conditions.push("status = ?");
    params.push(options.status);
  }
  if (options.cacheFilter === "live") {
    conditions.push("cache_hit = 0");
  } else if (options.cacheFilter === "cache") {
    conditions.push("cache_hit = 1");
  }

  const limit = Math.min(200, Math.max(1, Number(options.limit) || 100));
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  const rows = await db.queryAll<{
    id: number;
    endpoint: string;
    model_used: string;
    cache_hit: number;
    status: string;
    http_status: number;
    latency_ms: number;
    prompt_tokens: number;
    output_tokens: number;
    total_tokens: number;
    error_message: string | null;
    visitor_id: string | null;
    created_at: string;
  }>(
    `SELECT id, endpoint, model_used, cache_hit, status, http_status, latency_ms,
            prompt_tokens, output_tokens, total_tokens, error_message, visitor_id, created_at
     FROM ai_request_logs
     ${whereClause}
     ORDER BY id DESC
     LIMIT ?`,
    [...params, limit]
  );

  return rows.map((r) => {
    const cacheHit = Number(r.cache_hit) === 1;
    const promptTokens = Number(r.prompt_tokens);
    const outputTokens = Number(r.output_tokens);
    const totalTokens = Number(r.total_tokens);
    const costUsd = estimateAiCostUsd({
      modelUsed: r.model_used,
      endpoint: r.endpoint,
      cacheHit,
      promptTokens,
      outputTokens,
      totalTokens,
    });
    return {
      id: Number(r.id),
      endpoint: r.endpoint,
      modelUsed: r.model_used,
      cacheHit,
      status: r.status as "success" | "error",
      httpStatus: Number(r.http_status),
      latencyMs: Number(r.latency_ms),
      promptTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd: roundCost(costUsd),
      estimatedCostCny: roundCost(costUsd * USD_TO_CNY_RATE),
      errorMessage: r.error_message,
      visitorId: r.visitor_id,
      createdAt: r.created_at,
    };
  });
}
