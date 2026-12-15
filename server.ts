import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import express, { NextFunction, Request, Response } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";
import {
  ALLOWED_EVENT_TYPES,
  ALLOWED_MODES,
  AnalyticsRange,
  TelemetryEventType,
  TelemetryMode,
  checkLoginRateLimit,
  claimInitialAdminPasscode,
  clearFailedLoginAttempts,
  createAdminSession,
  getAdminAuthStatus,
  getAiRequestLogs,
  getAnalyticsOverview,
  recordAiRequestLog,
  recordFailedLoginAttempt,
  recordLearningEvent,
  revokeAdminSessionToken,
  verifyAdminPasscode,
  verifyAdminSessionToken,
} from "./src/server/telemetryDb.ts";
import {
  checkAuthRateLimit,
  checkBatchEnrichAllowance,
  checkCanConsumeAiQuota,
  checkCanConsumeAssistQuota,
  checkCanConsumeVoiceQuota,
  clearAuthFailures,
  consumeAiQuota,
  consumeAssistQuota,
  consumeBatchEnrichQuota,
  consumeVoiceQuota,
  FREEWRITE_EVAL_POINT_COST,
  createCreditCode,
  createInviteCode,
  deleteUserCard,
  ensureMvpTables,
  getAdminBetaOverview,
  getCachedAlignHighlight,
  getCachedScenarios,
  getCachedSentenceWords,
  getCachedWordLookup,
  getGlobalCachedExpression,
  getQuotaStatus,
  getUserById,
  getUserCardsWithSentences,
  grantUserPaidCredits,
  loginBetaUser,
  recordAuthFailure,
  recordUserStudyCheckIn,
  redeemCreditCode,
  registerBetaUser,
  revokeUserSessionToken,
  saveCachedAlignHighlight,
  saveCachedScenarios,
  saveCachedSentenceWords,
  saveCachedWordLookup,
  saveGlobalCachedExpression,
  syncLocalCardsToUser,
  updateBetaUserProfile,
  updateCreditCode,
  updateInviteCode,
  upsertSentenceAttempt,
  upsertUserCard,
  verifyUserSessionToken,
} from "./src/server/mvpDb.ts";
import {
  buildExportWorkbookBuffer,
  buildTemplateWorkbookBuffer,
  parseImportedSpreadsheet,
} from "./src/server/excelService.ts";
import { getDbClient } from "./src/server/dbClient.ts";
import { validateFreewriteSentence } from "./src/utils/sentenceValidation.ts";

dotenv.config();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(express.json({ limit: "8mb" }));

app.get("/healthz", async (_req: Request, res: Response) => {
  try {
    const db = getDbClient();
    const ok = await db.ping();
    if (!ok) {
      return res.status(503).json({ ok: false, db: db.driverName });
    }
    res.setHeader("Cache-Control", "no-store");
    return res.json({ ok: true, db: db.driverName });
  } catch (err) {
    console.error("Health check failed:", err);
    return res.status(503).json({ ok: false });
  }
});

const apiKey = process.env.GEMINI_API_KEY || process.env.API_KEY || "";
if (!apiKey) {
  console.warn("⚠️ Warning: GEMINI_API_KEY is not set in environment variables! AI features will fail until GEMINI_API_KEY is configured.");
}

const ai = new GoogleGenAI({
  apiKey,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// In-memory caches for ultra-fast repeated responses
const analysisCache = new Map<string, any>();
const evaluationCache = new Map<string, any>();
const sentenceWordsCache = new Map<string, any>();
const wordLookupCache = new Map<string, any>();
const scenariosCache = new Map<string, { text: string; keywords: string[]; starter?: string }[]>();
const ttsCache = new Map<string, string>();

// Tiered candidate models:
// - "lite": ultra-low-cost & fastest (zero thinking tokens on Flash-Lite) for dictionary lookup, highlight alignment, scenarios, and parsing
// - "quality": higher-reasoning Gemini 4 Flash for core freewrite sentence evaluation & native coaching
const LITE_CANDIDATE_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
];
const QUALITY_CANDIDATE_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
];
const CANDIDATE_MODELS = LITE_CANDIDATE_MODELS;

// Helper with per-model timeout so fallback stays fast and reliable
function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMsg: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMsg)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function extractJsonText(raw?: string): string {
  if (!raw) return "{}";
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function getVisitorId(req: Request): string | null {
  const headerVal = req.headers["x-visitor-id"];
  if (typeof headerVal === "string" && headerVal.trim()) {
    return headerVal.trim().slice(0, 80);
  }
  return null;
}

function getClientIp(req: Request): string {
  const cfIp = req.headers["cf-connecting-ip"];
  if (typeof cfIp === "string" && cfIp.trim()) {
    return cfIp.trim().slice(0, 64);
  }
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return (req.ip || "unknown").slice(0, 64);
}

const SESSION_COOKIE_NAME = "nf_session";
const SESSION_COOKIE_MAX_AGE = 7 * 24 * 60 * 60; // 7 days
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function getBearerToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

function parseCookieValue(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header || typeof header !== "string") return null;
  const pairs = header.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal) || null;
      } catch {
        return rawVal || null;
      }
    }
  }
  return null;
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string") {
    return proto.split(",")[0].trim().toLowerCase() === "https";
  }
  return Boolean(req.secure);
}

function setUserSessionCookie(req: Request, res: Response, token: string): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    `Max-Age=${SESSION_COOKIE_MAX_AGE}`,
  ];
  if (secure) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}

function clearUserSessionCookie(req: Request, res: Response): void {
  const secure = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "Max-Age=0",
  ];
  if (secure) {
    parts.push("SameSite=None", "Secure", "Partitioned");
  } else {
    parts.push("SameSite=Lax");
  }
  res.append("Set-Cookie", parts.join("; "));
}

function isCsrfSafeForCookieAuth(req: Request): boolean {
  if (req.headers["x-requested-with"] === "NativeFlow-Client") {
    return true;
  }
  const origin = req.headers.origin;
  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host;
  if (typeof origin === "string" && typeof hostHeader === "string") {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const expectedHost = hostHeader.split(",")[0].trim().toLowerCase();
      if (originHost && expectedHost && originHost === expectedHost) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}

async function resolveUserAuth(
  req: Request
): Promise<{ userId: string | null; viaCookie: boolean }> {
  const bearer = getBearerToken(req);
  if (bearer) {
    const uid = await verifyUserSessionToken(bearer);
    if (uid) return { userId: uid, viaCookie: false };
  }
  const cookieToken = parseCookieValue(req, SESSION_COOKIE_NAME);
  if (cookieToken) {
    const uid = await verifyUserSessionToken(cookieToken);
    if (uid) return { userId: uid, viaCookie: true };
  }
  return { userId: null, viaCookie: false };
}

async function getOptionalUserId(req: Request): Promise<string | null> {
  return (await resolveUserAuth(req)).userId;
}

async function enforceAiQuotaOrRespond(
  req: Request,
  res: Response,
  cost = 1
): Promise<{
  allowed: boolean;
  userId: string | null;
  visitorId: string | null;
  ip: string;
}> {
  const userId = await getOptionalUserId(req);
  const visitorId = getVisitorId(req);
  const ip = getClientIp(req);
  const check = await checkCanConsumeAiQuota({ userId, visitorId, ip, cost });
  if (!check.allowed) {
    res.status(429).json({
      error: check.error,
      code: check.code,
      quota: check.quota,
    });
    return { allowed: false, userId, visitorId, ip };
  }
  return { allowed: true, userId, visitorId, ip };
}

const requireUser = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { userId, viaCookie } = await resolveUserAuth(req);
    if (!userId) {
      return res.status(401).json({ error: "请先登录内测账号后再进行云端同步操作" });
    }
    if (
      viaCookie &&
      MUTATING_METHODS.has(req.method.toUpperCase()) &&
      !isCsrfSafeForCookieAuth(req)
    ) {
      return res.status(403).json({ error: "请求来源校验失败，请刷新页面后重试" });
    }
    (req as any).userId = userId;
    return next();
  } catch (err) {
    return next(err);
  }
};

function extractTokenUsage(response: any) {
  const usage = response?.usageMetadata;
  const promptTokens = Number(usage?.promptTokenCount || 0);
  const outputTokens = Number(usage?.candidatesTokenCount || 0);
  const totalTokens = Number(usage?.totalTokenCount || promptTokens + outputTokens);
  return { promptTokens, outputTokens, totalTokens };
}

function isTransientUpstreamError(err: any): boolean {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("504") ||
    msg.includes("429") ||
    msg.includes("unavailable") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("resource_exhausted") ||
    msg.includes("quota exceeded") ||
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("fetch failed") ||
    msg.includes("econnreset") ||
    msg.includes("socket")
  );
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Soft circuit breaker: when a model hits 503/timeout, cool it down for 60s
// so subsequent requests route straight to the healthy fallback in ~1s instead of stalling.
const modelCooldownUntil = new Map<string, number>();
const MODEL_COOLDOWN_MS = 60_000;

function isModelCoolingDown(model: string): boolean {
  const until = modelCooldownUntil.get(model) || 0;
  return Date.now() < until;
}

function markModelCoolingDown(model: string): void {
  modelCooldownUntil.set(model, Date.now() + MODEL_COOLDOWN_MS);
}

function clearModelCooldown(model: string): void {
  modelCooldownUntil.delete(model);
}

async function generateContentWithRetryAndFallback(params: {
  contents: any;
  config?: any;
  tier?: "lite" | "quality";
}) {
  // Keep total server wall-clock time safely under reverse-proxy 25-30s limits
  // so the client always receives clean JSON instead of a 502/504 HTML gateway timeout.
  const TOTAL_BUDGET_MS = 22_000;
  const MIN_ATTEMPT_TIMEOUT_MS = 5_000;
  const startedAt = Date.now();

  const flagshipCooling = isModelCoolingDown("gemini-4-hydrogen");
  const liteCooling = isModelCoolingDown("gemini-3.5-flash-lite");

  let attemptPlan: Array<{ model: string; maxTimeoutMs: number; delayBeforeMs: number }>;
  if (params.tier === "quality") {
    if (flagshipCooling && !liteCooling) {
      // Flagship is currently experiencing 503/timeout spike: serve immediately via fast fallback (auto-billed at 1 pt)
      attemptPlan = [
        { model: "gemini-3.5-flash-lite", maxTimeoutMs: 7500, delayBeforeMs: 0 },
        { model: "gemini-3.5-flash-lite", maxTimeoutMs: 7000, delayBeforeMs: 800 },
        { model: "gemini-4-hydrogen", maxTimeoutMs: 7000, delayBeforeMs: 500 },
      ];
    } else {
      attemptPlan = [
        { model: "gemini-4-hydrogen", maxTimeoutMs: 8500, delayBeforeMs: 0 },
        { model: "gemini-3.5-flash-lite", maxTimeoutMs: 7500, delayBeforeMs: 0 },
        { model: "gemini-3.5-flash-lite", maxTimeoutMs: 6500, delayBeforeMs: 800 },
      ];
    }
  } else {
    attemptPlan = [
      { model: "gemini-3.5-flash-lite", maxTimeoutMs: 7500, delayBeforeMs: 0 },
      { model: "gemini-3.5-flash-lite", maxTimeoutMs: 7000, delayBeforeMs: 800 },
      { model: "gemini-4-hydrogen", maxTimeoutMs: 8000, delayBeforeMs: 0 },
    ];
  }

  let lastError: any = null;
  let lastModel = attemptPlan[0].model;

  for (let i = 0; i < attemptPlan.length; i += 1) {
    const step = attemptPlan[i];
    const remainingBeforeDelay = TOTAL_BUDGET_MS - (Date.now() - startedAt);
    if (remainingBeforeDelay < MIN_ATTEMPT_TIMEOUT_MS) {
      break;
    }

    if (step.delayBeforeMs > 0) {
      const jitter = Math.floor(Math.random() * 300);
      const waitTime = Math.min(
        step.delayBeforeMs + jitter,
        Math.max(0, remainingBeforeDelay - MIN_ATTEMPT_TIMEOUT_MS)
      );
      if (waitTime > 0) {
        await sleepMs(waitTime);
      }
    }

    const budgetLeft = TOTAL_BUDGET_MS - (Date.now() - startedAt);
    if (budgetLeft < MIN_ATTEMPT_TIMEOUT_MS) {
      break;
    }

    lastModel = step.model;
    const abortController = new AbortController();
    const timeoutMs = Math.min(step.maxTimeoutMs, budgetLeft - 200);
    const timeoutHandle = setTimeout(() => {
      abortController.abort();
    }, timeoutMs);

    try {
      const modelConfig = { ...(params.config || {}), abortSignal: abortController.signal };
      if (!modelConfig.thinkingConfig) {
        if (step.model === "gemini-3.5-flash-lite") {
          modelConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (step.model === "gemini-4-hydrogen") {
          modelConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
      }

      const response = await withTimeout(
        ai.models.generateContent({
          model: step.model,
          contents: params.contents,
          config: modelConfig,
        }),
        timeoutMs,
        `Model ${step.model} timed out after ${Math.round(timeoutMs / 1000)}s`
      );
      clearModelCooldown(step.model);
      return { response, modelUsed: step.model };
    } catch (err: any) {
      lastError = err;
      const errMsg = err?.message || String(err);
      if (isTransientUpstreamError(err) || abortController.signal.aborted) {
        markModelCoolingDown(step.model);
      }
      console.info(
        `Candidate model ${step.model} attempt #${i + 1} skipped (${errMsg}); remaining budget ${Math.max(
          0,
          TOTAL_BUDGET_MS - (Date.now() - startedAt)
        )}ms`
      );
      if (!isTransientUpstreamError(err) && !abortController.signal.aborted && i >= 1) {
        // Non-transient error (e.g., invalid key / schema error) won't succeed on backoff retry
        break;
      }
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  if (lastError && typeof lastError === "object") {
    lastError._lastModel = lastModel;
  }
  throw lastError;
}

function parseErrorMessage(error: any): string {
  if (!error) return "AI 批改服务暂时繁忙（本次未扣点数），请稍后重试";
  let msg = error.message || String(error);
  if (
    msg.includes("unregistered callers") ||
    msg.includes("API Key or other form of API consumer identity") ||
    msg.includes("without established identity") ||
    !apiKey
  ) {
    return "部署环境缺少 GEMINI_API_KEY。请在 Render 的 Environment 环境变量中添加 GEMINI_API_KEY（值填入你的 Gemini Key）后重新部署。";
  }
  if (msg.includes("Quota exceeded") || msg.includes("RESOURCE_EXHAUSTED") || msg.includes("429")) {
    return "AI 请求频次稍快（本次未扣点数），请稍等数秒后点击重试";
  }
  if (
    msg.includes("503") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("timed out")
  ) {
    return "AI 节点当前访问量较大（本次未扣点数），请稍等数秒后点击重试";
  }
  try {
    const parsed = JSON.parse(msg);
    if (parsed?.error?.message) {
      const pMsg = parsed.error.message;
      if (pMsg.includes("Quota exceeded") || pMsg.includes("RESOURCE_EXHAUSTED") || pMsg.includes("429")) {
        return "AI 请求频次稍快（本次未扣点数），请稍等数秒后点击重试";
      }
      if (pMsg.includes("high demand") || pMsg.includes("UNAVAILABLE") || pMsg.includes("overloaded")) {
        return "AI 节点当前访问量较大（本次未扣点数），请稍等数秒后点击重试";
      }
      return pMsg;
    }
  } catch {
    // not JSON
  }
  return msg;
}

// Endpoint: Analyze an English expression or word
app.post("/api/analyze-expression", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { expression, contextHint } = req.body;
    if (!expression || typeof expression !== "string" || !expression.trim()) {
      return res.status(400).json({ error: "Missing or invalid expression" });
    }

    const userId = await getOptionalUserId(req);
    const ip = getClientIp(req);
    const promptVersion = "v10_zh_highlight";
    const normalizedExpr = expression.toLowerCase().trim().replace(/\s+/g, " ");
    const normalizedHint = (typeof contextHint === "string" ? contextHint : "")
      .toLowerCase()
      .trim()
      .replace(/\s+/g, " ");
    const globalKey = `${normalizedExpr}:::${normalizedHint}`;
    const cacheKey = `${promptVersion}_${normalizedExpr}_${normalizedHint}`;

    if (analysisCache.has(cacheKey)) {
      const cached = analysisCache.get(cacheKey);
      if (
        cached &&
        Array.isArray(cached.examples) &&
        cached.examples.length >= 2 &&
        cached.examples[0]?.en &&
        Array.isArray(cached.collocations) &&
        cached.collocations.length > 0 &&
        cached.collocations[0]?.phrase
      ) {
        void recordAiRequestLog({
          endpoint: "analyze-expression",
          modelUsed: "memory-cache",
          cacheHit: true,
          status: "success",
          httpStatus: 200,
          latencyMs: Date.now() - startTime,
          visitorId,
        });
        return res.json({
          ...cached,
          _cacheHit: true,
          _quota: await getQuotaStatus({ userId, visitorId, ip }),
        });
      }
    }

    // Persistent cross-user dictionary cache (0 tokens & 0 quota deducted)
    const globalCached = await getGlobalCachedExpression(globalKey, promptVersion);
    if (
      globalCached &&
      Array.isArray(globalCached.examples) &&
      globalCached.examples.length >= 1 &&
      globalCached.examples[0]?.en
    ) {
      analysisCache.set(cacheKey, globalCached);
      void recordAiRequestLog({
        endpoint: "analyze-expression",
        modelUsed: "sqlite-global-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({
        ...globalCached,
        _cacheHit: true,
        _quota: await getQuotaStatus({ userId, visitorId, ip }),
      });
    }

    const quotaGate = await enforceAiQuotaOrRespond(req, res);
    if (!quotaGate.allowed) return;

    const prompt = `Analyze this English expression: "${expression}".
${contextHint ? `Context hint: ${contextHint}` : ""}

Act as an expert bilingual lexicographer (like the '不背单词' & Oxford/Collins editorial team).
Return comprehensive, high-impact native analysis in strictly structured JSON:
- expression: cleaned, canonical form
- phoneticUs: US IPA (e.g. /ˌkɔːl ɪt ə ˈdeɪ/)
- phoneticUk: UK IPA
- partOfSpeech: concise category (e.g. "口语习语", "短语动词", "形容词短语")
- chineseMeaning: accurate, concise Chinese translation (under 15 Chinese characters)
- englishDefinition: 1 clear, simple Oxford/Collins learner's English definition
- register: category tag, strictly either "日常生活" or "职场" (default to "日常生活" unless the expression is strictly corporate jargon)
- tags: array with either ["日常生活"] or ["职场"]
- level: CEFR (e.g. "A2", "B1", "B2", "C1", "C2")
- nuance: 2-3 sentence Chinese explanation of WHEN and WHY native speakers use this expression in everyday life, tone, emotion, and subtle differences
- collocations: 2-3 high-frequency everyday collocations, each MUST be an object with keys "phrase" and "translation", e.g. [{"phrase": "...", "translation": "..."}]
- examples: Provide 2 vivid, most high-frequency EVERYDAY LIFE scenarios where native speakers actually say "${expression}" in daily life (e.g. hanging out with friends, weekend trips, dining/coffee, shopping, family/home life, pets, weather, or fitness). STRICT RULE: DO NOT generate corporate, coding, meeting, finance, or office examples unless the user's Context hint explicitly requests workplace. Each scenario MUST be an object with:
  * "scene": specific daily-life scene tag in format "[生活场景 / 具体情境]" (e.g. "[朋友聚会 / 周末约饭]", "[居家生活 / 晚间放松]", "[出门旅行 / 突发状况]")
  * "scenarioDescription": 1 concise sentence in Chinese explaining when/why native speakers use it in this everyday life situation (e.g. "周末在家大扫除或逛街走累了，轻松提议今天就先到这儿去休息时")
  * "en": an authentic, natural, spoken/conversational English sentence demonstrating natural usage in that exact everyday life scenario
  * "zh": accurate, natural Chinese translation
  * "zhHighlight": the exact contiguous Chinese substring copied verbatim from "zh" that corresponds to "${expression}" (e.g. if "zh" is "今天先到这儿吧，点份外卖", "zhHighlight" is "今天先到这儿吧")
- memoryHook: 1 memorable mnemonic hook or visual origin`;

    const { response, modelUsed } = await generateContentWithRetryAndFallback({
      contents: prompt,
      config: {
        responseMimeType: "application/json",
      },
    });

    const parsed = JSON.parse(extractJsonText(response.text));
    const usage = extractTokenUsage(response);

    // Normalize collocations
    parsed.collocations = (Array.isArray(parsed.collocations) ? parsed.collocations : []).map((item: any) => {
      if (typeof item === 'string') {
        const parenMatch = item.match(/^(.*?)\s*[\(（](.*?)[\)）]\s*$/);
        if (parenMatch) {
          return { phrase: parenMatch[1].trim(), translation: parenMatch[2].trim() };
        }
        const dashMatch = item.split(/\s*[-–—:]\s*/);
        if (dashMatch.length > 1) {
          return { phrase: dashMatch[0].trim(), translation: dashMatch.slice(1).join(' ').trim() };
        }
        return { phrase: item.trim(), translation: '' };
      }
      return {
        phrase: item?.phrase || item?.collocation || item?.en || '',
        translation: item?.translation || item?.chinese || item?.zh || item?.meaning || '',
        note: item?.note || '',
      };
    }).filter((c: any) => c.phrase);

    if (parsed.collocations.length === 0) {
      parsed.collocations = [
        { phrase: `use "${expression}" naturally`, translation: '自然地运用该表达' },
        { phrase: `master "${expression}"`, translation: '熟练掌握该用法' },
      ];
    }

    // Normalize examples with 2 highest-frequency typical application scenarios
    parsed.examples = (Array.isArray(parsed.examples) ? parsed.examples : []).map((eg: any) => {
      if (typeof eg === 'string') {
        const parenMatch = eg.match(/^(.*?)\s*[\(（](.*?)[\)）]\s*$/);
        if (parenMatch) {
          return { en: parenMatch[1].trim(), zh: parenMatch[2].trim(), scene: '真实语境', scenarioDescription: '' };
        }
        return { en: eg.trim(), zh: '', scene: '真实语境', scenarioDescription: '' };
      }
      const zhText = eg?.zh || eg?.chinese || eg?.translation || eg?.meaning || '';
      const rawZhHighlight = typeof eg?.zhHighlight === 'string' ? eg.zhHighlight.trim() : '';
      return {
        en: eg?.en || eg?.sentence || eg?.english || eg?.example || '',
        zh: zhText,
        zhHighlight: rawZhHighlight && zhText.includes(rawZhHighlight) ? rawZhHighlight : '',
        scene: eg?.scene || eg?.category || eg?.tag || '真实语境',
        scenarioDescription: eg?.scenarioDescription || eg?.description || eg?.context || '',
      };
    }).filter((e: any) => e.en).slice(0, 2);

    if (parsed.examples.length === 0) {
      parsed.examples = [
        {
          scene: '[日常社交 / 随性闲聊]',
          scenarioDescription: '在非正式随性交流中自然运用',
          en: `Native speakers often say "${expression}" in casual conversations.`,
          zh: `母语者常在日常随性对话中使用 "${expression}"。`,
        },
      ];
    }

    // Ensure register is strictly '职场' or '日常生活'
    const regStr = String(parsed.register || '').toLowerCase();
    if (regStr.includes('职场') || regStr.includes('工作') || regStr.includes('商务') || regStr.includes('办公') || regStr.includes('面试')) {
      parsed.register = '职场';
      parsed.tags = ['职场'];
    } else {
      parsed.register = '日常生活';
      parsed.tags = ['日常生活'];
    }

    // Ensure nuance exists
    if (!parsed.nuance || typeof parsed.nuance !== 'string') {
      parsed.nuance = `该表达常用于母语者日常高频对话中，相比字面直译更加生动纯正，能够准确传递特定的语气与情感色彩。`;
    }

    analysisCache.set(cacheKey, parsed);
    void saveGlobalCachedExpression(globalKey, promptVersion, parsed);
    if (!normalizedHint && typeof parsed.expression === "string") {
      const canonicalExpr = parsed.expression.toLowerCase().trim().replace(/\s+/g, " ");
      if (canonicalExpr && canonicalExpr !== normalizedExpr) {
        const canonicalGlobalKey = `${canonicalExpr}:::`;
        const canonicalCacheKey = `${promptVersion}_${canonicalExpr}_`;
        analysisCache.set(canonicalCacheKey, parsed);
        void saveGlobalCachedExpression(canonicalGlobalKey, promptVersion, parsed);
      }
    }
    const updatedQuota = await consumeAiQuota({
      userId: quotaGate.userId,
      visitorId: quotaGate.visitorId,
      ip: quotaGate.ip,
    });
    recordAiRequestLog({
      endpoint: "analyze-expression",
      modelUsed,
      cacheHit: false,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      visitorId,
    });
    return res.json({ ...parsed, _cacheHit: false, _quota: updatedQuota });
  } catch (error: any) {
    console.error("Error analyzing expression:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "analyze-expression",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({ error: friendlyError });
  }
});

// Endpoint: Generate vivid everyday-life inspiration scenarios with optional English keyword hints
app.post("/api/generate-scenarios", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { expression, chineseMeaning } = req.body || {};
    if (!expression || typeof expression !== "string" || !expression.trim()) {
      return res.status(400).json({ error: "Missing expression" });
    }

    const cleanExpr = expression.trim().slice(0, 120);
    const cleanMeaning =
      typeof chineseMeaning === "string" ? chineseMeaning.trim().slice(0, 100) : "";
    const cacheKey = `v3_hints_${cleanExpr.toLowerCase()}:::${cleanMeaning.toLowerCase()}`;

    if (scenariosCache.has(cacheKey)) {
      const cached = scenariosCache.get(cacheKey) || [];
      recordAiRequestLog({
        endpoint: "generate-scenarios",
        modelUsed: "memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({
        scenarios: cached.map((i) => i.text),
        items: cached,
        _cacheHit: true,
      });
    }

    // Persistent cross-user scenarios cache (0 Token & 0 Quota)
    const dbCached = await getCachedScenarios(cacheKey);
    if (dbCached && dbCached.length > 0) {
      scenariosCache.set(cacheKey, dbCached);
      recordAiRequestLog({
        endpoint: "generate-scenarios",
        modelUsed: "db-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({
        scenarios: dbCached.map((i: any) => i.text),
        items: dbCached,
        _cacheHit: true,
      });
    }

    // Cache miss shares main AI quota (10/day + paid credits)
    const quotaGate = await enforceAiQuotaOrRespond(req, res);
    if (!quotaGate.allowed) return;

    const prompt = `Generate 4 vivid, concrete, EASY-TO-WRITE EVERYDAY LIFE inspiration items in Chinese to help a learner make up their OWN sentence using the English expression "${cleanExpr}"${cleanMeaning ? ` (meaning: "${cleanMeaning}")` : ""}.

STRICT RULES:
- Keep every scenario relatable and easy to express with simple everyday vocabulary (avoid obscure jargon or overly complicated plots).
- For each item return:
  1. "text": Chinese life-scene prompt in format "[具体生活场景]：1句生动具体的生活画面" (18-40 Chinese characters). NEVER write generic instructions like "请在真实场景中用xxx写一个句子".
  2. "keywords": 3 short, practical English helper words/phrases for the supporting context of that scene (e.g. ["dream offer", "all day", "couldn't believe it"]). Do NOT repeat "${cleanExpr}" itself as a keyword.
  3. "starter": 1 very short English sentence starter skeleton using "..." to help the learner get started without giving away a full sentence (e.g. "I just got ... and now I'm ...").

Return strictly JSON matching the schema.`;

    const { response, modelUsed } = await generateContentWithRetryAndFallback({
      tier: "lite",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  keywords: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  starter: { type: Type.STRING },
                },
                required: ["text", "keywords", "starter"],
              },
            },
          },
          required: ["items"],
        },
      },
    });

    const parsed = JSON.parse(extractJsonText(response.text));
    const usage = extractTokenUsage(response);
    const cleanItems = Array.isArray(parsed?.items)
      ? parsed.items
          .map((item: any) => ({
            text: String(item?.text || "").trim(),
            keywords: Array.isArray(item?.keywords)
              ? item.keywords
                  .map((k: any) => String(k || "").trim())
                  .filter((k: string) => k.length > 0 && k.length <= 40)
                  .slice(0, 3)
              : [],
            starter: String(item?.starter || "").trim().slice(0, 120),
          }))
          .filter(
            (item: any) =>
              item.text.length >= 10 && !item.text.includes("请在真实场景中用")
          )
          .slice(0, 4)
      : [];

    if (cleanItems.length > 0) {
      scenariosCache.set(cacheKey, cleanItems);
      void saveCachedScenarios(cacheKey, cleanExpr, cleanItems);
    }

    const updatedQuota = await consumeAiQuota({
      userId: quotaGate.userId,
      visitorId: quotaGate.visitorId,
      ip: quotaGate.ip,
    });

    recordAiRequestLog({
      endpoint: "generate-scenarios",
      modelUsed,
      cacheHit: false,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      visitorId,
    });
    return res.json({
      scenarios: cleanItems.map((i: any) => i.text),
      items: cleanItems,
      _cacheHit: false,
      _quota: updatedQuota,
    });
  } catch (error: any) {
    console.error("Error generating scenarios:", error);
    recordAiRequestLog({
      endpoint: "generate-scenarios",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 500,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || "Failed to generate scenarios",
      visitorId,
    });
    return res.status(500).json({ error: "Failed to generate scenarios" });
  }
});

// Endpoint: Deep sentence word-by-word breakdown, phonetics, and contextual definitions
app.post("/api/analyze-sentence-words", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { sentence, expression, translationHint } = req.body;
    if (!sentence || typeof sentence !== "string") {
      return res.status(400).json({ error: "Missing or invalid sentence" });
    }

    const cacheKey = `v1_sent_${sentence.toLowerCase().trim()}:::${(expression || "").toLowerCase().trim()}`;
    if (sentenceWordsCache.has(cacheKey)) {
      recordAiRequestLog({
        endpoint: "analyze-sentence-words",
        modelUsed: "memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({ ...sentenceWordsCache.get(cacheKey), _cacheHit: true });
    }

    // Persistent cross-user sentence breakdown cache (0 Token & 0 Quota)
    const dbCachedSentence = await getCachedSentenceWords(cacheKey);
    if (dbCachedSentence) {
      sentenceWordsCache.set(cacheKey, dbCachedSentence);
      recordAiRequestLog({
        endpoint: "analyze-sentence-words",
        modelUsed: "db-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({ ...dbCachedSentence, _cacheHit: true });
    }

    // Cache miss shares main AI quota (10/day + paid credits)
    const quotaGate = await enforceAiQuotaOrRespond(req, res);
    if (!quotaGate.allowed) return;

    const safeSentence = sentence.replace(/"/g, '\\"');
    const prompt = `Analyze this English sentence for an English language learner:
Sentence: "${safeSentence}"
${expression ? `Target Expression: "${expression}"` : ""}
${translationHint ? `Reference Translation: "${translationHint}"` : ""}

Act as an expert bilingual lexicographer (Oxford/Collins & 不背单词).
Provide a structured linguistic and phonetic breakdown in strict JSON:
{
  "sentence": "${safeSentence}",
  "translation": "Accurate, natural Chinese translation of this sentence",
  "tokens": [
    {
      "word": "word as appears in sentence",
      "lemma": "dictionary base form (e.g. troubleshoot)",
      "phonetic": "US IPA phonetic (e.g. /ˈtrʌbəlˌʃuːtɪŋ/)",
      "partOfSpeech": "e.g. v. / n. / adj. / phr. / adv.",
      "meaning": "accurate concise Chinese meaning in THIS specific context",
      "isTarget": true
    }
  ],
  "keyPhrases": [
    {
      "phrase": "e.g. six hours straight",
      "meaning": "e.g. 连续6个小时整"
    }
  ],
  "grammarBreakdown": "1-2 sentences in Chinese explaining key grammar/sentence structure",
  "nuanceNote": "1-2 sentences in Chinese explaining why native speakers choose this wording, tone, and practical communicative effect"
}`;

    const { response, modelUsed } = await generateContentWithRetryAndFallback({
      tier: "lite",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
      },
    });

    const parsed = JSON.parse(extractJsonText(response.text));
    const usage = extractTokenUsage(response);

    // Defensive formatting
    if (!Array.isArray(parsed.tokens)) {
      parsed.tokens = [];
    }
    if (!Array.isArray(parsed.keyPhrases)) {
      parsed.keyPhrases = [];
    }
    if (!parsed.translation) {
      parsed.translation = translationHint || "";
    }

    sentenceWordsCache.set(cacheKey, parsed);
    void saveCachedSentenceWords(cacheKey, sentence, parsed);

    const updatedQuota = await consumeAiQuota({
      userId: quotaGate.userId,
      visitorId: quotaGate.visitorId,
      ip: quotaGate.ip,
    });

    recordAiRequestLog({
      endpoint: "analyze-sentence-words",
      modelUsed,
      cacheHit: false,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      visitorId,
    });
    return res.json({ ...parsed, _cacheHit: false, _quota: updatedQuota });
  } catch (error: any) {
    console.error("Error analyzing sentence words:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "analyze-sentence-words",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({ error: friendlyError });
  }
});

// In-flight deduplication maps so speculative prefetch + user click share ONE single Gemini call
const inFlightWordLookup = new Map<string, Promise<{ parsed: any; modelUsed: string; usage: ReturnType<typeof extractTokenUsage> }>>();
const inFlightAlignHighlight = new Map<
  string,
  Promise<{
    valid: string;
    modelUsed: string;
    usage: { promptTokens: number; outputTokens: number; totalTokens: number };
  }>
>();
// Lightweight bilingual highlight alignment cache (quota-exempt, for existing paraphrased cards)
const alignHighlightCache = new Map<string, string>();

// Endpoint: Fast dictionary lookup for word selection (Daily English Listening style popover)
app.post("/api/lookup-word", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { word, sentenceContext, sentenceTranslation } = req.body;
    if (!word || typeof word !== "string") {
      return res.status(400).json({ error: "Missing or invalid word" });
    }

    const cleanWord = word
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "")
      .replace(/\s+/g, " ")
      .slice(0, 80);
    if (!cleanWord) {
      return res.status(400).json({ error: "Invalid word" });
    }

    const cleanContext =
      typeof sentenceContext === "string" ? sentenceContext.trim().slice(0, 240) : "";
    const cleanTranslation =
      typeof sentenceTranslation === "string" ? sentenceTranslation.trim().slice(0, 240) : "";

    const cacheKey = `v2:::${cleanWord.toLowerCase()}:::${cleanContext.toLowerCase().slice(0, 80)}:::${cleanTranslation.slice(0, 60)}`;

    // 1. Hot in-memory cache (<1ms)
    if (wordLookupCache.has(cacheKey)) {
      recordAiRequestLog({
        endpoint: "lookup-word",
        modelUsed: "memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json(wordLookupCache.get(cacheKey));
    }

    // 2. Persistent cross-user DB cache
    const persisted = await getCachedWordLookup(cacheKey);
    if (persisted) {
      wordLookupCache.set(cacheKey, persisted);
      if (cleanTranslation && typeof persisted.zhHighlight === "string" && persisted.zhHighlight) {
        alignHighlightCache.set(`${cleanWord.toLowerCase()}:::${cleanTranslation}`, persisted.zhHighlight);
      }
      recordAiRequestLog({
        endpoint: "lookup-word",
        modelUsed: "sqlite-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json(persisted);
    }

    // 3. Coalesce concurrent requests & enforce #7 assist anti-abuse / paid quota on live miss
    let pending = inFlightWordLookup.get(cacheKey);
    const isCreator = !pending;
    let assistUserId: string | null = null;
    const clientIp = getClientIp(req);

    if (!pending) {
      assistUserId = await getOptionalUserId(req);
      const assistCheck = await checkCanConsumeAssistQuota({
        userId: assistUserId,
        visitorId,
        ip: clientIp,
      });
      if (!assistCheck.allowed) {
        return res.status(429).json({
          error: assistCheck.error,
          code: assistCheck.code,
          quota: assistCheck.quota,
        });
      }

      const isPhrase = cleanWord.includes(" ");
      const prompt = `Concise authoritative EN-ZH dictionary lookup for "${cleanWord}"${
        cleanContext ? ` in sentence: "${cleanContext}"` : ""
      }${cleanTranslation ? ` (ZH translation: "${cleanTranslation}")` : ""}.
Keep every field ultra-concise for fast rendering:
- contextualMeaning: accurate short Chinese meaning in this context (<=12 chars)
- definitions: 1 to 2 core definitions (short Chinese meaning + brief enDef on the 1st only)
- commonPhrases: 2 high-frequency collocations with short Chinese meanings
- inflections: ${isPhrase ? '""' : 'brief key forms if irregular/helpful, else ""'}${
        cleanTranslation
          ? `\n- zhHighlight: exact contiguous substring copied VERBATIM from "${cleanTranslation}" matching "${cleanWord}" (1-10 Chinese chars, no punctuation; "" if none)`
          : '\n- zhHighlight: ""'
      }`;

      pending = (async () => {
        const { response, modelUsed } = await generateContentWithRetryAndFallback({
          contents: prompt,
          tier: "lite",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                word: { type: Type.STRING },
                lemma: { type: Type.STRING },
                phoneticUs: { type: Type.STRING },
                phoneticUk: { type: Type.STRING },
                partOfSpeech: { type: Type.STRING },
                contextualMeaning: { type: Type.STRING },
                zhHighlight: { type: Type.STRING },
                definitions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      pos: { type: Type.STRING },
                      meaning: { type: Type.STRING },
                      enDef: { type: Type.STRING },
                    },
                    required: ["pos", "meaning"],
                  },
                },
                commonPhrases: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      phrase: { type: Type.STRING },
                      meaning: { type: Type.STRING },
                    },
                    required: ["phrase", "meaning"],
                  },
                },
                inflections: { type: Type.STRING },
              },
              required: [
                "word",
                "lemma",
                "phoneticUs",
                "partOfSpeech",
                "contextualMeaning",
                "definitions",
                "commonPhrases",
              ],
            },
          },
        });

        const parsed = JSON.parse(extractJsonText(response.text));
        const usage = extractTokenUsage(response);
        if (!parsed.word) parsed.word = cleanWord;
        if (!parsed.lemma) parsed.lemma = cleanWord;
        if (!Array.isArray(parsed.definitions)) parsed.definitions = [];
        if (!Array.isArray(parsed.commonPhrases)) parsed.commonPhrases = [];

        const rawZhHighlight =
          typeof parsed.zhHighlight === "string"
            ? parsed.zhHighlight
                .trim()
                .replace(/^[，。！？、；：“”"' ]+|[，。！？、；：“”"' ]+$/g, "")
            : "";
        parsed.zhHighlight =
          cleanTranslation && rawZhHighlight && cleanTranslation.includes(rawZhHighlight)
            ? rawZhHighlight
            : "";

        if (cleanTranslation) {
          const alignKey = `${cleanWord.toLowerCase()}:::${cleanTranslation}`;
          alignHighlightCache.set(alignKey, parsed.zhHighlight);
          void saveCachedAlignHighlight(alignKey, parsed.zhHighlight);
        }

        wordLookupCache.set(cacheKey, parsed);
        void saveCachedWordLookup(cacheKey, cleanWord, parsed);
        return { parsed, modelUsed, usage };
      })().finally(() => {
        inFlightWordLookup.delete(cacheKey);
      });

      inFlightWordLookup.set(cacheKey, pending);
    }

    const { parsed, modelUsed, usage } = await pending;
    const updatedQuota = isCreator
      ? await consumeAssistQuota({
          userId: assistUserId,
          visitorId,
          ip: clientIp,
        })
      : undefined;

    recordAiRequestLog({
      endpoint: "lookup-word",
      modelUsed: isCreator ? modelUsed : "in-flight-coalesced",
      cacheHit: !isCreator,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: isCreator ? usage.promptTokens : 0,
      outputTokens: isCreator ? usage.outputTokens : 0,
      totalTokens: isCreator ? usage.totalTokens : 0,
      visitorId,
    });
    return res.json(updatedQuota ? { ...parsed, _quota: updatedQuota } : parsed);
  } catch (error: any) {
    console.error("Error looking up word:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "lookup-word",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({ error: friendlyError });
  }
});

app.post("/api/align-highlight", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { expression, en, zh } = req.body || {};
    if (
      typeof expression !== "string" ||
      typeof zh !== "string" ||
      !expression.trim() ||
      !zh.trim()
    ) {
      return res.status(400).json({ error: "Missing expression or zh" });
    }

    const cleanExpr = expression.trim().slice(0, 100);
    const cleanEn = typeof en === "string" ? en.trim().slice(0, 300) : "";
    const cleanZh = zh.trim().slice(0, 300);
    const cacheKey = `${cleanExpr.toLowerCase()}:::${cleanZh}`;

    // 1. Hot in-memory cache (0 token, 0 quota)
    if (alignHighlightCache.has(cacheKey)) {
      recordAiRequestLog({
        endpoint: "align-highlight",
        modelUsed: "memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({ zhHighlight: alignHighlightCache.get(cacheKey) || "" });
    }

    // 2. Persistent cross-user DB cache (0 token, 0 quota)
    const persistedHighlight = await getCachedAlignHighlight(cacheKey);
    if (persistedHighlight !== null) {
      alignHighlightCache.set(cacheKey, persistedHighlight);
      recordAiRequestLog({
        endpoint: "align-highlight",
        modelUsed: "sqlite-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({ zhHighlight: persistedHighlight });
    }

    let pending = inFlightAlignHighlight.get(cacheKey);
    const isCreator = !pending;
    let assistUserId: string | null = null;
    const clientIp = getClientIp(req);

    if (!pending) {
      assistUserId = await getOptionalUserId(req);
      const assistCheck = await checkCanConsumeAssistQuota({
        userId: assistUserId,
        visitorId,
        ip: clientIp,
      });
      if (!assistCheck.allowed) {
        return res.status(429).json({
          error: assistCheck.error,
          code: assistCheck.code,
          quota: assistCheck.quota,
        });
      }

      const prompt = `Extract the EXACT contiguous Chinese substring from "${cleanZh}" matching "${cleanExpr}" in "${cleanEn}".
Copy verbatim (1-10 chars, no trailing punctuation), or "" if none.`;

      pending = (async () => {
        const { response, modelUsed } = await generateContentWithRetryAndFallback({
          contents: prompt,
          tier: "lite",
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                zhHighlight: { type: Type.STRING },
              },
              required: ["zhHighlight"],
            },
          },
        });

        const parsed = JSON.parse(extractJsonText(response.text));
        const usage = extractTokenUsage(response);
        const candidate =
          typeof parsed?.zhHighlight === "string"
            ? parsed.zhHighlight
                .trim()
                .replace(/^[，。！？、；：“”"' ]+|[，。！？、；：“”"' ]+$/g, "")
            : "";
        const valid = candidate && cleanZh.includes(candidate) ? candidate : "";
        alignHighlightCache.set(cacheKey, valid);
        void saveCachedAlignHighlight(cacheKey, valid);
        return { valid, modelUsed, usage };
      })().finally(() => {
        inFlightAlignHighlight.delete(cacheKey);
      });

      inFlightAlignHighlight.set(cacheKey, pending);
    }

    const { valid, modelUsed, usage } = await pending;
    const updatedQuota = isCreator
      ? await consumeAssistQuota({
          userId: assistUserId,
          visitorId,
          ip: clientIp,
        })
      : undefined;

    recordAiRequestLog({
      endpoint: "align-highlight",
      modelUsed: isCreator ? modelUsed : "in-flight-coalesced",
      cacheHit: !isCreator,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: isCreator ? usage.promptTokens : 0,
      outputTokens: isCreator ? usage.outputTokens : 0,
      totalTokens: isCreator ? usage.totalTokens : 0,
      visitorId,
    });

    return res.json(
      updatedQuota ? { zhHighlight: valid, _quota: updatedQuota } : { zhHighlight: valid }
    );
  } catch (err) {
    console.warn("Align highlight warning:", err);
    return res.json({ zhHighlight: "" });
  }
});

// Persistent disk cache directory for natural TTS audio (MP3) — uses writable /tmp in production Cloud Run
const TTS_CACHE_DIR = process.env.TTS_CACHE_DIR
  ? path.resolve(process.env.TTS_CACHE_DIR)
  : process.env.NODE_ENV === "production"
  ? path.resolve("/tmp", "nativeflow-tts-cache")
  : path.resolve(process.cwd(), "data", "tts-cache");
try {
  fs.mkdirSync(TTS_CACHE_DIR, { recursive: true });
} catch {
  // ignore if read-only fs; memory cache still works
}

const inFlightTts = new Map<string, Promise<{ audio: string; provider: string } | null>>();

function saveTtsToCaches(cacheKey: string, diskPath: string, base64Audio: string): void {
  if (ttsCache.size >= 300) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey) ttsCache.delete(oldestKey);
  }
  ttsCache.set(cacheKey, base64Audio);
  try {
    fs.writeFileSync(diskPath, Buffer.from(base64Audio, "base64"));
  } catch {
    // ignore disk write issues
  }
}

async function fetchHumanDictionaryAudio(
  text: string,
  accent: "us" | "uk"
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    // type=1: British English (UK), type=2: American English (US)
    const voiceType = accent === "uk" ? 1 : 2;
    const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${voiceType}`;
    const resp = await fetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; NativeFlow/1.0)",
      },
    });
    if (!resp.ok) return null;
    const contentType = resp.headers.get("content-type") || "";
    if (!contentType.includes("audio") && !contentType.includes("mpeg")) {
      return null;
    }
    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength < 1200 || arrayBuf.byteLength > 500_000) {
      return null;
    }
    return Buffer.from(arrayBuf).toString("base64");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function synthesizeEdgeNeuralTts(
  text: string,
  accent: "us" | "uk"
): Promise<string | null> {
  const neuralVoice = accent === "uk" ? "en-GB-SoniaNeural" : "en-US-AvaMultilingualNeural";
  const tts = new MsEdgeTTS();
  try {
    const audioBuffer = await withTimeout(
      (async () => {
        await tts.setMetadata(neuralVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
        const safeText = text
          .replace(/&/g, " and ")
          .replace(/[<>]/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const { audioStream } = tts.toStream(safeText || text);
        const chunks: Buffer[] = [];
        for await (const chunk of audioStream) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      })(),
      8000,
      "Neural TTS request timed out"
    );
    if (!audioBuffer || audioBuffer.length < 800) return null;
    return audioBuffer.toString("base64");
  } catch {
    return null;
  } finally {
    try {
      tts.close();
    } catch {
      // ignore close errors
    }
  }
}

// Endpoint: Natural English TTS (Human US/UK Dictionary Audio + Microsoft Neural TTS + Persistent Disk Cache)
app.post("/api/tts", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const { text, accent: rawAccent = "us" } = req.body || {};
    if (!text || typeof text !== "string") {
      return res.status(400).json({ error: "Missing or invalid text" });
    }

    const cleanText = text.trim().slice(0, 600);
    if (!cleanText) {
      return res.status(400).json({ error: "Empty text" });
    }

    const accent: "us" | "uk" = rawAccent === "uk" ? "uk" : "us";
    const cacheKey = `${accent}_${cleanText.toLowerCase()}`;
    const cacheHash = crypto.createHash("sha256").update(cacheKey).digest("hex");
    const diskPath = path.join(TTS_CACHE_DIR, `${cacheHash}.mp3`);

    // Layer 1: In-memory cache
    if (ttsCache.has(cacheKey)) {
      recordAiRequestLog({
        endpoint: "tts",
        modelUsed: "tts-memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({ audio: ttsCache.get(cacheKey), format: "audio/mpeg", provider: "cache" });
    }

    // Layer 2: Persistent disk cache (survives restarts)
    if (fs.existsSync(diskPath)) {
      try {
        const diskBuf = fs.readFileSync(diskPath);
        if (diskBuf.length >= 800) {
          const base64Audio = diskBuf.toString("base64");
          if (ttsCache.size >= 300) {
            const oldestKey = ttsCache.keys().next().value;
            if (oldestKey) ttsCache.delete(oldestKey);
          }
          ttsCache.set(cacheKey, base64Audio);
          recordAiRequestLog({
            endpoint: "tts",
            modelUsed: "tts-disk-cache",
            cacheHit: true,
            status: "success",
            httpStatus: 200,
            latencyMs: Date.now() - startTime,
            visitorId,
          });
          return res.json({ audio: base64Audio, format: "audio/mpeg", provider: "disk-cache" });
        }
      } catch {
        // fall through to synthesize
      }
    }

    // Deduplicate concurrent identical requests
    let pending = inFlightTts.get(cacheKey);
    if (!pending) {
      pending = (async () => {
        const wordCount = cleanText.split(/\s+/).filter(Boolean).length;
        const isShortDictionaryTerm =
          wordCount <= 3 &&
          cleanText.length <= 35 &&
          /^[A-Za-z][A-Za-z\s'’-]*$/.test(cleanText);

        // Tier 1: Real human US/UK dictionary audio for words & short idioms
        if (isShortDictionaryTerm) {
          const dictAudio = await fetchHumanDictionaryAudio(cleanText, accent);
          if (dictAudio) {
            return { audio: dictAudio, provider: `human-dict-${accent}` };
          }
        }

        // Tier 2: Microsoft Neural TTS (AvaMultilingualNeural US / SoniaNeural UK) for natural sentences & fallback
        const neuralAudio = await synthesizeEdgeNeuralTts(cleanText, accent);
        if (neuralAudio) {
          return {
            audio: neuralAudio,
            provider: accent === "uk" ? "edge-en-GB-SoniaNeural" : "edge-en-US-AvaMultilingualNeural",
          };
        }

        // Tier 2b: If Neural TTS failed on a longer phrase, still try Youdao as secondary cloud fallback
        if (!isShortDictionaryTerm && cleanText.length <= 160) {
          const fallbackDictAudio = await fetchHumanDictionaryAudio(cleanText, accent);
          if (fallbackDictAudio) {
            return { audio: fallbackDictAudio, provider: `human-dict-${accent}` };
          }
        }

        return null;
      })();

      inFlightTts.set(cacheKey, pending);
      pending.finally(() => {
        inFlightTts.delete(cacheKey);
      });
    }

    const result = await pending;
    if (result?.audio) {
      saveTtsToCaches(cacheKey, diskPath, result.audio);
      recordAiRequestLog({
        endpoint: "tts",
        modelUsed: result.provider,
        cacheHit: false,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json({
        audio: result.audio,
        format: "audio/mpeg",
        provider: result.provider,
      });
    }

    // Tier 3: Emergency local browser voice fallback (HTTP 200, zero error noise)
    return res.json({ audio: null, fallback: "local" });
  } catch {
    return res.json({ audio: null, fallback: "local" });
  }
});

// Endpoint: Evaluate user sentence (supports true free-writing mode + legacy scenario check)
app.post("/api/evaluate-sentence", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const {
      expression,
      userSentence,
      scenarioChinese,
      scenarioDescription,
      referenceEnglish,
      mode,
      inspirationTopic,
    } = req.body;
    if (!expression || !userSentence) {
      return res.status(400).json({ error: "Missing expression or userSentence" });
    }

    const inputCheck = validateFreewriteSentence(String(userSentence));
    if (!inputCheck.valid) {
      return res.status(400).json({
        error: inputCheck.reason || "请输入完整的句子后再提交精批（本次未消耗点数）。",
        code: "INVALID_SENTENCE_INPUT",
      });
    }

    const isFreewrite = mode === "freewrite";
    const hasChineseMix = /[\u4e00-\u9fff]/.test(String(userSentence || ""));
    const cleanInspiration =
      typeof inspirationTopic === "string" ? inspirationTopic.trim().slice(0, 140) : "";

    const cacheKey = isFreewrite
      ? `v9_freewrite_${expression.toLowerCase().trim()}:::${userSentence.toLowerCase().trim()}:::${cleanInspiration.slice(0, 40)}`
      : `v9_complete_${expression.toLowerCase().trim()}:::${userSentence.toLowerCase().trim()}:::${(scenarioChinese || "").slice(0, 40)}:::${(referenceEnglish || "").slice(0, 40)}`;
    if (evaluationCache.has(cacheKey)) {
      recordAiRequestLog({
        endpoint: "evaluate-sentence",
        modelUsed: "memory-cache",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
      return res.json(evaluationCache.get(cacheKey));
    }

    const quotaGate = await enforceAiQuotaOrRespond(
      req,
      res,
      FREEWRITE_EVAL_POINT_COST
    );
    if (!quotaGate.allowed) return;

    const hasScenarioTarget =
      !isFreewrite &&
      Boolean(
        (scenarioChinese && String(scenarioChinese).trim()) ||
          (referenceEnglish && String(referenceEnglish).trim())
      );

    const prompt = isFreewrite
      ? `You are a world-class bilingual native English speaking and writing coach.
Target English expression to practice: "${expression}"
User's own original sentence: "${userSentence}"
${cleanInspiration ? `Optional inspiration topic shown to user (purely optional, user is free to write about ANYTHING): "${cleanInspiration}"` : ""}

TASK & GOAL:
This is TRUE FREE-WRITING PRACTICE (自由造句). The user is creating their OWN real-life sentence using "${expression}".
CRITICAL: Do NOT penalize the user for writing about any topic they choose, and do NOT expect them to match any textbook example or the optional inspiration topic!
${
  hasChineseMix
    ? `
MIXED CHINESE-ENGLISH INPUT SUPPORT (中英混写包容):
Notice that the user mixed some Chinese words into their English sentence because they got stuck on supporting vocabulary! This is EXPLICITLY ALLOWED and ENCOURAGED!
- Do NOT harshly penalize them or mark "isSentenceComplete": false just because they wrote a few supporting words in Chinese!
- If they used "${expression}" accurately within a complete thought, give an encouraging score (typically 76–88 depending on how well "${expression}" and the English parts fit).
- In "feedback", praise how they used "${expression}" AND explicitly teach the idiomatic English equivalents for every Chinese word/phrase they inserted (e.g. "「梦寐以求的」可以说 dream").
- In "nativeAlternative", you MUST seamlessly translate ALL Chinese words into natural, 100% pure English (ZERO Chinese characters in "nativeAlternative"!) while preserving their exact story and keeping "${expression}".`
    : ""
}

Evaluate ONLY these 3 dimensions:
1. TARGET EXPRESSION USAGE ("usesTargetExpression"):
- Check whether the user genuinely used "${expression}" (allowing natural tense, inflection, pronoun/object substitution like "ordering me around" for "order someone around") accurately in context.
- If they did NOT use "${expression}" at all, set "usesTargetExpression": false, explain kindly in Chinese in "feedback", and set score <= 60, status = "needs_work".

2. SENTENCE COMPLETENESS ("isSentenceComplete"):
- Check whether the user wrote a complete, meaningful sentence (not just an isolated fragment or pasting only "${expression}").
- If it is only a fragment/phrase without a complete thought, set "isSentenceComplete": false, add a short Chinese note in "missingParts", and set score <= 55, status = "needs_work".
- Otherwise set "isSentenceComplete": true and "missingParts": [].

3. GRAMMAR, NATURALNESS & NATIVE POLISH ("nativeAlternative"):
- Evaluate grammar, tense, collocations, and naturalness in Chinese in "feedback" (concise, warm, actionable, 2-3 sentences).
- In "nativeAlternative" (母语者地道润色版本):
  * MUST be 100% pure English (translate any mixed Chinese words seamlessly).
  * YOU MUST PRESERVE THE USER'S OWN STORY, MEANING, AND SUBJECT MATTER (never replace it with an unrelated textbook sentence).
  * YOU MUST KEEP AND USE THE EXACT TARGET EXPRESSION "${expression}" (natural grammatical conjugations & pronoun adaptations are allowed). NEVER replace it with a synonym.
  * If the user's sentence is already very natural and idiomatic, make only minimal polish or keep it close to their voice.
- In "alternativeAnalysis": 1 concise Chinese sentence explaining what makes the polished version sound even more native.

4. BILINGUAL TRANSLATION & HIGHLIGHT ALIGNMENT (for saving as the user's personal review card):
- "userZhTranslation": Natural, accurate Chinese translation of the user's submitted sentence "${userSentence}".
- "userZhHighlight": Exact contiguous Chinese substring copied VERBATIM from "userZhTranslation" corresponding to "${expression}" (or "" if "${expression}" was not used).
- "nativeZhTranslation": Natural, accurate Chinese translation of your "nativeAlternative".
- "nativeZhHighlight": Exact contiguous Chinese substring copied VERBATIM from "nativeZhTranslation" corresponding to "${expression}".

Return ONLY valid JSON matching the schema.`
      : `You are a world-class bilingual native English speaking and writing coach.
Target English expression to practice: "${expression}"
User's submitted input: "${userSentence}"
${scenarioChinese ? `Target Real-Life Chinese Meaning/Prompt (用户本应表达的完整意思): "${scenarioChinese}"` : ""}
${referenceEnglish ? `Reference Native Example Sentence (标准参考例句): "${referenceEnglish}"` : ""}
${scenarioDescription ? `Situational Background: "${scenarioDescription}"` : ""}

TASK & GOAL:
The user is practicing whether they can naturally recall and evoke "${expression}" in a real-life scenario: "我会不会在这个场景想到并用它？"

${
  hasScenarioTarget
    ? `1. STRICT COMPLETENESS CHECK AGAINST EXAMPLE & SCENARIO:
Compare the user's input semantically against BOTH the Target Chinese Meaning ("${scenarioChinese || ""}") and the Reference Native Example ("${referenceEnglish || ""}").
- Check if the user expressed the COMPLETE core meaning (all key clauses, cause/effect, conditions, subject/action, or details from the scenario) OR if they only typed a short fragment / isolated phrase (e.g. just "${expression}") or left out part of the scenario's meaning.
- If the user omitted part of the meaning or only wrote a fragment:
  * Set "isSentenceComplete": false.
  * List each omitted part specifically in Chinese in "missingParts" (e.g. ["缺少前提情境或动作背景", "漏掉了后半句的原因/结果"]).
  * Deduct points from "score":
    - Fragment / only typed the target phrase without a full sentence: score <= 55, status = "needs_work".
    - Missing a major clause or half the meaning: score between 55 and 74, status = "needs_work" or "minor_slip".
    - Missing a minor detail/modifier: score between 75 and 86, status = "minor_slip" or "natural".
  * Clearly point out the exact omissions in Chinese in "feedback".
- If the user conveyed the full meaning accurately (even using different valid wording or structure than the reference example):
  * Set "isSentenceComplete": true and "missingParts": [].`
    : `1. SENTENCE COMPLETENESS CHECK:
Check whether the user wrote a complete, meaningful sentence (not just an isolated fragment/word). If it is only an isolated fragment, set "isSentenceComplete": false, add a Chinese note in "missingParts", and deduct points (score <= 60).`
}

2. EXPRESSION & GRAMMAR CHECK:
Evaluate whether "${expression}" is used accurately and naturally ("usesTargetExpression"), along with grammar, tense, and collocations.

3. COMPLETE NATIVE POLISH ("nativeAlternative"):
CRITICAL INSTRUCTION - TARGET EXPRESSION MUST BE PRESERVED AND MEANING MUST BE COMPLETE:
- In "nativeAlternative" (母语者润色版本), YOU MUST KEEP AND USE THE EXACT TARGET EXPRESSION "${expression}" (natural grammatical conjugations like past tense, gerund, or 3rd-person singular are allowed).
- NEVER REPLACE OR SUBSTITUTE "${expression}" WITH ANY SYNONYM.
- If the user's sentence was incomplete or missed parts of the Chinese prompt/reference example, "nativeAlternative" MUST be a COMPLETE, natural native sentence that covers the FULL intended scenario meaning while preserving "${expression}".

4. BILINGUAL TRANSLATION & HIGHLIGHT ALIGNMENT:
- "userZhTranslation": Natural Chinese translation of "${userSentence}".
- "userZhHighlight": Exact contiguous Chinese substring copied VERBATIM from "userZhTranslation" corresponding to "${expression}".
- "nativeZhTranslation": Natural Chinese translation of "nativeAlternative".
- "nativeZhHighlight": Exact contiguous Chinese substring copied VERBATIM from "nativeZhTranslation" corresponding to "${expression}".

Return ONLY valid JSON matching the schema.`;

    const { response, modelUsed } = await generateContentWithRetryAndFallback({
      tier: "quality",
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            score: { type: Type.INTEGER },
            status: { type: Type.STRING },
            isGrammaticallyCorrect: { type: Type.BOOLEAN },
            isCollocationNatural: { type: Type.BOOLEAN },
            isSentenceComplete: { type: Type.BOOLEAN },
            usesTargetExpression: { type: Type.BOOLEAN },
            missingParts: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            feedback: { type: Type.STRING },
            nativeAlternative: { type: Type.STRING },
            alternativeAnalysis: { type: Type.STRING },
            praisePoints: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            userZhTranslation: { type: Type.STRING },
            userZhHighlight: { type: Type.STRING },
            nativeZhTranslation: { type: Type.STRING },
            nativeZhHighlight: { type: Type.STRING },
          },
          required: [
            "score",
            "status",
            "isGrammaticallyCorrect",
            "isCollocationNatural",
            "isSentenceComplete",
            "usesTargetExpression",
            "missingParts",
            "feedback",
            "nativeAlternative",
            "alternativeAnalysis",
            "praisePoints",
            "userZhTranslation",
            "userZhHighlight",
            "nativeZhTranslation",
            "nativeZhHighlight",
          ],
        },
      },
    });

    const parsed = JSON.parse(extractJsonText(response.text));
    const usage = extractTokenUsage(response);

    const validStatuses = new Set(["perfect", "natural", "minor_slip", "needs_work"]);
    const isComplete = typeof parsed.isSentenceComplete === "boolean" ? parsed.isSentenceComplete : true;
    const usesTargetExpression =
      typeof parsed.usesTargetExpression === "boolean" ? parsed.usesTargetExpression : true;
    const missingParts = Array.isArray(parsed.missingParts)
      ? parsed.missingParts.filter((item: any) => typeof item === "string" && item.trim().length > 0)
      : [];

    const rawScore = typeof parsed.score === "number" ? Math.max(0, Math.min(100, Math.round(parsed.score))) : 85;
    const computedStatus = validStatuses.has(parsed.status)
      ? parsed.status
      : rawScore >= 90
      ? "perfect"
      : rawScore >= 78
      ? "natural"
      : rawScore >= 65
      ? "minor_slip"
      : "needs_work";

    const userZhTranslation =
      typeof parsed.userZhTranslation === "string" ? parsed.userZhTranslation.trim() : "";
    const rawUserZhHighlight =
      typeof parsed.userZhHighlight === "string" ? parsed.userZhHighlight.trim() : "";
    const userZhHighlight =
      rawUserZhHighlight && userZhTranslation.includes(rawUserZhHighlight)
        ? rawUserZhHighlight
        : "";

    const nativeZhTranslation =
      typeof parsed.nativeZhTranslation === "string" ? parsed.nativeZhTranslation.trim() : "";
    const rawNativeZhHighlight =
      typeof parsed.nativeZhHighlight === "string" ? parsed.nativeZhHighlight.trim() : "";
    const nativeZhHighlight =
      rawNativeZhHighlight && nativeZhTranslation.includes(rawNativeZhHighlight)
        ? rawNativeZhHighlight
        : "";

    // Ensure fallback defaults so frontend never breaks
    const safeResult = {
      score: rawScore,
      status: computedStatus,
      isGrammaticallyCorrect: parsed.isGrammaticallyCorrect ?? true,
      isCollocationNatural: parsed.isCollocationNatural ?? true,
      isSentenceComplete: isComplete,
      usesTargetExpression,
      missingParts,
      feedback: parsed.feedback || "造句地道自然，用词准确契合语境。",
      nativeAlternative: parsed.nativeAlternative || referenceEnglish || userSentence,
      alternativeAnalysis: parsed.alternativeAnalysis || "母语者常用更加地道轻盈的口语搭配。",
      praisePoints: Array.isArray(parsed.praisePoints) && parsed.praisePoints.length > 0 ? parsed.praisePoints : ["积极产出练习"],
      userZhTranslation,
      userZhHighlight,
      nativeZhTranslation,
      nativeZhHighlight,
    };

    const usedFallbackModel = modelUsed !== "gemini-4-hydrogen";
    const actualPointsCharged = usedFallbackModel ? 1 : FREEWRITE_EVAL_POINT_COST;

    evaluationCache.set(cacheKey, safeResult);
    const updatedQuota = await consumeAiQuota({
      userId: quotaGate.userId,
      visitorId: quotaGate.visitorId,
      ip: quotaGate.ip,
      cost: actualPointsCharged,
    });
    recordAiRequestLog({
      endpoint: "evaluate-sentence",
      modelUsed,
      cacheHit: false,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: usage.promptTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      visitorId,
    });
    return res.json({
      ...safeResult,
      _pointsCharged: actualPointsCharged,
      _usedFallbackModel: usedFallbackModel,
      _quota: updatedQuota,
    });
  } catch (error: any) {
    console.error("Error evaluating sentence:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "evaluate-sentence",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({ error: friendlyError });
  }
});


// ============================================================================
// Closed-Beta Telemetry & Admin-Only Analytics API
// ============================================================================

app.post("/api/telemetry/event", (req: Request, res: Response) => {
  try {
    const { sessionId, visitorId, eventType, mode, cardId, meta } = req.body || {};
    if (
      typeof eventType !== "string" ||
      !ALLOWED_EVENT_TYPES.has(eventType as TelemetryEventType)
    ) {
      return res.status(400).json({ error: "Invalid eventType" });
    }
    if (typeof mode !== "string" || !ALLOWED_MODES.has(mode as TelemetryMode)) {
      return res.status(400).json({ error: "Invalid mode" });
    }
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return res.status(400).json({ error: "Missing sessionId" });
    }

    const resolvedVisitorId =
      (typeof visitorId === "string" && visitorId.trim()) ||
      getVisitorId(req) ||
      "anonymous";

    recordLearningEvent({
      sessionId,
      visitorId: resolvedVisitorId,
      eventType: eventType as TelemetryEventType,
      mode: mode as TelemetryMode,
      cardId: typeof cardId === "string" ? cardId : null,
      meta: meta && typeof meta === "object" && !Array.isArray(meta) ? meta : null,
    });

    return res.json({ ok: true });
  } catch (err) {
    console.error("Error recording telemetry event:", err);
    return res.status(500).json({ error: "Failed to record event" });
  }
});

const requireAdmin = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const token = getBearerToken(req);
    if (!(await verifyAdminSessionToken(token))) {
      return res.status(401).json({ error: "管理员身份未认证或已过期，请重新验证" });
    }
    return next();
  } catch (err) {
    return next(err);
  }
};

app.get("/api/admin/auth/status", async (req: Request, res: Response) => {
  try {
    const [status, authenticated] = await Promise.all([
      getAdminAuthStatus(),
      verifyAdminSessionToken(getBearerToken(req)),
    ]);
    return res.json({
      ...status,
      authenticated,
    });
  } catch (err) {
    console.error("Failed to check admin auth status:", err);
    return res.status(500).json({ error: "管理员状态查询失败" });
  }
});

app.post("/api/admin/auth/setup", async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const rateCheck = checkLoginRateLimit(clientIp);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: `尝试过于频繁，请在 ${rateCheck.retryAfterSeconds} 秒后重试`,
    });
  }

  try {
    const passcode = typeof req.body?.passcode === "string" ? req.body.passcode : "";
    const result = await claimInitialAdminPasscode(passcode);
    if (!result.ok) {
      recordFailedLoginAttempt(clientIp);
      return res.status(400).json({ error: result.error || "初始化失败" });
    }

    clearFailedLoginAttempts(clientIp);
    const session = await createAdminSession();
    return res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  } catch (err) {
    console.error("Admin setup error:", err);
    return res.status(500).json({ error: "初始化失败，请稍后重试" });
  }
});

app.post("/api/admin/auth/login", async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const rateCheck = checkLoginRateLimit(clientIp);
  if (!rateCheck.allowed) {
    return res.status(429).json({
      error: `尝试过于频繁，请在 ${rateCheck.retryAfterSeconds} 秒后重试`,
    });
  }

  try {
    const passcode = typeof req.body?.passcode === "string" ? req.body.passcode : "";
    if (!(await verifyAdminPasscode(passcode))) {
      recordFailedLoginAttempt(clientIp);
      return res.status(401).json({ error: "管理员口令不正确" });
    }

    clearFailedLoginAttempts(clientIp);
    const session = await createAdminSession();
    return res.json({ ok: true, token: session.token, expiresAt: session.expiresAt });
  } catch (err) {
    console.error("Admin login error:", err);
    return res.status(500).json({ error: "登录失败，请稍后重试" });
  }
});

app.post("/api/admin/auth/logout", async (req: Request, res: Response) => {
  try {
    await revokeAdminSessionToken(getBearerToken(req));
  } catch {
    // ignore revoke errors
  }
  return res.json({ ok: true });
});

const VALID_RANGES = new Set<AnalyticsRange>(["today", "7d", "30d", "all"]);

app.get("/api/admin/analytics/overview", requireAdmin, async (req: Request, res: Response) => {
  try {
    const rawRange = String(req.query.range || "7d") as AnalyticsRange;
    const range: AnalyticsRange = VALID_RANGES.has(rawRange) ? rawRange : "7d";
    const overview = await getAnalyticsOverview(range);
    return res.json(overview);
  } catch (err) {
    console.error("Failed to query analytics overview:", err);
    return res.status(500).json({ error: "统计数据查询失败" });
  }
});

app.get("/api/admin/analytics/logs", requireAdmin, async (req: Request, res: Response) => {
  try {
    const rawRange = String(req.query.range || "7d") as AnalyticsRange;
    const range: AnalyticsRange = VALID_RANGES.has(rawRange) ? rawRange : "7d";
    const endpoint = typeof req.query.endpoint === "string" ? req.query.endpoint : "all";
    const rawStatus = String(req.query.status || "all");
    const status =
      rawStatus === "success" || rawStatus === "error" ? rawStatus : "all";
    const rawCache = String(req.query.cache || "all");
    const cacheFilter =
      rawCache === "live" || rawCache === "cache" ? rawCache : "all";
    const limit = Number(req.query.limit) || 100;

    const logs = await getAiRequestLogs({
      range,
      endpoint,
      status,
      cacheFilter,
      limit,
    });
    return res.json({ logs });
  } catch (err) {
    console.error("Failed to query AI request logs:", err);
    return res.status(500).json({ error: "请求流水查询失败" });
  }
});

// ============================================================================
// MVP Closed-Beta Auth, Quota, Cloud Cards Sync & Admin Beta Management API
// ============================================================================

app.get("/api/auth/me", async (req: Request, res: Response) => {
  try {
    const userId = await getOptionalUserId(req);
    const visitorId = getVisitorId(req);
    const ip = getClientIp(req);
    const user = userId ? await getUserById(userId) : null;
    const quota = await getQuotaStatus({ userId: user?.id || null, visitorId, ip });
    return res.json({ user, quota });
  } catch (err) {
    console.error("Error in /api/auth/me:", err);
    return res.status(500).json({ error: "获取账户状态失败" });
  }
});

app.post("/api/auth/register", async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const rate = checkAuthRateLimit(clientIp);
  if (!rate.allowed) {
    return res.status(429).json({
      error: `尝试过于频繁，请在 ${rate.retryAfterSeconds} 秒后重试`,
    });
  }

  try {
    const { email, name, password, avatar, inviteCode } = req.body || {};
    const result = await registerBetaUser({
      email: typeof email === "string" ? email : "",
      name: typeof name === "string" ? name : "",
      password: typeof password === "string" ? password : "",
      avatar: typeof avatar === "string" ? avatar : "🦊",
      inviteCode: typeof inviteCode === "string" ? inviteCode : "",
    });

    if (!result.ok) {
      recordAuthFailure(clientIp);
      return res.status(result.status).json({ error: result.error });
    }

    clearAuthFailures(clientIp);
    setUserSessionCookie(req, res, result.token);
    const quota = await getQuotaStatus({ userId: result.user.id });
    return res.status(201).json({
      token: result.token,
      user: result.user,
      quota,
    });
  } catch (err) {
    console.error("Error in /api/auth/register:", err);
    return res.status(500).json({ error: "注册失败，请稍后重试" });
  }
});

app.post("/api/auth/login", async (req: Request, res: Response) => {
  const clientIp = getClientIp(req);
  const rate = checkAuthRateLimit(clientIp);
  if (!rate.allowed) {
    return res.status(429).json({
      error: `尝试过于频繁，请在 ${rate.retryAfterSeconds} 秒后重试`,
    });
  }

  try {
    const { email, password } = req.body || {};
    const result = await loginBetaUser({
      email: typeof email === "string" ? email : "",
      password: typeof password === "string" ? password : "",
    });

    if (!result.ok) {
      recordAuthFailure(clientIp);
      return res.status(401).json({ error: result.error });
    }

    clearAuthFailures(clientIp);
    setUserSessionCookie(req, res, result.token);
    const quota = await getQuotaStatus({ userId: result.user.id });
    return res.json({
      token: result.token,
      user: result.user,
      quota,
    });
  } catch (err) {
    console.error("Error in /api/auth/login:", err);
    return res.status(500).json({ error: "登录失败，请稍后重试" });
  }
});

app.post("/api/auth/logout", async (req: Request, res: Response) => {
  try {
    const { viaCookie } = await resolveUserAuth(req);
    if (viaCookie && !isCsrfSafeForCookieAuth(req)) {
      return res.status(403).json({ error: "请求来源校验失败，请刷新页面后重试" });
    }
    await Promise.all([
      revokeUserSessionToken(getBearerToken(req)),
      revokeUserSessionToken(parseCookieValue(req, SESSION_COOKIE_NAME)),
    ]);
    clearUserSessionCookie(req, res);
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error in /api/auth/logout:", err);
    clearUserSessionCookie(req, res);
    return res.json({ ok: true });
  }
});

app.post("/api/auth/checkin", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const requestedDate = typeof req.body?.date === "string" ? req.body.date : undefined;
    const result = await recordUserStudyCheckIn(userId, requestedDate);
    if (!result) {
      return res.status(404).json({ error: "用户不存在" });
    }
    return res.json(result);
  } catch (err) {
    console.error("Error recording study check-in:", err);
    return res.status(500).json({ error: "打卡状态更新失败" });
  }
});

app.patch("/api/auth/profile", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const { name, avatar, dailyGoal } = req.body || {};
    const updated = await updateBetaUserProfile(userId, {
      name: typeof name === "string" ? name : undefined,
      avatar: typeof avatar === "string" ? avatar : undefined,
      dailyGoal: typeof dailyGoal === "number" ? dailyGoal : undefined,
    });
    if (!updated) {
      return res.status(404).json({ error: "用户不存在" });
    }
    return res.json({ user: updated });
  } catch (err) {
    console.error("Error updating profile:", err);
    return res.status(500).json({ error: "资料更新失败" });
  }
});

app.get("/api/cards", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const cards = await getUserCardsWithSentences(userId);
    return res.json({ cards });
  } catch (err) {
    console.error("Error fetching cloud cards:", err);
    return res.status(500).json({ error: "读取云端词库失败" });
  }
});

app.post("/api/cards/sync", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const { cards: localCards, streak, lastActiveDate } = req.body || {};
    const result = await syncLocalCardsToUser(
      userId,
      Array.isArray(localCards) ? localCards : [],
      typeof streak === "number" ? streak : undefined,
      typeof lastActiveDate === "string" ? lastActiveDate : undefined
    );
    return res.json(result);
  } catch (err) {
    console.error("Error syncing local cards:", err);
    return res.status(500).json({ error: "云端词库合并同步失败" });
  }
});

app.post("/api/cards", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const card = req.body?.card || req.body;
    if (!card || typeof card.id !== "string" || !card.id.trim()) {
      return res.status(400).json({ error: "Invalid card payload" });
    }
    await upsertUserCard(userId, card);
    return res.status(201).json({ ok: true, id: card.id });
  } catch (err) {
    console.error("Error creating cloud card:", err);
    return res.status(500).json({ error: "保存词卡失败" });
  }
});

app.patch("/api/cards/:cardId", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const cardId = String(req.params.cardId || "").trim();
    const card = req.body?.card || req.body;
    if (!cardId || !card || typeof card !== "object") {
      return res.status(400).json({ error: "Invalid card update payload" });
    }
    await upsertUserCard(userId, { ...card, id: cardId });
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error updating cloud card:", err);
    return res.status(500).json({ error: "更新词卡失败" });
  }
});

app.delete("/api/cards/:cardId", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const cardId = String(req.params.cardId || "").trim();
    if (!cardId) {
      return res.status(400).json({ error: "Missing cardId" });
    }
    const deleted = await deleteUserCard(userId, cardId);
    return res.json({ ok: true, deleted });
  } catch (err) {
    console.error("Error deleting cloud card:", err);
    return res.status(500).json({ error: "删除词卡失败" });
  }
});

app.put("/api/cards/:cardId/sentences", requireUser, async (req: Request, res: Response) => {
  try {
    const userId = String((req as any).userId);
    const cardId = String(req.params.cardId || "").trim();
    const record = req.body?.record || req.body;
    if (!cardId || !record || typeof record.id !== "string" || !record.sentence) {
      return res.status(400).json({ error: "Invalid sentence record payload" });
    }
    const { isNew } = await upsertSentenceAttempt(userId, cardId, record);
    return res.json({ ok: true, isNew });
  } catch (err) {
    console.error("Error saving sentence attempt:", err);
    return res.status(500).json({ error: "保存历史造句失败" });
  }
});

app.get("/api/admin/beta/overview", requireAdmin, async (_req: Request, res: Response) => {
  try {
    return res.json(await getAdminBetaOverview());
  } catch (err) {
    console.error("Error loading admin beta overview:", err);
    return res.status(500).json({ error: "内测管理数据加载失败" });
  }
});

app.post("/api/admin/beta/invites", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { code, maxUses, note } = req.body || {};
    const result = await createInviteCode({
      code: typeof code === "string" ? code : undefined,
      maxUses: typeof maxUses === "number" ? maxUses : Number(maxUses) || 20,
      note: typeof note === "string" ? note : "",
    });
    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }
    return res.status(201).json({ invite: result.invite });
  } catch (err) {
    console.error("Error creating invite code:", err);
    return res.status(500).json({ error: "创建邀请码失败" });
  }
});

app.patch("/api/admin/beta/invites/:code", requireAdmin, async (req: Request, res: Response) => {
  try {
    const code = String(req.params.code || "").trim();
    const { isActive, maxUses } = req.body || {};
    const ok = await updateInviteCode(code, {
      isActive: typeof isActive === "boolean" ? isActive : undefined,
      maxUses: typeof maxUses === "number" ? maxUses : undefined,
    });
    if (!ok) {
      return res.status(404).json({ error: "邀请码不存在" });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error updating invite code:", err);
    return res.status(500).json({ error: "更新邀请码状态失败" });
  }
});

// Paid AI credit-pack redemption (authenticated users) + Admin credit-code management
app.post("/api/redeem-credits", requireUser, async (req: Request, res: Response) => {
  try {
    const ip = getClientIp(req);
    const rl = checkAuthRateLimit(`redeem:${ip}`);
    if (!rl.allowed) {
      return res.status(429).json({
        error: `兑换尝试过于频繁，请 ${rl.retryAfterSeconds} 秒后再试`,
      });
    }
    const userId = String((req as any).userId);
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    const result = await redeemCreditCode({ userId, code });
    if (!result.ok) {
      recordAuthFailure(`redeem:${ip}`);
      return res.status(result.status || 400).json({ error: result.error });
    }
    clearAuthFailures(`redeem:${ip}`);
    return res.json({
      ok: true,
      creditsAdded: result.creditsAdded,
      quota: result.quota,
    });
  } catch (err) {
    console.error("Error redeeming credit code:", err);
    return res.status(500).json({ error: "兑换 AI 额度失败，请稍后重试" });
  }
});

app.post("/api/admin/beta/credit-codes", requireAdmin, async (req: Request, res: Response) => {
  try {
    const { code, credits, maxUses, note } = req.body || {};
    const result = await createCreditCode({
      code: typeof code === "string" ? code : undefined,
      credits: typeof credits === "number" ? credits : Number(credits) || 300,
      maxUses: typeof maxUses === "number" ? maxUses : Number(maxUses) || 1,
      note: typeof note === "string" ? note : "",
    });
    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }
    return res.status(201).json({ creditCode: result.creditCode });
  } catch (err) {
    console.error("Error creating credit code:", err);
    return res.status(500).json({ error: "创建 AI 额度兑换码失败" });
  }
});

app.patch("/api/admin/beta/credit-codes/:code", requireAdmin, async (req: Request, res: Response) => {
  try {
    const code = String(req.params.code || "").trim();
    const { isActive, maxUses } = req.body || {};
    const ok = await updateCreditCode(code, {
      isActive: typeof isActive === "boolean" ? isActive : undefined,
      maxUses: typeof maxUses === "number" ? maxUses : undefined,
    });
    if (!ok) {
      return res.status(404).json({ error: "额度兑换码不存在" });
    }
    return res.json({ ok: true });
  } catch (err) {
    console.error("Error updating credit code:", err);
    return res.status(500).json({ error: "更新额度兑换码失败" });
  }
});

app.post("/api/admin/beta/users/:userId/credits", requireAdmin, async (req: Request, res: Response) => {
  try {
    const userId = String(req.params.userId || "").trim();
    const credits = Number(req.body?.credits || 0);
    const result = await grantUserPaidCredits(userId, credits);
    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }
    return res.json({ ok: true, paidAiCredits: result.paidAiCredits });
  } catch (err) {
    console.error("Error granting user credits:", err);
    return res.status(500).json({ error: "发放用户额度失败" });
  }
});

// ============================================================================
// Styled Excel (.xlsx) Export, Standard Import Template, Parser & AI Batch Enrich
// ============================================================================

app.post("/api/export/xlsx", async (req: Request, res: Response) => {
  try {
    const cards = req.body?.cards;
    if (!Array.isArray(cards)) {
      return res.status(400).json({ error: "缺少有效的词库卡片列表" });
    }
    const safeCards = cards.slice(0, 2000);
    const buffer = await buildExportWorkbookBuffer(safeCards);
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="nativeflow-cards-${dateStamp}.xlsx"`
    );
    return res.send(buffer);
  } catch (err) {
    console.error("Error exporting xlsx:", err);
    return res.status(500).json({ error: "生成 Excel 词库文件失败，请稍后重试" });
  }
});

app.get("/api/import/template.xlsx", async (_req: Request, res: Response) => {
  try {
    const buffer = await buildTemplateWorkbookBuffer();
    res.setHeader(
      "Content-Type",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    );
    res.setHeader(
      "Content-Disposition",
      'attachment; filename="nativeflow-import-template.xlsx"'
    );
    return res.send(buffer);
  } catch (err) {
    console.error("Error generating xlsx template:", err);
    return res.status(500).json({ error: "生成导入模板失败，请稍后重试" });
  }
});

app.post("/api/import/parse", async (req: Request, res: Response) => {
  try {
    const { fileName, base64 } = req.body || {};
    if (typeof base64 !== "string" || !base64.trim()) {
      return res.status(400).json({ error: "未收到有效的文件内容" });
    }
    const cleanName = typeof fileName === "string" ? fileName.trim().slice(0, 160) : "import.xlsx";
    const lower = cleanName.toLowerCase();
    if (!lower.endsWith(".xlsx") && !lower.endsWith(".csv") && !lower.endsWith(".txt")) {
      return res.status(400).json({ error: "仅支持 .xlsx 或 .csv 格式的表格文件" });
    }
    const buffer = Buffer.from(base64, "base64");
    if (buffer.length === 0 || buffer.length > 6 * 1024 * 1024) {
      return res.status(400).json({ error: "文件为空或超过 6MB 大小限制" });
    }
    const parsed = await parseImportedSpreadsheet(buffer, cleanName);
    return res.json(parsed);
  } catch (err) {
    console.error("Error parsing spreadsheet:", err);
    return res.status(400).json({
      error: "无法解析该表格文件，请确认它是标准的 .xlsx 或 UTF-8 .csv 文件",
    });
  }
});

app.post("/api/enrich-expressions-batch", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  try {
    const rawItems = req.body?.items;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      return res.status(400).json({ error: "缺少待补全的表达列表" });
    }

    const promptVersion = "v10_zh_highlight";
    const items = rawItems
      .slice(0, 10)
      .map((item: any) => ({
        expression: String(item?.expression || "").trim().slice(0, 120),
        chineseMeaning: String(item?.chineseMeaning || "").trim().slice(0, 120),
        register: String(item?.register || "").trim().slice(0, 30),
        examplesToTranslate: Array.isArray(item?.examplesToTranslate)
          ? item.examplesToTranslate
              .map((s: any) => String(s || "").trim().slice(0, 300))
              .filter((s: string) => s.length > 0)
              .slice(0, 6)
          : [],
      }))
      .filter((item) => item.expression.length > 0);

    if (items.length === 0) {
      return res.status(400).json({ error: "未找到有效的英文表达" });
    }

    const resolvedMap = new Map<string, any>();
    const uncachedItems: typeof items = [];
    let cachedCount = 0;

    for (const item of items) {
      const normalizedExpr = item.expression.toLowerCase().replace(/\s+/g, " ");
      const globalKey = `${normalizedExpr}:::`;
      const cacheKey = `${promptVersion}_${normalizedExpr}_`;

      // Only short-circuit from global cache when there are no custom user English examples needing translation
      if (item.examplesToTranslate.length === 0) {
        const memHit = analysisCache.get(cacheKey);
        if (memHit && memHit.chineseMeaning && memHit.phoneticUs) {
          resolvedMap.set(normalizedExpr, memHit);
          cachedCount += 1;
          continue;
        }

        const dbHit = await getGlobalCachedExpression(globalKey, promptVersion);
        if (dbHit && dbHit.chineseMeaning && dbHit.phoneticUs) {
          analysisCache.set(cacheKey, dbHit);
          resolvedMap.set(normalizedExpr, dbHit);
          cachedCount += 1;
          continue;
        }
      }

      uncachedItems.push(item);
    }

    let generatedCount = 0;
    let quotaSkippedCount = 0;
    let quotaNotice: string | undefined;
    let quotaCode: string | undefined;
    let latestQuota: any = undefined;

    if (uncachedItems.length > 0) {
      const userId = await getOptionalUserId(req);
      const clientIp = getClientIp(req);
      const allowance = await checkBatchEnrichAllowance({
        userId,
        visitorId,
        ip: clientIp,
        requestedUncachedCount: uncachedItems.length,
      });

      if (!allowance.allowed) {
        if (cachedCount === 0) {
          return res.status(429).json({
            error: allowance.error,
            code: allowance.code,
            quota: allowance.quota,
          });
        }
        quotaSkippedCount = uncachedItems.length;
        quotaNotice = allowance.error;
        quotaCode = allowance.code;
        latestQuota = allowance.quota;
      } else {
        const itemsToGenerate = uncachedItems.slice(0, allowance.allowedCount);
        quotaSkippedCount = uncachedItems.length - itemsToGenerate.length;
        if (quotaSkippedCount > 0) {
          quotaNotice = `本次已按剩余额度补全 ${itemsToGenerate.length} 个未缓存新词，另有 ${quotaSkippedCount} 个新词因额度已满暂保留原文入库（命中共享词库的新词均免费）。`;
          quotaCode = allowance.quota.trialActive ? "BATCH_QUOTA_EXCEEDED" : "PAID_CREDITS_REQUIRED";
        }

        const itemListText = itemsToGenerate
          .map((it, idx) => {
            const hints: string[] = [];
            if (it.chineseMeaning) hints.push(`user meaning hint: "${it.chineseMeaning}"`);
            if (it.register) hints.push(`category hint: "${it.register}"`);
            if (it.examplesToTranslate.length > 0) {
              hints.push(
                `user English sentences to translate into natural Chinese (DO NOT modify the English): ${JSON.stringify(
                  it.examplesToTranslate
                )}`
              );
            }
            return `${idx + 1}. "${it.expression}"${hints.length ? ` (${hints.join("; ")})` : ""}`;
          })
          .join("\n");

        const prompt = `Act as an expert bilingual lexicographer (Oxford/Collins & 不背单词).
Enrich ALL ${itemsToGenerate.length} English expressions below in ONE structured JSON response.

Expressions to enrich:
${itemListText}

For EACH expression (keep exact input order, and set "inputExpression" to the exact input string):
- spellingStatus: strictly one of "valid", "corrected", or "unrecognized":
  * "valid": the input is already a valid English word/phrase/idiom (minor spacing/capitalization cleanup only).
  * "corrected": the input has an obvious, high-confidence spelling typo (e.g. "come imto view" -> "come into view", "definately" -> "definitely"). Set "expression" to the corrected canonical form.
  * "unrecognized": the input is gibberish, random letters, or too garbled to identify with high confidence (e.g. "asdfgh", "cm vw"). DO NOT guess a random word — keep "expression" equal to "inputExpression" and set "chineseMeaning" to "".
- expression: clean canonical English form (or original "inputExpression" if unrecognized)
- phoneticUs: US IPA (e.g. /ˌkɔːl ɪt ə ˈdeɪ/, or "" if unrecognized)
- phoneticUk: UK IPA (or "" if unrecognized)
- partOfSpeech: concise Chinese category (e.g. "口语习语", "短语动词", "动词短语", "名词短语", "高频形容词")
- chineseMeaning: accurate, concise Chinese meaning (<= 15 Chinese chars, or "" if unrecognized)
- englishDefinition: 1 concise learner's English definition (or "" if unrecognized)
- register: strictly either "日常生活" or "职场" (default "日常生活" unless strictly workplace/business)
- level: CEFR ("A2", "B1", "B2", "C1", or "C2")
- nuance: 1-2 concise sentences in Chinese explaining when/why native speakers use it and tone (or "" if unrecognized)
- collocations: 2 high-frequency natural collocations ({ phrase, translation }), or [] if unrecognized
- examples: 2 vivid everyday-life bilingual examples ({ scene, scenarioDescription, en, zh, zhHighlight }) where EVERY "en" sentence MUST directly contain the canonical "expression" (or its standard verb/pronoun inflection) so it works cleanly in fill-in-the-blank cloze exercises, and "zhHighlight" is the exact contiguous Chinese substring in "zh" corresponding to the expression (or [] if unrecognized)
- translatedExamples: ONLY when "user English sentences to translate" are provided for that item, return an array of { en, zh, zhHighlight } in the EXACT same order where "en" is copied verbatim (never rewritten), "zh" is a natural, accurate Chinese translation of that exact English sentence, and "zhHighlight" is the exact contiguous Chinese substring in "zh" corresponding to the target expression (or "" if not present). If none were provided, return [].
- memoryHook: 1 concise memorable Chinese memory hook`;

        const { response, modelUsed } = await generateContentWithRetryAndFallback({
          tier: "lite",
          contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    inputExpression: { type: Type.STRING },
                    spellingStatus: { type: Type.STRING },
                    expression: { type: Type.STRING },
                    phoneticUs: { type: Type.STRING },
                    phoneticUk: { type: Type.STRING },
                    partOfSpeech: { type: Type.STRING },
                    chineseMeaning: { type: Type.STRING },
                    englishDefinition: { type: Type.STRING },
                    register: { type: Type.STRING },
                    level: { type: Type.STRING },
                    nuance: { type: Type.STRING },
                    memoryHook: { type: Type.STRING },
                    collocations: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          phrase: { type: Type.STRING },
                          translation: { type: Type.STRING },
                        },
                        required: ["phrase", "translation"],
                      },
                    },
                    examples: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          scene: { type: Type.STRING },
                          scenarioDescription: { type: Type.STRING },
                          en: { type: Type.STRING },
                          zh: { type: Type.STRING },
                          zhHighlight: { type: Type.STRING },
                        },
                        required: ["scene", "en", "zh"],
                      },
                    },
                    translatedExamples: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          en: { type: Type.STRING },
                          zh: { type: Type.STRING },
                          zhHighlight: { type: Type.STRING },
                        },
                        required: ["en", "zh"],
                      },
                    },
                  },
                  required: [
                    "inputExpression",
                    "spellingStatus",
                    "expression",
                    "phoneticUs",
                    "chineseMeaning",
                    "englishDefinition",
                    "register",
                    "nuance",
                    "collocations",
                    "examples",
                  ],
                },
              },
            },
            required: ["items"],
          },
        },
      });

      const parsed = JSON.parse(extractJsonText(response.text));
      const usage = extractTokenUsage(response);
      const returnedList = Array.isArray(parsed?.items) ? parsed.items : [];

      for (let idx = 0; idx < returnedList.length; idx += 1) {
        const entry = returnedList[idx];
        const fallbackInput = itemsToGenerate[idx]?.expression || entry?.expression || "";
        const lookupKey = String(entry?.inputExpression || fallbackInput)
          .trim()
          .toLowerCase()
          .replace(/\s+/g, " ");
        if (!lookupKey) continue;

        const rawStatus = String(entry?.spellingStatus || "valid").trim().toLowerCase();
        const rawExpr = String(entry?.expression || fallbackInput).trim();
        const exprChanged =
          rawExpr.toLowerCase().replace(/\s+/g, " ") !== lookupKey;
        const spellingStatus: "valid" | "corrected" | "unrecognized" =
          rawStatus === "unrecognized"
            ? "unrecognized"
            : rawStatus === "corrected" || exprChanged
            ? "corrected"
            : "valid";

        const regStr = String(entry?.register || "").toLowerCase();
        const normalizedRegister =
          regStr.includes("职场") ||
          regStr.includes("工作") ||
          regStr.includes("商务") ||
          regStr.includes("办公")
            ? "职场"
            : "日常生活";

        const baseEntry = {
          spellingStatus,
          expression:
            spellingStatus === "unrecognized"
              ? fallbackInput.trim()
              : rawExpr || fallbackInput.trim(),
          phoneticUs:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.phoneticUs || "").trim(),
          phoneticUk:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.phoneticUk || "").trim(),
          partOfSpeech:
            spellingStatus === "unrecognized"
              ? "待确认"
              : String(entry?.partOfSpeech || "高频表达").trim(),
          chineseMeaning:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.chineseMeaning || "").trim(),
          englishDefinition:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.englishDefinition || "").trim(),
          register: normalizedRegister,
          tags: [normalizedRegister],
          level: /^(A1|A2|B1|B2|C1|C2)$/i.test(String(entry?.level || "").trim())
            ? String(entry.level).trim().toUpperCase()
            : "B2",
          nuance:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.nuance || "").trim(),
          memoryHook:
            spellingStatus === "unrecognized"
              ? ""
              : String(entry?.memoryHook || "").trim(),
          collocations:
            spellingStatus === "unrecognized"
              ? []
              : (Array.isArray(entry?.collocations) ? entry.collocations : [])
                  .map((c: any) => ({
                    phrase: String(c?.phrase || "").trim(),
                    translation: String(c?.translation || "").trim(),
                  }))
                  .filter((c: any) => c.phrase)
                  .slice(0, 3),
          examples:
            spellingStatus === "unrecognized"
              ? []
              : (Array.isArray(entry?.examples) ? entry.examples : [])
                  .map((eg: any) => {
                    const zh = String(eg?.zh || "").trim();
                    const zhH = String(eg?.zhHighlight || "").trim();
                    return {
                      scene: String(eg?.scene || "[日常生活 / 真实语境]").trim(),
                      scenarioDescription: String(eg?.scenarioDescription || "").trim(),
                      en: String(eg?.en || "").trim(),
                      zh,
                      zhHighlight: zhH && zh.includes(zhH) ? zhH : "",
                    };
                  })
                  .filter((eg: any) => eg.en)
                  .slice(0, 2),
        };

        const translatedExamples = (
          Array.isArray(entry?.translatedExamples) ? entry.translatedExamples : []
        )
          .map((te: any) => {
            const en = String(te?.en || "").trim();
            const zh = String(te?.zh || "").trim();
            const zhH = String(te?.zhHighlight || "").trim();
            return {
              en,
              zh,
              zhHighlight: zhH && zh.includes(zhH) ? zhH : "",
            };
          })
          .filter((te: any) => te.en && te.zh)
          .slice(0, 6);

        const normalizedEntry =
          translatedExamples.length > 0
            ? { ...baseEntry, translatedExamples }
            : baseEntry;

        resolvedMap.set(lookupKey, normalizedEntry);
        // Never leak user-specific translatedExamples into the global shared cache
        if (spellingStatus !== "unrecognized" && baseEntry.chineseMeaning) {
          const canonicalKey = baseEntry.expression
            .toLowerCase()
            .replace(/\s+/g, " ");
          const cacheKey = `${promptVersion}_${canonicalKey}_`;
          const globalKey = `${canonicalKey}:::`;
          analysisCache.set(cacheKey, baseEntry);
          void saveGlobalCachedExpression(globalKey, promptVersion, baseEntry);
        }
        generatedCount += 1;
      }

        if (userId && itemsToGenerate.length > 0) {
          latestQuota = await consumeBatchEnrichQuota({
            userId,
            count: itemsToGenerate.length,
          });
        }

        recordAiRequestLog({
          endpoint: "enrich-expressions-batch",
          modelUsed,
          cacheHit: false,
          status: "success",
          httpStatus: 200,
          latencyMs: Date.now() - startTime,
          promptTokens: usage.promptTokens,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
          visitorId,
        });
      }
    } else {
      recordAiRequestLog({
        endpoint: "enrich-expressions-batch",
        modelUsed: "batch-cache-hit",
        cacheHit: true,
        status: "success",
        httpStatus: 200,
        latencyMs: Date.now() - startTime,
        visitorId,
      });
    }

    const enrichedByKey: Record<string, any> = {};
    for (const [k, v] of resolvedMap.entries()) {
      enrichedByKey[k] = v;
    }

    return res.json({
      enrichedByKey,
      cachedCount,
      generatedCount,
      quotaSkippedCount,
      ...(quotaNotice ? { quotaNotice } : {}),
      ...(quotaCode ? { quotaCode } : {}),
      ...(latestQuota ? { _quota: latestQuota } : {}),
    });
  } catch (error: any) {
    console.error("Error batch enriching expressions:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "enrich-expressions-batch",
      modelUsed: error?._lastModel || CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({ error: friendlyError });
  }
});

const TRANSCRIBE_ALLOWED_MIME_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/ogg",
  "audio/aac",
  "audio/m4a",
  "audio/x-m4a",
]);

const TRANSCRIBE_CANDIDATE_MODELS = [
  "gemini-3.5-transcribe",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
];

const transcribeRateLimitMap = new Map<string, { count: number; resetAt: number }>();

function checkTranscribeRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = transcribeRateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    transcribeRateLimitMap.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (entry.count >= 20) {
    return false;
  }
  entry.count += 1;
  return true;
}

app.post("/api/transcribe-audio", async (req: Request, res: Response) => {
  const startTime = Date.now();
  const visitorId = getVisitorId(req);
  const clientIp = getClientIp(req);

  if (!checkTranscribeRateLimit(clientIp)) {
    return res.status(429).json({ error: "语音转写请求过于频繁，请稍候 1 分钟再试。" });
  }

  try {
    const rawBase64 = typeof req.body?.audioBase64 === "string" ? req.body.audioBase64.trim() : "";
    const rawMime = typeof req.body?.mimeType === "string" ? req.body.mimeType.trim() : "audio/webm";
    const targetExpression =
      typeof req.body?.targetExpression === "string"
        ? req.body.targetExpression.trim().slice(0, 120)
        : "";

    if (!rawBase64 || rawBase64.length < 100) {
      return res.status(400).json({ error: "录音内容为空，请重新录音后再试。" });
    }
    if (rawBase64.length > 5_000_000) {
      return res.status(413).json({ error: "单次录音过长，请控制在 30 秒以内。" });
    }

    const normalizedBaseMime = rawMime.split(";")[0].trim().toLowerCase();
    if (!TRANSCRIBE_ALLOWED_MIME_TYPES.has(normalizedBaseMime)) {
      return res.status(400).json({ error: "不支持的音频格式，请直接键盘输入。" });
    }
    const geminiMimeType =
      normalizedBaseMime === "audio/x-m4a" || normalizedBaseMime === "audio/m4a"
        ? "audio/mp4"
        : normalizedBaseMime;

    if (!apiKey) {
      return res.status(503).json({ error: "语音转写服务暂未配置，请先直接键盘输入。" });
    }

    // #6 Voice Transcription Quota Gate:
    // Guest: forbidden (0); Registered User: 10/day during first 7 days, paid credits thereafter
    const voiceUserId = await getOptionalUserId(req);
    const voiceCheck = await checkCanConsumeVoiceQuota({
      userId: voiceUserId,
      visitorId,
      ip: clientIp,
    });
    if (!voiceCheck.allowed) {
      return res.status(429).json({
        error: voiceCheck.error,
        code: voiceCheck.code,
        quota: voiceCheck.quota,
      });
    }

    const expressionHint = targetExpression
      ? ` The learner is practicing the English expression "${targetExpression}".`
      : "";
    const prompt = `Transcribe this short spoken audio from an English learner practicing a sentence.${expressionHint} Output the exact spoken words in natural English with proper capitalization and punctuation. If the speaker mixes in any Chinese words, keep those Chinese words verbatim. Return ONLY the transcribed text with no quotes, labels, or explanations. If the audio is silent or contains no recognizable speech, return an empty string.`;

    let lastError: any = null;
    let usedModel = TRANSCRIBE_CANDIDATE_MODELS[0];
    let response: any = null;

    for (const model of TRANSCRIBE_CANDIDATE_MODELS) {
      usedModel = model;
      try {
        response = await withTimeout(
          ai.models.generateContent({
            model,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: geminiMimeType,
                    data: rawBase64,
                  },
                },
                { text: prompt },
              ],
            },
          }),
          15_000,
          `Transcription timeout on ${model}`
        );
        break;
      } catch (err: any) {
        lastError = err;
        console.warn(`Audio transcription model ${model} failed:`, err?.message || err);
      }
    }

    if (!response) {
      throw lastError || new Error("All transcription models failed");
    }

    const rawText = (response.text || "").trim();
    const cleanedText = rawText
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, "")
      .replace(/^```[\w-]*\s*|\s*```$/g, "")
      .trim();

    const updatedVoiceQuota = voiceUserId
      ? await consumeVoiceQuota({ userId: voiceUserId })
      : undefined;

    const usage = response.usageMetadata;
    recordAiRequestLog({
      endpoint: "transcribe-audio",
      modelUsed: usedModel,
      cacheHit: false,
      status: "success",
      httpStatus: 200,
      latencyMs: Date.now() - startTime,
      promptTokens: Number(usage?.promptTokenCount || 0),
      outputTokens: Number(usage?.candidatesTokenCount || 0),
      totalTokens: Number(usage?.totalTokenCount || 0),
      visitorId,
    });

    return res.json({
      text: cleanedText,
      ...(updatedVoiceQuota ? { _quota: updatedVoiceQuota } : {}),
    });
  } catch (error: any) {
    console.error("Error transcribing audio:", error);
    const friendlyError = parseErrorMessage(error);
    recordAiRequestLog({
      endpoint: "transcribe-audio",
      modelUsed: TRANSCRIBE_CANDIDATE_MODELS[0],
      cacheHit: false,
      status: "error",
      httpStatus: 503,
      latencyMs: Date.now() - startTime,
      errorMessage: error?.message || friendlyError,
      visitorId,
    });
    return res.status(503).json({
      error: "语音转写服务暂时繁忙，请稍后重试或直接键盘输入。",
    });
  }
});

// Ensure unmatched /api/* routes and Express errors on /api/* always return JSON (never SPA HTML)
app.use("/api", (_req: Request, res: Response) => {
  return res.status(404).json({ error: "API route not found" });
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith("/api")) {
    console.error("Unhandled API error:", err);
    return res.status(err?.status || 500).json({
      error: parseErrorMessage(err),
    });
  }
  return next(err);
});

const isProd = process.env.NODE_ENV === "production";
const port = process.env.PORT || 3000;

async function startServer() {
  await ensureMvpTables();

  if (!isProd) {
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    app.use(
      "/assets",
      express.static(path.join(distDir, "assets"), {
        maxAge: "365d",
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: "1h",
      })
    );
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  app.listen(Number(port), "0.0.0.0", () => {
    console.log(
      `NativeFlow server running on port ${port} (0.0.0.0) [db=${getDbClient().driverName}]`
    );
  });
}

startServer().catch((err) => {
  console.error("Fatal server startup error:", err);
  process.exit(1);
});
