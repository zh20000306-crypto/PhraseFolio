import React, { useEffect, useState } from 'react';
import {
  X,
  Gift,
  Check,
  Copy,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  KeyRound,
  ShieldCheck,
} from 'lucide-react';
import { QuotaStatus, UserAccount } from '../types/user';
import { postJson } from '../utils/api';

interface CreditPackPlan {
  id: 'pack_300' | 'pack_1000' | 'buyout_2500';
  name: string;
  price: string;
  credits: number;
  unitPrice: string;
  subtitle: string;
  recommended?: boolean;
}

const CREDIT_PACK_PLANS: CreditPackPlan[] = [
  {
    id: 'pack_300',
    name: '轻享加油包',
    price: '¥19.9',
    credits: 300,
    unitPrice: '约 ¥0.066 / 点',
    subtitle: '低门槛按需补充，适合轻量复习与偶尔批量导入',
  },
  {
    id: 'pack_1000',
    name: '高频加油包',
    price: '¥49.9',
    credits: 1000,
    unitPrice: '约 ¥0.050 / 点 · 省 25%',
    subtitle: '性价比主力档，满足数月高频造句精批与词库补全',
    recommended: true,
  },
  {
    id: 'buyout_2500',
    name: '买断尊享包',
    price: '¥109.9',
    credits: 2500,
    unitPrice: '约 ¥0.044 / 点 · 省 34%',
    subtitle: '软件功能买断 + 2,500 点永久额度，后续新功能优先体验',
  },
];

interface CreditPackModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: UserAccount | null;
  quota: QuotaStatus | null;
  reasonMessage?: string | null;
  onRedeemSuccess?: (creditsAdded: number) => void;
}

export const CreditPackModal: React.FC<CreditPackModalProps> = ({
  isOpen,
  onClose,
  user,
  quota,
  reasonMessage = null,
  onRedeemSuccess,
}) => {
  const [selectedPlanId, setSelectedPlanId] = useState<CreditPackPlan['id']>('pack_1000');
  const [redeemCode, setRedeemCode] = useState('');
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const [copiedOrderInfo, setCopiedOrderInfo] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setRedeemFeedback(null);
      setCopiedOrderInfo(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const selectedPlan =
    CREDIT_PACK_PLANS.find((p) => p.id === selectedPlanId) || CREDIT_PACK_PLANS[1];
  const paidCredits =
    quota?.mode === 'user' ? quota.paidCredits || 0 : user?.paidAiCredits || 0;
  const trialActive = quota?.mode === 'user' ? Boolean(quota.trialActive) : false;
  const trialDaysLeft = quota?.mode === 'user' ? quota.trialDaysLeft || 0 : 0;

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = redeemCode.trim().toUpperCase();
    if (!trimmed) {
      setRedeemFeedback({ type: 'error', message: '请先输入买断额度兑换码' });
      return;
    }

    setIsRedeeming(true);
    setRedeemFeedback(null);
    try {
      const resp = await postJson<{
        creditsAdded: number;
        paidCredits: number;
        message?: string;
      }>('/api/redeem-credits', { code: trimmed });
      setRedeemCode('');
      setRedeemFeedback({
        type: 'success',
        message:
          resp.message ||
          `已成功到账 +${resp.creditsAdded} 点永久 AI 额度，现在可以继续刚才的练习与补全。`,
      });
      onRedeemSuccess?.(resp.creditsAdded);
    } catch (err: any) {
      setRedeemFeedback({
        type: 'error',
        message: err?.message || '兑换失败，请核对兑换码是否正确或已被使用',
      });
    } finally {
      setIsRedeeming(false);
    }
  };

  const handleCopyOrderInfo = async () => {
    const emailText = user?.email || '未登录账号';
    const orderSnippet = [
      '【PhraseFolio AI 永久额度包】',
      `意向套餐：${selectedPlan.name}（${selectedPlan.price} / ${selectedPlan.credits.toLocaleString()} 点永久额度）`,
      `注册邮箱：${emailText}`,
    ].join('\n');

    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(orderSnippet);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = orderSnippet;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedOrderInfo(true);
      setTimeout(() => setCopiedOrderInfo(false), 3000);
    } catch {
      setCopiedOrderInfo(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-stone-950/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5 overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl border border-[#EAE2D6] dark:border-stone-800 shadow-2xl overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EFE8DC] dark:border-stone-800 flex items-start justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center space-x-2">
              <Gift className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
              <h2 className="font-serif font-bold text-lg text-stone-900 dark:text-stone-100 tracking-tight">
                AI 永久额度包与兑换
              </h2>
            </div>
            <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
              一次购买、永久不过期、绝不自动续费；命中共享词库缓存 0 消耗，基础复习与发音朗读永久免费。
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer shrink-0"
            aria-label="关闭窗口"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Contextual reason notice when triggered by hitting a quota limit */}
          {reasonMessage && (
            <div className="px-3.5 py-2.5 rounded-xl bg-[#FAF6F0] dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-800/50 text-xs text-amber-950 dark:text-amber-200 flex items-start space-x-2 leading-relaxed">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <span>{reasonMessage}</span>
            </div>
          )}

          {/* Current Account Balance Strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/80 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-stone-600 dark:text-stone-300">
              <span>
                当前账号：<strong className="text-stone-900 dark:text-stone-100">{user?.name || '已登录用户'}</strong>
              </span>
              <span aria-hidden="true" className="text-stone-300 dark:text-stone-600">·</span>
              <span>
                永久额度包余额：
                <strong className="font-mono tabular-nums text-amber-800 dark:text-amber-300 ml-0.5">
                  {paidCredits.toLocaleString()} 点
                </strong>
              </span>
            </div>
            <div className="text-[11px] text-stone-500 dark:text-stone-400 font-mono tabular-nums">
              {trialActive
                ? `首周体验剩 ${trialDaysLeft} 天 · 明日 00:00 刷新免费点数`
                : '首周体验已结束 · 仅实时 AI 消耗点数'}
            </div>
          </div>

          {/* 3 Buyout Credit Pack Cards */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-stone-800 dark:text-stone-200">
                选择买断额度方案（以「点」计费，全功能通用）
              </h3>
              <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                旗舰模型自由造句精批 2 点/次，录入/补全/语音 1 点/次
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {CREDIT_PACK_PLANS.map((plan) => {
                const isSelected = plan.id === selectedPlanId;
                return (
                  <button
                    key={plan.id}
                    type="button"
                    onClick={() => setSelectedPlanId(plan.id)}
                    className={`text-left p-4 rounded-xl border transition-all cursor-pointer flex flex-col justify-between space-y-3 ${
                      isSelected
                        ? 'border-amber-600 bg-[#FAF6F0] dark:bg-amber-950/25 ring-1 ring-amber-600/30'
                        : 'border-[#EAE2D6] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 hover:border-amber-400 dark:hover:border-amber-700'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-bold text-stone-900 dark:text-stone-100">
                          {plan.name}
                        </span>
                        {plan.recommended && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 whitespace-nowrap">
                            推荐
                          </span>
                        )}
                      </div>

                      <div className="flex items-baseline space-x-1.5">
                        <span className="text-2xl font-serif font-bold text-stone-900 dark:text-stone-100 tabular-nums">
                          {plan.price}
                        </span>
                        <span className="text-xs font-mono font-semibold text-amber-800 dark:text-amber-300 tabular-nums">
                          / {plan.credits.toLocaleString()} 点
                        </span>
                      </div>

                      <div className="text-[11px] text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                        {plan.unitPrice}
                      </div>
                    </div>

                    <p className="text-[11px] text-stone-600 dark:text-stone-400 leading-relaxed pt-2 border-t border-[#EFE8DC] dark:border-stone-800">
                      {plan.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Direct Redeem Form (for users who already bought a code) */}
          <div className="pt-4 border-t border-[#EFE8DC] dark:border-stone-800 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center space-x-1.5 text-xs font-semibold text-stone-800 dark:text-stone-200">
                <KeyRound className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>已有兑换码？立即核销到账</span>
              </div>
              <span className="text-[11px] text-stone-400">一码一用 · 绑定当前账号</span>
            </div>

            <form onSubmit={handleRedeem} className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={redeemCode}
                onChange={(e) => setRedeemCode(e.target.value.toUpperCase())}
                placeholder="输入买断额度兑换码（例如 PACK-XXXX-XXXX）"
                disabled={isRedeeming}
                className="flex-1 min-w-0 px-3.5 py-2.5 rounded-xl border border-[#DDD3C3] dark:border-stone-700 bg-[#FAF6F0]/60 dark:bg-stone-800/70 text-xs font-mono uppercase text-stone-900 dark:text-stone-100 placeholder:text-stone-400 focus:outline-none focus:border-amber-600 focus:ring-2 focus:ring-amber-600/15"
              />
              <button
                type="submit"
                disabled={isRedeeming || !redeemCode.trim()}
                className="px-5 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center space-x-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{isRedeeming ? '核销中...' : '立即兑换'}</span>
              </button>
            </form>

            {redeemFeedback && (
              <div
                className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
                  redeemFeedback.type === 'success'
                    ? 'bg-emerald-50/80 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-50/80 dark:bg-rose-950/35 border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300'
                }`}
              >
                <div className="flex items-start space-x-2">
                  {redeemFeedback.type === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  )}
                  <span className="leading-relaxed">{redeemFeedback.message}</span>
                </div>
                {redeemFeedback.type === 'success' && (
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    继续学习
                  </button>
                )}
              </div>
            )}
          </div>

          {/* How to Purchase / Get Code */}
          <div className="px-4 py-3.5 rounded-xl bg-[#FAF6F0]/80 dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="text-xs font-semibold text-stone-800 dark:text-stone-200">
                获取「{selectedPlan.name} · {selectedPlan.price}」兑换码或直充
              </div>
              <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                当前内测阶段采用人工发码或按注册邮箱直接到账，点击右侧复制下单信息发送给开发者即可开通。
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopyOrderInfo}
              className="px-3.5 py-2 rounded-xl border border-[#D6C7B2] dark:border-stone-600 bg-[#FFFEFA] dark:bg-stone-900 hover:border-amber-600 text-stone-800 dark:text-stone-200 text-xs font-semibold flex items-center justify-center space-x-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {copiedOrderInfo ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-emerald-700 dark:text-emerald-400">已复制购买信息</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                  <span>复制购买信息</span>
                </>
              )}
            </button>
          </div>

          {/* Transparent Always-Free Reassurance */}
          <div className="flex items-start space-x-2 text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <span>
              翻卡速记 · 选词填空 · 意群拼句 · 发音朗读 · 命中公共词库缓存 永久免费；所有注册用户每日另享 10 次免费划词/对齐（首周 20 次/天），超出才扣额度包。
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
