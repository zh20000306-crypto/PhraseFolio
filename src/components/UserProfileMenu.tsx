import React, { useState, useRef, useEffect } from 'react';
import {
  LogOut,
  BookOpen,
  PenTool,
  Flame,
  Sparkles,
  ChevronDown,
  Edit2,
  Check,
  Cloud,
  Zap,
  LogIn,
  SlidersHorizontal,
  Coffee,
  ArrowLeft,
  Gift,
} from 'lucide-react';
import { QuotaStatus, UserAccount } from '../types/user';
import { ExpressionCard } from '../types/card';
import { updateServerProfile, AVATAR_OPTIONS } from '../utils/auth';
import { postJson } from '../utils/api';
import { formatDate, getDueCards } from '../utils/srs';
import {
  clampFlashLimit,
  clampLiteLimit,
  FLASH_LIMIT_PRESETS,
  FlashDailyLimit,
  LITE_LIMIT_PRESETS,
  ReviewGoals,
} from '../utils/reviewSettings';

interface UserProfileMenuProps {
  user: UserAccount | null;
  quota: QuotaStatus | null;
  cards: ExpressionCard[];
  streak: number;
  reviewGoals: ReviewGoals;
  onUpdateReviewGoals: (nextGoals: ReviewGoals) => void;
  onOpenAuth: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
  onUserUpdated: (user: UserAccount) => void;
  onLogout: () => void;
}

export const UserProfileMenu: React.FC<UserProfileMenuProps> = ({
  user,
  quota,
  cards,
  streak,
  reviewGoals,
  onUpdateReviewGoals,
  onOpenAuth,
  onOpenCreditPack,
  onUserUpdated,
  onLogout,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [panelView, setPanelView] = useState<'summary' | 'goals' | 'profile'>('summary');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [editName, setEditName] = useState(user?.name || '');
  const [editAvatar, setEditAvatar] = useState(user?.avatar || '🦊');
  const [draftFlashLimit, setDraftFlashLimit] = useState<FlashDailyLimit>(
    reviewGoals.flashDailyLimit
  );
  const [draftFlashText, setDraftFlashText] = useState<string>(
    reviewGoals.flashDailyLimit === 'all' ? '' : String(reviewGoals.flashDailyLimit)
  );
  const [draftLiteLimit, setDraftLiteLimit] = useState<number>(reviewGoals.liteDailyLimit);
  const [draftLiteText, setDraftLiteText] = useState<string>(String(reviewGoals.liteDailyLimit));
  const [showRedeemBox, setShowRedeemBox] = useState(false);
  const [redeemCodeInput, setRedeemCodeInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemFeedback, setRedeemFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const handleRedeemCredits = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = redeemCodeInput.trim().toUpperCase();
    if (!trimmed) {
      setRedeemFeedback({ type: 'error', message: '请输入额度兑换码' });
      return;
    }
    setRedeeming(true);
    setRedeemFeedback(null);
    try {
      const resp = await postJson<{
        creditsAdded: number;
        paidCredits: number;
        message?: string;
      }>('/api/redeem-credits', { code: trimmed });
      setRedeemCodeInput('');
      setRedeemFeedback({
        type: 'success',
        message: resp.message || `已成功到账 +${resp.creditsAdded} 点永久 AI 额度`,
      });
    } catch (err: any) {
      setRedeemFeedback({
        type: 'error',
        message: err?.message || '兑换失败，请检查兑换码是否正确',
      });
    } finally {
      setRedeeming(false);
    }
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        setPanelView('summary');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const openGoalsEditor = () => {
    setDraftFlashLimit(reviewGoals.flashDailyLimit);
    setDraftFlashText(
      reviewGoals.flashDailyLimit === 'all' ? '' : String(reviewGoals.flashDailyLimit)
    );
    setDraftLiteLimit(reviewGoals.liteDailyLimit);
    setDraftLiteText(String(reviewGoals.liteDailyLimit));
    setPanelView('goals');
  };

  const handleSaveGoals = (e: React.FormEvent) => {
    e.preventDefault();
    const resolvedFlash: FlashDailyLimit =
      draftFlashLimit === 'all'
        ? 'all'
        : clampFlashLimit(draftFlashText ? Number(draftFlashText) : draftFlashLimit);
    const resolvedLite = clampLiteLimit(draftLiteText ? Number(draftLiteText) : draftLiteLimit);
    onUpdateReviewGoals({
      flashDailyLimit: resolvedFlash,
      liteDailyLimit: resolvedLite,
    });
    if (user) {
      setPanelView('summary');
    } else {
      setIsOpen(false);
      setPanelView('summary');
    }
  };

  const totalSentences = cards.reduce(
    (sum, c) => sum + (c.userSentences ? c.userSentences.length : 0),
    0
  );
  const dueCount = getDueCards(cards).length;

  const todayStr = formatDate();
  const todaySentencesCount = cards.reduce((sum, c) => {
    const todayList = (c.userSentences || []).filter(
      (s) => s.createdAt && s.createdAt.slice(0, 10) === todayStr
    );
    return sum + todayList.length;
  }, 0);
  const todayReviewedCount = cards.filter((c) => c.lastReviewedAt === todayStr).length;
  const todayStudyTotal = Math.max(todayReviewedCount, todaySentencesCount);

  const dailyGoalTarget =
    reviewGoals.flashDailyLimit === 'all'
      ? Math.max(1, cards.length)
      : reviewGoals.flashDailyLimit;
  const progressPercent = Math.min(100, Math.round((todayStudyTotal / dailyGoalTarget) * 100));

  const handleSaveProfile = async () => {
    if (!user) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      const updated = await updateServerProfile({
        name: editName.trim() || user.name,
        avatar: editAvatar,
        dailyGoal:
          reviewGoals.flashDailyLimit === 'all'
            ? Math.max(1, cards.length)
            : reviewGoals.flashDailyLimit,
      });
      onUserUpdated(updated);
      setPanelView('summary');
    } catch (err: any) {
      setSaveError(err?.message || '保存失败，请重试');
    } finally {
      setIsSaving(false);
    }
  };

  const renderGoalsForm = (showBackToSummary: boolean) => (
    <form onSubmit={handleSaveGoals} className="space-y-3.5">
      <div className="flex items-center justify-between pb-2 border-b border-[#EAE2D6] dark:border-stone-800">
        <div className="flex items-center space-x-1.5">
          {showBackToSummary && (
            <button
              type="button"
              onClick={() => setPanelView('summary')}
              className="p-1 -ml-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
              aria-label="返回"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="text-xs font-bold text-stone-900 dark:text-stone-100">
            每日复习数量设置
          </span>
        </div>
        <span className="text-[10px] text-stone-400 font-mono tabular-nums">
          待复习 {dueCount} / {cards.length}
        </span>
      </div>

      {/* 翻卡速记 · 每天复习数量 */}
      <div className="space-y-2 p-2.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700/80">
        <div className="flex items-center justify-between text-xs font-semibold text-stone-800 dark:text-stone-200">
          <span className="flex items-center space-x-1">
            <BookOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span>翻卡速记 · 每日数量</span>
          </span>
          <span className="font-mono text-amber-800 dark:text-amber-300 tabular-nums">
            {draftFlashLimit === 'all' ? '全部' : `${draftFlashLimit} 词`}
          </span>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {FLASH_LIMIT_PRESETS.map((preset) => {
            const isActive = draftFlashLimit === preset;
            return (
              <button
                key={String(preset)}
                type="button"
                onClick={() => {
                  setDraftFlashLimit(preset);
                  setDraftFlashText(preset === 'all' ? '' : String(preset));
                }}
                className={`py-1.5 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer tabular-nums ${
                  isActive
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-600 dark:text-stone-300 border-[#EAE2D6] dark:border-stone-700 hover:border-amber-400'
                }`}
              >
                {preset === 'all' ? '全部' : `${preset} 词`}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between pt-0.5">
          <label htmlFor="profile-flash-custom" className="text-[11px] text-stone-500">
            自定义（1-200）
          </label>
          <div className="flex items-center space-x-1">
            <input
              id="profile-flash-custom"
              type="text"
              inputMode="numeric"
              value={draftFlashText}
              onChange={(e) => {
                const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 3);
                setDraftFlashText(cleaned);
                if (cleaned && Number(cleaned) > 0) {
                  setDraftFlashLimit(clampFlashLimit(Number(cleaned)));
                }
              }}
              placeholder="如 12"
              className="w-16 px-2 py-1 rounded-lg bg-[#FFFEFA] dark:bg-stone-900 border border-[#DDD3C3] dark:border-stone-700 text-center text-xs font-mono font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-amber-500"
            />
            <span className="text-[11px] text-stone-500">词</span>
          </div>
        </div>
      </div>

      {/* 今日轻练 · 每天轻练数量 */}
      <div className="space-y-2 p-2.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700/80">
        <div className="flex items-center justify-between text-xs font-semibold text-stone-800 dark:text-stone-200">
          <span className="flex items-center space-x-1">
            <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span>今日轻练 · 每日句数</span>
          </span>
          <span className="font-mono text-amber-800 dark:text-amber-300 tabular-nums">
            {draftLiteLimit} 句
          </span>
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {LITE_LIMIT_PRESETS.map((preset) => {
            const isActive = draftLiteLimit === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setDraftLiteLimit(preset);
                  setDraftLiteText(String(preset));
                }}
                className={`py-1.5 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer tabular-nums ${
                  isActive
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-600 dark:text-stone-300 border-[#EAE2D6] dark:border-stone-700 hover:border-amber-400'
                }`}
              >
                {preset} 句
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between pt-0.5">
          <label htmlFor="profile-lite-custom" className="text-[11px] text-stone-500">
            自定义（1-50）
          </label>
          <div className="flex items-center space-x-1">
            <input
              id="profile-lite-custom"
              type="text"
              inputMode="numeric"
              value={draftLiteText}
              onChange={(e) => {
                const cleaned = e.target.value.replace(/[^\d]/g, '').slice(0, 2);
                setDraftLiteText(cleaned);
                if (cleaned && Number(cleaned) > 0) {
                  setDraftLiteLimit(clampLiteLimit(Number(cleaned)));
                }
              }}
              placeholder="如 5"
              className="w-16 px-2 py-1 rounded-lg bg-[#FFFEFA] dark:bg-stone-900 border border-[#DDD3C3] dark:border-stone-700 text-center text-xs font-mono font-semibold text-stone-900 dark:text-stone-100 focus:outline-none focus:border-amber-500"
            />
            <span className="text-[11px] text-stone-500">句</span>
          </div>
        </div>
      </div>

      <div className="flex items-center space-x-2 pt-1">
        <button
          type="button"
          onClick={() => {
            if (showBackToSummary) {
              setPanelView('summary');
            } else {
              setIsOpen(false);
            }
          }}
          className="flex-1 py-1.5 text-xs rounded-lg border border-[#EAE2D6] dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
        >
          取消
        </button>
        <button
          type="submit"
          className="flex-1 py-1.5 text-xs rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold flex items-center justify-center space-x-1 transition-colors cursor-pointer"
        >
          <Check className="w-3.5 h-3.5" />
          <span>保存并应用</span>
        </button>
      </div>
    </form>
  );

  if (!user) {
    const guestRemaining = quota?.mode === 'guest' ? quota.remaining : 3;
    const guestLimit = quota?.mode === 'guest' ? quota.limit : 3;

    return (
      <div className="relative flex items-center space-x-2 shrink-0" ref={menuRef}>
        <span
          title="游客免费完整 AI 体验剩余次数，注册登录可享每日 10 次额度"
          className="hidden md:inline-flex items-center space-x-1 text-[11px] font-mono tabular-nums text-stone-500 dark:text-stone-400 whitespace-nowrap shrink-0"
        >
          <Zap className="w-3 h-3 text-amber-600 dark:text-amber-400" />
          <span>体验 {guestRemaining}/{guestLimit}</span>
        </span>

        <button
          type="button"
          onClick={() => {
            if (isOpen) {
              setIsOpen(false);
            } else {
              openGoalsEditor();
              setIsOpen(true);
            }
          }}
          className="p-2 rounded-xl text-stone-500 hover:text-amber-800 dark:text-stone-400 dark:hover:text-amber-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 border border-transparent hover:border-[#EAE2D6] dark:hover:border-stone-700 transition-colors cursor-pointer shrink-0"
          title="设置每天复习数量"
          aria-label="设置每天复习数量"
        >
          <SlidersHorizontal className="w-4 h-4" />
        </button>

        <button
          type="button"
          onClick={() => {
            setIsOpen(false);
            onOpenAuth('register');
          }}
          className="px-3 sm:px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold shadow-xs flex items-center space-x-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" />
          <span className="sm:hidden">登录</span>
          <span className="hidden sm:inline">登录 / 内测注册</span>
        </button>

        {isOpen && (
          <div className="absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-1.5rem)] bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl shadow-2xl border border-[#EAE2D6] dark:border-stone-700 p-4 z-50 animate-in fade-in zoom-in-95 duration-150">
            {renderGoalsForm(false)}
          </div>
        )}
      </div>
    );
  }

  const aiRemaining = quota?.mode === 'user' ? quota.remaining : 10;
  const aiLimit = quota?.mode === 'user' ? quota.limit : 10;
  const aiUsed = quota?.mode === 'user' ? quota.used : 0;
  const paidCredits = quota?.mode === 'user' ? quota.paidCredits || 0 : user.paidAiCredits || 0;
  const trialActive = quota?.mode === 'user' ? Boolean(quota.trialActive) : false;
  const trialDaysLeft = quota?.mode === 'user' ? quota.trialDaysLeft || 0 : 0;
  const batchRemaining = quota?.mode === 'user' ? quota.batchRemaining ?? 0 : 0;
  const batchLimit = quota?.mode === 'user' ? quota.batchLimit ?? 0 : 0;
  const voiceRemaining = quota?.mode === 'user' ? quota.voiceRemaining ?? 0 : 0;
  const voiceLimit = quota?.mode === 'user' ? quota.voiceLimit ?? 0 : 0;
  const assistRemaining = quota?.mode === 'user' ? quota.assistRemaining ?? 0 : 0;
  const assistLimit = quota?.mode === 'user' ? quota.assistLimit ?? 0 : 0;
  const aiRemainingPct =
    aiLimit > 0
      ? Math.min(100, Math.max(0, Math.round((aiRemaining / Math.max(1, aiLimit)) * 100)))
      : paidCredits > 0
      ? 100
      : 0;

  return (
    <div className="relative" ref={menuRef}>
      {/* Trigger Button in Navbar */}
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        className="flex items-center space-x-2 p-1.5 rounded-2xl hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors border border-transparent hover:border-[#EAE2D6] dark:hover:border-stone-700 cursor-pointer group shrink-0"
      >
        <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-amber-700 to-orange-500 flex items-center justify-center text-base shadow-xs shrink-0">
          {user.avatar || '🦊'}
        </div>
        <div className="text-left hidden sm:block">
          <div className="text-xs font-bold text-stone-800 dark:text-stone-200 leading-tight max-w-[96px] truncate">
            {user.name}
          </div>
          <div className="text-[10px] text-stone-400 font-mono tabular-nums flex items-center space-x-1 whitespace-nowrap">
            <span>
              {aiLimit > 0
                ? `AI ${aiRemaining}/${aiLimit}点${paidCredits > 0 ? `+${paidCredits}` : ''}`
                : `额度包 ${paidCredits}点`}
            </span>
            <span>·</span>
            <span>{cards.length}词</span>
          </div>
        </div>
        <ChevronDown className="w-3.5 h-3.5 text-stone-400 group-hover:text-stone-600 transition-transform" />
      </button>

      {/* Profile Dropdown Card */}
      {isOpen && (
        <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl shadow-2xl border border-[#EAE2D6] dark:border-stone-700 p-4 z-50 animate-in fade-in zoom-in-95 duration-150">
          {panelView === 'summary' ? (
            <>
              {/* User Header */}
              <div className="flex items-start justify-between pb-3 border-b border-[#EAE2D6] dark:border-stone-800">
                <div className="flex items-center space-x-3 min-w-0">
                  <div className="w-11 h-11 rounded-xl bg-[#F6EBDA] dark:bg-amber-950/60 flex items-center justify-center text-2xl shrink-0">
                    {user.avatar || '🦊'}
                  </div>
                  <div className="overflow-hidden">
                    <div className="font-bold text-stone-900 dark:text-stone-100 text-sm truncate">
                      {user.name}
                    </div>
                    <div className="text-xs text-stone-400 truncate">{user.email}</div>
                    <div className="flex items-center space-x-2 text-[10px] mt-0.5">
                      <span className="inline-flex items-center space-x-0.5 text-amber-700 dark:text-amber-400 font-medium">
                        <Flame className="w-3 h-3 fill-current" />
                        <span>打卡 {streak} 天</span>
                      </span>
                      <span className="text-stone-300 dark:text-stone-700">·</span>
                      <span className="inline-flex items-center space-x-0.5 text-emerald-700 dark:text-emerald-400 font-medium">
                        <Cloud className="w-3 h-3" />
                        <span>云端已同步</span>
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setEditName(user.name);
                    setEditAvatar(user.avatar);
                    setSaveError(null);
                    setPanelView('profile');
                  }}
                  className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
                  title="编辑资料"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Daily AI Quota Meter + Paid Credit Pack + Trial Week */}
              <div className="my-3 p-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-stone-700 dark:text-stone-200">
                  <span className="flex items-center space-x-1">
                    <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>{trialActive ? '首周免费主 AI 额度' : 'AI 额度状态'}</span>
                  </span>
                  <span className="font-mono tabular-nums text-amber-800 dark:text-amber-300">
                    {trialActive ? `剩余 ${aiRemaining} / ${aiLimit} 点` : `额度包 ${paidCredits} 点`}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-sm bg-[#EFE8DC] dark:bg-stone-700 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      (trialActive ? aiRemaining : paidCredits) === 0
                        ? 'bg-rose-500'
                        : trialActive && aiRemaining <= 1
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                    }`}
                    style={{ width: `${aiRemainingPct}%` }}
                  />
                </div>
                <div className="text-[10px] text-stone-500 dark:text-stone-400 space-y-1">
                  <div className="text-amber-800/90 dark:text-amber-300/90 leading-snug">
                    旗舰模型自由造句精批 2 点/次，录入/补全/语音 1 点/次
                  </div>
                  <div className="flex items-center justify-between">
                    <span>
                      {trialActive
                        ? `今日已用 ${aiUsed} 点 · 命中共享缓存永久免费`
                        : '7 天免费体验已结束 · 基础复习与缓存命中永久免费'}
                    </span>
                  </div>
                  {trialActive ? (
                    <div className="pt-1 border-t border-[#EAE2D6]/70 dark:border-stone-700/70 text-emerald-700 dark:text-emerald-400 font-medium font-mono tabular-nums leading-relaxed">
                      首周剩{trialDaysLeft}天 · 批量 {batchRemaining}/{batchLimit} · 语音 {voiceRemaining}/{voiceLimit} · 划词 {assistRemaining}/{assistLimit}
                    </div>
                  ) : (
                    <div className="pt-1 border-t border-[#EAE2D6]/70 dark:border-stone-700/70 text-emerald-700 dark:text-emerald-400 font-medium font-mono tabular-nums leading-relaxed">
                      每日免费划词/对齐 {assistRemaining}/{assistLimit} 次（超额自动扣 1 点/次）
                    </div>
                  )}
                </div>

                {/* Permanent Paid Credits Balance + Plan Modal & Quick Redeem */}
                <div className="pt-1.5 border-t border-[#EAE2D6]/80 dark:border-stone-700/80 flex items-center justify-between gap-2">
                  <div className="flex items-center space-x-1.5 text-[11px]">
                    <Gift className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span className="text-stone-600 dark:text-stone-300">永久额度包</span>
                    <span className="font-mono font-bold tabular-nums text-stone-900 dark:text-stone-100">
                      {paidCredits} 点
                    </span>
                  </div>
                  <div className="flex items-center space-x-1.5 shrink-0">
                    {onOpenCreditPack && (
                      <button
                        type="button"
                        onClick={() => {
                          setIsOpen(false);
                          onOpenCreditPack();
                        }}
                        className="px-2 py-0.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        获取额度包
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setShowRedeemBox((prev) => !prev);
                        setRedeemFeedback(null);
                      }}
                      className="px-2 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-700 hover:bg-[#F6EBDA] dark:hover:bg-stone-600 text-[#8A4B0F] dark:text-amber-300 text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                    >
                      {showRedeemBox ? '收起' : '兑换码'}
                    </button>
                  </div>
                </div>

                {showRedeemBox && (
                  <form onSubmit={handleRedeemCredits} className="pt-1 space-y-1.5">
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={redeemCodeInput}
                        onChange={(e) => setRedeemCodeInput(e.target.value.toUpperCase())}
                        placeholder="输入买断额度兑换码"
                        className="flex-1 min-w-0 px-2.5 py-1 rounded-lg border border-[#EAE2D6] dark:border-stone-600 bg-[#FFFEFA] dark:bg-stone-900 text-xs font-mono uppercase text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-600"
                        disabled={redeeming}
                      />
                      <button
                        type="submit"
                        disabled={redeeming || !redeemCodeInput.trim()}
                        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-[11px] font-semibold cursor-pointer whitespace-nowrap shrink-0"
                      >
                        {redeeming ? '兑换中' : '兑换'}
                      </button>
                    </div>
                    {redeemFeedback && (
                      <div
                        className={`text-[10px] leading-snug ${
                          redeemFeedback.type === 'success'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-rose-600 dark:text-rose-400'
                        }`}
                      >
                        {redeemFeedback.message}
                      </div>
                    )}
                  </form>
                )}
              </div>

              {/* Today's Goal Progress + Unified Daily Review Quantity Settings */}
              <div className="my-3 p-3 rounded-xl bg-[#FAF6F0] dark:bg-amber-950/20 border border-[#EAE2D6] dark:border-amber-900/40 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-stone-700 dark:text-stone-300">
                  <span>今日学习目标</span>
                  <button
                    type="button"
                    onClick={openGoalsEditor}
                    className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-stone-700 text-[#8A4B0F] dark:text-amber-300 text-[11px] font-semibold transition-colors cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    <span>设置复习数量</span>
                  </button>
                </div>

                <div className="w-full h-1.5 rounded-sm bg-[#EFE8DC] dark:bg-stone-700 overflow-hidden">
                  <div
                    className="h-full bg-amber-600 transition-all duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>

                <div className="flex items-center justify-between text-[10px] text-stone-500 dark:text-stone-400 font-mono tabular-nums">
                  <span>
                    今日已学 {todayStudyTotal} / {dailyGoalTarget} ({progressPercent}%)
                  </span>
                  <span>
                    翻卡 {reviewGoals.flashDailyLimit === 'all' ? '全部' : `${reviewGoals.flashDailyLimit}词`} · 轻练 {reviewGoals.liteDailyLimit}句
                  </span>
                </div>
              </div>

              {/* Stats Grid */}
              <div className="grid grid-cols-2 gap-2 my-3 text-center">
                <div className="p-2.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-900/50 border border-[#EAE2D6] dark:border-stone-800">
                  <div className="text-base font-extrabold text-stone-900 dark:text-stone-100 font-mono tabular-nums">
                    {cards.length}
                  </div>
                  <div className="text-[11px] text-stone-400 flex items-center justify-center space-x-1 mt-0.5">
                    <BookOpen className="w-3 h-3 text-amber-600" />
                    <span>云端词库</span>
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-900/50 border border-[#EAE2D6] dark:border-stone-800">
                  <div className="text-base font-extrabold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                    {totalSentences}
                  </div>
                  <div className="text-[11px] text-stone-400 flex items-center justify-center space-x-1 mt-0.5">
                    <PenTool className="w-3 h-3 text-emerald-500" />
                    <span>历史造句</span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="pt-2 border-t border-[#EAE2D6] dark:border-stone-800 space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenAuth('login');
                  }}
                  className="w-full px-3 py-2 rounded-xl text-left text-xs text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 flex items-center space-x-2 transition-colors cursor-pointer"
                >
                  <LogIn className="w-4 h-4 text-stone-400" />
                  <span>登录 / 切换其他账号</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onLogout();
                  }}
                  className="w-full px-3 py-2 rounded-xl text-left text-xs text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 flex items-center space-x-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>退出当前账号</span>
                </button>
              </div>
            </>
          ) : panelView === 'goals' ? (
            renderGoalsForm(true)
          ) : (
            /* Editing Profile View */
            <div className="space-y-3">
              <div className="flex items-center space-x-1.5 text-xs font-bold text-stone-900 dark:text-stone-100 pb-1.5 border-b border-[#EAE2D6] dark:border-stone-800">
                <button
                  type="button"
                  onClick={() => setPanelView('summary')}
                  className="p-1 -ml-1 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
                  aria-label="返回"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                </button>
                <span>修改个人资料</span>
              </div>

              {saveError && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400">
                  {saveError}
                </div>
              )}

              <div>
                <label className="block text-[11px] text-stone-500 mb-1">更换头像</label>
                <div className="flex items-center space-x-1.5 overflow-x-auto pb-1">
                  {AVATAR_OPTIONS.map((av) => (
                    <button
                      key={av}
                      type="button"
                      onClick={() => setEditAvatar(av)}
                      className={`w-7 h-7 rounded-lg text-sm flex items-center justify-center shrink-0 cursor-pointer ${
                        editAvatar === av
                          ? 'bg-[#F6EBDA] dark:bg-amber-950 ring-2 ring-amber-600'
                          : 'bg-[#F3ECE1] dark:bg-stone-800'
                      }`}
                    >
                      {av}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-stone-500 mb-1">昵称</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-900 text-stone-900 dark:text-stone-100 focus:outline-none focus:ring-1 focus:ring-amber-500"
                />
              </div>

              <div className="flex items-center space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPanelView('summary')}
                  className="flex-1 py-1.5 text-xs rounded-lg border border-[#EAE2D6] dark:border-stone-700 text-stone-600 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={handleSaveProfile}
                  className="flex-1 py-1.5 text-xs rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-bold flex items-center justify-center space-x-1 cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>{isSaving ? '保存中...' : '保存修改'}</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
