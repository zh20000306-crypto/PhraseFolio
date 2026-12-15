import React, { useMemo, useState } from 'react';
import {
  Sparkles,
  Plus,
  RefreshCw,
  AlertCircle,
  CheckCircle2,
  ArrowRight,
  BookOpen,
  X,
  Zap,
} from 'lucide-react';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
  ExpressionCard,
} from '../types/card';
import { QuotaStatus } from '../types/user';
import { CardView } from './CardView';
import { formatDate } from '../utils/srs';
import { isQuotaLimitError, postJson } from '../utils/api';
import { prefetchCardAudio } from '../utils/audio';
import { createTelemetrySessionId, trackLearningEvent } from '../utils/telemetry';

interface AddExpressionViewProps {
  existingCards: ExpressionCard[];
  quota?: QuotaStatus | null;
  onAddCard: (card: ExpressionCard) => void;
  onCollectExpression?: (
    expr: string,
    context?: CollectSentenceContext,
    lookupData?: DictionaryLookupResult | null
  ) => Promise<CollectedVocabItem | void> | CollectedVocabItem | void;
  onUncollectExpression?: (expr: string) => Promise<void> | void;
  onOpenExistingCard?: (card: ExpressionCard) => void;
  onPracticeCard?: (cardId: string) => void;
  onOpenAuth?: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
}

const QUICK_PRESETS = [
  { text: 'down to earth', label: '接地气/随和好相处' },
  { text: 'ring a bell', label: '听起来耳熟/好像听过' },
  { text: 'once in a blue moon', label: '难得一遇/稀罕事' },
  { text: 'on cloud nine', label: '乐开花/开心到飞起' },
  { text: 'under the weather', label: '有点不舒服/没精神' },
  { text: 'break the ice', label: '打破僵局/热场破冰' },
  { text: 'sleep on it', label: '睡一觉明天再决定' },
];

function normalizeExpr(str: string): string {
  return str.trim().toLowerCase().replace(/\s+/g, ' ');
}

export const AddExpressionView: React.FC<AddExpressionViewProps> = ({
  existingCards,
  quota = null,
  onAddCard,
  onCollectExpression,
  onUncollectExpression,
  onOpenExistingCard,
  onPracticeCard,
  onOpenAuth,
  onOpenCreditPack,
}) => {
  const [inputExpression, setInputExpression] = useState('');
  const [contextHint, setContextHint] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [generatedCard, setGeneratedCard] = useState<ExpressionCard | null>(null);
  const [lastWasCacheHit, setLastWasCacheHit] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const [loadingStep, setLoadingStep] = useState(0);

  const existingByKey = useMemo(() => {
    const map = new Map<string, ExpressionCard>();
    for (const c of existingCards) {
      map.set(normalizeExpr(c.expression), c);
    }
    return map;
  }, [existingCards]);

  const matchedExistingCard = useMemo(() => {
    const key = normalizeExpr(inputExpression);
    if (!key) return null;
    return existingByKey.get(key) || null;
  }, [inputExpression, existingByKey]);

  const duplicateOfGenerated = useMemo(() => {
    if (!generatedCard) return null;
    const found = existingByKey.get(normalizeExpr(generatedCard.expression));
    if (!found || found.id === generatedCard.id) return null;
    return found;
  }, [generatedCard, existingByKey]);

  const LOADING_STEPS = [
    '正在提取国际音标 (IPA) 与地道中文释义...',
    '正在精选 2 个最高频典型的生活场景与例句...',
    '正在拆解使用语感 (Nuance) 与高频地道搭配...',
    '正在生成柯林斯/牛津级英英双解释义...',
  ];

  const handleGenerate = async (exprToAnalyze?: string) => {
    const expr = (exprToAnalyze || inputExpression).trim();
    if (!expr) return;

    setIsLoading(true);
    setErrorMsg(null);
    setGeneratedCard(null);
    setLastWasCacheHit(false);
    setIsSaved(false);
    setLoadingStep(0);

    const stepInterval = setInterval(() => {
      setLoadingStep((prev) => (prev + 1) % LOADING_STEPS.length);
    }, 700);

    try {
      const raw = await postJson<any>('/api/analyze-expression', {
        expression: expr,
        contextHint: contextHint.trim() || undefined,
      });

      const today = formatDate();

      // Defensive normalization for collocations
      const normalizedCollocations = (Array.isArray(raw.collocations) ? raw.collocations : []).map((item: any) => {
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

      // Defensive normalization for examples (keep 2 highest-frequency scenarios)
      const normalizedExamples = (Array.isArray(raw.examples) ? raw.examples : []).map((eg: any) => {
        if (typeof eg === 'string') {
          const parenMatch = eg.match(/^(.*?)\s*[\(（](.*?)[\)）]\s*$/);
          if (parenMatch) {
            return { en: parenMatch[1].trim(), zh: parenMatch[2].trim(), scene: '真实语境', scenarioDescription: '' };
          }
          return { en: eg.trim(), zh: '', scene: '真实语境', scenarioDescription: '' };
        }
        const zhText = eg?.zh || eg?.chinese || eg?.translation || eg?.meaning || '';
        const zhHighlight = typeof eg?.zhHighlight === 'string' ? eg.zhHighlight.trim() : '';
        return {
          en: eg?.en || eg?.sentence || eg?.english || eg?.example || '',
          zh: zhText,
          zhHighlight: zhHighlight && zhText.includes(zhHighlight) ? zhHighlight : undefined,
          scene: eg?.scene || eg?.category || eg?.tag || '真实语境',
          scenarioDescription: eg?.scenarioDescription || eg?.context || eg?.description || '',
        };
      }).filter((e: any) => e.en).slice(0, 2);

      const newCard: ExpressionCard = {
        id: `card-${Date.now()}`,
        expression: raw.expression || expr,
        phoneticUs: raw.phoneticUs || '',
        phoneticUk: raw.phoneticUk || '',
        partOfSpeech: raw.partOfSpeech || '短语 / phrase',
        chineseMeaning: raw.chineseMeaning || '',
        englishDefinition: raw.englishDefinition || '',
        register: raw.register === '职场' ? '职场' : '日常生活',
        level: raw.level || 'B2',
        nuance: raw.nuance || '该表达在母语者交流中极为常用，能传递精准的语气与色彩。',
        collocations: normalizedCollocations.length > 0 ? normalizedCollocations : [
          { phrase: `use "${raw.expression || expr}" properly`, translation: '恰当地运用该表达' },
        ],
        examples: normalizedExamples.length > 0 ? normalizedExamples : [
          {
            scene: '日常语境',
            en: `It's always helpful to practice "${raw.expression || expr}" in context.`,
            zh: `在真实语境中练习 "${raw.expression || expr}" 总是大有裨益。`,
          },
        ],
        memoryHook: raw.memoryHook || '',
        sentencePrompt: raw.sentencePrompt || '',
        sentenceScenarios:
          raw.sentenceScenarios && raw.sentenceScenarios.length > 0
            ? raw.sentenceScenarios
            : [raw.sentencePrompt || `请在真实场景中用 "${raw.expression || expr}" 写一个句子。`],
        userSentences: [],
        tags: [raw.register === '职场' ? '职场' : '日常生活'],
        starred: false,
        createdAt: today,
        repetition: 0,
        intervalDays: 1,
        easeFactor: 2.5,
        nextReviewDate: today,
        lastReviewedAt: null,
        reviewHistory: [],
        masteryStage: 'new',
      };

      setLastWasCacheHit(Boolean(raw?._cacheHit));
      setGeneratedCard(newCard);
      prefetchCardAudio(newCard, { priority: 'high', includeExtras: true });
    } catch (err: any) {
      if (!isQuotaLimitError(err)) {
        console.warn('Expression analysis request failed:', err?.message || err);
      }
      setErrorMsg(err?.message || '分析失败，请检查输入或重试');
    } finally {
      clearInterval(stepInterval);
      setIsLoading(false);
    }
  };

  const handleSaveCard = () => {
    if (!generatedCard) return;
    onAddCard(generatedCard);
    setIsSaved(true);
    trackLearningEvent({
      eventType: 'card_added',
      mode: 'add',
      sessionId: createTelemetrySessionId('add'),
      cardId: generatedCard.id,
      meta: { expression: generatedCard.expression, register: generatedCard.register },
    });
  };

  const handleResetForNext = () => {
    setInputExpression('');
    setContextHint('');
    setGeneratedCard(null);
    setLastWasCacheHit(false);
    setIsSaved(false);
    setErrorMsg(null);
  };

  const handleSelectPreset = (presetText: string) => {
    const existing = existingByKey.get(normalizeExpr(presetText));
    if (existing && onOpenExistingCard) {
      onOpenExistingCard(existing);
      return;
    }
    setInputExpression(presetText);
    handleGenerate(presetText);
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Intro Box */}
      <div className="text-center space-y-2 py-4">
        <h2 className="text-2xl sm:text-3xl font-extrabold text-stone-900 dark:text-stone-100 font-serif">
          录入你想掌握的英语表达
        </h2>
        <p className="text-sm text-stone-600 dark:text-stone-400 max-w-xl mx-auto">
          输入任何单词、俚语或习语短语。AI
          将像专业词典编纂者一样，深度拆解地道语感、原声音频与生活情境例句，并自动排入艾宾浩斯复习日程。
        </p>
      </div>

      {/* Input Card Container */}
      <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl p-6 sm:p-8 border border-[#EAE2D6] dark:border-stone-800 shadow-sm space-y-5">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-bold text-stone-700 dark:text-stone-300 tracking-wide">
              英语表达 / 单词 / 习语
            </label>
            {quota && (
              <span className="text-[11px] font-mono tabular-nums text-stone-400">
                {quota.mode === 'guest'
                  ? `游客体验剩余 ${quota.remaining}/${quota.limit} 次 · 命中共享缓存免费`
                  : quota.limit > 0
                  ? `首周今日剩余 ${quota.remaining}/${quota.limit} 点${
                      (quota.paidCredits || 0) > 0 ? ` · 额度包 +${quota.paidCredits} 点` : ''
                    } · 录入/补全 1 点/次（命中缓存免费）`
                  : `永久额度包 ${quota.paidCredits || 0} 点 · 录入/补全 1 点/次（命中缓存免费）`}
              </span>
            )}
          </div>
          <div className="relative flex items-center">
            <input
              type="text"
              value={inputExpression}
              onChange={(e) => setInputExpression(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleGenerate()}
              placeholder="例如：down to earth, ring a bell, break the ice..."
              className="w-full px-4 py-3.5 pr-44 rounded-2xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0]/60 dark:bg-stone-800/50 text-stone-900 dark:text-stone-100 placeholder-stone-400 text-base font-serif focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all"
              disabled={isLoading}
            />

            {/* Clear input button */}
            {inputExpression && !isLoading && (
              <button
                type="button"
                onClick={() => {
                  setInputExpression('');
                  setGeneratedCard(null);
                  setErrorMsg(null);
                }}
                className="absolute right-36 p-1.5 rounded-full text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-700/60 transition-colors cursor-pointer"
                title="清空输入"
                aria-label="清空输入"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              onClick={() => handleGenerate()}
              disabled={isLoading || !inputExpression.trim()}
              title="实时 AI 解析消耗 1 点，命中共享词库缓存 0 消耗"
              className="absolute right-2 top-2 bottom-2 px-3.5 sm:px-4 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-stone-300 dark:disabled:bg-stone-800 text-white font-semibold text-xs sm:text-sm flex items-center space-x-1.5 transition-all shadow-sm cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
            >
              {isLoading ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{quota?.mode === 'user' ? '智能解析 (1 点)' : '智能解析'}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Duplicate Expression Detection Banner */}
        {matchedExistingCard && !isLoading && (
          <div className="p-3.5 rounded-2xl bg-[#F6EBDA]/80 dark:bg-amber-950/35 border border-amber-300/70 dark:border-amber-800/70 flex flex-wrap items-center justify-between gap-2.5 text-xs">
            <div className="text-amber-950 dark:text-amber-200">
              你的词库里已经收录了{' '}
              <span className="font-serif font-bold">“{matchedExistingCard.expression}”</span>
              <span className="text-stone-600 dark:text-stone-400">
                （{matchedExistingCard.chineseMeaning}）
              </span>
              ，可直接查看或马上练习，无需重复录入。
            </div>
            <div className="flex items-center space-x-2 shrink-0">
              {onOpenExistingCard && (
                <button
                  type="button"
                  onClick={() => onOpenExistingCard(matchedExistingCard)}
                  className="px-3 py-1.5 rounded-lg bg-[#FFFEFA] dark:bg-stone-800 border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-200 hover:border-amber-500 font-medium cursor-pointer whitespace-nowrap"
                >
                  查看详情
                </button>
              )}
              {onPracticeCard && (
                <button
                  type="button"
                  onClick={() => onPracticeCard(matchedExistingCard.id)}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold flex items-center space-x-1 cursor-pointer whitespace-nowrap"
                >
                  <span>立即去练这句</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>
        )}

        {/* Quota Exhausted Gentle Banner */}
        {quota && quota.remaining + (quota.paidCredits || 0) === 0 && (
          <div className="p-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700 text-xs text-stone-600 dark:text-stone-300 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center space-x-1.5">
              <Zap className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span>
                {quota.mode === 'guest'
                  ? `${quota.limit} 次游客实时 AI 体验已用完（命中公共词库缓存仍免费不扣次数），注册内测账号可享首周每日 10 次免费额度。`
                  : quota.limit > 0
                  ? `首周今日 ${quota.limit} 次免费 AI 额度已用完（命中公共词库缓存仍免费），可等明日刷新或在右上角头像中兑换永久额度包。`
                  : `7 天免费体验期已结束，当前永久额度包余额为 0（命中公共词库缓存仍永久免费），请在右上角头像中兑换额度包。`}
              </span>
            </div>
            {quota.mode === 'guest' && onOpenAuth ? (
              <button
                type="button"
                onClick={() => onOpenAuth('register')}
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px] shrink-0 cursor-pointer whitespace-nowrap"
              >
                邀请码注册
              </button>
            ) : quota.mode === 'user' && onOpenCreditPack ? (
              <button
                type="button"
                onClick={() =>
                  onOpenCreditPack(
                    quota.limit > 0
                      ? `首周今日 ${quota.limit} 次免费 AI 额度已用完（命中公共词库缓存仍免费），兑换永久额度包即可立即继续生成。`
                      : '7 天免费体验期已结束，当前永久额度包余额为 0，兑换额度包即可继续实时 AI 生成。'
                  )
                }
                className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px] shrink-0 cursor-pointer whitespace-nowrap"
              >
                兑换 / 获取额度包
              </button>
            ) : null}
          </div>
        )}

        {/* Optional Context Input */}
        <div className="space-y-1.5">
          <label className="text-xs text-stone-500 dark:text-stone-400 flex items-center justify-between">
            <span>附加语境说明 (可选，比如你是在哪里看到的、想在什么场合使用)</span>
          </label>
          <div className="relative flex items-center">
            <input
              type="text"
              value={contextHint}
              onChange={(e) => setContextHint(e.target.value)}
              placeholder="例如：在美剧《老友记》里听到、或者打算周末和朋友聚餐/出国旅行时用到..."
              className="w-full px-3.5 py-2 pr-9 rounded-xl border border-[#EAE2D6] dark:border-stone-800 bg-[#FAF6F0]/40 dark:bg-stone-800/40 text-stone-700 dark:text-stone-300 placeholder-stone-400 text-xs focus:outline-none focus:ring-1 focus:ring-amber-500"
              disabled={isLoading}
            />
            {contextHint && !isLoading && (
              <button
                type="button"
                onClick={() => setContextHint('')}
                className="absolute right-2.5 p-1 rounded-full text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-700/60 transition-colors cursor-pointer"
                title="清空附加语境"
                aria-label="清空附加语境"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        {/* Quick presets */}
        <div className="pt-2">
          <div className="text-xs text-stone-400 dark:text-stone-500 mb-2 font-medium">
            快速体验高频地道表达：
          </div>
          <div className="flex flex-wrap gap-2">
            {QUICK_PRESETS.map((p, idx) => {
              const collected = existingByKey.has(normalizeExpr(p.text));
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => handleSelectPreset(p.text)}
                  disabled={isLoading}
                  className={`text-xs px-3 py-1.5 rounded-xl border transition-colors flex items-center space-x-1.5 cursor-pointer ${
                    collected
                      ? 'bg-[#F3ECE1]/70 dark:bg-stone-800/40 text-stone-500 dark:text-stone-400 border-[#EAE2D6] dark:border-stone-800 hover:border-amber-400'
                      : 'bg-[#FAF6F0] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-300 hover:text-amber-900 dark:hover:text-amber-300 border-[#EAE2D6] dark:border-stone-700/60'
                  }`}
                >
                  <span className="font-serif font-semibold">{p.text}</span>
                  <span className="text-stone-400 text-[10px]">({p.label})</span>
                  {collected && (
                    <span className="text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                      · 已收录
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {errorMsg && (
          <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => handleGenerate()}
              className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-medium text-xs shrink-0 cursor-pointer shadow-sm whitespace-nowrap"
            >
              立即重试
            </button>
          </div>
        )}
      </div>

      {/* Loading Skeleton */}
      {isLoading && (
        <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl p-8 border border-[#EAE2D6] dark:border-stone-800 shadow-sm text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-[#F6EBDA] dark:bg-amber-950/60 text-amber-700 dark:text-amber-400 flex items-center justify-center mx-auto shadow-inner">
            <RefreshCw className="w-6 h-6 animate-spin" />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h3 className="font-bold text-base text-stone-800 dark:text-stone-200">
              深度解析中："{inputExpression}"
            </h3>
            <p className="text-xs font-medium text-[#8A4B0F] dark:text-amber-300">
              {LOADING_STEPS[loadingStep]}
            </p>
            <p className="text-[11px] text-stone-400 pt-1">
              通常仅需 1~3 秒，热门表达命中缓存可毫秒返回
            </p>
          </div>
        </div>
      )}

      {/* Generated Result Preview */}
      {generatedCard && (
        <div className="space-y-4 animate-in fade-in slide-in-from-bottom-3 duration-300">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-600 dark:text-stone-300 font-semibold">
              <BookOpen className="w-4 h-4 text-amber-600 shrink-0" />
              <span>
                {duplicateOfGenerated
                  ? `词库中已存在 “${duplicateOfGenerated.expression}”`
                  : isSaved
                  ? '已保存到你的复习词库，现在就可以趁热练一句！'
                  : '卡片解析完成！请确认并保存至复习词库'}
              </span>
              {lastWasCacheHit && (
                <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  · 命中公共词库缓存，未扣次数
                </span>
              )}
            </div>

            <div className="flex items-center space-x-2">
              {duplicateOfGenerated ? (
                <>
                  {onOpenExistingCard && (
                    <button
                      type="button"
                      onClick={() => onOpenExistingCard(duplicateOfGenerated)}
                      className="px-3.5 py-2 rounded-xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-medium cursor-pointer whitespace-nowrap"
                    >
                      查看已有词卡
                    </button>
                  )}
                  {onPracticeCard && (
                    <button
                      type="button"
                      onClick={() => onPracticeCard(duplicateOfGenerated.id)}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center space-x-1 cursor-pointer whitespace-nowrap"
                    >
                      <span>立即去练这句</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              ) : !isSaved ? (
                <button
                  type="button"
                  onClick={handleSaveCard}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-md shadow-emerald-600/20 flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>加入我的复习词库</span>
                </button>
              ) : (
                <>
                  <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-300 inline-flex items-center space-x-1 mr-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>已保存</span>
                  </span>
                  {onPracticeCard && (
                    <button
                      type="button"
                      onClick={() => onPracticeCard(generatedCard.id)}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-sm flex items-center space-x-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <span>立即去练这句</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleResetForNext}
                    className="px-3.5 py-2 rounded-xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-medium cursor-pointer whitespace-nowrap"
                  >
                    继续录入
                  </button>
                </>
              )}
            </div>
          </div>

          <CardView
            card={generatedCard}
            collectedVocab={existingCards.map((c) => ({
              expression: c.expression,
              chineseMeaning: c.chineseMeaning,
            }))}
            onCollectExpression={onCollectExpression}
            onUncollectExpression={onUncollectExpression}
          />
        </div>
      )}
    </div>
  );
};
