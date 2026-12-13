import React, { useState } from 'react';
import {
  Volume2,
  Sparkles,
  Clock,
  Layers,
  Lightbulb,
  CheckCircle2,
  AlertCircle,
  Quote,
  ChevronDown,
  ChevronUp,
  Calendar,
  BookmarkCheck,
  Trash2,
  Star,
  Pencil,
  Check,
  X,
  Loader2,
} from 'lucide-react';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
  ExampleSentence,
  ExpressionCard,
  UserSentenceRecord,
} from '../types/card';
import { postJson } from '../utils/api';
import { prefetchCardAudio, speakEnglish } from '../utils/audio';
import {
  findMatchingSentenceRecord,
  getCleanNuance,
  getSystemExamples,
  getUserExamples,
  hasRealChineseMeaning,
  isPlaceholderMeaning,
  removeUserExampleFromCard,
  togglePinUserExampleOnCard,
} from '../utils/userExamples';
import { InteractiveExampleSentence } from './InteractiveExampleSentence';

interface CardViewProps {
  card: ExpressionCard;
  onNavigateToReview?: () => void;
  onUpdateCard?: (updatedCard: ExpressionCard) => void;
  collectedVocab?: CollectedVocabItem[];
  onCollectExpression?: (
    expr: string,
    context?: CollectSentenceContext,
    lookupData?: DictionaryLookupResult | null
  ) => Promise<CollectedVocabItem | void> | CollectedVocabItem | void;
  onUncollectExpression?: (expr: string) => Promise<void> | void;
  onNext?: () => void;
  onPrev?: () => void;
  currentIndex?: number;
  totalCards?: number;
  compact?: boolean;
}

export const CardView: React.FC<CardViewProps> = ({
  card,
  onNavigateToReview,
  onUpdateCard,
  collectedVocab = [],
  onCollectExpression,
  onUncollectExpression,
  onNext,
  onPrev,
  currentIndex,
  totalCards,
}) => {
  const [copiedExampleIdx, setCopiedExampleIdx] = useState<number | null>(null);
  const [exampleSectionTab, setExampleSectionTab] = useState<'mine' | 'system'>(() =>
    getUserExamples(card).length > 0 ? 'mine' : 'system'
  );
  const [showAllUserExamples, setShowAllUserExamples] = useState(false);
  const [expandedCritiques, setExpandedCritiques] = useState<Record<string, boolean>>({});
  const [isEditingExpr, setIsEditingExpr] = useState(false);
  const [editExprInput, setEditExprInput] = useState(card.expression);
  const [editMeaningInput, setEditMeaningInput] = useState(card.chineseMeaning || '');
  const [isRefreshingAi, setIsRefreshingAi] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  React.useEffect(() => {
    setExampleSectionTab(getUserExamples(card).length > 0 ? 'mine' : 'system');
    setShowAllUserExamples(false);
    setExpandedCritiques({});
    setIsEditingExpr(false);
    setEditExprInput(card.expression);
    setEditMeaningInput(card.chineseMeaning || '');
    setEditError(null);
  }, [card.id]);

  // Silently pre-warm audio for this card's expression, examples, English definition, and collocations
  React.useEffect(() => {
    prefetchCardAudio(card, { priority: 'high', includeExtras: true });
  }, [card.id, card.expression, card.examples]);

  const toggleCritique = (key: string) => {
    setExpandedCritiques((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const handleCopyExample = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedExampleIdx(idx);
    setTimeout(() => setCopiedExampleIdx(null), 1800);
  };

  const handleOpenEditExpr = () => {
    setEditExprInput(card.expression);
    setEditMeaningInput(
      isPlaceholderMeaning(card.chineseMeaning) ? '' : (card.chineseMeaning || '').trim()
    );
    setEditError(null);
    setIsEditingExpr(true);
  };

  const handleSaveTextOnly = () => {
    if (!onUpdateCard) return;
    const cleanExpr = editExprInput.trim().replace(/\s+/g, ' ');
    if (!cleanExpr) {
      setEditError('地道表达不能为空');
      return;
    }
    const cleanMeaning = editMeaningInput.trim();
    const clearedUnrecognized =
      card.partOfSpeech === '待确认' && (cleanExpr !== card.expression || Boolean(cleanMeaning));
    onUpdateCard({
      ...card,
      expression: cleanExpr,
      chineseMeaning: cleanMeaning,
      partOfSpeech: clearedUnrecognized ? '' : card.partOfSpeech,
      sentencePrompt: `请在真实场景中用 "${cleanExpr}" 造一个句子。`,
    });
    setIsEditingExpr(false);
    setEditError(null);
  };

  const handleSaveAndRefreshAi = async () => {
    if (!onUpdateCard) return;
    const cleanExpr = editExprInput.trim().replace(/\s+/g, ' ');
    if (!cleanExpr) {
      setEditError('地道表达不能为空');
      return;
    }
    const cleanMeaning = editMeaningInput.trim();
    setIsRefreshingAi(true);
    setEditError(null);
    try {
      const existingUserExamples = getUserExamples(card);
      const untranslatedUserEns = existingUserExamples
        .filter((eg) => eg.en && !(eg.zh || '').trim())
        .map((eg) => eg.en)
        .slice(0, 6);

      const resp = await postJson<{
        enrichedByKey?: Record<string, any>;
      }>('/api/enrich-expressions-batch', {
        items: [
          {
            expression: cleanExpr,
            chineseMeaning: cleanMeaning,
            register: card.register,
            examplesToTranslate: untranslatedUserEns,
          },
        ],
      });
      const lookupKey = cleanExpr.toLowerCase();
      const aiData =
        resp?.enrichedByKey?.[lookupKey] ||
        (resp?.enrichedByKey ? Object.values(resp.enrichedByKey)[0] : null);

      if (!aiData || aiData.spellingStatus === 'unrecognized') {
        setEditError('AI 仍未能识别该拼写，请检查英文拼写后再试，或点击「仅保存文字」。');
        return;
      }

      const finalExpr = (aiData.expression || cleanExpr).trim();
      const register = aiData.register === '职场' ? '职场' : card.register || '日常生活';
      const translatedByEn = new Map<string, { zh: string; zhHighlight: string }>();
      if (Array.isArray(aiData.translatedExamples)) {
        for (const te of aiData.translatedExamples) {
          const k = String(te?.en || '').trim().toLowerCase().replace(/\s+/g, ' ');
          const zhVal = String(te?.zh || '').trim();
          if (k && zhVal) {
            translatedByEn.set(k, {
              zh: zhVal,
              zhHighlight: String(te?.zhHighlight || '').trim(),
            });
          }
        }
      }
      const updatedUserExamples = existingUserExamples.map((eg) => {
        if ((eg.zh || '').trim()) return eg;
        const hit = translatedByEn.get(eg.en.trim().toLowerCase().replace(/\s+/g, ' '));
        if (!hit) return eg;
        return {
          ...eg,
          zh: hit.zh,
          zhHighlight: hit.zhHighlight || eg.zhHighlight || '',
        };
      });

      const refreshedSystemExamples: ExampleSentence[] = Array.isArray(aiData.examples)
        ? aiData.examples.slice(0, 2).map((eg: any) => ({
            en: String(eg?.en || '').trim(),
            zh: String(eg?.zh || '').trim(),
            zhHighlight: String(eg?.zhHighlight || '').trim(),
            scene: String(eg?.scene || `[${register} / 真实语境]`).trim(),
            scenarioDescription: String(eg?.scenarioDescription || '').trim(),
            source: 'system' as const,
          })).filter((eg: ExampleSentence) => eg.en)
        : getSystemExamples(card);

      onUpdateCard({
        ...card,
        expression: finalExpr,
        phoneticUs: aiData.phoneticUs || card.phoneticUs,
        phoneticUk: aiData.phoneticUk || card.phoneticUk,
        partOfSpeech: aiData.partOfSpeech || card.partOfSpeech,
        chineseMeaning:
          cleanMeaning ||
          (typeof aiData.chineseMeaning === 'string' && !isPlaceholderMeaning(aiData.chineseMeaning)
            ? aiData.chineseMeaning.trim()
            : '') ||
          (hasRealChineseMeaning(card) ? card.chineseMeaning : ''),
        englishDefinition: aiData.englishDefinition || card.englishDefinition,
        register,
        tags: [register],
        level: aiData.level || card.level,
        nuance: aiData.nuance || getCleanNuance(card.nuance) || undefined,
        memoryHook: aiData.memoryHook || card.memoryHook,
        collocations:
          Array.isArray(aiData.collocations) && aiData.collocations.length > 0
            ? aiData.collocations
            : card.collocations,
        examples: [...updatedUserExamples, ...refreshedSystemExamples],
        sentencePrompt: `请在真实场景中用 "${finalExpr}" 造一个句子。`,
      });
      setIsEditingExpr(false);
    } catch (err: any) {
      setEditError(err?.message || '重新拉取音标与例句失败，请稍后重试或点击「仅保存文字」');
    } finally {
      setIsRefreshingAi(false);
    }
  };

  return (
    <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl border border-[#EAE2D6] dark:border-stone-800 shadow-sm overflow-hidden transition-all duration-300">
      {/* Top Bar */}
      <div className="px-6 py-4 bg-[#FAF6F0] dark:bg-stone-800/40 border-b border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <span className="px-2.5 py-1 rounded-md bg-[#F6EBDA] dark:bg-amber-950/70 text-[#8A4B0F] dark:text-amber-300 text-xs font-semibold border border-amber-200/70 dark:border-amber-800/60">
            {card.register || '日常生活'}
          </span>
          <span className="px-2 py-0.5 rounded-md bg-[#EFE8DC] dark:bg-stone-700/60 text-stone-700 dark:text-stone-300 text-[11px] font-mono font-medium">
            {card.level || 'B2'}
          </span>
          <span className="text-xs text-stone-400 dark:text-stone-500">
            {card.partOfSpeech}
          </span>
        </div>

        {currentIndex !== undefined && totalCards !== undefined && (
          <div className="flex items-center space-x-2">
            <span className="text-xs text-stone-400 dark:text-stone-500 font-mono font-medium">
              {currentIndex + 1} / {totalCards}
            </span>
          </div>
        )}
      </div>

      {/* Hero Expression Header */}
      <div className="px-6 sm:px-8 pt-7 pb-5">
        {isEditingExpr ? (
          <div className="p-4 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#DFD5C5] dark:border-stone-700 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-stone-800 dark:text-stone-200">
                修改地道表达与释义（保留全部个人例句与复习进度）
              </span>
              <button
                type="button"
                disabled={isRefreshingAi}
                onClick={() => {
                  setIsEditingExpr(false);
                  setEditError(null);
                }}
                className="p-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-pointer"
                aria-label="取消编辑"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-medium text-stone-500 dark:text-stone-400 mb-1">
                  英文表达
                </label>
                <input
                  type="text"
                  autoFocus
                  disabled={isRefreshingAi}
                  value={editExprInput}
                  onChange={(e) => setEditExprInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setIsEditingExpr(false);
                    }
                  }}
                  placeholder="例如：come into view"
                  className="w-full px-3 py-2 rounded-xl border border-[#D6C7B2] dark:border-stone-600 bg-[#FFFEFA] dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-sm font-serif font-semibold focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-stone-500 dark:text-stone-400 mb-1">
                  中文释义（可选，留空可点右侧由 AI 自动补全）
                </label>
                <input
                  type="text"
                  disabled={isRefreshingAi}
                  value={editMeaningInput}
                  onChange={(e) => setEditMeaningInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.stopPropagation();
                      setIsEditingExpr(false);
                    }
                  }}
                  placeholder="例如：进入视野（可留空）"
                  className="w-full px-3 py-2 rounded-xl border border-[#D6C7B2] dark:border-stone-600 bg-[#FFFEFA] dark:bg-stone-900 text-stone-900 dark:text-stone-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
                />
              </div>
            </div>

            {editError && (
              <div className="text-xs text-rose-700 dark:text-rose-300 flex items-start space-x-1.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{editError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isRefreshingAi}
                onClick={handleSaveTextOnly}
                className="px-3 py-1.5 rounded-lg border border-[#D6C7B2] dark:border-stone-600 bg-[#FFFEFA] dark:bg-stone-900 text-stone-700 dark:text-stone-200 hover:bg-[#F3ECE1] text-xs font-medium flex items-center space-x-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                <span>仅保存文字</span>
              </button>
              <button
                type="button"
                disabled={isRefreshingAi}
                onClick={handleSaveAndRefreshAi}
                className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center space-x-1.5 shadow-2xs cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isRefreshingAi ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>正在重新拉取...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>保存并重拉音标与例句</span>
                  </>
                )}
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-start justify-between gap-3">
            <div>
              <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight font-serif text-stone-900 dark:text-stone-100">
                {card.expression}
              </h1>

              {/* Pronunciations */}
              <div className="flex flex-wrap items-center gap-2.5 mt-2.5">
                {card.phoneticUs && (
                  <button
                    type="button"
                    onClick={() => speakEnglish(card.expression, 'us')}
                    className="group flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-300 hover:text-amber-800 dark:hover:text-amber-300 transition-all text-xs font-mono cursor-pointer border border-transparent hover:border-amber-300 dark:hover:border-amber-800"
                  >
                    <span className="font-sans font-bold text-amber-700 dark:text-amber-400 text-[10px]">
                      US
                    </span>
                    <span>{card.phoneticUs}</span>
                    <Volume2 className="w-3.5 h-3.5 group-hover:scale-110 transition-transform text-stone-400 group-hover:text-amber-600" />
                  </button>
                )}

                {card.phoneticUk && (
                  <button
                    type="button"
                    onClick={() => speakEnglish(card.expression, 'uk')}
                    className="group flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-300 hover:text-amber-800 dark:hover:text-amber-300 transition-all text-xs font-mono cursor-pointer border border-transparent hover:border-amber-300 dark:hover:border-amber-800"
                  >
                    <span className="font-sans font-bold text-amber-700 dark:text-amber-400 text-[10px]">
                      UK
                    </span>
                    <span>{card.phoneticUk}</span>
                    <Volume2 className="w-3.5 h-3.5 group-hover:scale-110 transition-transform text-stone-400 group-hover:text-amber-600" />
                  </button>
                )}
              </div>
            </div>

            {onUpdateCard && (
              <button
                type="button"
                onClick={handleOpenEditExpr}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center space-x-1 transition-colors shrink-0 whitespace-nowrap cursor-pointer ${
                  card.partOfSpeech === '待确认' ||
                  (card.chineseMeaning || '').includes('拼写待确认')
                    ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700'
                    : 'text-stone-500 dark:text-stone-400 hover:text-amber-800 dark:hover:text-amber-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800'
                }`}
                title="修改拼写或重新拉取音标与例句"
              >
                <Pencil className="w-3.5 h-3.5" />
                <span>编辑表达</span>
              </button>
            )}
          </div>
        )}

        {/* Bilingual Definition Box */}
        <div className="mt-5 p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/25 border border-[#EAE2D6] dark:border-amber-900/50 space-y-3">
          <div>
            <div className="text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-400 font-semibold mb-1 flex items-center space-x-1.5">
              <span>🇨🇳 核心中文释义</span>
            </div>
            {hasRealChineseMeaning(card) ? (
              <p className="text-lg sm:text-xl font-bold text-stone-900 dark:text-stone-100">
                {card.chineseMeaning}
              </p>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-stone-500 dark:text-stone-400 italic">
                  {(card.chineseMeaning || '').startsWith('拼写待确认')
                    ? '拼写待确认，暂未补充中文释义'
                    : '暂未补充中文释义'}
                </p>
                {onUpdateCard && !isEditingExpr && (
                  <button
                    type="button"
                    onClick={handleOpenEditExpr}
                    className="inline-flex items-center space-x-1 text-xs font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>去填写或 AI 补全</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {card.englishDefinition && (
            <div className="pt-2.5 border-t border-[#EAE2D6] dark:border-amber-900/40">
              <div className="text-[11px] uppercase tracking-wider text-stone-500 dark:text-stone-400 font-semibold mb-1 flex items-center justify-between">
                <span className="flex items-center space-x-1.5">
                  <span>🇬🇧 英文释义 · English Definition</span>
                </span>
                <button
                  type="button"
                  onClick={() => speakEnglish(card.englishDefinition!)}
                  className="text-stone-400 hover:text-amber-700 transition-colors p-0.5 cursor-pointer"
                  title="朗读英文释义"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-sm sm:text-base font-serif italic text-stone-700 dark:text-stone-300 leading-relaxed">
                "{card.englishDefinition}"
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Unified Detail Body */}
      <div className="px-6 sm:px-8 pt-2 pb-7 space-y-6 border-t border-[#EFE8DC] dark:border-stone-800">
          {/* Nuance & Cultural Context */}
          {getCleanNuance(card.nuance) && (
            <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/40 border border-[#EAE2D6] dark:border-stone-800 space-y-2">
              <div className="flex items-center space-x-2 text-xs font-bold text-amber-800 dark:text-amber-400 uppercase tracking-wider">
                <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>为什么老外这么说？(Nuance & 深度语境)</span>
              </div>
              <p className="text-sm text-stone-700 dark:text-stone-300 leading-relaxed whitespace-pre-line">
                {getCleanNuance(card.nuance)}
              </p>
            </div>
          )}

          {/* Collocations */}
          {card.collocations && card.collocations.length > 0 && (
            <div>
              <div className="text-xs font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider mb-2.5 flex items-center space-x-1.5">
                <Layers className="w-3.5 h-3.5 text-amber-600" />
                <span>高频地道搭配 (Collocations)</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {card.collocations.map((rawItem: any, i: number) => {
                  const phrase = typeof rawItem === 'string'
                    ? rawItem.replace(/[\(（].*?[\)）]/, '').trim()
                    : (rawItem.phrase || rawItem.collocation || rawItem.en || '');
                  const translation = typeof rawItem === 'string'
                    ? (rawItem.match(/[\(（](.*?)[\)）]/)?.[1] || '')
                    : (rawItem.translation || rawItem.meaning || rawItem.zh || rawItem.chinese || '');

                  return (
                    <div
                      key={i}
                      onClick={() => speakEnglish(phrase)}
                      className="p-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition-all group flex items-start justify-between"
                    >
                      <div>
                        <div className="font-semibold text-xs sm:text-sm text-stone-900 dark:text-stone-100 group-hover:text-amber-800 dark:group-hover:text-amber-300 transition-colors">
                          {phrase}
                        </div>
                        {translation && (
                          <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
                            {translation}
                          </div>
                        )}
                      </div>
                      <Volume2 className="w-3.5 h-3.5 text-stone-400 group-hover:text-amber-600 shrink-0 mt-0.5 opacity-0 group-hover:opacity-100 transition-opacity" />
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Core Typical Application Scenarios & Examples (Segmented Tabs + Latest 2 Collapsed by Default) */}
          {card.examples && card.examples.length > 0 && (() => {
            const DEFAULT_VISIBLE_USER_EXAMPLES = 2;
            const userExamples = getUserExamples(card);
            const systemExamples = getSystemExamples(card).slice(0, 2);

            const hasMyItems = userExamples.length > 0;
            const effectiveTab: 'mine' | 'system' = hasMyItems
              ? exampleSectionTab
              : 'system';
            const visibleMyItems = showAllUserExamples
              ? userExamples
              : userExamples.slice(0, DEFAULT_VISIBLE_USER_EXAMPLES);
            const hiddenMyCount = Math.max(
              0,
              userExamples.length - DEFAULT_VISIBLE_USER_EXAMPLES
            );

            return (
              <div className="space-y-3">
                {/* Section Header: Segmented Tab Switch when User Examples Exist */}
                {hasMyItems ? (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex items-center p-0.5 rounded-xl bg-[#F3ECE1] dark:bg-stone-800/80 border border-[#EAE2D6] dark:border-stone-700">
                      <button
                        type="button"
                        onClick={() => setExampleSectionTab('mine')}
                        className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                          effectiveTab === 'mine'
                            ? 'bg-[#FFFEFA] dark:bg-stone-700 text-amber-900 dark:text-amber-300 shadow-2xs'
                            : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                        }`}
                      >
                        <BookmarkCheck className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                        <span>我的例句</span>
                        <span className="font-mono text-[11px] opacity-80">
                          {userExamples.length}
                        </span>
                      </button>

                      {systemExamples.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExampleSectionTab('system')}
                          className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                            effectiveTab === 'system'
                              ? 'bg-[#FFFEFA] dark:bg-stone-700 text-stone-900 dark:text-stone-100 shadow-2xs'
                              : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                          }`}
                        >
                          <Quote className="w-3.5 h-3.5 text-amber-600/80 dark:text-amber-400/80" />
                          <span>系统参考</span>
                          <span className="font-mono text-[11px] opacity-80">
                            {systemExamples.length}
                          </span>
                        </button>
                      )}
                    </div>

                    <span className="text-[11px] text-stone-400 dark:text-stone-500">
                      {effectiveTab === 'mine'
                        ? hiddenMyCount > 0 && !showAllUserExamples
                          ? '默认展示最新 2 条'
                          : '轻练填空与拼句将优先使用已存例句'
                        : '地道母语参考，可随时对照'}
                    </span>
                  </div>
                ) : (
                  systemExamples.length > 0 && (
                    <div className="flex items-center justify-between">
                      <div className="text-xs font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider flex items-center space-x-1.5">
                        <Quote className="w-3.5 h-3.5 text-amber-600" />
                        <span>核心典型应用场景与例句 (Core Scenarios)</span>
                      </div>
                      <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#F6EBDA] dark:bg-amber-950/40 text-[#8A4B0F] dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60 font-mono">
                        精选 {systemExamples.length} 个高频典型语境
                      </span>
                    </div>
                  )
                )}

                {/* User Examples List (Default: Top 2 Newest / Pinned First + Inline Expandable AI Critique) */}
                {effectiveTab === 'mine' && hasMyItems && (
                  <div className="space-y-3">
                    {visibleMyItems.map((eg, i) => {
                      const renderCritiqueDrawer = (
                        critiqueKey: string,
                        critique: UserSentenceRecord | null,
                        displayedEn: string
                      ) => {
                        if (!critique) return null;
                        const isOpen = Boolean(expandedCritiques[critiqueKey]);
                        const hasScenario =
                          critique.promptScenario &&
                          !['自由造句', '自由造句实战', '自主实战造句', '日常真实造句'].includes(
                            critique.promptScenario.trim()
                          );
                        const rawDiffers =
                          critique.sentence &&
                          critique.sentence.trim().toLowerCase() !==
                            displayedEn.trim().toLowerCase();

                        return (
                          <div className="px-1">
                            <button
                              type="button"
                              onClick={() => toggleCritique(critiqueKey)}
                              className="w-full flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-[#FAF6F0]/80 hover:bg-[#F3ECE1] dark:bg-stone-800/50 dark:hover:bg-stone-800 border border-[#EAE2D6]/80 dark:border-stone-800 text-[11px] transition-colors cursor-pointer"
                            >
                              <div className="flex items-center space-x-2 min-w-0">
                                <span
                                  className={`font-mono font-bold px-1.5 py-0.5 rounded-md ${
                                    critique.score >= 90
                                      ? 'bg-emerald-100/80 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                      : critique.score >= 75
                                      ? 'bg-amber-100/80 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                                      : 'bg-rose-100/80 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                  }`}
                                >
                                  {critique.score}分
                                </span>
                                {critique.isSentenceComplete === false ? (
                                  <span className="inline-flex items-center space-x-0.5 text-rose-600 dark:text-rose-400 font-medium">
                                    <AlertCircle className="w-3 h-3" />
                                    <span>语义未完整</span>
                                  </span>
                                ) : critique.isSentenceComplete === true ? (
                                  <span className="inline-flex items-center space-x-0.5 text-emerald-700 dark:text-emerald-400 font-medium">
                                    <CheckCircle2 className="w-3 h-3" />
                                    <span>完整自然</span>
                                  </span>
                                ) : null}
                                {rawDiffers && !isOpen && (
                                  <span className="text-stone-400 dark:text-stone-500 truncate hidden sm:inline">
                                    原句：{critique.sentence}
                                  </span>
                                )}
                              </div>
                              <span className="inline-flex items-center space-x-1 text-stone-500 dark:text-stone-400 font-medium shrink-0">
                                <span>{isOpen ? '收起 AI 点评' : '查看原句与 AI 点评'}</span>
                                {isOpen ? (
                                  <ChevronUp className="w-3.5 h-3.5" />
                                ) : (
                                  <ChevronDown className="w-3.5 h-3.5" />
                                )}
                              </span>
                            </button>

                            {isOpen && (
                              <div className="mt-1.5 p-3.5 rounded-xl bg-[#FFFEFA] dark:bg-stone-900/70 border border-[#EAE2D6] dark:border-stone-800 space-y-2.5 text-xs animate-in fade-in">
                                {hasScenario && (
                                  <div className="p-2 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-900/40 text-[11px] text-amber-900 dark:text-amber-200">
                                    <span className="font-semibold">造句背景：</span>
                                    {critique.promptScenario}
                                  </div>
                                )}

                                {critique.sentence && (
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="space-y-0.5 min-w-0">
                                      <div className="text-[11px] font-semibold text-stone-400 dark:text-stone-500">
                                        我的原句
                                      </div>
                                      <p className="font-serif text-stone-800 dark:text-stone-200 leading-relaxed">
                                        "{critique.sentence}"
                                      </p>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => speakEnglish(critique.sentence)}
                                      className="p-1 rounded-lg text-stone-400 hover:text-amber-600 cursor-pointer shrink-0 mt-0.5"
                                      title="朗读我的原句"
                                    >
                                      <Volume2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}

                                {critique.missingParts && critique.missingParts.length > 0 && (
                                  <div className="p-2.5 rounded-lg bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/70 dark:border-rose-900/50 text-rose-700 dark:text-rose-200 space-y-0.5">
                                    <div className="text-[11px] font-semibold text-rose-800 dark:text-rose-300">
                                      完善建议：
                                    </div>
                                    <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                                      {critique.missingParts.map((part, pIdx) => (
                                        <li key={pIdx}>{part}</li>
                                      ))}
                                    </ul>
                                  </div>
                                )}

                                {critique.feedback && (
                                  <div className="space-y-0.5">
                                    <div className="text-[11px] font-semibold text-stone-500 dark:text-stone-400">
                                      AI 导师点评
                                    </div>
                                    <p className="text-stone-600 dark:text-stone-300 leading-relaxed">
                                      {critique.feedback}
                                    </p>
                                  </div>
                                )}

                                {critique.alternativeAnalysis && (
                                  <p className="text-[11px] text-amber-800/90 dark:text-amber-300/90 pt-1 border-t border-[#EFE8DC] dark:border-stone-800">
                                    💡 {critique.alternativeAnalysis}
                                  </p>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      };

                      const itemKey = eg.id || `user-eg-${i}`;
                      const matchedCritique = findMatchingSentenceRecord(card, eg);
                      const dateBadge = eg.createdAt
                        ? eg.createdAt.slice(5, 10).replace('-', '/')
                        : undefined;
                      const sceneLabel = eg.pinned
                        ? '置顶主力句'
                        : eg.scene || '我的例句';

                      return (
                        <div key={itemKey} className="space-y-1.5">
                          <InteractiveExampleSentence
                            sentence={eg.en}
                            translation={eg.zh}
                            zhHighlight={eg.zhHighlight || ''}
                            expression={card.expression}
                            targetChineseMeaning={card.chineseMeaning}
                            targetCollocationHints={
                              card.collocations?.map((c) => c.translation) || []
                            }
                            sceneTag={sceneLabel}
                            metaLabel={dateBadge}
                            scenarioDescription={eg.scenarioDescription || ''}
                            collectedVocab={collectedVocab}
                            onCollectExpression={onCollectExpression}
                            onUncollectExpression={onUncollectExpression}
                            onCopy={() => handleCopyExample(eg.en, i)}
                            isCopied={copiedExampleIdx === i}
                            headerActions={
                              onUpdateCard ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateCard(togglePinUserExampleOnCard(card, eg))
                                    }
                                    className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                                      eg.pinned
                                        ? 'text-amber-600 dark:text-amber-400 bg-amber-100/70 dark:bg-amber-950/50 hover:bg-amber-100'
                                        : 'text-stone-400 hover:text-amber-600 dark:hover:text-amber-400 hover:bg-[#FFFEFA] dark:hover:bg-stone-700'
                                    }`}
                                    title={eg.pinned ? '取消置顶' : '置顶为主力复习句'}
                                    aria-label={eg.pinned ? '取消置顶' : '置顶为主力复习句'}
                                  >
                                    <Star
                                      className={`w-3.5 h-3.5 ${
                                        eg.pinned ? 'fill-amber-500 text-amber-500' : ''
                                      }`}
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateCard(removeUserExampleFromCard(card, eg))
                                    }
                                    className="p-1.5 rounded-lg text-stone-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-[#FFFEFA] dark:hover:bg-stone-700 transition-colors cursor-pointer"
                                    title="移出我的例句（若全部移出，轻练将自动恢复使用系统例句）"
                                    aria-label="移出我的例句"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              ) : undefined
                            }
                          />
                          {renderCritiqueDrawer(itemKey, matchedCritique, eg.en)}
                        </div>
                      );
                    })}

                    {hiddenMyCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowAllUserExamples((prev) => !prev)}
                        className="w-full py-2.5 px-4 rounded-xl border border-[#EAE2D6] dark:border-stone-800 bg-[#FAF6F0]/70 hover:bg-[#F3ECE1] dark:bg-stone-800/40 dark:hover:bg-stone-800 text-xs font-medium text-stone-600 dark:text-stone-300 flex items-center justify-center space-x-1.5 transition-colors cursor-pointer"
                      >
                        {showAllUserExamples ? (
                          <>
                            <ChevronUp className="w-3.5 h-3.5 text-stone-400" />
                            <span>收起，仅看最新 {DEFAULT_VISIBLE_USER_EXAMPLES} 条</span>
                          </>
                        ) : (
                          <>
                            <ChevronDown className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                            <span>
                              展开其余 {hiddenMyCount} 条我的例句（共 {userExamples.length} 条）
                            </span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                )}

                {/* System Reference Examples */}
                {effectiveTab === 'system' && systemExamples.length > 0 && (
                  <div className="space-y-3">
                    {systemExamples.map((rawEg: any, i: number) => {
                      const enText = typeof rawEg === 'string'
                        ? rawEg
                        : (rawEg.en || rawEg.sentence || rawEg.english || rawEg.example || '');
                      const zhText = typeof rawEg === 'string'
                        ? ''
                        : (rawEg.zh || rawEg.chinese || rawEg.translation || rawEg.meaning || '');
                      const sceneTag = typeof rawEg === 'string'
                        ? '真实场景'
                        : (rawEg.scene || rawEg.category || rawEg.tag || '真实场景');
                      const scenarioDesc = typeof rawEg === 'object'
                        ? (rawEg.scenarioDescription || rawEg.context || rawEg.description || '')
                        : '';
                      const zhHighlight = typeof rawEg === 'object' ? (rawEg.zhHighlight || '') : '';
                      const copyIdx = 100 + i;

                      if (!enText) return null;

                      return (
                        <InteractiveExampleSentence
                          key={`sys-eg-${i}`}
                          sentence={enText}
                          translation={zhText}
                          zhHighlight={zhHighlight}
                          expression={card.expression}
                          targetChineseMeaning={card.chineseMeaning}
                          targetCollocationHints={card.collocations?.map((c) => c.translation) || []}
                          sceneTag={sceneTag}
                          scenarioDescription={scenarioDesc}
                          collectedVocab={collectedVocab}
                          onCollectExpression={onCollectExpression}
                          onUncollectExpression={onUncollectExpression}
                          onCopy={() => handleCopyExample(enText, copyIdx)}
                          isCopied={copiedExampleIdx === copyIdx}
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Memory Hook */}
          {card.memoryHook && (
            <div className="p-4 rounded-2xl bg-[#F6EBDA]/60 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/30 flex items-start space-x-3">
              <Lightbulb className="w-5 h-5 text-amber-700 dark:text-amber-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-xs font-bold text-amber-900 dark:text-amber-300 uppercase tracking-wider mb-1">
                  助记小妙招 / 词源故事 (Memory Hook)
                </div>
                <p className="text-xs sm:text-sm text-stone-700 dark:text-stone-300 leading-relaxed">
                  {card.memoryHook}
                </p>
              </div>
            </div>
          )}

          {/* Direct Practice CTA when available */}
          {onNavigateToReview && (
            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={onNavigateToReview}
                className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-xs transition-all cursor-pointer"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>立即轻练这个表达</span>
              </button>
            </div>
          )}
      </div>

      {/* Footer Navigation */}
      {(onNext || onPrev) && (
        <div className="px-6 py-4 bg-[#FAF6F0] dark:bg-stone-800/40 border-t border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between">
          <button
            onClick={onPrev}
            disabled={!onPrev}
            className="text-xs text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
          >
            ← 上一个表达
          </button>
          <div className="flex items-center space-x-1.5 text-xs text-stone-400">
            <Clock className="w-3.5 h-3.5" />
            <span className="font-mono">复习周期：{card.intervalDays}天后</span>
          </div>
          <button
            onClick={onNext}
            disabled={!onNext}
            className="text-xs text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200 disabled:opacity-30 disabled:cursor-not-allowed font-medium cursor-pointer"
          >
            下一个表达 →
          </button>
        </div>
      )}

    </div>
  );
};
