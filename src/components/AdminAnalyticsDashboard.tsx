import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  RefreshCw,
  Download,
  LogOut,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  ShieldCheck,
  Copy,
  Check,
  Plus,
} from 'lucide-react';

type AnalyticsRange = 'today' | '7d' | '30d' | 'all';
type ConsoleSection = 'analytics' | 'beta';

interface EndpointStat {
  endpoint: string;
  totalRequests: number;
  successCount: number;
  errorCount: number;
  successRate: number;
  cacheHits: number;
  cacheHitRate: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  estimatedCostCny?: number;
}

interface ModeStat {
  mode: 'lite' | 'flashcard' | 'combo';
  startedSessions: number;
  completedSessions: number;
  completionRate: number | null;
  cardsShown: number;
  cardsCompleted: number;
  submissions: number;
}

interface DailyTrendItem {
  date: string;
  aiRequests: number;
  aiErrors: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  estimatedCostCny?: number;
  reviewStarted: number;
  reviewCompleted: number;
  sentenceSubmitted: number;
}

interface AnalyticsOverview {
  range: AnalyticsRange;
  generatedAt: string;
  learning: {
    uniqueVisitors: number;
    reviewSessionsStarted: number;
    reviewSessionsCompleted: number;
    batchCompletedSessions: number;
    reviewCompletionRate: number | null;
    totalCardsShown: number;
    totalCardsCompleted: number;
    uniquePromptsExposed: number;
    uniquePromptsSubmitted: number;
    totalSentencePromptShown: number;
    totalSentenceSubmitted: number;
    sentenceSubmissionRate: number | null;
    singleLiteSubmitted: number;
    comboSubmitted: number;
    cardsAdded: number;
    modeBreakdown: ModeStat[];
  };
  ai: {
    totalRequests: number;
    successCount: number;
    errorCount: number;
    successRate: number | null;
    cacheHits: number;
    cacheHitRate: number | null;
    avgLatencyMs: number;
    avgUncachedLatencyMs: number;
    p95LatencyMs: number;
    p95UncachedLatencyMs: number;
    totalPromptTokens: number;
    totalOutputTokens: number;
    totalTokens: number;
    avgTokensPerUncachedReq: number;
    estimatedCostUsd?: number;
    estimatedCostCny?: number;
    avgCostCnyPerUncachedReq?: number;
    usdToCnyRate?: number;
    endpoints: EndpointStat[];
  };
  dailyTrend: DailyTrendItem[];
}

interface AiRequestLogItem {
  id: number;
  endpoint: string;
  modelUsed: string;
  cacheHit: boolean;
  status: 'success' | 'error';
  httpStatus: number;
  latencyMs: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  estimatedCostUsd?: number;
  estimatedCostCny?: number;
  errorMessage: string | null;
  visitorId: string | null;
  createdAt: string;
}

interface AuthStatus {
  configuredByEnv: boolean;
  needsSetup: boolean;
  authenticated: boolean;
}

interface BetaInviteItem {
  code: string;
  note: string;
  maxUses: number;
  usedCount: number;
  isActive: boolean;
  createdAt: string;
}

interface BetaUserItem {
  id: string;
  email: string;
  name: string;
  avatar: string;
  streak: number;
  inviteCodeUsed: string | null;
  lastActiveDate: string | null;
  createdAt: string;
  cardCount: number;
  sentenceCount: number;
  paidAiCredits: number;
  trialActive: boolean;
  trialDaysLeft: number;
  todayAiUsed: number;
  todayBatchUsed: number;
  todayVoiceUsed: number;
  todayAssistUsed?: number;
}

interface CreditCodeItem {
  code: string;
  credits: number;
  maxUses: number;
  usedCount: number;
  note: string;
  isActive: boolean;
  createdAt: string;
}

interface GlobalCachedExpressionItem {
  expression: string;
  register: string;
  promptVersion: string;
  hitCount: number;
  updatedAt: string;
}

interface AdminBetaOverview {
  limits: {
    guestTrialLimit: number;
    guestAssistLimit?: number;
    userDailyAiLimit: number;
    userTrialDays?: number;
    userTrialDailyBatchLimit?: number;
    userTrialDailyVoiceLimit?: number;
    userTrialDailyAssistLimit?: number;
  };
  invites: BetaInviteItem[];
  creditCodes?: CreditCodeItem[];
  users: BetaUserItem[];
  globalCache: {
    totalCachedExpressions: number;
    totalCacheHitsSaved: number;
    totalCachedScenarios?: number;
    totalScenarioHitsSaved?: number;
    totalCachedSentences?: number;
    totalSentenceHitsSaved?: number;
    totalCachedAlignHighlights?: number;
    topExpressions: GlobalCachedExpressionItem[];
  };
}

interface AdminAnalyticsDashboardProps {
  token: string | null;
  onTokenChange: (token: string | null) => void;
  onExit: () => void;
}

const ENDPOINT_LABELS: Record<string, string> = {
  'evaluate-sentence': '单句造句检验',
  'evaluate-combo-sentence': '多词串联检验',
  'generate-combo-scenario': '多词串联出题',
  'analyze-expression': '表达卡片解析',
  'enrich-expressions-batch': '批量导入补全',
  'analyze-sentence-words': '例句逐词拆解',
  'lookup-word': '划词词典查询',
  'align-highlight': '中文高亮对齐',
  'generate-scenarios': '扩展场景生成',
  'transcribe-audio': 'AI 语音转写',
  tts: 'AI 语音合成',
};

const MODE_LABELS: Record<'lite' | 'flashcard' | 'combo', string> = {
  lite: '今日轻练',
  flashcard: '翻卡速记',
  combo: '多词串联',
};

const RANGE_OPTIONS: Array<{ value: AnalyticsRange; label: string }> = [
  { value: 'today', label: '今日' },
  { value: '7d', label: '近 7 天' },
  { value: '30d', label: '近 30 天' },
  { value: 'all', label: '全部' },
];

function formatNumber(n: number): string {
  return new Intl.NumberFormat('zh-CN').format(n);
}

function formatPercent(val: number | null): string {
  if (val === null || Number.isNaN(val)) return '--';
  return `${val.toFixed(1)}%`;
}

function formatLatency(ms: number): string {
  if (!ms) return '0 ms';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms} ms`;
}

function formatCny(val?: number): string {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return '¥0';
  if (n < 0.01) return `¥${n.toFixed(4)}`;
  if (n < 1) return `¥${n.toFixed(3)}`;
  return `¥${n.toFixed(2)}`;
}

function formatUsd(val?: number): string {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(3)}`;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return iso;
  }
}

function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const AdminAnalyticsDashboard: React.FC<AdminAnalyticsDashboardProps> = ({
  token,
  onTokenChange,
  onExit,
}) => {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<ConsoleSection>('analytics');
  const [range, setRange] = useState<AnalyticsRange>('7d');
  const [endpointFilter, setEndpointFilter] = useState<string>('all');
  const [logFilter, setLogFilter] = useState<'all' | 'error' | 'live' | 'cache'>('all');

  const [overview, setOverview] = useState<AnalyticsOverview | null>(null);
  const [logs, setLogs] = useState<AiRequestLogItem[]>([]);
  const [betaOverview, setBetaOverview] = useState<AdminBetaOverview | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  // Invite management form state
  const [newInviteCode, setNewInviteCode] = useState('');
  const [newInviteMaxUses, setNewInviteMaxUses] = useState('20');
  const [newInviteNote, setNewInviteNote] = useState('');
  const [creatingInvite, setCreatingInvite] = useState(false);

  // Paid credit code management form state
  const [newCreditCode, setNewCreditCode] = useState('');
  const [newCreditAmount, setNewCreditAmount] = useState('300');
  const [newCreditMaxUses, setNewCreditMaxUses] = useState('1');
  const [newCreditNote, setNewCreditNote] = useState('');
  const [creatingCreditCode, setCreatingCreditCode] = useState(false);
  const [grantingUserId, setGrantingUserId] = useState<string | null>(null);

  const [betaActionError, setBetaActionError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // Check admin auth configuration & current token status
  const checkAuthStatus = useCallback(async () => {
    setAuthLoading(true);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
      const res = await fetch('/api/admin/auth/status', { headers });
      const data = (await res.json()) as AuthStatus;
      setAuthStatus(data);
      if (token && !data.authenticated) {
        onTokenChange(null);
      }
    } catch {
      setAuthError('无法连接到管理鉴权接口，请稍后重试');
    } finally {
      setAuthLoading(false);
    }
  }, [token, onTokenChange]);

  useEffect(() => {
    checkAuthStatus();
  }, [checkAuthStatus]);

  // Fetch analytics overview + logs
  const fetchDashboardData = useCallback(async () => {
    if (!token) return;
    setIsLoadingData(true);
    setDataError(null);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      };

      const statusParam = logFilter === 'error' ? 'error' : 'all';
      const cacheParam =
        logFilter === 'live' ? 'live' : logFilter === 'cache' ? 'cache' : 'all';

      const [overviewRes, logsRes, betaRes] = await Promise.all([
        fetch(`/api/admin/analytics/overview?range=${encodeURIComponent(range)}`, {
          headers,
        }),
        fetch(
          `/api/admin/analytics/logs?range=${encodeURIComponent(range)}&endpoint=${encodeURIComponent(endpointFilter)}&status=${statusParam}&cache=${cacheParam}&limit=120`,
          { headers }
        ),
        fetch('/api/admin/beta/overview', { headers }),
      ]);

      if (overviewRes.status === 401 || logsRes.status === 401 || betaRes.status === 401) {
        onTokenChange(null);
        setAuthError('管理员会话已过期，请重新输入口令验证');
        return;
      }

      if (!overviewRes.ok || !logsRes.ok || !betaRes.ok) {
        throw new Error('加载管理数据失败，请点击刷新重试');
      }

      const [overviewData, logsData, betaData] = await Promise.all([
        overviewRes.json(),
        logsRes.json(),
        betaRes.json(),
      ]);

      setOverview(overviewData as AnalyticsOverview);
      setLogs(Array.isArray(logsData.logs) ? logsData.logs : []);
      setBetaOverview(betaData as AdminBetaOverview);
    } catch (err: any) {
      setDataError(err?.message || '统计数据加载失败');
    } finally {
      setIsLoadingData(false);
    }
  }, [token, range, endpointFilter, logFilter, onTokenChange]);

  useEffect(() => {
    if (token) {
      fetchDashboardData();
    }
  }, [token, fetchDashboardData]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    const isSetup = Boolean(authStatus?.needsSetup);
    if (isSetup) {
      if (passcode.trim().length < 6) {
        setAuthError('请设置至少 6 位字符的管理员口令');
        return;
      }
      if (passcode !== confirmPasscode) {
        setAuthError('两次输入的口令不一致，请检查后重试');
        return;
      }
    } else if (!passcode.trim()) {
      setAuthError('请输入管理员口令');
      return;
    }

    setAuthSubmitting(true);
    try {
      const endpoint = isSetup ? '/api/admin/auth/setup' : '/api/admin/auth/login';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json();
      if (!res.ok || !data?.token) {
        setAuthError(data?.error || '验证失败，请重试');
        return;
      }

      setPasscode('');
      setConfirmPasscode('');
      onTokenChange(data.token);
      setAuthStatus({
        configuredByEnv: Boolean(authStatus?.configuredByEnv),
        needsSetup: false,
        authenticated: true,
      });
    } catch {
      setAuthError('网络异常，无法完成身份验证');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    const current = token;
    onTokenChange(null);
    setOverview(null);
    setLogs([]);
    setBetaOverview(null);
    if (current) {
      fetch('/api/admin/auth/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${current}` },
      }).catch(() => {});
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBetaActionError(null);
    setCreatingInvite(true);
    try {
      const res = await fetch('/api/admin/beta/invites', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          code: newInviteCode.trim() || undefined,
          maxUses: Number(newInviteMaxUses) || 20,
          note: newInviteNote.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBetaActionError(data?.error || '创建邀请码失败');
        return;
      }
      setNewInviteCode('');
      setNewInviteNote('');
      await fetchDashboardData();
    } catch {
      setBetaActionError('网络异常，无法创建邀请码');
    } finally {
      setCreatingInvite(false);
    }
  };

  const handleToggleInviteActive = async (invite: BetaInviteItem) => {
    if (!token) return;
    setBetaActionError(null);
    try {
      const res = await fetch(`/api/admin/beta/invites/${encodeURIComponent(invite.code)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: !invite.isActive }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setBetaActionError(data?.error || '更新邀请码状态失败');
        return;
      }
      await fetchDashboardData();
    } catch {
      setBetaActionError('网络异常，无法更新邀请码状态');
    }
  };

  const handleCreateCreditCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBetaActionError(null);
    setCreatingCreditCode(true);
    try {
      const res = await fetch('/api/admin/beta/credit-codes', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          code: newCreditCode.trim() || undefined,
          credits: Number(newCreditAmount) || 300,
          maxUses: Number(newCreditMaxUses) || 1,
          note: newCreditNote.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setBetaActionError(data?.error || '创建额度兑换码失败');
        return;
      }
      setNewCreditCode('');
      setNewCreditNote('');
      await fetchDashboardData();
    } catch {
      setBetaActionError('网络异常，无法创建额度兑换码');
    } finally {
      setCreatingCreditCode(false);
    }
  };

  const handleToggleCreditCodeActive = async (item: CreditCodeItem) => {
    if (!token) return;
    setBetaActionError(null);
    try {
      const res = await fetch(`/api/admin/beta/credit-codes/${encodeURIComponent(item.code)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setBetaActionError(data?.error || '更新额度码状态失败');
        return;
      }
      await fetchDashboardData();
    } catch {
      setBetaActionError('网络异常，无法更新额度码状态');
    }
  };

  const handleGrantUserCredits = async (userId: string, credits: number) => {
    if (!token) return;
    setBetaActionError(null);
    setGrantingUserId(userId);
    try {
      const res = await fetch(`/api/admin/beta/users/${encodeURIComponent(userId)}/credits`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ credits }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setBetaActionError(data?.error || '发放永久额度失败');
        return;
      }
      await fetchDashboardData();
    } catch {
      setBetaActionError('网络异常，无法发放永久额度');
    } finally {
      setGrantingUserId(null);
    }
  };

  const handleCopyInviteCode = (code: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopiedCode(code);
    setTimeout(() => {
      setCopiedCode((prev) => (prev === code ? null : prev));
    }, 1800);
  };

  const handleExportCsv = () => {
    if (logs.length === 0) return;
    const headers = [
      'ID',
      'Time',
      'Endpoint',
      'Model',
      'Source',
      'Status',
      'HttpStatus',
      'LatencyMs',
      'PromptTokens',
      'OutputTokens',
      'TotalTokens',
      'EstimatedCostUSD',
      'EstimatedCostCNY',
      'VisitorId',
      'ErrorMessage',
    ];
    const rows = logs.map((row) =>
      [
        row.id,
        row.createdAt,
        row.endpoint,
        row.modelUsed,
        row.cacheHit ? 'cache' : 'live',
        row.status,
        row.httpStatus,
        row.latencyMs,
        row.promptTokens,
        row.outputTokens,
        row.totalTokens,
        row.estimatedCostUsd ?? 0,
        row.estimatedCostCny ?? 0,
        row.visitorId || '',
        row.errorMessage || '',
      ]
        .map(escapeCsvCell)
        .join(',')
    );

    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nativeflow-telemetry-${range}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const maxDailyRequests = useMemo(() => {
    if (!overview?.dailyTrend?.length) return 1;
    return Math.max(1, ...overview.dailyTrend.map((d) => d.aiRequests));
  }, [overview]);

  const availableEndpoints = useMemo(() => {
    const set = new Set<string>(Object.keys(ENDPOINT_LABELS));
    overview?.ai.endpoints.forEach((ep) => set.add(ep.endpoint));
    return Array.from(set);
  }, [overview]);

  // ============================================================================
  // Unauthenticated Gate (First-Run Claim or Passcode Login)
  // ============================================================================
  if (!token) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] dark:bg-stone-950 text-stone-900 dark:text-stone-100 flex flex-col">
        <header className="h-14 border-b border-[#EAE2D6] dark:border-stone-800 bg-[#FFFEFA] dark:bg-stone-900 px-6 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-400">
            <span className="font-serif font-bold text-stone-900 dark:text-stone-100">
              PhraseFolio
            </span>
            <span aria-hidden="true">/</span>
            <span>管理员控制台</span>
          </div>
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 text-xs font-medium text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>返回学习页面</span>
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center px-4 py-12">
          <div className="w-full max-w-md bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-2xl p-6 sm:p-8 space-y-6">
            {authLoading ? (
              <div className="space-y-4 animate-pulse">
                <div className="h-6 w-40 bg-stone-200 dark:bg-stone-800 rounded" />
                <div className="h-4 w-64 bg-stone-100 dark:bg-stone-800/70 rounded" />
                <div className="h-10 w-full bg-stone-100 dark:bg-stone-800 rounded-lg" />
                <div className="h-10 w-full bg-stone-200 dark:bg-stone-800 rounded-lg" />
              </div>
            ) : (
              <>
                <div className="space-y-1.5">
                  <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-400">
                    {authStatus?.needsSetup ? (
                      <ShieldCheck className="w-4 h-4" />
                    ) : (
                      <Lock className="w-4 h-4" />
                    )}
                    <span>
                      {authStatus?.needsSetup ? '首次初始化配置' : '仅管理员可访问'}
                    </span>
                  </div>
                  <h1 className="text-xl font-bold text-stone-900 dark:text-stone-100">
                    {authStatus?.needsSetup
                      ? '设置内测看板管理员口令'
                      : '验证管理员身份'}
                  </h1>
                  <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                    {authStatus?.needsSetup
                      ? '当前尚未设置环境变量 ADMIN_PASSCODE。请立即设定一次性管理员口令（服务端加盐哈希存储后将自动锁定初始化）；正式共享前也可在服务端 Secrets 中配置 ADMIN_PASSCODE 覆盖。'
                      : '请输入服务端管理员口令以查看内测学习漏斗、AI 响应耗时、成功率与 Token 消耗。'}
                  </p>
                </div>

                {authError && (
                  <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{authError}</span>
                  </div>
                )}

                <form onSubmit={handleAuthSubmit} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="admin-passcode-input"
                      className="block text-xs font-medium text-stone-700 dark:text-stone-300"
                    >
                      {authStatus?.needsSetup ? '设置管理员口令（至少 6 位）' : '管理员口令'}
                    </label>
                    <div className="relative">
                      <input
                        id="admin-passcode-input"
                        type={showPasscode ? 'text' : 'password'}
                        autoComplete={
                          authStatus?.needsSetup ? 'new-password' : 'current-password'
                        }
                        required
                        minLength={authStatus?.needsSetup ? 6 : 1}
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        placeholder={
                          authStatus?.needsSetup ? '输入新的管理员口令' : '输入管理员口令'
                        }
                        className="w-full px-3.5 py-2.5 pr-10 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-sm text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40 focus:border-amber-600"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasscode((prev) => !prev)}
                        aria-label={showPasscode ? '隐藏口令' : '显示口令'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 cursor-pointer"
                      >
                        {showPasscode ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {authStatus?.needsSetup && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="admin-passcode-confirm"
                        className="block text-xs font-medium text-stone-700 dark:text-stone-300"
                      >
                        确认管理员口令
                      </label>
                      <input
                        id="admin-passcode-confirm"
                        type={showPasscode ? 'text' : 'password'}
                        autoComplete="new-password"
                        required
                        minLength={6}
                        value={confirmPasscode}
                        onChange={(e) => setConfirmPasscode(e.target.value)}
                        placeholder="再次输入管理员口令"
                        className="w-full px-3.5 py-2.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-sm text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-2 focus:ring-amber-600/40 focus:border-amber-600"
                      />
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full py-2.5 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-sm font-semibold transition-colors disabled:opacity-50 cursor-pointer"
                  >
                    {authSubmitting
                      ? '验证中...'
                      : authStatus?.needsSetup
                      ? '保存口令并进入看板'
                      : '进入内测数据看板'}
                  </button>
                </form>
              </>
            )}
          </div>
        </main>
      </div>
    );
  }

  // ============================================================================
  // Authenticated Admin Analytics Console
  // ============================================================================
  const learning = overview?.learning;
  const ai = overview?.ai;

  return (
    <div className="min-h-screen bg-[#FAF6F0] dark:bg-stone-950 text-stone-900 dark:text-stone-100 flex flex-col">
      {/* Top Bar Contract: Breadcrumb + Single-line Actions */}
      <header className="sticky top-0 z-30 h-14 border-b border-[#EAE2D6] dark:border-stone-800 bg-[#FFFEFA]/95 dark:bg-stone-900/95 backdrop-blur-md">
        <div className="max-w-[1360px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="font-serif font-bold text-stone-900 dark:text-stone-100 whitespace-nowrap shrink-0">
              PhraseFolio
            </span>
            <span className="text-stone-400" aria-hidden="true">
              /
            </span>
            <span className="font-semibold text-stone-700 dark:text-stone-200 truncate">
              内测数据看板
            </span>
            {overview?.generatedAt && (
              <span className="hidden md:inline text-xs text-stone-400 font-mono tabular-nums whitespace-nowrap shrink-0">
                · 更新于 {formatTime(overview.generatedAt)}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={fetchDashboardData}
              disabled={isLoadingData}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-xs font-medium text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isLoadingData ? 'animate-spin' : ''}`}
              />
              <span>刷新</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={logs.length === 0}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-xs font-medium text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出 CSV</span>
            </button>

            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 text-xs font-medium text-stone-600 dark:text-stone-300 hover:text-rose-700 dark:hover:text-rose-400 hover:border-rose-300 dark:hover:border-rose-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">锁定退出</span>
            </button>

            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-900 hover:bg-stone-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回学习</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Toolbar: Section Switcher + Range Filter */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div
              role="tablist"
              aria-label="控制台功能分区"
              className="inline-flex items-center p-1 rounded-lg bg-[#EFE8DC] dark:bg-stone-900 border border-[#E6DDD0] dark:border-stone-800 self-start"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'analytics'}
                onClick={() => setActiveSection('analytics')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSection === 'analytics'
                    ? 'bg-[#FFFEFA] dark:bg-stone-800 text-stone-900 dark:text-stone-100 shadow-xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                数据监控
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeSection === 'beta'}
                onClick={() => setActiveSection('beta')}
                className={`px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeSection === 'beta'
                    ? 'bg-[#FFFEFA] dark:bg-stone-800 text-stone-900 dark:text-stone-100 shadow-xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                }`}
              >
                内测管理
                {betaOverview && (
                  <span className="ml-1.5 font-mono tabular-nums text-[11px] text-stone-500 dark:text-stone-400">
                    ({betaOverview.users.length})
                  </span>
                )}
              </button>
            </div>

            <div>
              <h1 className="text-lg font-bold text-stone-900 dark:text-stone-100 leading-tight">
                {activeSection === 'analytics'
                  ? 'MVP 内测转化与 AI 成本监控'
                  : '内测邀请码、用户与共享词典缓存管理'}
              </h1>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                {activeSection === 'analytics'
                  ? '本地 SQLite 持久化统计 · 覆盖复习漏斗、AI 造句题提交、响应耗时、成功率与 Token 消耗'
                  : `游客免费体验 ${betaOverview?.limits.guestTrialLimit ?? 3} 次 · 注册用户凭邀请码准入并享每日 ${betaOverview?.limits.userDailyAiLimit ?? 10} 次实时 AI 额度（命中公共词库缓存不扣次数）`}
              </p>
            </div>
          </div>

          {activeSection === 'analytics' && (
            <div
              role="group"
              aria-label="统计时间范围"
              className="inline-flex items-center p-1 rounded-lg bg-[#EFE8DC] dark:bg-stone-900 border border-[#E6DDD0] dark:border-stone-800 self-start md:self-auto"
            >
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setRange(opt.value)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    range === opt.value
                      ? 'bg-[#FFFEFA] dark:bg-stone-800 text-stone-900 dark:text-stone-100 shadow-xs'
                      : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Error State */}
        {dataError && (
          <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{dataError}</span>
            </div>
            <button
              type="button"
              onClick={fetchDashboardData}
              className="px-3 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              重试
            </button>
          </div>
        )}

        {activeSection === 'analytics' ? (
          <>
        {/* 5-Column Core KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          {isLoadingData && !overview ? (
            Array.from({ length: 5 }).map((_, i) => (
              <div
                key={i}
                className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-3 animate-pulse"
              >
                <div className="h-3.5 w-24 bg-stone-200 dark:bg-stone-800 rounded" />
                <div className="h-8 w-28 bg-stone-200 dark:bg-stone-800 rounded" />
                <div className="h-3 w-44 bg-stone-100 dark:bg-stone-800/70 rounded" />
              </div>
            ))
          ) : (
            <>
              {/* KPI 1: Review Completion Rate */}
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>复习完成率</span>
                  <span className="font-mono tabular-nums">
                    访客 {formatNumber(learning?.uniqueVisitors || 0)}
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatPercent(learning?.reviewCompletionRate ?? null)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  完成 {formatNumber(learning?.reviewSessionsCompleted || 0)} / 发起{' '}
                  {formatNumber(learning?.reviewSessionsStarted || 0)} 会话 ·{' '}
                  {formatNumber(learning?.totalCardsCompleted || 0)} 张完成
                </div>
              </div>

              {/* KPI 2: AI Sentence Submission Rate */}
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>AI 造句题提交率</span>
                  <span className="font-mono tabular-nums">
                    新增词卡 {formatNumber(learning?.cardsAdded || 0)}
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatPercent(learning?.sentenceSubmissionRate ?? null)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  提交 {formatNumber(learning?.uniquePromptsSubmitted || 0)} / 曝光{' '}
                  {formatNumber(learning?.uniquePromptsExposed || 0)} 题 · 总提交{' '}
                  {formatNumber(learning?.totalSentenceSubmitted || 0)} 次
                </div>
              </div>

              {/* KPI 3: AI Request Success Rate */}
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>AI 接口成功率</span>
                  <span
                    className={`text-xs font-medium ${
                      (ai?.errorCount || 0) === 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : (ai?.successRate ?? 100) >= 95
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {(ai?.totalRequests || 0) === 0
                      ? '暂无调用'
                      : (ai?.errorCount || 0) === 0
                      ? '运行正常'
                      : `失败 ${ai?.errorCount} 次`}
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatPercent(ai?.successRate ?? null)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  成功 {formatNumber(ai?.successCount || 0)} / 总请求{' '}
                  {formatNumber(ai?.totalRequests || 0)} · 缓存命中{' '}
                  {formatPercent(ai?.cacheHitRate ?? null)}
                </div>
              </div>

              {/* KPI 4: AI Latency & Token Consumption */}
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>累计 Token 与实时均耗</span>
                  <span className="font-mono tabular-nums">
                    P95 {formatLatency(ai?.p95UncachedLatencyMs || ai?.p95LatencyMs || 0)}
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatNumber(ai?.totalTokens || 0)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  实时均耗 {formatLatency(ai?.avgUncachedLatencyMs || 0)} · 均单次{' '}
                  {formatNumber(ai?.avgTokensPerUncachedReq || 0)} tok
                </div>
              </div>

              {/* KPI 5: Estimated AI Spend (CNY & USD) */}
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-amber-300/70 dark:border-amber-800/70 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>估算 AI 花费</span>
                  <span className="font-mono tabular-nums text-amber-800 dark:text-amber-300">
                    {formatUsd(ai?.estimatedCostUsd)}
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-amber-900 dark:text-amber-300">
                  {formatCny(ai?.estimatedCostCny)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  均单次实时 {formatCny(ai?.avgCostCnyPerUncachedReq)} · 缓存命中 ¥0
                </div>
              </div>
            </>
          )}
        </section>

        {/* Mid 2-Column Section: Mode Funnel & Daily Activity */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* Left: Review Mode Funnel */}
          <div className="lg:col-span-5 bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                复习模式转化对比
              </h2>
              <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                单句 {formatNumber(learning?.singleLiteSubmitted || 0)} · 串联{' '}
                {formatNumber(learning?.comboSubmitted || 0)}
              </span>
            </div>

            <div className="space-y-4">
              {(learning?.modeBreakdown || []).map((item) => {
                const pct = item.completionRate ?? 0;
                return (
                  <div key={item.mode} className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-stone-800 dark:text-stone-200">
                        {MODE_LABELS[item.mode]}
                      </span>
                      <span className="text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                        完成率 {formatPercent(item.completionRate)} · 会话{' '}
                        {item.completedSessions}/{item.startedSessions} · 卡片{' '}
                        {item.cardsCompleted}/{item.cardsShown}
                      </span>
                    </div>
                    <div className="w-full h-2 rounded-sm bg-[#EFE8DC] dark:bg-stone-800 overflow-hidden">
                      <div
                        className="h-full bg-amber-600 dark:bg-amber-500 transition-all duration-200"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                  </div>
                );
              })}

              {(!learning || learning.reviewSessionsStarted === 0) && (
                <p className="text-xs text-stone-400 dark:text-stone-500 pt-2">
                  当前时间范围内尚未记录到复习会话。返回学习页体验一次今日轻练、翻卡或串联后刷新即可看到实时漏斗。
                </p>
              )}
            </div>
          </div>

          {/* Right: Daily Request & Token Trend */}
          <div className="lg:col-span-7 bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 flex flex-col justify-between space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                每日 AI 调用与 Token 趋势
              </h2>
              <div className="flex items-center gap-3 text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                <span>输入 {formatNumber(ai?.totalPromptTokens || 0)}</span>
                <span aria-hidden="true">·</span>
                <span>输出 {formatNumber(ai?.totalOutputTokens || 0)}</span>
              </div>
            </div>

            {overview && overview.dailyTrend.length > 0 ? (
              <div className="space-y-2">
                <div className="grid grid-cols-7 sm:grid-cols-14 gap-1.5 items-end h-32 pt-2">
                  {overview.dailyTrend.map((day) => {
                    const heightPct = Math.max(
                      6,
                      Math.round((day.aiRequests / maxDailyRequests) * 100)
                    );
                    const errorPct =
                      day.aiRequests > 0
                        ? Math.round((day.aiErrors / day.aiRequests) * 100)
                        : 0;
                    return (
                      <div
                        key={day.date}
                        title={`${day.date} | 请求 ${day.aiRequests} 次 (失败 ${day.aiErrors}) | Tokens ${formatNumber(day.totalTokens)} | 预估花费 ${formatCny(day.estimatedCostCny)} | 造句提交 ${day.sentenceSubmitted}`}
                        className="flex flex-col items-center justify-end h-full gap-1 group"
                      >
                        <div className="w-full max-w-[28px] flex flex-col justify-end h-full">
                          <div
                            className="w-full rounded-t-sm bg-amber-600/85 dark:bg-amber-500/85 relative overflow-hidden transition-opacity group-hover:opacity-100 opacity-90"
                            style={{ height: `${heightPct}%` }}
                          >
                            {errorPct > 0 && (
                              <div
                                className="w-full bg-rose-600 absolute top-0 left-0"
                                style={{ height: `${Math.max(15, errorPct)}%` }}
                              />
                            )}
                          </div>
                        </div>
                        <span className="text-[10px] font-mono tabular-nums text-stone-400">
                          {day.date.slice(5)}
                        </span>
                      </div>
                    );
                  })}
                </div>
                <div className="flex items-center justify-between text-[11px] text-stone-500 dark:text-stone-400 pt-1 border-t border-[#EFE8DC] dark:border-stone-800">
                  <span>悬停柱体查看当日请求数、报错数、Token、预估花费与造句提交明细</span>
                  <span className="font-mono tabular-nums">
                    峰值 {formatNumber(maxDailyRequests)} req/day
                  </span>
                </div>
              </div>
            ) : (
              <div className="h-32 flex items-center justify-center text-xs text-stone-400 dark:text-stone-500 border border-dashed border-[#E6DDD0] dark:border-stone-800 rounded-lg">
                暂无每日趋势数据，触发 AI 表达解析或造句检验后自动生成
              </div>
            )}
          </div>
        </section>

        {/* Endpoint Breakdown Table */}
        <section className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#EAE2D6] dark:border-stone-800 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
              分接口 AI 耗时、成功率、Token 与估算花费
            </h2>
            <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
              {ai?.endpoints.length || 0} 个活跃接口 · 合计 {formatCny(ai?.estimatedCostCny)}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                  <th className="py-2.5 px-5 text-left font-medium">接口名称</th>
                  <th className="py-2.5 px-3 text-right font-medium">调用量</th>
                  <th className="py-2.5 px-3 text-right font-medium">缓存命中</th>
                  <th className="py-2.5 px-3 text-right font-medium">成功率</th>
                  <th className="py-2.5 px-3 text-right font-medium">平均耗时</th>
                  <th className="py-2.5 px-3 text-right font-medium">P95 耗时</th>
                  <th className="py-2.5 px-3 text-right font-medium">Prompt Tok</th>
                  <th className="py-2.5 px-3 text-right font-medium">Output Tok</th>
                  <th className="py-2.5 px-3 text-right font-medium">Total Tok</th>
                  <th className="py-2.5 px-5 text-right font-medium">估算花费</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                {ai && ai.endpoints.length > 0 ? (
                  ai.endpoints.map((ep) => (
                    <tr
                      key={ep.endpoint}
                      className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-5 text-left">
                        <div className="font-medium text-stone-900 dark:text-stone-100">
                          {ENDPOINT_LABELS[ep.endpoint] || ep.endpoint}
                        </div>
                        <div className="text-[11px] font-mono text-stone-400">
                          /api/{ep.endpoint}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-stone-200">
                        {formatNumber(ep.totalRequests)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-stone-300">
                        {ep.cacheHitRate.toFixed(1)}%
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        <span
                          className={
                            ep.errorCount === 0
                              ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                              : ep.successRate >= 90
                              ? 'text-amber-700 dark:text-amber-400 font-medium'
                              : 'text-rose-700 dark:text-rose-400 font-medium'
                          }
                        >
                          {ep.successRate.toFixed(1)}%
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-stone-200">
                        {formatLatency(ep.avgLatencyMs)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-stone-300">
                        {formatLatency(ep.p95LatencyMs)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-stone-300">
                        {formatNumber(ep.promptTokens)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-stone-300">
                        {formatNumber(ep.outputTokens)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-stone-900 dark:text-stone-100">
                        {formatNumber(ep.totalTokens)}
                      </td>
                      <td className="py-2.5 px-5 text-right font-mono tabular-nums font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                        {formatCny(ep.estimatedCostCny)}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={10}
                      className="py-8 px-5 text-center text-xs text-stone-400 dark:text-stone-500"
                    >
                      当前时间范围内暂无 AI 接口调用记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="px-5 py-2.5 border-t border-[#EFE8DC] dark:border-stone-800 bg-[#FAF6F0]/50 dark:bg-stone-950/30 text-[11px] text-stone-500 dark:text-stone-400">
            参考费率估算（含思考 Token，汇率 1 USD ≈ ¥{ai?.usdToCnyRate || 7.25}）：Flash-Lite $0.30 / $2.50、4-Hydrogen $1.50 / $7.50、Transcribe $2.00 / $12.00（per 1M tokens）；缓存命中与 TTS 朗读计 ¥0。
          </div>
        </section>

        {/* Recent AI Request Logs Table */}
        <section className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#EAE2D6] dark:border-stone-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                近期 AI 请求明细流水
              </h2>
              <p className="text-[11px] text-stone-400 mt-0.5">
                展示最新 {logs.length} 条记录，用于排查超时、模型切换与单次 Token 异常
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="按接口筛选"
                value={endpointFilter}
                onChange={(e) => setEndpointFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs text-stone-700 dark:text-stone-200 focus:outline-none focus:ring-1 focus:ring-amber-600"
              >
                <option value="all">全部接口</option>
                {availableEndpoints.map((ep) => (
                  <option key={ep} value={ep}>
                    {ENDPOINT_LABELS[ep] ? `${ENDPOINT_LABELS[ep]} (${ep})` : ep}
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center p-0.5 rounded-lg bg-[#EFE8DC] dark:bg-stone-950 border border-[#E6DDD0] dark:border-stone-800">
                {(
                  [
                    { value: 'all', label: '全部' },
                    { value: 'error', label: '仅失败' },
                    { value: 'live', label: '实时调用' },
                    { value: 'cache', label: '缓存命中' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setLogFilter(item.value)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      logFilter === item.value
                        ? 'bg-[#FFFEFA] dark:bg-stone-800 text-stone-900 dark:text-stone-100'
                        : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-100'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                  <th className="py-2.5 px-5 text-left font-medium">时间</th>
                  <th className="py-2.5 px-3 text-left font-medium">接口</th>
                  <th className="py-2.5 px-3 text-left font-medium">模型 / 来源</th>
                  <th className="py-2.5 px-3 text-left font-medium">状态</th>
                  <th className="py-2.5 px-3 text-right font-medium">耗时</th>
                  <th className="py-2.5 px-3 text-right font-medium">
                    Tokens (入/出/总)
                  </th>
                  <th className="py-2.5 px-3 text-right font-medium">估算花费</th>
                  <th className="py-2.5 px-5 text-left font-medium">错误详情</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                {logs.length > 0 ? (
                  logs.map((row) => (
                    <tr
                      key={row.id}
                      className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                    >
                      <td className="py-2.5 px-5 text-left font-mono tabular-nums text-stone-500 dark:text-stone-400 whitespace-nowrap">
                        {formatTime(row.createdAt)}
                      </td>
                      <td className="py-2.5 px-3 text-left font-medium text-stone-800 dark:text-stone-200 whitespace-nowrap">
                        {ENDPOINT_LABELS[row.endpoint] || row.endpoint}
                      </td>
                      <td className="py-2.5 px-3 text-left text-stone-600 dark:text-stone-300 whitespace-nowrap">
                        <span className="font-mono text-[11px]">{row.modelUsed}</span>
                        <span className="text-stone-400 mx-1.5">·</span>
                        <span className="text-[11px] text-stone-500">
                          {row.cacheHit ? '缓存' : '实时'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-left whitespace-nowrap">
                        {row.status === 'success' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>成功 ({row.httpStatus})</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-rose-700 dark:text-rose-400 font-medium">
                            <AlertCircle className="w-3.5 h-3.5" />
                            <span>失败 ({row.httpStatus})</span>
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-stone-200 whitespace-nowrap">
                        {formatLatency(row.latencyMs)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-600 dark:text-stone-300 whitespace-nowrap">
                        {row.cacheHit
                          ? '0 / 0 / 0'
                          : `${formatNumber(row.promptTokens)} / ${formatNumber(
                              row.outputTokens
                            )} / ${formatNumber(row.totalTokens)}`}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-amber-800 dark:text-amber-300 whitespace-nowrap">
                        {row.cacheHit ? (
                          <span className="text-stone-400">¥0</span>
                        ) : (
                          formatCny(row.estimatedCostCny)
                        )}
                      </td>
                      <td className="py-2.5 px-5 text-left text-rose-700 dark:text-rose-400 max-w-xs truncate">
                        {row.errorMessage || <span className="text-stone-300 dark:text-stone-600">—</span>}
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td
                      colSpan={8}
                      className="py-8 px-5 text-center text-xs text-stone-400 dark:text-stone-500"
                    >
                      当前筛选条件下暂无 AI 请求流水记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
          </>
        ) : (
          /* ================================================================== */
          /* Closed-Beta Management View (Invites, Users, Global Dict Cache)    */
          /* ================================================================== */
          <div className="space-y-6">
            {/* 3-Column Beta Summary Strip */}
            <section className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>注册内测用户</span>
                  <span className="font-mono tabular-nums">
                    每日限额 {betaOverview?.limits.userDailyAiLimit ?? 10} 次 AI
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatNumber(betaOverview?.users.length || 0)}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  游客限免 {betaOverview?.limits.guestTrialLimit ?? 3} 次 · 云端词卡{' '}
                  {formatNumber(
                    (betaOverview?.users || []).reduce((sum, u) => sum + u.cardCount, 0)
                  )}{' '}
                  张
                </div>
              </div>

              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>邀请码核销进度</span>
                  <span className="font-mono tabular-nums">
                    启用 {(betaOverview?.invites || []).filter((i) => i.isActive).length} 个
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatNumber(
                    (betaOverview?.invites || []).reduce((sum, i) => sum + i.usedCount, 0)
                  )}{' '}
                  <span className="text-base font-normal text-stone-400">
                    /{' '}
                    {formatNumber(
                      (betaOverview?.invites || []).reduce((sum, i) => sum + i.maxUses, 0)
                    )}
                  </span>
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400">
                  默认种子邀请码可在下方复制分发或随时停用
                </div>
              </div>

              <div className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl p-5 space-y-1.5">
                <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400">
                  <span>持久化公共缓存复用</span>
                  <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                    0 Token 命中
                  </span>
                </div>
                <div className="text-3xl font-bold font-mono tabular-nums text-stone-900 dark:text-stone-100">
                  {formatNumber(
                    (betaOverview?.globalCache.totalCachedExpressions || 0) +
                      (betaOverview?.globalCache.totalCachedScenarios || 0) +
                      (betaOverview?.globalCache.totalCachedSentences || 0) +
                      (betaOverview?.globalCache.totalCachedAlignHighlights || 0)
                  )}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  词典 {formatNumber(betaOverview?.globalCache.totalCachedExpressions || 0)} · 场景{' '}
                  {formatNumber(betaOverview?.globalCache.totalCachedScenarios || 0)} · 拆解{' '}
                  {formatNumber(betaOverview?.globalCache.totalCachedSentences || 0)} · 省流{' '}
                  {formatNumber(betaOverview?.globalCache.totalCacheHitsSaved || 0)} 次
                </div>
              </div>
            </section>

            {/* Invite Code Management Section */}
            <section className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#EAE2D6] dark:border-stone-800 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                    内测邀请码管理
                  </h2>
                  <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                    共 {betaOverview?.invites.length || 0} 个邀请码
                  </span>
                </div>

                {betaActionError && (
                  <div className="p-2.5 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{betaActionError}</span>
                  </div>
                )}

                <form
                  onSubmit={handleCreateInvite}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
                >
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      自定义邀请码（留空自动生成）
                    </label>
                    <input
                      type="text"
                      value={newInviteCode}
                      onChange={(e) => setNewInviteCode(e.target.value.toUpperCase())}
                      placeholder="如：BATCH2-VIP"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs font-mono uppercase text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      最大名额
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={newInviteMaxUses}
                      onChange={(e) => setNewInviteMaxUses(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs font-mono tabular-nums text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      渠道 / 批次备注
                    </label>
                    <input
                      type="text"
                      value={newInviteNote}
                      onChange={(e) => setNewInviteNote(e.target.value)}
                      placeholder="如：小红书内测群 / 朋友种子用户"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={creatingInvite}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-stone-900 hover:bg-stone-800 dark:bg-amber-600 dark:hover:bg-amber-500 text-white text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{creatingInvite ? '生成中...' : '新建邀请码'}</span>
                    </button>
                  </div>
                </form>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                      <th className="py-2.5 px-5 text-left font-medium">邀请码</th>
                      <th className="py-2.5 px-3 text-left font-medium">备注</th>
                      <th className="py-2.5 px-3 text-right font-medium">核销 / 名额</th>
                      <th className="py-2.5 px-3 text-left font-medium">状态</th>
                      <th className="py-2.5 px-3 text-left font-medium">创建时间</th>
                      <th className="py-2.5 px-5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                    {(betaOverview?.invites || []).map((inv) => (
                      <tr
                        key={inv.code}
                        className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                      >
                        <td className="py-2.5 px-5 font-mono font-semibold text-stone-900 dark:text-stone-100 whitespace-nowrap">
                          {inv.code}
                        </td>
                        <td className="py-2.5 px-3 text-stone-600 dark:text-stone-300 max-w-xs truncate">
                          {inv.note || <span className="text-stone-400">—</span>}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-stone-200 whitespace-nowrap">
                          {inv.usedCount} / {inv.maxUses}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <span
                            className={
                              inv.isActive
                                ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                : 'text-stone-400 dark:text-stone-500'
                            }
                          >
                            {inv.isActive ? '启用中' : '已停用'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-stone-500 dark:text-stone-400 whitespace-nowrap">
                          {formatTime(inv.createdAt)}
                        </td>
                        <td className="py-2.5 px-5 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => handleCopyInviteCode(inv.code)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 cursor-pointer"
                          >
                            {copiedCode === inv.code ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-600" />
                                <span>已复制</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>复制</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleInviteActive(inv)}
                            className="inline-flex items-center px-2 py-1 rounded border border-[#EAE2D6] dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 cursor-pointer"
                          >
                            {inv.isActive ? '停用' : '启用'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Paid Credit-Pack Code Management Section */}
            <section className="bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-[#EAE2D6] dark:border-stone-800 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                      AI 买断额度包兑换码管理
                    </h2>
                    <p className="text-[11px] text-stone-500 dark:text-stone-400 mt-0.5">
                      一次性兑换永久不过期，可用于主 AI、批量未缓存补全与语音转写
                    </p>
                  </div>
                  <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                    共 {(betaOverview?.creditCodes || []).length} 个兑换码
                  </span>
                </div>

                <form
                  onSubmit={handleCreateCreditCode}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end"
                >
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      自定义兑换码（留空自动生成）
                    </label>
                    <input
                      type="text"
                      value={newCreditCode}
                      onChange={(e) => setNewCreditCode(e.target.value.toUpperCase())}
                      placeholder="如：PACK300-VIP"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs font-mono uppercase text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      额度点数（点）
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100000}
                      value={newCreditAmount}
                      onChange={(e) => setNewCreditAmount(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs font-mono tabular-nums text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      可用人数
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={10000}
                      value={newCreditMaxUses}
                      onChange={(e) => setNewCreditMaxUses(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs font-mono tabular-nums text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block text-[11px] text-stone-500 dark:text-stone-400 mb-1">
                      订单 / 套餐备注
                    </label>
                    <input
                      type="text"
                      value={newCreditNote}
                      onChange={(e) => setNewCreditNote(e.target.value)}
                      placeholder="如：¥19.9 轻享包 300点"
                      className="w-full px-3 py-1.5 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-950 text-xs text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <button
                      type="submit"
                      disabled={creatingCreditCode}
                      className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{creatingCreditCode ? '生成中...' : '生成额度码'}</span>
                    </button>
                  </div>
                </form>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-stone-500 dark:text-stone-400">
                  <span>快捷填入套餐：</span>
                  {[
                    { label: '¥19.9 轻享包 · 300点', amount: '300', note: '¥19.9 轻享加油包 300点' },
                    { label: '¥49.9 高频包 · 1000点', amount: '1000', note: '¥49.9 高频加油包 1000点' },
                    { label: '¥109.9 买断尊享包 · 2500点', amount: '2500', note: '¥109.9 买断尊享包 2500点' },
                  ].map((preset) => (
                    <button
                      key={preset.amount}
                      type="button"
                      onClick={() => {
                        setNewCreditAmount(preset.amount);
                        setNewCreditNote(preset.note);
                        setNewCreditMaxUses('1');
                      }}
                      className="px-2 py-0.5 rounded-md border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800 hover:border-amber-500 text-stone-700 dark:text-stone-300 transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                      <th className="py-2.5 px-5 text-left font-medium">兑换码</th>
                      <th className="py-2.5 px-3 text-right font-medium">永久额度</th>
                      <th className="py-2.5 px-3 text-left font-medium">备注</th>
                      <th className="py-2.5 px-3 text-right font-medium">已兑换 / 上限</th>
                      <th className="py-2.5 px-3 text-left font-medium">状态</th>
                      <th className="py-2.5 px-5 text-right font-medium">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                    {(betaOverview?.creditCodes || []).length > 0 ? (
                      (betaOverview?.creditCodes || []).map((cc) => (
                        <tr
                          key={cc.code}
                          className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                        >
                          <td className="py-2.5 px-5 font-mono font-semibold text-stone-900 dark:text-stone-100 whitespace-nowrap">
                            {cc.code}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                            +{formatNumber(cc.credits)} 点
                          </td>
                          <td className="py-2.5 px-3 text-stone-600 dark:text-stone-300 max-w-xs truncate">
                            {cc.note || <span className="text-stone-400">—</span>}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono tabular-nums text-stone-800 dark:text-stone-200 whitespace-nowrap">
                            {cc.usedCount} / {cc.maxUses}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={
                                cc.isActive
                                  ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                  : 'text-stone-400 dark:text-stone-500'
                              }
                            >
                              {cc.isActive ? '可用' : '已停用'}
                            </span>
                          </td>
                          <td className="py-2.5 px-5 text-right whitespace-nowrap space-x-2">
                            <button
                              type="button"
                              onClick={() => handleCopyInviteCode(cc.code)}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 cursor-pointer"
                            >
                              {copiedCode === cc.code ? (
                                <>
                                  <Check className="w-3 h-3 text-emerald-600" />
                                  <span>已复制</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>复制</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleToggleCreditCodeActive(cc)}
                              className="inline-flex items-center px-2 py-1 rounded border border-[#EAE2D6] dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 cursor-pointer"
                            >
                              {cc.isActive ? '停用' : '启用'}
                            </button>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-6 px-5 text-center text-xs text-stone-400 dark:text-stone-500"
                        >
                          尚未生成额度包兑换码，可在上方创建一次性买断额度码分发给付费用户
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Registered Beta Users & Global Cache Grid */}
            <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Registered Beta Users */}
              <div className="lg:col-span-7 bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#EAE2D6] dark:border-stone-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                    内测注册用户列表
                  </h2>
                  <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                    {betaOverview?.users.length || 0} 人
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                        <th className="py-2.5 px-5 text-left font-medium">用户</th>
                        <th className="py-2.5 px-3 text-left font-medium">阶段</th>
                        <th className="py-2.5 px-3 text-right font-medium">今日主/批/语/词</th>
                        <th className="py-2.5 px-3 text-right font-medium">永久额度</th>
                        <th className="py-2.5 px-5 text-right font-medium">快捷充值</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                      {betaOverview && betaOverview.users.length > 0 ? (
                        betaOverview.users.map((u) => (
                          <tr
                            key={u.id}
                            className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                          >
                            <td className="py-2.5 px-5">
                              <div className="font-medium text-stone-900 dark:text-stone-100">
                                {u.avatar} {u.name}
                              </div>
                              <div className="text-[11px] text-stone-400 truncate max-w-[170px]">
                                {u.email} · {u.cardCount}词 / {u.sentenceCount}句
                              </div>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              {u.trialActive ? (
                                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                                  首周剩{u.trialDaysLeft}天
                                </span>
                              ) : (
                                <span className="text-[11px] text-stone-400 dark:text-stone-500">
                                  已过首周
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-stone-700 dark:text-stone-300">
                              <span
                                className={
                                  u.todayAiUsed >= (betaOverview.limits.userDailyAiLimit || 10)
                                    ? 'text-rose-700 dark:text-rose-400 font-semibold'
                                    : ''
                                }
                              >
                                {u.todayAiUsed}
                              </span>
                              <span className="text-stone-400">/</span>
                              <span>{u.todayBatchUsed || 0}</span>
                              <span className="text-stone-400">/</span>
                              <span>{u.todayVoiceUsed || 0}</span>
                              <span className="text-stone-400">/</span>
                              <span>{u.todayAssistUsed || 0}</span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-amber-800 dark:text-amber-300 whitespace-nowrap">
                              {formatNumber(u.paidAiCredits || 0)}
                            </td>
                            <td className="py-2.5 px-5 text-right whitespace-nowrap space-x-1">
                              <button
                                type="button"
                                disabled={grantingUserId === u.id}
                                onClick={() => handleGrantUserCredits(u.id, 100)}
                                className="px-2 py-0.5 rounded border border-[#EAE2D6] dark:border-stone-700 text-[11px] font-mono text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 disabled:opacity-50 cursor-pointer"
                              >
                                +100
                              </button>
                              <button
                                type="button"
                                disabled={grantingUserId === u.id}
                                onClick={() => handleGrantUserCredits(u.id, 300)}
                                className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 text-[11px] font-mono text-amber-800 dark:text-amber-300 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 disabled:opacity-50 cursor-pointer"
                              >
                                +300
                              </button>
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={5}
                            className="py-8 px-5 text-center text-xs text-stone-400 dark:text-stone-500"
                          >
                            暂无内测注册用户，分发上方邀请码后即可实时查看用户学习与额度消耗
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Top Cached Global Expressions */}
              <div className="lg:col-span-5 bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 rounded-xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#EAE2D6] dark:border-stone-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
                    公共词典缓存 Top 20
                  </h2>
                  <span className="text-xs text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                    跨用户复用
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b border-[#EAE2D6] dark:border-stone-800 text-stone-500 dark:text-stone-400 bg-[#FAF6F0]/70 dark:bg-stone-950/40">
                        <th className="py-2.5 px-5 text-left font-medium">表达</th>
                        <th className="py-2.5 px-3 text-left font-medium">语域</th>
                        <th className="py-2.5 px-5 text-right font-medium">复用命中</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                      {betaOverview && betaOverview.globalCache.topExpressions.length > 0 ? (
                        betaOverview.globalCache.topExpressions.map((item) => (
                          <tr
                            key={`${item.expression}-${item.updatedAt}`}
                            className="hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/40 transition-colors"
                          >
                            <td className="py-2.5 px-5 font-serif font-semibold text-stone-900 dark:text-stone-100">
                              {item.expression}
                            </td>
                            <td className="py-2.5 px-3 text-stone-500 dark:text-stone-400 whitespace-nowrap">
                              {item.register}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatNumber(item.hitCount)}
                            </td>
                          </tr>
                        ))
                      ) : (
                        <tr>
                          <td
                            colSpan={3}
                            className="py-8 px-5 text-center text-xs text-stone-400 dark:text-stone-500"
                          >
                            录入并解析新表达后，将自动沉淀为公共词典缓存供后续用户 0-Token 复用
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
