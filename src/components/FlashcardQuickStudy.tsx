import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Layers,
  Lightbulb,
  Quote,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
  ExampleSentence,
  ExpressionCard,
  ReviewGrade,
} from '../types/card';
import { QuotaStatus } from '../types/user';
import { isQuotaLimitError, postJson } from '../utils/api';
import { calculateNextReview } from '../utils/srs';
import {
  buildChineseHighlightSegments,
  matchEnglishPhraseIndices,
  tokenizeEnglishSentence,
} from '../utils/highlightMatcher';
import {
  buildMeaningQuizExercise,
  MeaningQuizOption,
} from '../utils/reviewExercise';
import {
  getCleanNuance,
  getOrderedCardExamples,
  getSystemExamples,
  getUserExamples,
  hasRealChineseMeaning,
  isPlaceholderMeaning,
  isUserExample,
} from '../utils/userExamples';
import {
  playCorrectSound,
  playTileTapSound,
  playWrongSound,
} from '../utils/soundEffects';
import {
  prefetchEnglishAudio,
  speakEnglish,
  stopSpeaking,
  unlockAudioForSpeech,
} from '../utils/audio';
import { InteractiveExampleSentence } from './InteractiveExampleSentence';

export interface FlashQueueItem {
  cardId: string;
  /**
   * - 'recall': Initial Momo-style 1-step check (EN prompt -> 3-tier reaction -> reveal)
   * - 'quiz': Bubei-style consolidation step 1/2 (EN prompt -> 4-choice ZH meaning cards)
   * - 'zh_recall': Bubei-style consolidation step 2/2 (ZH-only prompt -> 3-tier reaction -> reveal all)
   */
  kind: 'recall' | 'quiz' | 'zh_recall';
  attempt: number;
  /** Tracks whether this card entered consolidation from 'again' (忘记了) or 'hard' (有点模糊) */
  originGrade?: 'again' | 'hard';
}

interface FlashcardQuickStudyProps {
  itemKey: string;
  item: FlashQueueItem;
  card: ExpressionCard;
  allCards: ExpressionCard[];
  collectedVocab: CollectedVocabItem[];
  onCollectExpression?: (
    expr: string,
    context?: CollectSentenceContext,
    lookupData?: DictionaryLookupResult | null
  ) => Promise<CollectedVocabItem | void> | CollectedVocabItem | void;
  onUncollectExpression?: (expr: string) => Promise<void> | void;
  onUpdateCard?: (updated: ExpressionCard) => void;
  quota?: QuotaStatus | null;
  onOpenAuth?: () => void;
  onOpenCreditPack?: (reason?: string) => void;
  onCommitRecall: (grade: ReviewGrade) => void;
  onCommitQuiz: (result: { passedFirstTry: boolean }) => void;
  onCommitZhRecall: (grade: ReviewGrade) => void;
}

export const FlashcardQuickStudy: React.FC<FlashcardQuickStudyProps> = ({
  itemKey,
  item,
  card,
  allCards,
  collectedVocab,
  onCollectExpression,
  onUncollectExpression,
  onUpdateCard,
  quota = null,
  onOpenAuth,
  onOpenCreditPack,
  onCommitRecall,
  onCommitQuiz,
  onCommitZhRecall,
}) => {
  const isQuizMode = item.kind === 'quiz';
  const isZhRecallMode = item.kind === 'zh_recall';
  const isRatingMode = item.kind === 'recall' || item.kind === 'zh_recall';
  const hasRealMeaning = hasRealChineseMeaning(card);
  const cleanNuance = getCleanNuance(card.nuance);

  // Rating modes ('recall' & 'zh_recall'): null = waiting for first reaction, non-null = revealed verify phase
  const [selectedGrade, setSelectedGrade] = useState<ReviewGrade | null>(null);

  // Quiz mode ('quiz' · 遗忘巩固 1/2 四选一)
  const [wrongOptionIds, setWrongOptionIds] = useState<string[]>([]);
  const [quizSolved, setQuizSolved] = useState(false);
  const [quizUsedReveal, setQuizUsedReveal] = useState(false);
  const [quizFeedback, setQuizFeedback] = useState<string | null>(null);
  const [shakeSeq, setShakeSeq] = useState(0);

  // Zero-duplication progressive disclosure inside the same card
  const [showMoreDetails, setShowMoreDetails] = useState(false);

  // In-place AI enrichment when card lacks real Chinese meaning
  const [isEnrichingCard, setIsEnrichingCard] = useState(false);
  const [enrichError, setEnrichError] = useState<string | null>(null);
  const [enrichQuotaBlocked, setEnrichQuotaBlocked] = useState(false);

  // Reset local state whenever moving to a new queue slot
  useEffect(() => {
    setSelectedGrade(null);
    setWrongOptionIds([]);
    setQuizSolved(false);
    setQuizUsedReveal(false);
    setQuizFeedback(null);
    setShakeSeq(0);
    setShowMoreDetails(false);
    setIsEnrichingCard(false);
    setEnrichError(null);
    setEnrichQuotaBlocked(false);
    if (card.expression) {
      prefetchEnglishAudio(card.expression, 'us', 'high');
    }
  }, [itemKey, card.expression]);

  const orderedExamples = useMemo(() => getOrderedCardExamples(card), [card]);
  const sampleExample = orderedExamples[0];
  const extraExamples = useMemo(() => orderedExamples.slice(1, 3), [orderedExamples]);

  // Pre-tokenized English-only context sentence (for 'recall' & 'quiz' pre-reveal)
  const englishOnlyTokens = useMemo(() => {
    if (!sampleExample?.en) return null;
    const { tokens, wordTokens } = tokenizeEnglishSentence(sampleExample.en);
    const targetIndices = matchEnglishPhraseIndices(wordTokens, card.expression, true);
    return { tokens, targetIndices };
  }, [sampleExample?.en, card.expression]);

  // Pure Chinese context sentence with highlighted target Chinese meaning (for 'zh_recall' pre-reveal)
  const chineseOnlySegments = useMemo(() => {
    if (!sampleExample?.zh) return [];
    const { segments } = buildChineseHighlightSegments(sampleExample.zh, {
      zhHighlight: sampleExample.zhHighlight,
      targetChineseMeaning: hasRealMeaning ? card.chineseMeaning : '',
      extraTargetHints: card.collocations?.map((c) => c.translation) || [],
    });
    return segments;
  }, [sampleExample?.zh, sampleExample?.zhHighlight, hasRealMeaning, card.chineseMeaning, card.collocations]);

  // 4-choice Chinese meaning quiz for forgotten recovery step 1/2
  const meaningQuiz = useMemo(
    () =>
      isQuizMode && hasRealMeaning
        ? buildMeaningQuizExercise(card, allCards, `${item.attempt}-${itemKey}`)
        : null,
    [isQuizMode, hasRealMeaning, card, allCards, item.attempt, itemKey]
  );

  // SRS interval previews for the 3 tiers
  const againPreview = useMemo(() => calculateNextReview(card, 'again'), [card]);
  const hardPreview = useMemo(() => calculateNextReview(card, 'hard'), [card]);
  const goodPreview = useMemo(() => calculateNextReview(card, 'good'), [card]);

  // Check if there are any unseen supplementary sections for zero-duplication expansion
  const hasSupplementaryDetails = Boolean(
    card.englishDefinition ||
      (card.collocations && card.collocations.length > 0) ||
      extraExamples.length > 0
  );

  const isAnswerRevealed = isQuizMode ? quizSolved : selectedGrade !== null;

  // ==========================================
  // Handlers
  // ==========================================
  const handleSelectGrade = (grade: ReviewGrade) => {
    unlockAudioForSpeech();
    if (selectedGrade === null) {
      // Revealing answer on first status click (both EN->ZH recall & ZH->EN zh_recall) -> auto-read expression aloud
      if (isZhRecallMode && grade === 'good') {
        playCorrectSound(1);
      } else {
        playTileTapSound(false);
      }
      speakEnglish(card.expression, 'us');
    } else {
      playTileTapSound(false);
    }
    setSelectedGrade(grade);
  };

  const handleConfirmAndNextRating = () => {
    if (!selectedGrade) return;
    stopSpeaking();
    if (isZhRecallMode) {
      onCommitZhRecall(selectedGrade);
    } else {
      onCommitRecall(selectedGrade);
    }
  };

  const handlePickQuizOption = (opt: MeaningQuizOption) => {
    if (quizSolved || wrongOptionIds.includes(opt.id)) return;

    if (opt.isCorrect) {
      unlockAudioForSpeech();
      setQuizSolved(true);
      setQuizFeedback(null);
      playCorrectSound(wrongOptionIds.length === 0 ? 1 : 0);
      speakEnglish(card.expression, 'us');
    } else {
      playWrongSound();
      setWrongOptionIds((prev) => [...prev, opt.id]);
      setShakeSeq((s) => s + 1);
      if (opt.sourceExpression) {
        setQuizFeedback(
          `“${opt.meaning}” 是「${opt.sourceExpression}」的意思，再选一个试试！`
        );
      } else {
        setQuizFeedback('这个释义不太对，再试一个！');
      }
    }
  };

  const handleRevealQuizAnswer = () => {
    unlockAudioForSpeech();
    playTileTapSound(false);
    setQuizUsedReveal(true);
    setQuizSolved(true);
    setQuizFeedback(null);
    speakEnglish(card.expression, 'us');
  };

  const handleConfirmAndNextQuiz = () => {
    if (!quizSolved) return;
    stopSpeaking();
    onCommitQuiz({
      passedFirstTry: wrongOptionIds.length === 0 && !quizUsedReveal,
    });
  };

  const handleEnrichFlashCard = async () => {
    if (!onUpdateCard || isEnrichingCard) return;
    const cleanExpr = card.expression.trim().replace(/\s+/g, ' ');
    if (!cleanExpr) return;

    setIsEnrichingCard(true);
    setEnrichError(null);
    setEnrichQuotaBlocked(false);

    try {
      const existingMeaning = hasRealMeaning ? card.chineseMeaning.trim() : '';
      const existingUserExamples = getUserExamples(card);
      const untranslatedUserSentences = existingUserExamples
        .filter((eg) => eg.en && !(eg.zh || '').trim())
        .map((eg) => eg.en.trim())
        .slice(0, 6);

      const lookupKey = cleanExpr.toLowerCase();
      let aiData: any = null;

      try {
        const resp = await postJson<{
          enrichedByKey?: Record<string, any>;
        }>('/api/enrich-expressions-batch', {
          items: [
            {
              expression: cleanExpr,
              chineseMeaning: existingMeaning,
              register: card.register,
              ...(untranslatedUserSentences.length > 0
                ? { examplesToTranslate: untranslatedUserSentences }
                : {}),
            },
          ],
        });

        aiData =
          resp?.enrichedByKey?.[lookupKey] ||
          (resp?.enrichedByKey ? Object.values(resp.enrichedByKey)[0] : null);
      } catch (batchErr: any) {
        if (isQuotaLimitError(batchErr)) {
          throw batchErr;
        }
        const singleResp = await postJson<any>('/api/analyze-expression', {
          expression: cleanExpr,
          contextHint: existingMeaning,
        });
        if (singleResp && (singleResp.chineseMeaning || Array.isArray(singleResp.examples))) {
          aiData = {
            ...singleResp,
            spellingStatus: 'valid',
          };
        } else {
          throw batchErr;
        }
      }

      if (!aiData || aiData.spellingStatus === 'unrecognized') {
        setEnrichError('未能识别该英文拼写，建议先去「表达库」详情页修正拼写后再补全。');
        return;
      }

      const finalExpr = (aiData.expression || cleanExpr).trim();
      const register = aiData.register === '职场' ? '职场' : card.register || '日常生活';
      const translatedMap = new Map<string, { zh: string; zhHighlight: string }>();
      if (Array.isArray(aiData.translatedExamples)) {
        for (const item of aiData.translatedExamples) {
          const enKey = String(item?.en || '').trim().toLowerCase().replace(/\s+/g, ' ');
          const zhVal = String(item?.zh || '').trim();
          const zhHl = String(item?.zhHighlight || '').trim();
          if (enKey && zhVal) {
            translatedMap.set(enKey, {
              zh: zhVal,
              zhHighlight: zhHl && zhVal.includes(zhHl) ? zhHl : '',
            });
          }
        }
      }

      const hydratedUserExamples = existingUserExamples.map((eg) => {
        if ((eg.zh || '').trim()) return eg;
        const matched = translatedMap.get(eg.en.trim().toLowerCase().replace(/\s+/g, ' '));
        if (!matched) return eg;
        return {
          ...eg,
          zh: matched.zh,
          zhHighlight: eg.zhHighlight || matched.zhHighlight,
        };
      });

      const refreshedSystemExamples: ExampleSentence[] = Array.isArray(aiData.examples)
        ? aiData.examples
            .slice(0, 2)
            .map((eg: any) => ({
              en: String(eg?.en || '').trim(),
              zh: String(eg?.zh || '').trim(),
              zhHighlight: String(eg?.zhHighlight || '').trim(),
              scene: String(eg?.scene || `[${register} / 真实语境]`).trim(),
              scenarioDescription: String(eg?.scenarioDescription || '').trim(),
              source: 'system' as const,
            }))
            .filter((eg: ExampleSentence) => eg.en)
        : getSystemExamples(card);

      const aiMeaning =
        typeof aiData.chineseMeaning === 'string' && !isPlaceholderMeaning(aiData.chineseMeaning)
          ? aiData.chineseMeaning.trim()
          : '';

      if (!existingMeaning && !aiMeaning) {
        setEnrichError('暂未拉取到中文释义，请稍后重试。');
        return;
      }

      onUpdateCard({
        ...card,
        expression: finalExpr,
        phoneticUs: aiData.phoneticUs || card.phoneticUs,
        phoneticUk: aiData.phoneticUk || card.phoneticUk,
        partOfSpeech: aiData.partOfSpeech || card.partOfSpeech,
        chineseMeaning: existingMeaning || aiMeaning || card.chineseMeaning,
        englishDefinition: aiData.englishDefinition || card.englishDefinition,
        register,
        tags: [register],
        level: aiData.level || card.level,
        nuance: aiData.nuance || cleanNuance || undefined,
        memoryHook: aiData.memoryHook || card.memoryHook,
        collocations:
          Array.isArray(aiData.collocations) && aiData.collocations.length > 0
            ? aiData.collocations
            : card.collocations,
        examples: [...hydratedUserExamples, ...refreshedSystemExamples],
        sentencePrompt: `请在真实场景中用 "${finalExpr}" 造一个句子。`,
      });
    } catch (err: any) {
      if (isQuotaLimitError(err)) {
        setEnrichQuotaBlocked(true);
        setEnrichError(
          err?.message ||
            (quota?.mode === 'user'
              ? '当前未缓存词 AI 补全额度已用完，可兑换永久额度包或先点「下一张」。'
              : '今日 AI 补全次数已用完，可登录解锁首周额度或先点「下一张」。')
        );
      } else {
        setEnrichError(err?.message || 'AI 补全暂时不可用，请稍后重试或先点「下一张」。');
      }
    } finally {
      setIsEnrichingCard(false);
    }
  };

  // Keyboard shortcuts for effortless desktop speed
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'v' || e.key === 'V') {
        // Don't spoil English audio before revealing in zh_recall mode
        if (!isZhRecallMode || isAnswerRevealed) {
          e.preventDefault();
          speakEnglish(card.expression, 'us');
        }
        return;
      }

      if (isRatingMode) {
        if (e.key === '1') {
          e.preventDefault();
          handleSelectGrade('again');
        } else if (e.key === '2') {
          e.preventDefault();
          handleSelectGrade('hard');
        } else if (e.key === '3') {
          e.preventDefault();
          handleSelectGrade('good');
        } else if ((e.code === 'Space' || e.code === 'Enter') && selectedGrade !== null) {
          e.preventDefault();
          handleConfirmAndNextRating();
        }
      } else if (isQuizMode) {
        if (!quizSolved && meaningQuiz) {
          const idx = Number(e.key) - 1;
          if (idx >= 0 && idx < meaningQuiz.options.length) {
            e.preventDefault();
            handlePickQuizOption(meaningQuiz.options[idx]);
          }
        } else if (quizSolved && (e.code === 'Space' || e.code === 'Enter')) {
          e.preventDefault();
          handleConfirmAndNextQuiz();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const verdictLabel = isZhRecallMode
    ? selectedGrade === 'again'
      ? {
          text: '还是忘了',
          sub: '',
          tone: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/60',
        }
      : selectedGrade === 'hard'
      ? {
          text: '有点模糊',
          sub: '',
          tone: 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800/60',
        }
      : {
          text: '想起来了',
          sub: '已掌握',
          tone: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800/60',
        }
    : selectedGrade === 'again'
    ? {
        text: '忘记了',
        sub: `+${againPreview.intervalDays}天复测`,
        tone: 'bg-rose-50 dark:bg-rose-950/40 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/60',
      }
    : selectedGrade === 'hard'
    ? {
        text: '有点模糊',
        sub: `+${hardPreview.intervalDays}天复测`,
        tone: 'bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 border-amber-200 dark:border-amber-800/60',
      }
    : {
        text: '认识',
        sub: `+${goodPreview.intervalDays}天复测`,
        tone: 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800/60',
      };

  const showEnglishHero = !isZhRecallMode || isAnswerRevealed;

  return (
    <div className="max-w-3xl mx-auto space-y-4 animate-in fade-in duration-200 pb-4">
      {/* ========================================== */}
      {/* SINGLE UNIFIED EDITORIAL CARD              */}
      {/* ========================================== */}
      <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl border border-[#EAE2D6] dark:border-stone-800 shadow-sm overflow-hidden transition-all duration-300">
        {/* Top Tinted Header Band */}
        <div className="px-6 py-3.5 bg-[#FAF6F0] dark:bg-stone-800/40 border-b border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between gap-2">
          <div className="flex items-center flex-wrap gap-2">
            {isQuizMode && (
              <span
                className={`px-2.5 py-0.5 rounded-md text-xs font-bold border ${
                  item.originGrade === 'hard'
                    ? 'bg-amber-100/90 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border-amber-300/80 dark:border-amber-800/70'
                    : 'bg-rose-100/90 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/70'
                }`}
              >
                巩固 · 选释义
              </span>
            )}
            {isZhRecallMode && (
              <span
                className={`px-2.5 py-0.5 rounded-md text-xs font-bold border ${
                  item.originGrade === 'hard'
                    ? 'bg-amber-100/90 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 border-amber-300/80 dark:border-amber-800/70'
                    : 'bg-rose-100/90 dark:bg-rose-950/70 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800/70'
                }`}
              >
                巩固 · 看中文想英文
              </span>
            )}
            <span className="px-2.5 py-0.5 rounded-md bg-[#F6EBDA] dark:bg-amber-950/70 text-[#8A4B0F] dark:text-amber-300 text-xs font-semibold border border-amber-200/70 dark:border-amber-800/60">
              {card.register || '日常生活'}
            </span>
            {card.level && (
              <span className="px-2 py-0.5 rounded-md bg-[#EFE8DC] dark:bg-stone-700/60 text-stone-700 dark:text-stone-300 text-[11px] font-mono font-medium">
                {card.level}
              </span>
            )}
            {card.partOfSpeech && (
              <span className="text-xs text-stone-400 dark:text-stone-500">
                {card.partOfSpeech}
              </span>
            )}
          </div>
          <span className="text-xs font-mono text-stone-400 dark:text-stone-500 shrink-0">
            {isQuizMode || isZhRecallMode
              ? `巩固第 ${item.attempt} 次`
              : `当前间隔：${card.intervalDays} 天`}
          </span>
        </div>

        {/* Main Card Body */}
        <div className="px-6 sm:px-8 pt-6 pb-5 space-y-5">
          {/* ==================================================== */}
          {/* HERO EXPRESSION (Shown immediately in recall/quiz,   */}
          {/* revealed only AFTER rating in zh_recall mode!)       */}
          {/* ==================================================== */}
          {showEnglishHero && (
            <div className={isZhRecallMode ? 'animate-in fade-in duration-200' : ''}>
              <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight font-serif text-stone-900 dark:text-stone-100">
                {card.expression}
              </h1>

              <div className="flex flex-wrap items-center gap-2.5 mt-2.5">
                <button
                  type="button"
                  onClick={() => speakEnglish(card.expression, 'us')}
                  className="group flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-300 hover:text-amber-800 dark:hover:text-amber-300 transition-all text-xs font-mono cursor-pointer border border-transparent hover:border-amber-300 dark:hover:border-amber-800"
                  title="美式发音 (快捷键 V)"
                >
                  <span className="font-sans font-bold text-amber-700 dark:text-amber-400 text-[10px]">
                    US
                  </span>
                  <span>{card.phoneticUs || '听发音'}</span>
                  <Volume2 className="w-3.5 h-3.5 group-hover:scale-110 transition-transform text-stone-400 group-hover:text-amber-600" />
                </button>

                {card.phoneticUk && (
                  <button
                    type="button"
                    onClick={() => speakEnglish(card.expression, 'uk')}
                    className="group flex items-center space-x-1.5 px-2.5 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 text-stone-700 dark:text-stone-300 hover:text-amber-800 dark:hover:text-amber-300 transition-all text-xs font-mono cursor-pointer border border-transparent hover:border-amber-300 dark:hover:border-amber-800"
                    title="英式发音"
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
          )}

          {/* ==================================================== */}
          {/* ZH_RECALL PRE-REVEAL: Chinese Meaning Only (No EN!)  */}
          {/* ==================================================== */}
          {isZhRecallMode && !isAnswerRevealed && (
            hasRealMeaning ? (
              <div className="space-y-4">
                <div className="py-4 sm:py-6 px-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/20 border border-[#EAE2D6] dark:border-amber-900/50 text-center space-y-2.5">
                  <div className="text-[11px] font-semibold uppercase tracking-widest text-amber-800 dark:text-amber-400">
                    看中文释义，回忆对应的地道英文表达
                  </div>
                  <h2 className="text-2xl sm:text-3xl font-extrabold text-stone-900 dark:text-stone-100 leading-snug">
                    {card.chineseMeaning}
                  </h2>
                  <div className="text-xs text-stone-400 dark:text-stone-500">
                    在脑海里默念出英文后，点击下方熟悉程度核对全部内容
                  </div>
                </div>

                {sampleExample?.zh && (
                  <div className="p-4 sm:p-5 rounded-2xl bg-[#FFFEFA] dark:bg-stone-800/40 border border-[#EFE8DC] dark:border-stone-700/70 space-y-1.5">
                    <div className="text-[11px] font-semibold text-stone-400 dark:text-stone-500 uppercase tracking-wider flex items-center space-x-1.5">
                      <Quote className="w-3.5 h-3.5 text-amber-600" />
                      <span>中文语境线索（英文已隐藏）</span>
                    </div>
                    <p className="text-sm sm:text-base text-stone-800 dark:text-stone-200 leading-relaxed font-medium">
                      “
                      {chineseOnlySegments.length > 0
                        ? chineseOnlySegments.map((seg, idx) =>
                            seg.kind === 'target' ? (
                              <span
                                key={idx}
                                className="text-amber-700 dark:text-amber-300 font-extrabold"
                              >
                                {seg.text}
                              </span>
                            ) : (
                              <React.Fragment key={idx}>{seg.text}</React.Fragment>
                            )
                          )
                        : sampleExample.zh}
                      ”
                    </p>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/20 border border-[#EAE2D6] dark:border-amber-900/50 text-center space-y-3">
                <div className="text-sm font-semibold text-stone-700 dark:text-stone-200">
                  该表达暂未补充中文释义，无法进行「看中文想英文」巩固
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2.5">
                  {onUpdateCard && (
                    <button
                      type="button"
                      onClick={handleEnrichFlashCard}
                      disabled={isEnrichingCard}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      {isEnrichingCard ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{isEnrichingCard ? '正在补全...' : '一键补全释义与例句'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onCommitZhRecall('good')}
                    className="inline-flex items-center gap-1 px-4 py-2 rounded-xl border border-[#DDD3C3] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <span>跳过本步巩固</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                {enrichError && (
                  <p className="text-xs text-rose-600 dark:text-rose-400">{enrichError}</p>
                )}
              </div>
            )
          )}

          {/* ==================================================== */}
          {/* EN PRE-REVEAL CONTEXT (For 'recall' & 'quiz' modes)  */}
          {/* ==================================================== */}
          {!isZhRecallMode && !isAnswerRevealed && sampleExample && englishOnlyTokens && (
            <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-amber-800/90 dark:text-amber-400 uppercase tracking-wider flex items-center space-x-1.5">
                  <Quote className="w-3.5 h-3.5 text-amber-600" />
                  <span>
                    {isUserExample(sampleExample)
                      ? '我的例句线索（先凭英文回忆意思）'
                      : '语境例句线索（先凭英文回忆意思）'}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => speakEnglish(sampleExample.en, 'us')}
                  className="p-1.5 rounded-lg text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-[#FFFEFA] dark:hover:bg-stone-700 transition-colors cursor-pointer"
                  title="朗读此例句"
                  aria-label="朗读此例句"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                </button>
              </div>

              <p className="text-[15px] sm:text-base font-serif text-stone-900 dark:text-stone-100 leading-[1.9] font-medium">
                {englishOnlyTokens.tokens.map((tok, idx) => {
                  if (!tok.isWord) {
                    const prevW = englishOnlyTokens.tokens
                      .slice(0, idx)
                      .reverse()
                      .find((t) => t.isWord);
                    const nextW = englishOnlyTokens.tokens.slice(idx + 1).find((t) => t.isWord);
                    const insideTarget =
                      prevW !== undefined &&
                      nextW !== undefined &&
                      englishOnlyTokens.targetIndices.has(prevW.wordIndex) &&
                      englishOnlyTokens.targetIndices.has(nextW.wordIndex);
                    return (
                      <span
                        key={idx}
                        className={insideTarget ? 'text-amber-700 dark:text-amber-300 font-bold' : ''}
                      >
                        {tok.text}
                      </span>
                    );
                  }
                  const isTarget = englishOnlyTokens.targetIndices.has(tok.wordIndex);
                  return (
                    <span
                      key={idx}
                      className={isTarget ? 'text-amber-700 dark:text-amber-300 font-bold' : ''}
                    >
                      {tok.text}
                    </span>
                  );
                })}
              </p>
            </div>
          )}

          {/* ==================================================== */}
          {/* QUIZ MODE (不背单词 1/2): 4-Choice Chinese Cards     */}
          {/* ==================================================== */}
          {isQuizMode && !quizSolved && !hasRealMeaning && (
            <div className="p-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/20 border border-[#EAE2D6] dark:border-amber-900/50 space-y-3">
              <div className="text-sm font-semibold text-stone-700 dark:text-stone-200">
                该表达暂缺中文释义，无法生成「看英选义」巩固题
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                {onUpdateCard && (
                  <button
                    type="button"
                    onClick={handleEnrichFlashCard}
                    disabled={isEnrichingCard}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    {isEnrichingCard ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>{isEnrichingCard ? '正在补全...' : '一键补全释义与例句'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onCommitQuiz({ passedFirstTry: true })}
                  className="inline-flex items-center gap-1 px-4 py-2 rounded-xl border border-[#DDD3C3] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-semibold transition-colors cursor-pointer"
                >
                  <span>跳过本步巩固</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
              {enrichError && (
                <p className="text-xs text-rose-600 dark:text-rose-400">{enrichError}</p>
              )}
            </div>
          )}

          {isQuizMode && meaningQuiz && !quizSolved && (
            <div key={`quiz-grid-${shakeSeq}`} className="space-y-3">
              <div className="flex items-center justify-between text-xs text-stone-500 dark:text-stone-400 px-0.5">
                <span>请选出「{card.expression}」最贴切的中文释义</span>
                <span className="hidden sm:inline font-mono text-[11px] text-stone-400">
                  快捷键 1-4
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {meaningQuiz.options.map((opt, idx) => {
                  const isWrong = wrongOptionIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={isWrong}
                      onClick={() => handlePickQuizOption(opt)}
                      className={`min-h-[54px] px-4 py-3 rounded-2xl text-left text-sm font-medium transition-all duration-150 flex items-center space-x-3 select-none ${
                        isWrong
                          ? 'bg-rose-50/75 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-400 dark:text-rose-400/70 line-through cursor-not-allowed animate-gentle-shake'
                          : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-800 dark:text-stone-100 border border-[#DDD3C3] dark:border-stone-700 border-b-[3px] hover:border-amber-500 hover:bg-[#FAF6F0]/60 dark:hover:bg-stone-800/70 active:border-b active:translate-y-[2px] cursor-pointer'
                      }`}
                    >
                      <span
                        className={`w-5 h-5 rounded-md text-[11px] font-mono font-bold flex items-center justify-center shrink-0 tabular-nums ${
                          isWrong
                            ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-500'
                            : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-500 dark:text-stone-400'
                        }`}
                      >
                        {idx + 1}
                      </span>
                      <span className="leading-snug">{opt.meaning}</span>
                    </button>
                  );
                })}
              </div>

              {quizFeedback && (
                <div className="p-3 rounded-xl bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-xs text-rose-800 dark:text-rose-200 flex flex-wrap items-center justify-between gap-2 animate-in fade-in duration-150">
                  <div className="flex items-start space-x-2 min-w-0">
                    <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                    <span className="leading-relaxed">{quizFeedback}</span>
                  </div>
                  <button
                    type="button"
                    onClick={handleRevealQuizAnswer}
                    className="text-xs font-semibold underline text-rose-700 dark:text-rose-300 hover:text-rose-900 shrink-0 cursor-pointer"
                  >
                    直接看答案
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ==================================================== */}
          {/* REVEALED FULL VERIFY SECTION (Single-Card In-Place)  */}
          {/* ==================================================== */}
          {isAnswerRevealed && (
            <div className="space-y-4 animate-in fade-in duration-200">
              {/* Step 1 Quiz Completion Notice */}
              {isQuizMode && (
                <div
                  className={`p-3.5 rounded-2xl border flex items-center space-x-2.5 ${
                    wrongOptionIds.length === 0 && !quizUsedReveal
                      ? 'bg-emerald-50/85 dark:bg-emerald-950/35 border-emerald-200 dark:border-emerald-800/70 text-emerald-900 dark:text-emerald-200'
                      : 'bg-amber-50/80 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800/70 text-amber-900 dark:text-amber-200'
                  }`}
                >
                  <div
                    className={`w-7 h-7 rounded-xl flex items-center justify-center shrink-0 text-white ${
                      wrongOptionIds.length === 0 && !quizUsedReveal
                        ? 'bg-emerald-600'
                        : 'bg-amber-600'
                    }`}
                  >
                    <Check className="w-4 h-4 stroke-[2.75]" />
                  </div>
                  <div className="text-xs sm:text-sm font-semibold">
                    {wrongOptionIds.length === 0 && !quizUsedReveal
                      ? '回答正确！'
                      : '已核对正确释义'}
                  </div>
                </div>
              )}

              {/* Definition & Nuance Editorial Box */}
              <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/25 border border-[#EAE2D6] dark:border-amber-900/50 space-y-3">
                {hasRealMeaning ? (
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-400 font-semibold mb-1">
                      🇨🇳 核心中文释义
                    </div>
                    <p className="text-lg sm:text-xl font-bold text-stone-900 dark:text-stone-100 leading-snug">
                      {card.chineseMeaning}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <div className="text-[11px] uppercase tracking-wider text-amber-800 dark:text-amber-400 font-semibold">
                        🇨🇳 核心中文释义
                      </div>
                      <p className="text-sm sm:text-base font-semibold text-stone-700 dark:text-stone-200">
                        {(card.chineseMeaning || '').startsWith('拼写待确认')
                          ? '该表达拼写待确认，暂未补充中文释义'
                          : '该卡片暂未补充中文释义'}
                      </p>
                      <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                        点下方可原地补全音标、释义与地道例句；补全后可立刻核对并改判，未补全则本轮不进入释义测验。
                      </p>
                    </div>

                    {onUpdateCard && (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={handleEnrichFlashCard}
                          disabled={isEnrichingCard}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                        >
                          {isEnrichingCard ? (
                            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          <span>{isEnrichingCard ? '正在补全释义与例句...' : '一键补全释义与例句'}</span>
                        </button>

                        {enrichQuotaBlocked && quota?.mode === 'user' && onOpenCreditPack ? (
                          <button
                            type="button"
                            onClick={() => onOpenCreditPack(enrichError || undefined)}
                            className="inline-flex items-center px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-800 bg-[#FFFEFA] dark:bg-stone-900 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            兑换 / 获取额度包
                          </button>
                        ) : enrichQuotaBlocked && (!quota || quota.mode === 'guest') && onOpenAuth ? (
                          <button
                            type="button"
                            onClick={onOpenAuth}
                            className="inline-flex items-center px-3 py-2 rounded-xl border border-amber-300 dark:border-amber-800 bg-[#FFFEFA] dark:bg-stone-900 text-amber-800 dark:text-amber-300 text-xs font-semibold hover:bg-amber-50 dark:hover:bg-amber-950/40 transition-colors cursor-pointer whitespace-nowrap"
                          >
                            登录获取更多额度
                          </button>
                        ) : null}
                      </div>
                    )}

                    {enrichError && (
                      <div
                        className={`flex items-start gap-1.5 text-xs px-3 py-2 rounded-xl border ${
                          enrichQuotaBlocked
                            ? 'text-amber-950 dark:text-amber-200 bg-[#FAF6F0] dark:bg-amber-950/30 border-amber-300/80 dark:border-amber-800/60'
                            : 'text-rose-700 dark:text-rose-300 bg-rose-50/80 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60'
                        }`}
                      >
                        <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{enrichError}</span>
                      </div>
                    )}
                  </div>
                )}

                {cleanNuance && (
                  <div className="pt-2.5 border-t border-[#EAE2D6] dark:border-amber-900/40 space-y-1">
                    <div className="flex items-center space-x-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-400 uppercase tracking-wider">
                      <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>语感点拨</span>
                    </div>
                    <p className="text-xs sm:text-sm text-stone-700 dark:text-stone-300 leading-relaxed">
                      {cleanNuance}
                    </p>
                  </div>
                )}
              </div>

              {/* Promoted Memory Hook right below meaning for immediate retention */}
              {card.memoryHook && (
                <div className="px-4 py-3 rounded-2xl bg-[#F6EBDA]/75 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 flex items-start space-x-2.5">
                  <div className="w-6 h-6 rounded-lg bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0 mt-0.5">
                    <Lightbulb className="w-3.5 h-3.5" />
                  </div>
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-[11px] font-bold text-amber-900 dark:text-amber-300 uppercase tracking-wider">
                      记忆技巧
                    </div>
                    <p className="text-xs sm:text-sm text-stone-800 dark:text-stone-200 leading-relaxed">
                      {card.memoryHook}
                    </p>
                  </div>
                </div>
              )}

              {/* Representative Example with Synced EN + ZH Highlight */}
              {sampleExample && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-stone-700 dark:text-stone-300 uppercase tracking-wider flex items-center space-x-1.5">
                    <Quote className="w-3.5 h-3.5 text-amber-600" />
                    <span>{isUserExample(sampleExample) ? '我的例句' : '典型语境例句'}</span>
                  </div>
                  <InteractiveExampleSentence
                    sentence={sampleExample.en}
                    translation={sampleExample.zh}
                    zhHighlight={sampleExample.zhHighlight}
                    expression={card.expression}
                    targetChineseMeaning={hasRealMeaning ? card.chineseMeaning : ''}
                    targetCollocationHints={card.collocations?.map((c) => c.translation) || []}
                    sceneTag={sampleExample.scene}
                    collectedVocab={collectedVocab}
                    onCollectExpression={onCollectExpression}
                    onUncollectExpression={onUncollectExpression}
                  />
                </div>
              )}

              {/* ==================================================== */}
              {/* ZERO-DUPLICATION INCREMENTAL EXPANSION               */}
              {/* ==================================================== */}
              {showMoreDetails && hasSupplementaryDetails && (
                <div className="pt-3 border-t border-[#EFE8DC] dark:border-stone-800 space-y-5 animate-in fade-in duration-200">
                  {/* 1. English Definition */}
                  {card.englishDefinition && (
                    <div className="p-4 rounded-2xl bg-[#FAF6F0]/80 dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700/70 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-stone-500 dark:text-stone-400 font-semibold">
                        <span>🇬🇧 英文释义 · English Definition</span>
                        <button
                          type="button"
                          onClick={() => speakEnglish(card.englishDefinition!, 'us')}
                          className="text-stone-400 hover:text-amber-700 transition-colors p-0.5 cursor-pointer"
                          title="朗读英文释义"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-sm font-serif italic text-stone-700 dark:text-stone-300 leading-relaxed">
                        "{card.englishDefinition}"
                      </p>
                    </div>
                  )}

                  {/* 2. Collocations */}
                  {card.collocations && card.collocations.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider flex items-center space-x-1.5">
                        <Layers className="w-3.5 h-3.5 text-amber-600" />
                        <span>高频地道搭配 (Collocations)</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {card.collocations.map((rawItem: any, i: number) => {
                          const phrase =
                            typeof rawItem === 'string'
                              ? rawItem.replace(/[\(（].*?[\)）]/, '').trim()
                              : rawItem.phrase || rawItem.collocation || rawItem.en || '';
                          const translation =
                            typeof rawItem === 'string'
                              ? rawItem.match(/[\(（](.*?)[\)）]/)?.[1] || ''
                              : rawItem.translation || rawItem.meaning || rawItem.zh || '';
                          if (!phrase) return null;
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={() => speakEnglish(phrase, 'us')}
                              className="p-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-800 hover:border-amber-400 dark:hover:border-amber-700 cursor-pointer transition-all group flex items-start justify-between text-left"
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
                              <Volume2 className="w-3.5 h-3.5 text-stone-400 group-hover:text-amber-600 shrink-0 mt-0.5 opacity-60 group-hover:opacity-100 transition-opacity" />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 3. Additional Example Sentences (skipping #1 to prevent duplication) */}
                  {extraExamples.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="text-xs font-bold text-stone-500 dark:text-stone-400 uppercase tracking-wider flex items-center space-x-1.5">
                        <Quote className="w-3.5 h-3.5 text-amber-600" />
                        <span>更多语境例句</span>
                      </div>
                      <div className="space-y-3">
                        {extraExamples.map((eg, idx) => (
                          <InteractiveExampleSentence
                            key={idx}
                            sentence={eg.en}
                            translation={eg.zh}
                            zhHighlight={eg.zhHighlight}
                            expression={card.expression}
                            targetChineseMeaning={hasRealMeaning ? card.chineseMeaning : ''}
                            targetCollocationHints={
                              card.collocations?.map((c) => c.translation) || []
                            }
                            sceneTag={eg.scene}
                            scenarioDescription={eg.scenarioDescription}
                            collectedVocab={collectedVocab}
                            onCollectExpression={onCollectExpression}
                            onUncollectExpression={onUncollectExpression}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Bottom Incremental Expand Toggle Band (only when revealed & has unseen details) */}
        {isAnswerRevealed && hasSupplementaryDetails && (
          <div className="px-6 py-2.5 bg-[#FAF6F0]/70 dark:bg-stone-800/35 border-t border-[#EFE8DC] dark:border-stone-800 flex justify-center">
            <button
              type="button"
              onClick={() => setShowMoreDetails((prev) => !prev)}
              className="inline-flex items-center space-x-1.5 text-xs font-medium text-stone-500 dark:text-stone-400 hover:text-amber-800 dark:hover:text-amber-300 py-1 px-3 rounded-lg transition-colors cursor-pointer"
            >
              {showMoreDetails ? (
                <>
                  <ChevronUp className="w-3.5 h-3.5" />
                  <span>收起更多解析</span>
                </>
              ) : (
                <>
                  <ChevronDown className="w-3.5 h-3.5" />
                  <span>展开更多解析（英文释义 · 搭配 · 更多例句）</span>
                </>
              )}
            </button>
          </div>
        )}
      </div>

      {/* ========================================== */}
      {/* STICKY BOTTOM ACTION BAR                   */}
      {/* ========================================== */}
      {isRatingMode && selectedGrade === null && (!isZhRecallMode || hasRealMeaning) && (
        /* Phase 1: 3-Tier First Reaction (works for both EN->ZH 'recall' and ZH->EN 'zh_recall') */
        <div className="sticky bottom-3 z-20 bg-[#FFFEFA]/95 dark:bg-stone-900/95 backdrop-blur-md rounded-2xl p-3 sm:p-4 border border-[#EAE2D6] dark:border-stone-700/80 shadow-lg space-y-2.5">
          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => handleSelectGrade('again')}
              className="p-3 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/55 dark:bg-rose-950/25 hover:bg-rose-100/70 dark:hover:bg-rose-950/45 text-rose-900 dark:text-rose-200 transition-all text-center cursor-pointer relative"
            >
              <span className="hidden sm:inline-block absolute top-1.5 right-2 text-[10px] font-mono px-1 rounded bg-rose-200/60 dark:bg-rose-900/60 text-rose-700 dark:text-rose-300">
                1
              </span>
              <div className="text-xs sm:text-sm font-bold">
                {isZhRecallMode ? '还是忘了' : '忘记了'}
              </div>
              {!isZhRecallMode && (
                <div className="text-[10px] sm:text-[11px] text-rose-700/85 dark:text-rose-400 mt-0.5 font-mono">
                  +{againPreview.intervalDays}天
                </div>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleSelectGrade('hard')}
              className="p-3 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/65 dark:bg-amber-950/25 hover:bg-amber-100/75 dark:hover:bg-amber-950/45 text-amber-900 dark:text-amber-200 transition-all text-center cursor-pointer relative"
            >
              <span className="hidden sm:inline-block absolute top-1.5 right-2 text-[10px] font-mono px-1 rounded bg-amber-200/60 dark:bg-amber-900/60 text-amber-800 dark:text-amber-300">
                2
              </span>
              <div className="text-xs sm:text-sm font-bold">有点模糊</div>
              {!isZhRecallMode && (
                <div className="text-[10px] sm:text-[11px] text-amber-800/85 dark:text-amber-400 mt-0.5 font-mono">
                  +{hardPreview.intervalDays}天
                </div>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleSelectGrade('good')}
              className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/55 dark:bg-emerald-950/25 hover:bg-emerald-100/70 dark:hover:bg-emerald-950/45 text-emerald-900 dark:text-emerald-200 transition-all text-center cursor-pointer relative"
            >
              <span className="hidden sm:inline-block absolute top-1.5 right-2 text-[10px] font-mono px-1 rounded bg-emerald-200/60 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300">
                3
              </span>
              <div className="text-xs sm:text-sm font-bold">
                {isZhRecallMode ? '想起来了' : '认识'}
              </div>
              {!isZhRecallMode && (
                <div className="text-[10px] sm:text-[11px] text-emerald-700/85 dark:text-emerald-400 mt-0.5 font-mono">
                  +{goodPreview.intervalDays}天
                </div>
              )}
            </button>
          </div>

          <div className="hidden sm:block text-center text-[11px] text-stone-400 dark:text-stone-500">
            {isZhRecallMode ? (
              <>
                选择熟悉程度后显示全部解析与发音 · 快捷键{' '}
                <span className="font-mono text-stone-600 dark:text-stone-300">1 / 2 / 3</span>
              </>
            ) : (
              <>
                点击状态后自动朗读表达并核对解析 · 快捷键{' '}
                <span className="font-mono text-stone-600 dark:text-stone-300">1 / 2 / 3</span> ·{' '}
                <span className="font-mono text-stone-600 dark:text-stone-300">V</span> 复听
              </>
            )}
          </div>
        </div>
      )}

      {isRatingMode && selectedGrade !== null && (
        /* Phase 2: Verify Full Answer + One-Click Re-judge + Next */
        <div className="sticky bottom-3 z-20 bg-[#FFFEFA]/95 dark:bg-stone-900/95 backdrop-blur-md rounded-2xl p-3 sm:p-3.5 border border-[#EAE2D6] dark:border-stone-700/80 shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className={`inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-lg border font-semibold ${verdictLabel.tone}`}
            >
              <span>已判：{verdictLabel.text}</span>
              {verdictLabel.sub && (
                <span className="opacity-75 font-normal">· {verdictLabel.sub}</span>
              )}
            </span>

            <button
              type="button"
              onClick={() => speakEnglish(card.expression, 'us')}
              className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/50 text-stone-700 dark:text-stone-200 hover:text-amber-800 dark:hover:text-amber-300 border border-[#EAE2D6] dark:border-stone-700 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
              title="重新朗读表达 (快捷键 V)"
            >
              <Volume2 className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
              <span>朗读表达</span>
            </button>

            <div className="flex items-center space-x-1 text-[11px] text-stone-400 dark:text-stone-500">
              <RotateCcw className="w-3 h-3 shrink-0" />
              <span>改判:</span>
              {selectedGrade !== 'again' && (
                <button
                  type="button"
                  onClick={() => handleSelectGrade('again')}
                  className="px-2 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-700 dark:text-rose-300 font-medium transition-colors cursor-pointer"
                >
                  {isZhRecallMode ? '还是忘了' : '忘记了'}
                </button>
              )}
              {selectedGrade !== 'hard' && (
                <button
                  type="button"
                  onClick={() => handleSelectGrade('hard')}
                  className="px-2 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 hover:bg-amber-100 dark:hover:bg-amber-950/60 text-amber-800 dark:text-amber-300 font-medium transition-colors cursor-pointer"
                >
                  有点模糊
                </button>
              )}
              {selectedGrade !== 'good' && (
                <button
                  type="button"
                  onClick={() => handleSelectGrade('good')}
                  className="px-2 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 hover:bg-emerald-100 dark:hover:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 font-medium transition-colors cursor-pointer"
                >
                  {isZhRecallMode ? '想起来了' : '认识'}
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={handleConfirmAndNextRating}
            className={`w-full sm:w-auto px-6 py-2.5 rounded-xl text-white text-xs sm:text-sm font-semibold shadow-xs transition-all flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              isZhRecallMode && selectedGrade === 'good'
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-amber-600 hover:bg-amber-700'
            }`}
          >
            <span>{isZhRecallMode ? '继续下一张' : '下一张'}</span>
            <ArrowRight className="w-4 h-4" />
            <kbd
              className={`hidden sm:inline-block ml-1 px-1.5 py-0.5 rounded text-[10px] font-mono ${
                isZhRecallMode && selectedGrade === 'good'
                  ? 'bg-emerald-800/70'
                  : 'bg-amber-800/70'
              }`}
            >
              Space
            </kbd>
          </button>
        </div>
      )}

      {isQuizMode && quizSolved && (
        /* Step 1 Quiz Solved Sticky Next Bar */
        <div className="sticky bottom-3 z-20 bg-[#FFFEFA]/95 dark:bg-stone-900/95 backdrop-blur-md rounded-2xl p-3 sm:p-3.5 border border-[#EAE2D6] dark:border-stone-700/80 shadow-lg flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={handleConfirmAndNextQuiz}
            className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold shadow-xs transition-all flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap"
          >
            <span>继续下一张</span>
            <ArrowRight className="w-4 h-4" />
            <kbd className="hidden sm:inline-block ml-1 px-1.5 py-0.5 rounded bg-emerald-800/70 text-[10px] font-mono">
              Space
            </kbd>
          </button>
        </div>
      )}
    </div>
  );
};
