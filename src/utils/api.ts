import { QuotaStatus } from '../types/user';
import { getOrCreateVisitorId } from './telemetry';

// Strictly held in JS memory only (never stored in localStorage/sessionStorage)
let authTokenInMemory: string | null = null;

type QuotaListener = (quota: QuotaStatus) => void;
type GuestTrialListener = (message: string, quota?: QuotaStatus) => void;

const quotaListeners = new Set<QuotaListener>();
const guestTrialListeners = new Set<GuestTrialListener>();

export function setApiAuthToken(token: string | null): void {
  authTokenInMemory = token || null;
}

export function getApiAuthToken(): string | null {
  return authTokenInMemory;
}

export function onQuotaUpdated(listener: QuotaListener): () => void {
  quotaListeners.add(listener);
  return () => {
    quotaListeners.delete(listener);
  };
}

export function onGuestTrialExceeded(listener: GuestTrialListener): () => void {
  guestTrialListeners.add(listener);
  return () => {
    guestTrialListeners.delete(listener);
  };
}

export function emitQuotaUpdated(quota: QuotaStatus | null | undefined): void {
  if (!quota || typeof quota.limit !== 'number') return;
  quotaListeners.forEach((fn) => {
    try {
      fn(quota);
    } catch {
      // ignore listener errors
    }
  });
}

function emitGuestTrialExceeded(message: string, quota?: QuotaStatus): void {
  if (quota) emitQuotaUpdated(quota);
  guestTrialListeners.forEach((fn) => {
    try {
      fn(message, quota);
    } catch {
      // ignore listener errors
    }
  });
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const QUOTA_ERROR_CODES = new Set([
  'GUEST_TRIAL_EXCEEDED',
  'DAILY_QUOTA_EXCEEDED',
  'GUEST_BATCH_FORBIDDEN',
  'BATCH_QUOTA_EXCEEDED',
  'GUEST_VOICE_FORBIDDEN',
  'VOICE_QUOTA_EXCEEDED',
  'GUEST_ASSIST_EXCEEDED',
  'ASSIST_QUOTA_EXCEEDED',
  'PAID_CREDITS_REQUIRED',
]);

export function isQuotaLimitError(err: unknown): boolean {
  return err instanceof ApiError && Boolean(err.code && QUOTA_ERROR_CODES.has(err.code));
}

export async function apiRequest<T>(
  url: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    tokenOverride?: string | null;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Visitor-Id': getOrCreateVisitorId(),
    'X-Requested-With': 'NativeFlow-Client',
  };

  const token =
    options.tokenOverride !== undefined ? options.tokenOverride : authTokenInMemory;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let bodyStr: string | undefined;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    bodyStr = JSON.stringify(options.body);
  }

  const TRANSIENT_RETRY_PATHS = [
    '/api/evaluate-sentence',
    '/api/enrich-expressions-batch',
    '/api/analyze-expression',
    '/api/generate-scenarios',
    '/api/align-highlight',
    '/api/lookup-word',
    '/api/tts',
  ];
  const shouldRetryTransient =
    method === 'GET' || TRANSIENT_RETRY_PATHS.some((prefix) => url.startsWith(prefix));
  const maxAttempts = shouldRetryTransient ? 2 : 1;

  let res!: Response;
  let trimmed = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const clientTimeoutId = setTimeout(() => controller.abort(), 32000);
    try {
      res = await fetch(url, {
        method,
        headers,
        body: bodyStr,
        credentials: 'include',
        signal: controller.signal,
      });
      const rawText = await res.text();
      trimmed = rawText.trim();

      const isTransientGateway =
        !trimmed ||
        trimmed.startsWith('<') ||
        res.status === 502 ||
        res.status === 503 ||
        res.status === 504;

      if (isTransientGateway && attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        continue;
      }
      break;
    } catch (networkErr) {
      if (attempt < maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        continue;
      }
      throw new ApiError('网络连接不稳定或服务正在唤醒（本次未扣点数），请稍等数秒后重试', 503);
    } finally {
      clearTimeout(clientTimeoutId);
    }
  }

  if (!trimmed || trimmed.startsWith('<')) {
    throw new ApiError('服务响应超时或通道繁忙（本次未扣点数），请稍等数秒后点击重试', res.status || 502);
  }

  let parsed: any;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new ApiError('服务响应格式异常（本次未扣点数），请点击重试', res.status || 502);
  }

  if (parsed?._quota) {
    emitQuotaUpdated(parsed._quota as QuotaStatus);
  } else if (parsed?.quota) {
    emitQuotaUpdated(parsed.quota as QuotaStatus);
  }

  if (!res.ok) {
    if (res.status === 429 && parsed?.code === 'GUEST_TRIAL_EXCEEDED') {
      const msg =
        String(parsed.error || '') ||
        '您已完成 3 次游客体验，凭内测邀请码注册即可解锁首周每日 10 点 AI 额度并同步本地数据。';
      emitGuestTrialExceeded(msg, parsed.quota);
      throw new ApiError(msg, 429, 'GUEST_TRIAL_EXCEEDED');
    }

    if (res.status === 429 && parsed?.code && QUOTA_ERROR_CODES.has(String(parsed.code))) {
      const code = String(parsed.code);
      const msg =
        String(parsed.error || '') ||
        '今日免费 AI 额度已用完（明日自动刷新），可兑换 AI 额度包继续使用。';
      if (parsed.quota) emitQuotaUpdated(parsed.quota);
      throw new ApiError(msg, 429, code);
    }

    let rawErr = parsed?.error || 'AI 评测服务暂时繁忙（本次未扣点数），请稍后重试';
    if (typeof rawErr === 'object') {
      rawErr = rawErr?.message || JSON.stringify(rawErr);
    }
    if (
      typeof rawErr === 'string' &&
      (rawErr.includes('503') ||
        rawErr.includes('high demand') ||
        rawErr.includes('UNAVAILABLE') ||
        rawErr.includes('overloaded') ||
        rawErr.includes('timed out'))
    ) {
      throw new ApiError('AI 节点当前访问量较大（本次未扣点数），请稍等数秒后点击重试', res.status, parsed?.code);
    }
    throw new ApiError(String(rawErr), res.status, parsed?.code);
  }

  return parsed as T;
}

export async function postJson<T>(url: string, body: unknown): Promise<T> {
  return apiRequest<T>(url, { method: 'POST', body });
}
