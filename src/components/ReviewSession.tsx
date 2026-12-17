import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  Sparkles,
  Volume2,
  Mic,
  Send,
  RotateCcw,
  Eye,
  EyeOff,
  CheckCircle2,
  ArrowRight,
  Shuffle,
  X,
  Trophy,
  BookOpen,
  Coffee,
  RefreshCw,
  Zap,
  AlertCircle,
  Flame,
  VolumeX,
  Lightbulb,
  Bookmark,
  BookmarkCheck,
  ChevronDown,
  ChevronUp,
  Headphones,
  Loader2,
  Square,
} from 'lucide-react';
import { useVoiceRecorder } from '../hooks/useVoiceRecorder';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
  ExampleSentence,
  ExpressionCard,
  ReviewGrade,
  SentenceEvaluationResult,
  UserSentenceRecord,
} from '../types/card';
import { QuotaStatus } from '../types/user';
import { formatDate, getDueCards, updateCardWithReview } from '../utils/srs';
import {
  prefetchCardAudio,
  prefetchEnglishAudio,
  speakEnglish,
  stopSpeaking,
} from '../utils/audio';
import { isQuotaLimitError, postJson } from '../utils/api';
import { validateFreewriteSentence } from '../utils/sentenceValidation';
import { createTelemetrySessionId, trackLearningEvent } from '../utils/telemetry';
import {
  buildChineseHighlightSegments,
  normalizeEnglishPhrase,
  readZhAlignCache,
  writeZhAlignCache,
} from '../utils/highlightMatcher';
import {
  getRecommendedPracticeMode,
  PracticeStageMode,
} from '../utils/reviewExercise';
import {
  isSfxMuted,
  playBatchCompleteSound,
  playCorrectSound,
  setSfxMuted,
} from '../utils/soundEffects';
import { FlashcardQuickStudy, FlashQueueItem } from './FlashcardQuickStudy';
import { InteractivePracticeStage } from './InteractivePracticeStage';
import {
  DEFAULT_REVIEW_GOALS,
  FlashDailyLimit,
  ReviewGoals,
  sliceByFlashLimit,
} from '../utils/reviewSettings';
import {
  addUserExampleToCard,
  containsChineseCharacters,
  getFallbackInspirationTopics,
  getPracticeExamples,
  getSystemExamples,
  getUserExamples,
  hasRealChineseMeaning,
  InspirationTopic,
  isPlaceholderMeaning,
  isSentenceAlreadySavedAsUserExample,
  normalizeInspirationTopic,
} from '../utils/userExamples';

const inspirationTopicsClientCache = new Map<string, InspirationTopic[]>();

function getInspirationCacheKey(expr: string, meaning?: string): string {
  return `${expr.trim().toLowerCase()}:::${(meaning || '').trim().toLowerCase()}`;
}

interface ReviewSessionProps {
  cards: ExpressionCard[];
  onUpdateCard: (updatedCard: ExpressionCard) => void;
  onSaveSentence?: (cardId: string, record: UserSentenceRecord) => void;
  onCollectExpression?: (
    expr: string,
    context?: CollectSentenceContext,
    lookupData?: DictionaryLookupResult | null
  ) => Promise<CollectedVocabItem | void> | CollectedVocabItem | void;
  onUncollectExpression?: (expr: string) => Promise<void> | void;
  onNavigateToAdd: () => void;
  streak: number;
  quota?: QuotaStatus | null;
  onOpenAuth?: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
  priorityCardId?: string | null;
  onPriorityCardConsumed?: () => void;
  reviewGoals?: ReviewGoals;
}

export const ReviewSession: React.FC<ReviewSessionProps> = ({
  cards,
  onUpdateCard,
  onSaveSentence,
  onCollectExpression,
  onUncollectExpression,
  onNavigateToAdd,
  streak,
  quota = null,
  onOpenAuth,
  onOpenCreditPack,
  priorityCardId = null,
  onPriorityCardConsumed,
  reviewGoals = DEFAULT_REVIEW_GOALS,
}) => {
  const collectedVocab = useMemo<CollectedVocabItem[]>(
    () =>
      cards.map((c) => ({
        expression: c.expression,
        chineseMeaning: c.chineseMeaning,
      })),
    [cards]
  );
  // 2 Review Modes on Review Home Page: 'daily_lite' (今日轻练) | 'flashcards' (翻卡速记)
  const [activeMode, setActiveMode] = useState<'daily_lite' | 'flashcards'>('daily_lite');

  // ==========================================
  // 1. 今日轻练 (Daily Lite Micro-Dose) State
  // ==========================================
  const [liteQueueIds, setLiteQueueIds] = useState<string[]>(() => {
    const due = getDueCards(cards);
    const pool = due.length > 0 ? due : cards;
    return pool.slice(0, reviewGoals.liteDailyLimit).map((c) => c.id);
  });
  const [liteIndex, setLiteIndex] = useState(0);
  const [liteRoundNonce, setLiteRoundNonce] = useState(0);
  const [completedInBatch, setCompletedInBatch] = useState(0);
  const [totalCompletedToday, setTotalCompletedToday] = useState(0);
  const [isBatchFinished, setIsBatchFinished] = useState(false);
  const liteRequeuedIdsRef = useRef<Set<string>>(new Set());
  const [requeuedNoticeIds, setRequeuedNoticeIds] = useState<string[]>([]);

  const reviewedTodayFromCards = useMemo(() => {
    const today = formatDate();
    return cards.filter((c) => c.lastReviewedAt === today).length;
  }, [cards]);

  const liteCardId = liteQueueIds[liteIndex];
  const liteCard = cards.find((c) => c.id === liteCardId);

  const {
    examples: validExamples,
    usingUserExamples,
    hasRealExamples,
  } = useMemo(() => getPracticeExamples(liteCard), [liteCard]);
  const liteHasRealMeaning = useMemo(() => hasRealChineseMeaning(liteCard), [liteCard]);
  const userSavedExampleCount = useMemo(() => getUserExamples(liteCard).length, [liteCard]);

  const [exampleIdx, setExampleIdx] = useState(0);
  const currentExample = validExamples[exampleIdx % (validExamples.length || 1)];

  // Synchronized Chinese target highlight for 今日轻练 「此时你想表达」
  const liteAlignCacheKey =
    liteCard && currentExample?.zh
      ? `${normalizeEnglishPhrase(liteCard.expression)}:::${currentExample.zh.trim()}`
      : '';
  const [resolvedLiteZhHighlight, setResolvedLiteZhHighlight] = useState<string>(() => {
    if (currentExample?.zhHighlight) return currentExample.zhHighlight;
    if (!liteAlignCacheKey) return '';
    return readZhAlignCache(liteAlignCacheKey) || '';
  });

  useEffect(() => {
    if (currentExample?.zhHighlight) {
      setResolvedLiteZhHighlight(currentExample.zhHighlight);
      return;
    }
    if (!liteAlignCacheKey) {
      setResolvedLiteZhHighlight('');
      return;
    }
    setResolvedLiteZhHighlight(readZhAlignCache(liteAlignCacheKey) || '');
  }, [currentExample?.zhHighlight, liteAlignCacheKey]);

  const effectiveLiteZhHighlight = currentExample?.zhHighlight || resolvedLiteZhHighlight;

  const { segments: liteZhSegments, hasTargetMatch: liteHasZhTargetMatch } = useMemo(() => {
    if (!currentExample?.zh || !liteCard) {
      return { segments: [], hasTargetMatch: false };
    }
    return buildChineseHighlightSegments(currentExample.zh, {
      zhHighlight: effectiveLiteZhHighlight,
      targetChineseMeaning: liteCard.chineseMeaning,
      extraTargetHints: liteCard.collocations?.map((c) => c.translation) || [],
    });
  }, [currentExample?.zh, liteCard, effectiveLiteZhHighlight]);

  useEffect(() => {
    if (
      !liteCard ||
      !hasRealExamples ||
      !currentExample?.en ||
      !currentExample?.zh ||
      effectiveLiteZhHighlight ||
      liteHasZhTargetMatch ||
      !liteAlignCacheKey
    ) {
      return;
    }
    if (readZhAlignCache(liteAlignCacheKey) !== undefined) {
      return;
    }

    let cancelled = false;
    postJson<{ zhHighlight?: string }>('/api/align-highlight', {
      expression: liteCard.expression,
      en: currentExample.en,
      zh: currentExample.zh,
    })
      .then((res) => {
        if (cancelled) return;
        const matched = typeof res?.zhHighlight === 'string' ? res.zhHighlight.trim() : '';
        writeZhAlignCache(liteAlignCacheKey, matched);
        if (matched) {
          setResolvedLiteZhHighlight(matched);
        }
      })
      .catch(() => {
        // silent fallback
      });

    return () => {
      cancelled = true;
    };
  }, [
    liteCard,
    hasRealExamples,
    currentExample?.en,
    currentExample?.zh,
    effectiveLiteZhHighlight,
    liteHasZhTargetMatch,
    liteAlignCacheKey,
  ]);

  const [userInput, setUserInput] = useState('');
  const [showClue, setShowClue] = useState(true);
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [evaluation, setEvaluation] = useState<SentenceEvaluationResult | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [savedToHistory, setSavedToHistory] = useState(false);
  const [showInspiration, setShowInspiration] = useState(false);
  const [showInspirationHints, setShowInspirationHints] = useState(false);
  const [inspirationTopics, setInspirationTopics] = useState<InspirationTopic[]>([]);
  const [inspirationIdx, setInspirationIdx] = useState(0);
  const [isLoadingInspiration, setIsLoadingInspiration] = useState(false);
  const [lastSubmittedMixedChinese, setLastSubmittedMixedChinese] = useState(false);
  const [saveExampleChoice, setSaveExampleChoice] = useState<'original' | 'polished'>('polished');
  const [justSavedAsMyExample, setJustSavedAsMyExample] = useState(false);
  const [isEnrichingLiteCard, setIsEnrichingLiteCard] = useState(false);
  const [enrichLiteError, setEnrichLiteError] = useState<string | null>(null);
  const [enrichLiteQuotaBlocked, setEnrichLiteQuotaBlocked] = useState(false);
  const [isTranslatingExample, setIsTranslatingExample] = useState(false);
  const [translateExampleError, setTranslateExampleError] = useState<string | null>(null);
  const [isPlayingPromptAudio, setIsPlayingPromptAudio] = useState(false);

  // Stage 1: Automatic mastery scaffolding + combo streak + sound effects
  const recommendedPracticeMode = useMemo<PracticeStageMode>(
    () => getRecommendedPracticeMode(liteCard),
    [liteCard?.id, liteCard?.repetition]
  );
  const [practiceMode, setPracticeMode] = useState<PracticeStageMode>(() =>
    getRecommendedPracticeMode(liteCard)
  );
  const [sessionCombo, setSessionCombo] = useState(0);
  const [maxSessionCombo, setMaxSessionCombo] = useState(0);
  const [sfxMuted, setSfxMutedState] = useState<boolean>(() => isSfxMuted());

  const handleToggleSfxMute = () => {
    setSfxMutedState((prev) => {
      const next = !prev;
      setSfxMuted(next);
      return next;
    });
  };

  const handleExerciseOutcome = (outcome: {
    isCorrect: boolean;
    isFirstTry: boolean;
    usedHint: boolean;
  }): number => {
    if (outcome.isCorrect && outcome.isFirstTry && !outcome.usedHint) {
      const nextCombo = sessionCombo + 1;
      setSessionCombo(nextCombo);
      setMaxSessionCombo((prev) => Math.max(prev, nextCombo));
      return nextCombo;
    }
    if (!outcome.isCorrect) {
      setSessionCombo(0);
      return 0;
    }
    // Correct after retry or hint: keep modest streak of 1 without inflating combo
    const nextCombo = outcome.usedHint ? 0 : Math.max(1, sessionCombo);
    setSessionCombo(nextCombo);
    setMaxSessionCombo((prev) => Math.max(prev, nextCombo));
    return nextCombo;
  };

  const attemptRecordIdRef = useRef<string | null>(null);

  const {
    isListening,
    isTranscribing,
    recordingSeconds,
    speechError,
    toggleVoiceRecording,
    cancelVoiceRecording,
  } = useVoiceRecorder({
    targetExpression: liteCard?.expression,
    onTranscript: (text) => {
      setUserInput((prev) => {
        const trimmed = prev.trim();
        if (!trimmed) return text;
        const needsSpace = /[A-Za-z0-9.,!?;:]$/.test(trimmed) && /^[A-Za-z0-9]/.test(text);
        return needsSpace ? `${trimmed} ${text}` : `${trimmed}${text}`;
      });
    },
  });

  // Silent closed-beta telemetry refs (deduplicated per review session)
  const liteSessionIdRef = useRef<string>(createTelemetrySessionId('lite'));
  const liteSessionStartedRef = useRef<boolean>(false);
  const liteExposedCardsRef = useRef<Set<string>>(new Set());

  const flashSessionIdRef = useRef<string>(createTelemetrySessionId('flash'));
  const flashSessionStartedRef = useRef<boolean>(false);
  const flashExposedCardsRef = useRef<Set<string>>(new Set());

  // Jump directly to a specific card when requested (e.g. after adding a card or from CardDetailModal)
  useEffect(() => {
    if (!priorityCardId) return;
    const exists = cards.some((c) => c.id === priorityCardId);
    if (!exists) {
      onPriorityCardConsumed?.();
      return;
    }

    const dueOthers = getDueCards(cards).filter((c) => c.id !== priorityCardId);
    const fallbackOthers = cards.filter((c) => c.id !== priorityCardId);
    const extraPool = dueOthers.length > 0 ? dueOthers : fallbackOthers;
    const nextQueue = [
      priorityCardId,
      ...extraPool.slice(0, Math.max(0, reviewGoals.liteDailyLimit - 1)).map((c) => c.id),
    ];

    liteSessionIdRef.current = createTelemetrySessionId('lite');
    liteSessionStartedRef.current = false;
    liteExposedCardsRef.current.clear();
    liteRequeuedIdsRef.current.clear();
    setRequeuedNoticeIds([]);
    setActiveMode('daily_lite');
    setLiteQueueIds(nextQueue);
    setLiteIndex(0);
    setLiteRoundNonce((prev) => prev + 1);
    setPracticeMode(getRecommendedPracticeMode(cards.find((c) => c.id === priorityCardId)));
    setCompletedInBatch(0);
    setIsBatchFinished(false);
    onPriorityCardConsumed?.();
  }, [priorityCardId, cards, onPriorityCardConsumed]);

  // Keep lite & flash queues synced when cards hydrate from cloud or get deleted
  useEffect(() => {
    const validIds = new Set(cards.map((c) => c.id));
    setLiteQueueIds((prev) => {
      const pruned = prev.filter((id) => validIds.has(id));
      if (pruned.length === 0 && cards.length > 0) {
        const due = getDueCards(cards);
        const pool = due.length > 0 ? due : cards;
        return pool.slice(0, reviewGoals.liteDailyLimit).map((c) => c.id);
      }
      return pruned.length === prev.length ? prev : pruned;
    });

    setFlashSessionCardIds((prev) => {
      const pruned = prev.filter((id) => validIds.has(id));
      if (pruned.length === 0 && cards.length > 0) {
        const due = getDueCards(cards);
        const pool = sliceByFlashLimit(due.length > 0 ? due : cards, reviewGoals.flashDailyLimit);
        return pool.map((c) => c.id);
      }
      return pruned.length === prev.length ? prev : pruned;
    });

    setFlashMasteredIds((prev) => {
      const pruned = prev.filter((id) => validIds.has(id));
      return pruned.length === prev.length ? prev : pruned;
    });

    setFlashQueue((prev) => {
      const pruned = prev.filter((item) => validIds.has(item.cardId));
      if (pruned.length === 0 && cards.length > 0) {
        const due = getDueCards(cards);
        const pool = sliceByFlashLimit(due.length > 0 ? due : cards, reviewGoals.flashDailyLimit);
        return pool.map((c) => ({
          cardId: c.id,
          kind: 'recall' as const,
          attempt: 0,
        }));
      }
      return pruned.length === prev.length ? prev : pruned;
    });
  }, [cards, reviewGoals.flashDailyLimit, reviewGoals.liteDailyLimit]);

  useEffect(() => {
    setUserInput('');
    cancelVoiceRecording();
    setIsEvaluating(false);
    setEvaluation(null);
    setEvalError(null);
    setSavedToHistory(false);
    setShowInspiration(false);
    setShowInspirationHints(false);
    const baseTopics = (liteCard?.sentenceScenarios || [])
      .map((item) => normalizeInspirationTopic(item))
      .filter((item): item is InspirationTopic => Boolean(item));
    const cacheKey = liteCard
      ? getInspirationCacheKey(liteCard.expression, liteCard.chineseMeaning)
      : '';
    const clientCached = cacheKey ? inspirationTopicsClientCache.get(cacheKey) : undefined;
    setInspirationTopics(clientCached && clientCached.length > 0 ? clientCached : baseTopics);
    setInspirationIdx(0);
    setIsLoadingInspiration(false);
    setLastSubmittedMixedChinese(false);
    setSaveExampleChoice('polished');
    setJustSavedAsMyExample(false);
    setIsEnrichingLiteCard(false);
    setEnrichLiteError(null);
    setEnrichLiteQuotaBlocked(false);
    setIsTranslatingExample(false);
    setTranslateExampleError(null);
    setIsPlayingPromptAudio(false);
    attemptRecordIdRef.current = null;
    setExampleIdx(0);
    setShowClue(true);
    setPracticeMode(getRecommendedPracticeMode(liteCard));
  }, [liteCard?.id, liteIndex, liteRoundNonce]);

  // Silent zero-cost cache-only prefetch: if this expression already has cached inspiration topics
  // in the shared server/DB cache, load them in the background (0 points, 0 AI calls) so clicking
  // "没灵感？给个新话题" opens in 0ms.
  useEffect(() => {
    if (!liteCard?.expression) return;
    const cacheKey = getInspirationCacheKey(liteCard.expression, liteCard.chineseMeaning);
    const existing = inspirationTopicsClientCache.get(cacheKey);
    if (
      existing &&
      existing.length >= 2 &&
      existing.some((t) => t.keywords.length > 0 || Boolean(t.starter))
    ) {
      return;
    }

    let cancelled = false;
    postJson<{
      scenarios?: string[];
      items?: Array<string | InspirationTopic>;
      _cacheHit?: boolean;
    }>('/api/generate-scenarios', {
      expression: liteCard.expression,
      chineseMeaning: liteCard.chineseMeaning,
      cacheOnly: true,
    })
      .then((res) => {
        if (cancelled || !res?._cacheHit) return;
        const rawList =
          Array.isArray(res.items) && res.items.length > 0
            ? res.items
            : Array.isArray(res.scenarios)
            ? res.scenarios
            : [];
        const fetched = rawList
          .map((item) => normalizeInspirationTopic(item))
          .filter((item): item is InspirationTopic => Boolean(item));
        if (fetched.length >= 2) {
          inspirationTopicsClientCache.set(cacheKey, fetched);
          setInspirationTopics(fetched);
        }
      })
      .catch(() => {
        // Silent prefetch failure is harmless
      });

    return () => {
      cancelled = true;
    };
  }, [liteCard?.id, liteCard?.expression, liteCard?.chineseMeaning]);

  // Reset inline translation error / prompt audio indicator when switching example or stage
  useEffect(() => {
    setTranslateExampleError(null);
    setIsPlayingPromptAudio(false);
  }, [liteCard?.id, exampleIdx, practiceMode]);

  // High-priority audio prefetch for Chunks mode when the example lacks Chinese translation (听原声拼句)
  useEffect(() => {
    const enText = (currentExample?.en || '').trim();
    const zhText = (currentExample?.zh || '').trim();
    if (
      activeMode === 'daily_lite' &&
      !isBatchFinished &&
      practiceMode === 'chunks' &&
      hasRealExamples &&
      enText &&
      !zhText
    ) {
      prefetchEnglishAudio(enText, 'us', 'high');
    }
  }, [
    activeMode,
    isBatchFinished,
    practiceMode,
    hasRealExamples,
    currentExample?.en,
    currentExample?.zh,
  ]);

  // Silently pre-warm audio for active + upcoming review cards so clicking play feels instant
  useEffect(() => {
    if (activeMode === 'daily_lite' && !isBatchFinished && liteCard) {
      prefetchCardAudio(liteCard);
      const nextLiteId = liteQueueIds[liteIndex + 1];
      const nextLiteCard = nextLiteId ? cards.find((c) => c.id === nextLiteId) : null;
      if (nextLiteCard) {
        prefetchCardAudio(nextLiteCard);
      }
    }
  }, [activeMode, isBatchFinished, liteCard?.id, liteIndex, liteQueueIds, cards]);

  useEffect(() => {
    if (evaluation?.nativeAlternative) {
      prefetchEnglishAudio(evaluation.nativeAlternative, 'us');
    }
  }, [evaluation?.nativeAlternative]);

  // Track Daily Lite session start & card/sentence prompt exposure
  useEffect(() => {
    if (activeMode !== 'daily_lite' || isBatchFinished || !liteCard) return;

    if (!liteSessionStartedRef.current) {
      liteSessionStartedRef.current = true;
      trackLearningEvent({
        eventType: 'review_session_started',
        mode: 'lite',
        sessionId: liteSessionIdRef.current,
        meta: { queueSize: liteQueueIds.length },
      });
    }

    if (!liteExposedCardsRef.current.has(liteCard.id)) {
      liteExposedCardsRef.current.add(liteCard.id);
      trackLearningEvent({
        eventType: 'review_card_shown',
        mode: 'lite',
        sessionId: liteSessionIdRef.current,
        cardId: liteCard.id,
      });
      trackLearningEvent({
        eventType: 'sentence_prompt_shown',
        mode: 'lite',
        sessionId: liteSessionIdRef.current,
        cardId: liteCard.id,
      });
    }
  }, [activeMode, isBatchFinished, liteCard?.id, liteQueueIds.length]);

  const currentInspiration: InspirationTopic | null =
    inspirationTopics.length > 0
      ? inspirationTopics[inspirationIdx % inspirationTopics.length]
      : null;

  const currentInspirationTopic = currentInspiration?.text || '';

  const handleInsertHintSnippet = (snippet: string, isStarter = false) => {
    const clean = isStarter ? snippet.split(/\.\.\.|…/)[0].trim() : snippet.trim();
    if (!clean) return;
    setUserInput((prev) => {
      const trimmedEnd = prev.trimEnd();
      if (!trimmedEnd) return `${clean} `;
      const needsSpace = /[A-Za-z0-9,.;:!?)]$/.test(trimmedEnd);
      return `${trimmedEnd}${needsSpace ? ' ' : ''}${clean} `;
    });
  };

  const handleRequestInspiration = async () => {
    if (!liteCard || isLoadingInspiration) return;

    const hasRichTopics =
      inspirationTopics.length >= 2 &&
      inspirationTopics.some((t) => t.keywords.length > 0 || Boolean(t.starter));

    // Only cycle locally when we already have multiple genuine everyday-life topics with hints
    if (hasRichTopics) {
      if (!showInspiration) {
        setShowInspiration(true);
      } else {
        setInspirationIdx((prev) => (prev + 1) % inspirationTopics.length);
        setShowInspirationHints(false);
      }
      return;
    }

    setShowInspiration(true);
    setShowInspirationHints(false);
    setIsLoadingInspiration(true);
    try {
      const res = await postJson<{
        scenarios?: string[];
        items?: Array<string | InspirationTopic>;
      }>('/api/generate-scenarios', {
        expression: liteCard.expression,
        chineseMeaning: liteCard.chineseMeaning,
      });
      const rawList =
        Array.isArray(res?.items) && res.items.length > 0
          ? res.items
          : Array.isArray(res?.scenarios)
          ? res.scenarios
          : [];
      const fetched = rawList
        .map((item) => normalizeInspirationTopic(item))
        .filter((item): item is InspirationTopic => Boolean(item));
      const cacheKey = getInspirationCacheKey(liteCard.expression, liteCard.chineseMeaning);
      if (fetched.length >= 2) {
        inspirationTopicsClientCache.set(cacheKey, fetched);
        setInspirationTopics(fetched);
        setInspirationIdx(0);
      } else {
        const fallbacks = getFallbackInspirationTopics(liteCard).filter(
          (fb) => !fetched.some((f) => f.text === fb.text)
        );
        const merged = [...fetched, ...fallbacks];
        if (fetched.length > 0) {
          inspirationTopicsClientCache.set(cacheKey, merged);
        }
        setInspirationTopics(merged);
        setInspirationIdx(0);
      }
    } catch {
      // Seamless zero-friction fallback when offline or AI temporarily busy
      setInspirationTopics(getFallbackInspirationTopics(liteCard));
      setInspirationIdx(0);
    } finally {
      setIsLoadingInspiration(false);
    }
  };

  const handleEnrichLiteCard = async () => {
    if (!liteCard || isEnrichingLiteCard) return;
    setIsEnrichingLiteCard(true);
    setEnrichLiteError(null);
    setEnrichLiteQuotaBlocked(false);

    try {
      const cleanExpr = liteCard.expression.trim().replace(/\s+/g, ' ');
      const existingMeaning = !isPlaceholderMeaning(liteCard.chineseMeaning)
        ? liteCard.chineseMeaning.trim()
        : '';

      const lookupKey = cleanExpr.toLowerCase();
      let aiData: any = null;

      const existingUserExamples = getUserExamples(liteCard);
      const untranslatedUserSentences = existingUserExamples
        .filter((eg) => eg.en && !(eg.zh || '').trim())
        .map((eg) => eg.en.trim())
        .slice(0, 6);

      try {
        const resp = await postJson<{
          enrichedByKey?: Record<string, any>;
        }>('/api/enrich-expressions-batch', {
          items: [
            {
              expression: cleanExpr,
              chineseMeaning: existingMeaning,
              register: liteCard.register,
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
        // Single-card resilient fallback to /api/analyze-expression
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
        setEnrichLiteError(
          '未能识别该英文表达的拼写，建议先去「表达库」点击卡片详情修正拼写，或先点下方「先去自由造句」。'
        );
        return;
      }

      const finalExpr = (aiData.expression || cleanExpr).trim();
      const register = aiData.register === '职场' ? '职场' : liteCard.register || '日常生活';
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
        : getSystemExamples(liteCard);

      if (hydratedUserExamples.length === 0 && refreshedSystemExamples.length === 0) {
        setEnrichLiteError('暂未拉取到可用例句，请稍后重试或直接去「自由造句」。');
        return;
      }

      const aiMeaning =
        typeof aiData.chineseMeaning === 'string' && !isPlaceholderMeaning(aiData.chineseMeaning)
          ? aiData.chineseMeaning.trim()
          : '';

      onUpdateCard({
        ...liteCard,
        expression: finalExpr,
        phoneticUs: aiData.phoneticUs || liteCard.phoneticUs,
        phoneticUk: aiData.phoneticUk || liteCard.phoneticUk,
        partOfSpeech: aiData.partOfSpeech || liteCard.partOfSpeech,
        chineseMeaning: existingMeaning || aiMeaning || liteCard.chineseMeaning,
        englishDefinition: aiData.englishDefinition || liteCard.englishDefinition,
        register,
        tags: [register],
        level: aiData.level || liteCard.level,
        nuance: aiData.nuance || liteCard.nuance,
        memoryHook: aiData.memoryHook || liteCard.memoryHook,
        collocations:
          Array.isArray(aiData.collocations) && aiData.collocations.length > 0
            ? aiData.collocations
            : liteCard.collocations,
        examples: [...hydratedUserExamples, ...refreshedSystemExamples],
        sentencePrompt: `请在真实场景中用 "${finalExpr}" 造一个句子。`,
      });
      setExampleIdx(0);
    } catch (err: any) {
      if (isQuotaLimitError(err)) {
        setEnrichLiteQuotaBlocked(true);
        setEnrichLiteError(
          err?.message ||
            (quota?.mode === 'user'
              ? '当前未缓存词 AI 补全额度已用完，可兑换永久额度包或先去自由造句。'
              : '今日 AI 补全次数已用完，可登录解锁首周额度或先去自由造句。')
        );
      } else {
        setEnrichLiteError(err?.message || 'AI 补全暂时不可用，请稍后重试或先去自由造句。');
      }
    } finally {
      setIsEnrichingLiteCard(false);
    }
  };

  const handlePlayPromptAudio = () => {
    const enText = (currentExample?.en || '').trim();
    if (!enText) return;
    setIsPlayingPromptAudio(true);
    speakEnglish(enText, 'us', () => {
      setIsPlayingPromptAudio(false);
    });
  };

  const handleTranslateCurrentExample = async () => {
    if (!liteCard || !onUpdateCard || !currentExample?.en || isTranslatingExample) return;
    const targetEn = currentExample.en.trim();
    if (!targetEn) return;

    setIsTranslatingExample(true);
    setTranslateExampleError(null);

    try {
      const cleanExpr = liteCard.expression.trim().replace(/\s+/g, ' ');
      const existingMeaning = !isPlaceholderMeaning(liteCard.chineseMeaning)
        ? liteCard.chineseMeaning.trim()
        : '';
      const lookupKey = cleanExpr.toLowerCase();

      const resp = await postJson<{
        enrichedByKey?: Record<string, any>;
      }>('/api/enrich-expressions-batch', {
        items: [
          {
            expression: cleanExpr,
            chineseMeaning: existingMeaning,
            register: liteCard.register,
            examplesToTranslate: [targetEn],
          },
        ],
      });

      const aiData =
        resp?.enrichedByKey?.[lookupKey] ||
        (resp?.enrichedByKey ? Object.values(resp.enrichedByKey)[0] : null);

      const targetKey = targetEn.toLowerCase().replace(/\s+/g, ' ');
      const translatedList: Array<{ en?: string; zh?: string; zhHighlight?: string }> = Array.isArray(
        aiData?.translatedExamples
      )
        ? aiData.translatedExamples
        : [];
      const matched =
        translatedList.find(
          (item) => String(item?.en || '').trim().toLowerCase().replace(/\s+/g, ' ') === targetKey
        ) || translatedList[0];

      const nextZh = String(matched?.zh || '').trim();
      const rawHighlight = String(matched?.zhHighlight || '').trim();
      const nextHighlight = rawHighlight && nextZh.includes(rawHighlight) ? rawHighlight : '';

      if (!nextZh) {
        setTranslateExampleError('暂未能生成译文，请稍后重试');
        return;
      }

      const nextExamples = (liteCard.examples || []).map((eg) => {
        const isTarget =
          currentExample.id && eg.id
            ? eg.id === currentExample.id
            : eg.en.trim().toLowerCase().replace(/\s+/g, ' ') === targetKey;
        if (!isTarget) return eg;
        return {
          ...eg,
          zh: nextZh,
          zhHighlight: nextHighlight || eg.zhHighlight,
        };
      });

      const aiMeaning =
        typeof aiData?.chineseMeaning === 'string' && !isPlaceholderMeaning(aiData.chineseMeaning)
          ? aiData.chineseMeaning.trim()
          : '';

      onUpdateCard({
        ...liteCard,
        chineseMeaning: existingMeaning || aiMeaning || liteCard.chineseMeaning,
        examples: nextExamples,
      });
    } catch (err: any) {
      if (isQuotaLimitError(err)) {
        setTranslateExampleError(err?.message || '今日 AI 补译次数已用完');
      } else {
        setTranslateExampleError(err?.message || '补译失败，请稍后重试');
      }
    } finally {
      setIsTranslatingExample(false);
    }
  };

  const handleEvaluateLite = async () => {
    if (!userInput.trim() || isEvaluating || !liteCard) return;

    const submittedText = userInput.trim();
    const inputCheck = validateFreewriteSentence(submittedText);
    if (!inputCheck.valid) {
      setEvalError(inputCheck.reason || '请输入完整的句子后再提交精批（本次未消耗点数）。');
      return;
    }

    const submittedHasChinese = containsChineseCharacters(submittedText);

    setIsEvaluating(true);
    setEvalError(null);
    setJustSavedAsMyExample(false);
    setLastSubmittedMixedChinese(submittedHasChinese);

    trackLearningEvent({
      eventType: 'sentence_submitted',
      mode: 'lite',
      sessionId: liteSessionIdRef.current,
      cardId: liteCard.id,
      meta: { inputLength: submittedText.length, practiceMode: 'freewrite' },
    });

    try {
      const activeInspiration =
        showInspiration && currentInspirationTopic ? currentInspirationTopic : undefined;

      const data = await postJson<SentenceEvaluationResult>('/api/evaluate-sentence', {
        expression: liteCard.expression,
        userSentence: submittedText,
        mode: 'freewrite',
        inspirationTopic: activeInspiration,
      });
      setEvaluation(data);

      // Default to saving user's original sentence only when it is pure English and already very natural
      const originalEligible = Boolean(
        !submittedHasChinese &&
          data.isSentenceComplete !== false &&
          data.usesTargetExpression !== false &&
          data.isGrammaticallyCorrect &&
          data.score >= 85
      );
      setSaveExampleChoice(originalEligible ? 'original' : 'polished');

      // Immediately persist evaluated sentence to library history (upsert by attempt ID)
      const recordId = attemptRecordIdRef.current || `sent-rec-${Date.now()}`;
      attemptRecordIdRef.current = recordId;
      const hasPureEnglishNative = Boolean(
        data.nativeAlternative &&
          data.nativeAlternative.trim() &&
          !containsChineseCharacters(data.nativeAlternative)
      );
      const resolvedRecordZh = hasPureEnglishNative
        ? (data.nativeZhTranslation || data.userZhTranslation || '').trim()
        : (data.userZhTranslation || data.nativeZhTranslation || '').trim();
      const resolvedRecordZhHighlight = hasPureEnglishNative
        ? (data.nativeZhHighlight || data.userZhHighlight || '').trim()
        : (data.userZhHighlight || data.nativeZhHighlight || '').trim();

      const record: UserSentenceRecord = {
        id: recordId,
        sentence: userInput.trim(),
        promptScenario: activeInspiration || '自由造句',
        score: data.score,
        status: data.status,
        isGrammaticallyCorrect: data.isGrammaticallyCorrect,
        isCollocationNatural: data.isCollocationNatural,
        isSentenceComplete: data.isSentenceComplete,
        missingParts: data.missingParts,
        feedback: data.feedback,
        nativeAlternative: data.nativeAlternative,
        alternativeAnalysis: data.alternativeAnalysis,
        praisePoints: data.praisePoints,
        zhTranslation: resolvedRecordZh || undefined,
        zhHighlight:
          resolvedRecordZh &&
          resolvedRecordZhHighlight &&
          resolvedRecordZh.includes(resolvedRecordZhHighlight)
            ? resolvedRecordZhHighlight
            : undefined,
        createdAt: formatDate(),
      };

      if (onSaveSentence) {
        onSaveSentence(liteCard.id, record);
        setSavedToHistory(true);
      }

      if (data.score >= 75) {
        const nextCombo = sessionCombo + 1;
        setSessionCombo(nextCombo);
        setMaxSessionCombo((prev) => Math.max(prev, nextCombo));
        playCorrectSound(nextCombo);
      } else {
        setSessionCombo(0);
      }
    } catch (err: any) {
      if (!isQuotaLimitError(err)) {
        console.warn('Evaluate request failed:', err?.message || err);
      }
      setEvalError(err?.message || '评测超时，请点击重试');
    } finally {
      setIsEvaluating(false);
    }
  };

  const canSaveOriginalVersion = Boolean(
    evaluation &&
      userInput.trim() &&
      !containsChineseCharacters(userInput) &&
      evaluation.isSentenceComplete !== false &&
      evaluation.usesTargetExpression !== false
  );

  const selectedExampleCandidate = useMemo(() => {
    if (!evaluation) return null;
    const useOriginal = saveExampleChoice === 'original' && canSaveOriginalVersion;
    const en = (useOriginal ? userInput : evaluation.nativeAlternative || userInput).trim();
    const zh = (
      useOriginal
        ? evaluation.userZhTranslation || evaluation.nativeZhTranslation || ''
        : evaluation.nativeZhTranslation || evaluation.userZhTranslation || ''
    ).trim();
    const zhHighlight = (
      useOriginal
        ? evaluation.userZhHighlight || ''
        : evaluation.nativeZhHighlight || ''
    ).trim();
    return {
      en,
      zh:
        zh ||
        (liteHasRealMeaning && liteCard?.chineseMeaning
          ? `在真实生活中表达“${liteCard.chineseMeaning}”`
          : '我的个人真实造句'),
      zhHighlight: zhHighlight && zh.includes(zhHighlight) ? zhHighlight : '',
      isOriginal: useOriginal,
    };
  }, [evaluation, saveExampleChoice, canSaveOriginalVersion, userInput, liteHasRealMeaning, liteCard?.chineseMeaning]);

  const isCandidateAlreadySaved = useMemo(() => {
    if (!liteCard || !selectedExampleCandidate?.en) return false;
    return isSentenceAlreadySavedAsUserExample(liteCard, selectedExampleCandidate.en);
  }, [liteCard, selectedExampleCandidate?.en]);

  const handleSaveAsMyExample = () => {
    if (!liteCard || !selectedExampleCandidate?.en) return;
    const updatedCard = addUserExampleToCard(liteCard, {
      en: selectedExampleCandidate.en,
      zh: selectedExampleCandidate.zh,
      zhHighlight: selectedExampleCandidate.zhHighlight,
      scene: '我的例句',
      scenarioDescription: '',
    });
    onUpdateCard(updatedCard);
    setExampleIdx(0);
    setJustSavedAsMyExample(true);
    playCorrectSound(1);
  };

  const handleLiteProgress = (grade: ReviewGrade) => {
    if (!liteCard) return;
    stopSpeaking();

    if (grade === 'again') {
      setSessionCombo(0);
    }

    const updated = updateCardWithReview(liteCard, grade);
    onUpdateCard(updated);

    trackLearningEvent({
      eventType: 'review_card_completed',
      mode: 'lite',
      sessionId: liteSessionIdRef.current,
      cardId: liteCard.id,
      meta: { grade, practiceMode, evaluated: Boolean(evaluation) },
    });

    // Re-queue once at the end of the batch only when another card remains ahead;
    // otherwise (e.g. last card or 1-card library), mark as 'again' and finish directly.
    let nextQueueLen = liteQueueIds.length;
    const hasRemainingCardsAhead = liteIndex < liteQueueIds.length - 1;
    if (
      grade === 'again' &&
      hasRemainingCardsAhead &&
      !liteRequeuedIdsRef.current.has(liteCard.id)
    ) {
      liteRequeuedIdsRef.current.add(liteCard.id);
      setRequeuedNoticeIds((prev) => (prev.includes(liteCard.id) ? prev : [...prev, liteCard.id]));
      setLiteQueueIds((prev) => [...prev, liteCard.id]);
      nextQueueLen += 1;
    }

    setCompletedInBatch((prev) => prev + 1);
    setTotalCompletedToday((prev) => prev + 1);

    const nextIdx = liteIndex + 1;
    if (nextIdx >= nextQueueLen) {
      trackLearningEvent({
        eventType: 'review_batch_completed',
        mode: 'lite',
        sessionId: liteSessionIdRef.current,
        meta: { completedCount: completedInBatch + 1, maxCombo: maxSessionCombo },
      });
      playBatchCompleteSound();
      setIsBatchFinished(true);
    } else {
      setLiteIndex(nextIdx);
    }
  };

  const handleStartNextLiteBatch = (customLimit?: number) => {
    const targetLimit = customLimit ?? reviewGoals.liteDailyLimit;
    const due = getDueCards(cards);
    const finishedIds = new Set(liteQueueIds);
    const remainingDue = due.filter((c) => !finishedIds.has(c.id));
    const pool = remainingDue.length > 0 ? remainingDue : cards;

    const shuffled = [...pool].sort(() => 0.5 - Math.random());
    const nextBatchCards = shuffled.slice(0, targetLimit);
    liteSessionIdRef.current = createTelemetrySessionId('lite');
    liteSessionStartedRef.current = false;
    liteExposedCardsRef.current.clear();
    liteRequeuedIdsRef.current.clear();
    setRequeuedNoticeIds([]);
    setMaxSessionCombo(0);
    setLiteQueueIds(nextBatchCards.map((c) => c.id));
    setLiteIndex(0);
    setLiteRoundNonce((prev) => prev + 1);
    setPracticeMode(getRecommendedPracticeMode(nextBatchCards[0]));
    setCompletedInBatch(0);
    setIsBatchFinished(false);
  };

  // ==========================================
  // 2. 翻卡速记 (BuBeiDanCi Fixed-Total + Post-Pass 2-Stage Consolidation) State
  // ==========================================
  const [flashSessionCardIds, setFlashSessionCardIds] = useState<string[]>(() => {
    const due = getDueCards(cards);
    const pool = sliceByFlashLimit(due.length > 0 ? due : cards, reviewGoals.flashDailyLimit);
    return pool.map((c) => c.id);
  });
  const MAX_ZH_RECALL_ATTEMPTS = 3;
  const [flashMasteredIds, setFlashMasteredIds] = useState<string[]>([]);
  const [flashDeferredIds, setFlashDeferredIds] = useState<string[]>([]);
  const [flashQueue, setFlashQueue] = useState<FlashQueueItem[]>(() => {
    const due = getDueCards(cards);
    const pool = sliceByFlashLimit(due.length > 0 ? due : cards, reviewGoals.flashDailyLimit);
    return pool.map((c) => ({
      cardId: c.id,
      kind: 'recall' as const,
      attempt: 0,
    }));
  });
  const [flashIndex, setFlashIndex] = useState(0);

  const flashTotalCount = flashSessionCardIds.length;
  const flashMasteredCount = flashMasteredIds.length;
  const currentFlashItem = flashQueue[flashIndex];
  const currentFlashCard = currentFlashItem
    ? cards.find((c) => c.id === currentFlashItem.cardId)
    : undefined;
  const isFlashFinished =
    !currentFlashItem || flashIndex >= flashQueue.length || !currentFlashCard;

  // Silently pre-warm audio for active + upcoming flashcard so clicking play feels instant
  useEffect(() => {
    if (activeMode === 'flashcards' && !isFlashFinished && currentFlashCard) {
      prefetchCardAudio(currentFlashCard, { priority: 'high', includeExtras: true });
      const nextFlashItem = flashQueue[flashIndex + 1];
      const nextFlashCard = nextFlashItem
        ? cards.find((c) => c.id === nextFlashItem.cardId)
        : null;
      if (nextFlashCard) {
        prefetchCardAudio(nextFlashCard);
      }
    }
  }, [activeMode, isFlashFinished, currentFlashCard?.id, flashIndex, flashQueue, cards]);

  // Track Flashcards session start & card exposure
  useEffect(() => {
    if (activeMode !== 'flashcards' || isFlashFinished || !currentFlashCard) return;

    if (!flashSessionStartedRef.current) {
      flashSessionStartedRef.current = true;
      trackLearningEvent({
        eventType: 'review_session_started',
        mode: 'flashcard',
        sessionId: flashSessionIdRef.current,
        meta: { queueSize: flashQueue.length },
      });
    }

    if (!flashExposedCardsRef.current.has(currentFlashCard.id)) {
      flashExposedCardsRef.current.add(currentFlashCard.id);
      trackLearningEvent({
        eventType: 'review_card_shown',
        mode: 'flashcard',
        sessionId: flashSessionIdRef.current,
        cardId: currentFlashCard.id,
      });
    }
  }, [activeMode, isFlashFinished, currentFlashCard?.id, flashQueue.length]);

  const handleFlashCommitRecall = (grade: ReviewGrade) => {
    if (!currentFlashCard) return;
    stopSpeaking();

    const updated = updateCardWithReview(currentFlashCard, grade);
    onUpdateCard(updated);

    trackLearningEvent({
      eventType: 'review_card_completed',
      mode: 'flashcard',
      sessionId: flashSessionIdRef.current,
      cardId: currentFlashCard.id,
      meta: { grade, phase: 'recall' },
    });

    let nextQueueLen = flashQueue.length;
    if (grade === 'good' || grade === 'easy') {
      setFlashMasteredIds((prev) =>
        prev.includes(currentFlashCard.id) ? prev : [...prev, currentFlashCard.id]
      );
    } else if (hasRealChineseMeaning(currentFlashCard)) {
      // Queue forgotten ('again') & fuzzy ('hard') cards AFTER all initial cards have been gone through once
      setFlashQueue((prev) => [
        ...prev,
        {
          cardId: currentFlashCard.id,
          kind: 'quiz',
          attempt: 1,
          originGrade: grade,
        },
      ]);
      nextQueueLen += 1;
    } else {
      // Card lacks a real Chinese meaning (e.g. imported without AI enrich & skipped in-place enrich):
      // SRS schedule is already shortened by updateCardWithReview; skip meaning quiz & zh_recall to avoid placeholder quizzes
      setFlashMasteredIds((prev) =>
        prev.includes(currentFlashCard.id) ? prev : [...prev, currentFlashCard.id]
      );
    }

    const nextIdx = flashIndex + 1;
    if (nextIdx >= nextQueueLen) {
      playBatchCompleteSound();
      trackLearningEvent({
        eventType: 'review_batch_completed',
        mode: 'flashcard',
        sessionId: flashSessionIdRef.current,
        meta: { completedCount: flashTotalCount },
      });
    }
    setFlashIndex(nextIdx);
  };

  const handleFlashCommitQuiz = ({ passedFirstTry }: { passedFirstTry: boolean }) => {
    if (!currentFlashCard || !currentFlashItem) return;
    stopSpeaking();

    trackLearningEvent({
      eventType: 'review_card_completed',
      mode: 'flashcard',
      sessionId: flashSessionIdRef.current,
      cardId: currentFlashCard.id,
      meta: {
        phase: 'quiz',
        passedFirstTry,
        attempt: currentFlashItem.attempt,
        originGrade: currentFlashItem.originGrade,
      },
    });

    const shouldRetryQuiz = !passedFirstTry && currentFlashItem.attempt < 2;
    const nextConsolidationItem: FlashQueueItem = shouldRetryQuiz
      ? {
          cardId: currentFlashCard.id,
          kind: 'quiz',
          attempt: currentFlashItem.attempt + 1,
          originGrade: currentFlashItem.originGrade,
        }
      : {
          // Advance to Stage 2/2: Chinese-only recall -> pick familiarity -> full reveal
          cardId: currentFlashCard.id,
          kind: 'zh_recall',
          attempt: 1,
          originGrade: currentFlashItem.originGrade,
        };

    // Append to end of queue so other pending cards naturally space out Stage 1 -> Stage 2
    setFlashQueue((prev) => [...prev, nextConsolidationItem]);

    const nextQueueLen = flashQueue.length + 1;
    const nextIdx = flashIndex + 1;
    if (nextIdx >= nextQueueLen) {
      playBatchCompleteSound();
      trackLearningEvent({
        eventType: 'review_batch_completed',
        mode: 'flashcard',
        sessionId: flashSessionIdRef.current,
        meta: { completedCount: flashTotalCount },
      });
    }
    setFlashIndex(nextIdx);
  };

  const handleFlashCommitZhRecall = (grade: ReviewGrade) => {
    if (!currentFlashCard || !currentFlashItem) return;
    stopSpeaking();

    trackLearningEvent({
      eventType: 'review_card_completed',
      mode: 'flashcard',
      sessionId: flashSessionIdRef.current,
      cardId: currentFlashCard.id,
      meta: {
        phase: 'zh_recall',
        grade,
        attempt: currentFlashItem.attempt,
        originGrade: currentFlashItem.originGrade,
      },
    });

    let nextQueueLen = flashQueue.length;
    if (grade === 'good' || grade === 'easy') {
      // Mastered! Count increments toward totalCount
      setFlashMasteredIds((prev) =>
        prev.includes(currentFlashCard.id) ? prev : [...prev, currentFlashCard.id]
      );
    } else if (currentFlashItem.attempt < MAX_ZH_RECALL_ATTEMPTS) {
      // Still forgotten or fuzzy -> append to end of queue up to MAX_ZH_RECALL_ATTEMPTS
      setFlashQueue((prev) => [
        ...prev,
        {
          cardId: currentFlashCard.id,
          kind: 'zh_recall',
          attempt: currentFlashItem.attempt + 1,
          originGrade: currentFlashItem.originGrade,
        },
      ]);
      nextQueueLen += 1;
    } else {
      // Reached 3-attempt consolidation cap: defer to next-day priority review instead of looping forever
      const deferredCard = updateCardWithReview(currentFlashCard, 'again');
      onUpdateCard(deferredCard);
      setFlashDeferredIds((prev) =>
        prev.includes(currentFlashCard.id) ? prev : [...prev, currentFlashCard.id]
      );
    }

    const nextIdx = flashIndex + 1;
    if (nextIdx >= nextQueueLen) {
      playBatchCompleteSound();
      trackLearningEvent({
        eventType: 'review_batch_completed',
        mode: 'flashcard',
        sessionId: flashSessionIdRef.current,
        meta: { completedCount: flashTotalCount },
      });
    }
    setFlashIndex(nextIdx);
  };

  const handleFlashRestart = (
    mode: 'due_only' | 'next_batch' | 'all',
    overrideLimit?: FlashDailyLimit
  ) => {
    const limit = overrideLimit ?? reviewGoals.flashDailyLimit;
    let pool: ExpressionCard[] = [];

    if (mode === 'all') {
      pool = cards;
    } else if (mode === 'next_batch') {
      const due = getDueCards(cards);
      const previousIds = new Set(flashSessionCardIds);
      const freshDue = due.filter((c) => !previousIds.has(c.id));
      const basePool =
        freshDue.length > 0
          ? freshDue
          : due.length > 0
          ? due
          : cards.filter((c) => !previousIds.has(c.id)).length > 0
          ? cards.filter((c) => !previousIds.has(c.id))
          : cards;
      pool = sliceByFlashLimit(basePool, limit);
    } else {
      const due = getDueCards(cards);
      pool = sliceByFlashLimit(due.length > 0 ? due : cards, limit);
    }

    flashSessionIdRef.current = createTelemetrySessionId('flash');
    flashSessionStartedRef.current = false;
    flashExposedCardsRef.current.clear();
    setFlashSessionCardIds(pool.map((c) => c.id));
    setFlashMasteredIds([]);
    setFlashDeferredIds([]);
    setFlashQueue(
      pool.map((c) => ({
        cardId: c.id,
        kind: 'recall' as const,
        attempt: 0,
      }))
    );
    setFlashIndex(0);
  };

  // Immediately apply updated daily limits configured from the personal account menu
  const prevGoalsRef = useRef<ReviewGoals>(reviewGoals);
  useEffect(() => {
    const prev = prevGoalsRef.current;
    if (
      prev.flashDailyLimit === reviewGoals.flashDailyLimit &&
      prev.liteDailyLimit === reviewGoals.liteDailyLimit
    ) {
      return;
    }

    const flashChanged = prev.flashDailyLimit !== reviewGoals.flashDailyLimit;
    const liteChanged = prev.liteDailyLimit !== reviewGoals.liteDailyLimit;
    prevGoalsRef.current = reviewGoals;

    if (flashChanged) {
      const due = getDueCards(cards);
      const pool = sliceByFlashLimit(due.length > 0 ? due : cards, reviewGoals.flashDailyLimit);
      flashSessionIdRef.current = createTelemetrySessionId('flash');
      flashSessionStartedRef.current = false;
      flashExposedCardsRef.current.clear();
      setFlashSessionCardIds(pool.map((c) => c.id));
      setFlashMasteredIds([]);
      setFlashDeferredIds([]);
      setFlashQueue(
        pool.map((c) => ({
          cardId: c.id,
          kind: 'recall' as const,
          attempt: 0,
        }))
      );
      setFlashIndex(0);
    }

    if (liteChanged) {
      const due = getDueCards(cards);
      const pool = due.length > 0 ? due : cards;
      const nextBatchCards = pool.slice(0, reviewGoals.liteDailyLimit);
      liteSessionIdRef.current = createTelemetrySessionId('lite');
      liteSessionStartedRef.current = false;
      liteExposedCardsRef.current.clear();
      liteRequeuedIdsRef.current.clear();
      setRequeuedNoticeIds([]);
      setMaxSessionCombo(0);
      setLiteQueueIds(nextBatchCards.map((c) => c.id));
      setLiteIndex(0);
      setLiteRoundNonce((prev) => prev + 1);
      setPracticeMode(getRecommendedPracticeMode(nextBatchCards[0]));
      setCompletedInBatch(0);
      setIsBatchFinished(false);
    }
  }, [reviewGoals, cards]);

  // ==========================================
  // Top Lightweight 2-Mode Switcher
  // ==========================================
  const renderModeSwitcher = () => (
    <div className="flex p-1 rounded-2xl bg-[#F3ECE1] dark:bg-stone-800/80 border border-[#EAE2D6] dark:border-stone-700/80 max-w-sm mx-auto shadow-2xs">
      <button
        type="button"
        onClick={() => {
          stopSpeaking();
          setActiveMode('daily_lite');
        }}
        className={`flex-1 py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center space-x-1.5 transition-all cursor-pointer whitespace-nowrap ${
          activeMode === 'daily_lite'
            ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs'
            : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-white'
        }`}
      >
        <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
        <span>今日轻练</span>
      </button>

      <button
        type="button"
        onClick={() => {
          stopSpeaking();
          setActiveMode('flashcards');
        }}
        className={`flex-1 py-2 px-3 rounded-xl text-xs sm:text-sm font-semibold flex items-center justify-center space-x-1.5 transition-all cursor-pointer whitespace-nowrap ${
          activeMode === 'flashcards'
            ? 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-900 dark:text-amber-300 shadow-xs'
            : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-white'
        }`}
      >
        <BookOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
        <span>翻卡速记</span>
      </button>
    </div>
  );

  // ==========================================
  // VIEW B: 翻卡速记 (Classic Flip Flashcard Mode)
  // ==========================================
  if (activeMode === 'flashcards') {
    if (isFlashFinished) {
      return (
        <div className="max-w-2xl mx-auto space-y-6 animate-in fade-in zoom-in-95 duration-300">
          {renderModeSwitcher()}

          <div className="py-8 px-4 text-center space-y-6 bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl border border-[#EAE2D6] dark:border-stone-800 shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-amber-700 via-amber-600 to-orange-500 flex items-center justify-center text-white mx-auto shadow-md shadow-amber-700/20">
              <Trophy className="w-8 h-8" />
            </div>

            <div className="space-y-2">
              <h2 className="text-2xl sm:text-3xl font-extrabold text-stone-900 dark:text-stone-100 font-serif">
                {flashDeferredIds.length > 0
                  ? '本轮速记已完成'
                  : flashMasteredCount > 0
                  ? '🎉 本轮速记全部掌握！'
                  : '当前词卡均在记忆保护期内'}
              </h2>
              <p className="text-sm text-stone-600 dark:text-stone-400 max-w-md mx-auto leading-relaxed">
                {flashDeferredIds.length > 0
                  ? `本轮已掌握 ${flashMasteredCount} / ${flashTotalCount} 个表达；另有 ${flashDeferredIds.length} 个难点词已达 ${MAX_ZH_RECALL_ATTEMPTS} 次巩固上限，已标记为明日重点优先复习。`
                  : flashMasteredCount > 0
                  ? `本轮已全部掌握 ${flashMasteredCount} / ${flashTotalCount} 个地道生活表达，忘记与模糊项均已完成两阶段巩固。`
                  : '当前暂无到期翻卡任务，你可以自由重新通刷全库，或切换至「今日轻练」进行情境造句。'}
              </p>
            </div>

            <div className="grid grid-cols-3 gap-3 max-w-md mx-auto p-4 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-800 text-center">
              <div>
                <div className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400 font-serif tabular-nums">
                  {flashMasteredCount}/{flashTotalCount}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">本轮已掌握</div>
              </div>
              <div>
                <div className="text-2xl font-extrabold text-amber-600 dark:text-amber-400 font-serif tabular-nums">
                  {streak}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">连续打卡</div>
              </div>
              <div>
                <div className="text-2xl font-extrabold text-amber-700 dark:text-amber-400 font-serif tabular-nums">
                  {cards.length}
                </div>
                <div className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">总卡片量</div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => handleFlashRestart('next_batch')}
                className="w-full sm:w-auto px-6 py-3 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-sm shadow-sm transition-all flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>
                  再来一组 (
                  {reviewGoals.flashDailyLimit === 'all'
                    ? cards.length
                    : Math.min(reviewGoals.flashDailyLimit, cards.length)}{' '}
                  个)
                </span>
              </button>

              <button
                type="button"
                onClick={() => setActiveMode('daily_lite')}
                className="w-full sm:w-auto px-5 py-3 rounded-xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 font-medium text-sm transition-colors flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <Coffee className="w-4 h-4 text-amber-600" />
                <span>前往今日轻练</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    const isConsolidationPhase = currentFlashItem.kind !== 'recall';
    const remainingToMasterCount = Math.max(
      0,
      flashTotalCount - flashMasteredCount - flashDeferredIds.length
    );
    const pendingConsolidationCardCount = new Set(
      flashQueue
        .slice(flashIndex)
        .filter((item) => item.kind !== 'recall')
        .map((item) => item.cardId)
    ).size;
    const masteryPercent =
      flashTotalCount > 0
        ? Math.min(100, ((flashMasteredCount + flashDeferredIds.length) / flashTotalCount) * 100)
        : 0;

    return (
      <div className="max-w-4xl mx-auto space-y-5">
        {renderModeSwitcher()}

        {/* Session Progress: Fixed Total (已掌握 / 总共的) */}
        <div className="space-y-2 max-w-3xl mx-auto">
          <div className="flex items-center justify-between gap-2 px-1 text-xs">
            <div className="flex items-center flex-wrap gap-2">
              <span className="font-bold text-amber-800 dark:text-amber-400 uppercase tracking-wider flex items-center space-x-1">
                <BookOpen className="w-3.5 h-3.5 text-amber-600" />
                <span>艾宾浩斯速记</span>
              </span>
              <span className="text-stone-400">·</span>
              <span className="font-semibold text-stone-700 dark:text-stone-200 tabular-nums">
                已掌握{' '}
                <span className="font-mono text-emerald-700 dark:text-emerald-400 font-bold">
                  {flashMasteredCount}
                </span>{' '}
                / <span className="font-mono">{flashTotalCount}</span>
              </span>
              {!isConsolidationPhase && pendingConsolidationCardCount > 0 && (
                <span className="px-2 py-0.5 rounded-md bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/60 text-[11px] font-medium tabular-nums">
                  待巩固 {pendingConsolidationCardCount} 个
                </span>
              )}
              {isConsolidationPhase && (
                <span className="px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/50 text-rose-700 dark:text-rose-300 border border-rose-200/80 dark:border-rose-800/60 text-[11px] font-semibold tabular-nums">
                  巩固阶段 · 剩余 {remainingToMasterCount} 个待掌握
                </span>
              )}
            </div>
            <div className="flex items-center space-x-2.5 shrink-0">
              {!isConsolidationPhase && (
                <span className="text-stone-500 dark:text-stone-400 tabular-nums">
                  首轮 {Math.min(flashIndex + 1, flashTotalCount)} / {flashTotalCount}
                </span>
              )}
              <button
                type="button"
                onClick={handleToggleSfxMute}
                className="p-1 rounded-lg text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
                title={sfxMuted ? '开启答题音效' : '静音答题音效'}
                aria-label={sfxMuted ? '开启答题音效' : '静音答题音效'}
              >
                {sfxMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          <div className="w-full bg-[#EAE2D6] dark:bg-stone-800 h-1.5 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 rounded-full ${
                masteryPercent >= 100
                  ? 'bg-emerald-600 dark:bg-emerald-500'
                  : 'bg-amber-600 dark:bg-amber-500'
              }`}
              style={{
                width: `${masteryPercent}%`,
              }}
            />
          </div>
        </div>

        {/* Momo 1-Step Recall + Bubei 2-Step Forgotten Recovery (4-Choice Quiz -> Chinese-Only Recall) */}
        <FlashcardQuickStudy
          itemKey={`${flashIndex}:${currentFlashItem.cardId}:${currentFlashItem.kind}:${currentFlashItem.attempt}`}
          item={currentFlashItem}
          card={currentFlashCard}
          allCards={cards}
          collectedVocab={collectedVocab}
          onCollectExpression={onCollectExpression}
          onUncollectExpression={onUncollectExpression}
          onUpdateCard={onUpdateCard}
          quota={quota}
          onOpenAuth={onOpenAuth}
          onOpenCreditPack={onOpenCreditPack}
          onCommitRecall={handleFlashCommitRecall}
          onCommitQuiz={handleFlashCommitQuiz}
          onCommitZhRecall={handleFlashCommitZhRecall}
        />
      </div>
    );
  }

  // ==========================================
  // VIEW A: 今日轻练 (Default Stress-Free Micro-Review)
  // ==========================================
  if (isBatchFinished || !liteCard) {
    return (
      <div className="max-w-xl mx-auto space-y-6 animate-in fade-in zoom-in-95 duration-300">
        {renderModeSwitcher()}

        <div className="py-10 px-4 text-center space-y-6">
          <div className="w-16 h-16 rounded-3xl bg-gradient-to-tr from-amber-700 via-amber-600 to-orange-500 flex items-center justify-center text-white mx-auto shadow-md shadow-amber-700/20">
            <Trophy className="w-8 h-8" />
          </div>

          <div className="space-y-2">
            <span className="inline-flex items-center space-x-1 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>今日轻练已达标 · 零负担完成</span>
            </span>

            <h2 className="text-2xl sm:text-3xl font-extrabold text-stone-900 dark:text-stone-100 font-serif">
              太棒了！搞定 {completedInBatch || reviewGoals.liteDailyLimit} 个真实生活语境
            </h2>
            <p className="text-xs sm:text-sm text-stone-600 dark:text-stone-400 max-w-md mx-auto leading-relaxed">
              记忆曲线已自动延后。语言重在细水长流，每天轻松练几句，就能自然形成开口语感！
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 p-4 rounded-2xl bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 shadow-xs max-w-md mx-auto">
            <div>
              <div className="text-xl font-extrabold text-amber-700 dark:text-amber-400 font-serif tabular-nums">
                {Math.max(totalCompletedToday, reviewedTodayFromCards)}
              </div>
              <div className="text-[11px] text-stone-400 mt-0.5">今日已复习</div>
            </div>
            <div>
              <div className="text-xl font-extrabold text-amber-600 dark:text-amber-400 font-serif">
                {streak} 天
              </div>
              <div className="text-[11px] text-stone-400 mt-0.5">连续打卡</div>
            </div>
            <div>
              <div className="text-xl font-extrabold text-emerald-600 dark:text-emerald-400 font-serif tabular-nums">
                {maxSessionCombo >= 2 ? `×${maxSessionCombo}` : cards.length}
              </div>
              <div className="text-[11px] text-stone-400 mt-0.5">
                {maxSessionCombo >= 2 ? '本轮最高连击' : '总收录表达'}
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-2 max-w-sm mx-auto">
            <button
              type="button"
              onClick={() => handleStartNextLiteBatch()}
              className="w-full py-3.5 px-6 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-semibold text-sm shadow-sm transition-all cursor-pointer hover:scale-101 flex items-center justify-center space-x-2"
            >
              <Zap className="w-4 h-4 text-amber-100" />
              <span>
                手感正热 · 再来 {reviewGoals.liteDailyLimit} 句轻练 (+{reviewGoals.liteDailyLimit})
              </span>
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setActiveMode('flashcards')}
                className="py-2.5 px-4 rounded-2xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 font-medium text-xs transition-colors flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>翻卡速记</span>
              </button>

              <button
                type="button"
                onClick={onNavigateToAdd}
                className="py-2.5 px-4 rounded-2xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 dark:hover:bg-stone-700 text-stone-800 dark:text-stone-200 font-medium text-xs transition-colors flex items-center justify-center space-x-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>录入新表达</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-5">
      {/* Top 2-Mode Switcher: 今日轻练 | 翻卡速记 */}
      {renderModeSwitcher()}

      {/* Top Stress-Free Progress Indicator + Live Combo & Sound Toggle */}
      <div className="flex items-center justify-between px-1 text-xs gap-2">
        <div className="flex items-center space-x-2 min-w-0">
          <span className="inline-flex items-center space-x-1.5 font-semibold text-amber-900 dark:text-amber-300 whitespace-nowrap">
            <Coffee className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
            <span>今日轻练</span>
          </span>
          <span className="text-stone-300 dark:text-stone-700">·</span>
          <span className="text-stone-500 font-mono tabular-nums whitespace-nowrap">
            {liteIndex + 1} / {liteQueueIds.length} 句
          </span>
          {sessionCombo >= 2 && (
            <>
              <span className="text-stone-300 dark:text-stone-700">·</span>
              <span
                key={sessionCombo}
                className="inline-flex items-center space-x-1 font-bold text-amber-700 dark:text-amber-300 font-mono tabular-nums whitespace-nowrap animate-combo-pop"
              >
                <Flame className="w-3.5 h-3.5 fill-amber-500 text-amber-600" />
                <span>连击 ×{sessionCombo}</span>
              </span>
            </>
          )}
        </div>

        {/* SFX Mute Toggle + Step Dots / Bar */}
        <div className="flex items-center space-x-2.5 shrink-0">
          <button
            type="button"
            onClick={handleToggleSfxMute}
            className="p-1 rounded-lg text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
            title={sfxMuted ? '开启答题音效' : '关闭答题音效'}
            aria-label={sfxMuted ? '开启答题音效' : '关闭答题音效'}
          >
            {sfxMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>

          {liteQueueIds.length <= 8 ? (
            <div className="hidden sm:flex items-center space-x-1.5">
              {liteQueueIds.map((_, idx) => (
                <div
                  key={idx}
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    idx < liteIndex
                      ? 'w-4 bg-amber-500'
                      : idx === liteIndex
                      ? 'w-7 bg-amber-600 dark:bg-amber-400'
                      : 'w-2.5 bg-[#EAE2D6] dark:bg-stone-800'
                  }`}
                />
              ))}
            </div>
          ) : (
            <div className="hidden sm:block w-20 bg-[#EAE2D6] dark:bg-stone-800 h-1.5 rounded-full overflow-hidden">
              <div
                className="bg-amber-600 dark:bg-amber-400 h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.min(100, ((liteIndex + 1) / liteQueueIds.length) * 100)}%`,
                }}
              />
            </div>
          )}
        </div>
      </div>

      {/* Main Single-Canvas Card */}
      <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-3xl p-6 sm:p-8 border border-[#EAE2D6] dark:border-stone-800 shadow-sm transition-all space-y-5 relative overflow-hidden">
        {/* Subtle concentric warm parchment halo behind the card prompt */}
        <div className="absolute left-1/2 -top-12 -translate-x-1/2 w-80 h-80 rounded-full bg-[#F6EBDA]/45 dark:bg-amber-900/10 pointer-events-none" />
        <div className="absolute left-1/2 -top-2 -translate-x-1/2 w-56 h-56 rounded-full bg-[#FFFEFA]/70 dark:bg-stone-900/40 pointer-events-none" />

        {/* Scene header + Scaffolding Mode Switcher */}
        <div className="space-y-3 pb-3.5 border-b border-[#EFE8DC] dark:border-stone-800 relative z-10">
          <div className="flex items-center justify-between text-xs text-stone-500 gap-2">
            <div className="flex items-center space-x-2 min-w-0">
              {practiceMode === 'freewrite' ? (
                <span className="font-semibold text-[#8A4B0F] dark:text-amber-300 truncate">
                  自由造句 · 用自己的真实生活表达
                </span>
              ) : usingUserExamples ? (
                <span className="inline-flex items-center space-x-1 font-semibold text-amber-800 dark:text-amber-300 truncate">
                  <BookmarkCheck className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>我的例句</span>
                </span>
              ) : !hasRealExamples ? (
                <span className="font-semibold text-amber-800 dark:text-amber-300 truncate">
                  待补全语境 · {liteCard.register || '日常生活'}
                </span>
              ) : (
                <span className="font-semibold text-[#8A4B0F] dark:text-amber-300 truncate">
                  {currentExample?.scene || '生活语境'}
                </span>
              )}
              {requeuedNoticeIds.includes(liteCard.id) &&
                liteQueueIds.indexOf(liteCard.id) < liteIndex && (
                  <span className="text-[11px] font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
                    · 稍后巩固重练
                  </span>
                )}
            </div>

            {practiceMode !== 'freewrite' && validExamples.length > 1 && (
              <button
                type="button"
                onClick={() => {
                  setExampleIdx((prev) => prev + 1);
                  setEvaluation(null);
                  setSavedToHistory(false);
                  attemptRecordIdRef.current = null;
                }}
                className="text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 flex items-center space-x-1 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                title={usingUserExamples ? '切换另一条我的例句' : '换一个生活场景'}
              >
                <Shuffle className="w-3 h-3" />
                <span>
                  {usingUserExamples ? '换一条我的例句' : '换个场景'} (
                  {(exampleIdx % validExamples.length) + 1}/{validExamples.length})
                </span>
              </button>
            )}

            {practiceMode === 'freewrite' && userSavedExampleCount > 0 && (
              <span className="text-[11px] text-amber-700 dark:text-amber-400 whitespace-nowrap shrink-0">
                已存 {userSavedExampleCount} 条我的例句
              </span>
            )}
          </div>

          {/* 3-Stage Auto-Scaffolding Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#F3ECE1]/90 dark:bg-stone-800/80 border border-[#EAE2D6] dark:border-stone-700/70">
              {(
                [
                  { id: 'cloze', label: '选词填空' },
                  { id: 'chunks', label: '意群拼句' },
                  { id: 'freewrite', label: '自由造句' },
                ] as const
              ).map((tab) => {
                const isActive = practiceMode === tab.id;
                const isRecommended = recommendedPracticeMode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPracticeMode(tab.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center space-x-1 ${
                      isActive
                        ? 'bg-[#FFFEFA] dark:bg-stone-700 text-[#8A4B0F] dark:text-amber-300 shadow-2xs'
                        : 'text-stone-500 dark:text-stone-400 hover:text-stone-800 dark:hover:text-stone-200'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {isRecommended && (
                      <span
                        className={`text-[10px] font-medium ${
                          isActive
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-stone-400 dark:text-stone-500'
                        }`}
                      >
                        · 推荐
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <span className="text-[11px] text-stone-400 dark:text-stone-500 whitespace-nowrap">
              {recommendedPracticeMode === 'cloze'
                ? '熟练度：初次激活'
                : recommendedPracticeMode === 'chunks'
                ? '熟练度：意群巩固'
                : '熟练度：自由输出'}
            </span>
          </div>
        </div>

        {/* Communicative Context Prompt: Cloze/Chunks show example Chinese; missing-context cards show 1-click enrich fallback; Freewrite shows expression + optional inspiration */}
        {practiceMode !== 'freewrite' ? (
          !hasRealExamples ? (
            <div className="space-y-4 relative z-10">
              <div className="p-5 sm:p-6 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/70 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <span className="inline-flex items-center space-x-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                      <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>
                        {liteHasRealMeaning
                          ? '该表达暂缺真实例句，无法直接挖空或拼句'
                          : '该表达仅有英文，暂缺中文释义与真实例句'}
                      </span>
                    </span>

                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <span className="text-2xl sm:text-3xl font-extrabold font-serif text-stone-900 dark:text-stone-100 tracking-tight">
                        {liteCard.expression}
                      </span>
                      <button
                        type="button"
                        onClick={() => speakEnglish(liteCard.expression)}
                        className="p-1.5 rounded-lg text-amber-700 dark:text-amber-300 hover:bg-[#F6EBDA] dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
                        title="朗读该表达发音"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                    </div>

                    {liteHasRealMeaning ? (
                      <p className="text-sm sm:text-base font-medium text-amber-900 dark:text-amber-200">
                        {liteCard.chineseMeaning}
                      </p>
                    ) : (
                      <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400 leading-relaxed">
                        导入时未补充中文含义与例句，系统不会用模板假句勉强出题。点下方一键补全后，即可立刻解锁选词填空与意群拼句。
                      </p>
                    )}
                  </div>
                </div>

                {enrichLiteError && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2.5 ${
                      enrichLiteQuotaBlocked
                        ? 'bg-[#FAF6F0] dark:bg-amber-950/30 border-amber-300/80 dark:border-amber-800/60 text-amber-950 dark:text-amber-200'
                        : 'bg-rose-50/90 dark:bg-rose-950/35 border-rose-200/80 dark:border-rose-900/60 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    <div className="flex items-start space-x-2 min-w-0">
                      <AlertCircle
                        className={`w-4 h-4 shrink-0 mt-0.5 ${
                          enrichLiteQuotaBlocked ? 'text-amber-600 dark:text-amber-400' : ''
                        }`}
                      />
                      <span className="leading-relaxed">{enrichLiteError}</span>
                    </div>
                    {enrichLiteQuotaBlocked ? (
                      quota?.mode === 'user' ? (
                        onOpenCreditPack ? (
                          <button
                            type="button"
                            onClick={() => onOpenCreditPack(enrichLiteError || undefined)}
                            className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                          >
                            兑换 / 获取永久额度包
                          </button>
                        ) : null
                      ) : onOpenAuth ? (
                        <button
                          type="button"
                          onClick={() => onOpenAuth('register')}
                          className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          登录解锁首周额度
                        </button>
                      ) : null
                    ) : (
                      <button
                        type="button"
                        onClick={handleEnrichLiteCard}
                        disabled={isEnrichingLiteCard}
                        className="px-2.5 py-1 rounded-lg bg-white dark:bg-stone-800 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] font-semibold hover:bg-rose-100/70 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        点击重试
                      </button>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handleEnrichLiteCard}
                    disabled={isEnrichingLiteCard}
                    className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs sm:text-sm font-semibold shadow-2xs transition-colors cursor-pointer"
                  >
                    {isEnrichingLiteCard ? (
                      <RefreshCw className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span>
                      {isEnrichingLiteCard
                        ? '正在补全音标、释义与例句...'
                        : liteHasRealMeaning
                        ? '一键 AI 补全例句并开始练习'
                        : '一键 AI 补全释义与例句'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPracticeMode('freewrite')}
                    disabled={isEnrichingLiteCard}
                    className="inline-flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-[#FFFEFA] dark:bg-stone-800 hover:bg-[#F3ECE1] dark:hover:bg-stone-700 text-stone-700 dark:text-stone-200 border border-[#EAE2D6] dark:border-stone-600 text-xs sm:text-sm font-medium transition-colors cursor-pointer"
                  >
                    <span>先去自由造句</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="pt-2 border-t border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => handleLiteProgress('again')}
                  className="py-2.5 px-4 rounded-xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800/60 hover:bg-[#F3ECE1] text-stone-600 dark:text-stone-300 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  跳过 · 稍后巩固
                </button>
                <button
                  type="button"
                  onClick={() => handleLiteProgress('good')}
                  className="py-2.5 px-4 rounded-xl bg-stone-900 dark:bg-amber-600 hover:bg-stone-800 dark:hover:bg-amber-500 text-white text-xs font-semibold inline-flex items-center space-x-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>已掌握 · 下一句</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 relative z-10">
              {!usingUserExamples && currentExample?.scenarioDescription && (
                <p className="text-xs text-stone-500 dark:text-stone-400 leading-relaxed">
                  💡 情境：{currentExample.scenarioDescription}
                </p>
              )}

              {/* Chinese Thought Sentence (Full context with target expression highlighted; listening-first fallback for untranslated Chunks, non-spoiling fallback for untranslated Cloze) */}
              {(() => {
                const trimmedExampleZh = (currentExample?.zh || '').trim();
                const fallbackMeaning = (liteCard.chineseMeaning || '').trim();
                const safeEngDef =
                  !liteHasRealMeaning &&
                  liteCard.englishDefinition &&
                  !liteCard.englishDefinition
                    .toLowerCase()
                    .includes(liteCard.expression.trim().toLowerCase())
                    ? liteCard.englishDefinition.trim()
                    : '';
                const isChunksListeningFallback =
                  !trimmedExampleZh && practiceMode === 'chunks' && Boolean(currentExample?.en);

                if (isChunksListeningFallback) {
                  return (
                    <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/70 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-300">
                          <Headphones className="w-3.5 h-3.5" />
                          <span>听原声拼句</span>
                        </span>
                        <div className="flex items-center gap-2.5">
                          {usingUserExamples && (
                            <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                              来自你的造句
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={handleTranslateCurrentExample}
                            disabled={isTranslatingExample}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 disabled:opacity-60 transition-colors cursor-pointer"
                            title="AI 为此例句补全中文翻译（不改写你的英文原句）"
                          >
                            {isTranslatingExample ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3" />
                            )}
                            <span>{isTranslatingExample ? '补译中...' : '补全中文'}</span>
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <button
                          type="button"
                          onClick={handlePlayPromptAudio}
                          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all cursor-pointer shadow-xs ${
                            isPlayingPromptAudio
                              ? 'bg-amber-700 text-white ring-2 ring-amber-300/70 dark:ring-amber-600/50'
                              : 'bg-stone-900 dark:bg-amber-600 hover:bg-stone-800 dark:hover:bg-amber-500 text-white'
                          }`}
                        >
                          <Volume2
                            className={`w-4 h-4 ${isPlayingPromptAudio ? 'animate-pulse' : ''}`}
                          />
                          <span>{isPlayingPromptAudio ? '正在播放原声...' : '播放原声例句'}</span>
                        </button>

                        {liteHasRealMeaning ? (
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/85 dark:bg-stone-900/60 border border-[#E5DACB] dark:border-stone-700 text-xs text-stone-600 dark:text-stone-300">
                            <span className="text-stone-400 dark:text-stone-500">目标含义</span>
                            <span className="font-bold text-amber-800 dark:text-amber-300">
                              {fallbackMeaning}
                            </span>
                          </div>
                        ) : safeEngDef ? (
                          <div className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
                            {safeEngDef}
                          </div>
                        ) : null}
                      </div>

                      <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                        当前例句暂未附中文翻译 · 先听原声，再按语序点选下方词块即可（也可点右上角补全中文）
                      </p>

                      {translateExampleError && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                          {translateExampleError}
                        </p>
                      )}
                    </div>
                  );
                }

                return (
                  <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/70">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                      <span className="text-[11px] font-semibold text-stone-400 dark:text-stone-500">
                        {trimmedExampleZh
                          ? '此时你想表达：'
                          : '当前例句未附中文翻译 · 核心含义：'}
                      </span>
                      <div className="flex items-center gap-2.5">
                        {usingUserExamples && (
                          <span className="text-[11px] font-semibold text-amber-700 dark:text-amber-400">
                            来自你的造句
                          </span>
                        )}
                        {!trimmedExampleZh && currentExample?.en && (
                          <button
                            type="button"
                            onClick={handleTranslateCurrentExample}
                            disabled={isTranslatingExample}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-stone-500 dark:text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 disabled:opacity-60 transition-colors cursor-pointer"
                            title="AI 为此例句补全中文翻译（不改写你的英文原句）"
                          >
                            {isTranslatingExample ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3" />
                            )}
                            <span>{isTranslatingExample ? '补译中...' : '补全中文'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    {trimmedExampleZh ? (
                      <p className="text-lg sm:text-xl font-semibold font-serif text-stone-800 dark:text-stone-200 leading-relaxed tracking-tight">
                        “
                        {liteZhSegments.length > 0
                          ? liteZhSegments.map((seg, idx) =>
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
                          : trimmedExampleZh}
                        ”
                      </p>
                    ) : liteHasRealMeaning ? (
                      <p className="text-lg sm:text-xl font-semibold font-serif text-stone-800 dark:text-stone-200 leading-relaxed tracking-tight">
                        表达「
                        <span className="text-amber-700 dark:text-amber-300 font-extrabold">
                          {fallbackMeaning}
                        </span>
                        」
                      </p>
                    ) : safeEngDef ? (
                      <p className="text-base sm:text-lg font-medium font-serif text-stone-700 dark:text-stone-200 leading-relaxed">
                        {safeEngDef}
                      </p>
                    ) : (
                      <p className="text-sm font-medium text-stone-500 dark:text-stone-400 leading-relaxed">
                        请结合本卡语境，选出对应的地道英文表达（可点右上角「补全中文」或去卡片详情补充）
                      </p>
                    )}
                    {!trimmedExampleZh && translateExampleError && (
                      <p className="mt-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                        {translateExampleError}
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>
          )
        ) : (
          <div className="space-y-3 relative z-10">
            <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/70 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1 min-w-0">
                  <div className="text-[11px] font-semibold text-stone-400 dark:text-stone-500">
                    用下面这个表达，结合你自己的生活随便造一句话：
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {showClue ? (
                      <>
                        <span className="text-xl sm:text-2xl font-extrabold font-serif text-stone-900 dark:text-stone-100 tracking-tight">
                          {liteCard.expression}
                        </span>
                        <button
                          type="button"
                          onClick={() => speakEnglish(liteCard.expression)}
                          className="p-1 rounded-md text-amber-700 dark:text-amber-300 hover:bg-[#F6EBDA] dark:hover:bg-amber-900/50 transition-colors cursor-pointer"
                          title="朗读该表达发音"
                        >
                          <Volume2 className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <span className="text-sm text-stone-400 italic">已隐藏英文（盲测模式中）</span>
                    )}
                  </div>
                  {liteHasRealMeaning ? (
                    <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
                      {liteCard.chineseMeaning}
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                      <span className="text-xs text-stone-500 dark:text-stone-400">
                        暂无中文释义 · 造句保存后即可自动作为「我的例句」复习
                      </span>
                      <button
                        type="button"
                        onClick={handleEnrichLiteCard}
                        disabled={isEnrichingLiteCard}
                        className="inline-flex items-center space-x-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:underline cursor-pointer disabled:opacity-50"
                      >
                        {isEnrichingLiteCard ? (
                          <RefreshCw className="w-3 h-3 animate-spin" />
                        ) : (
                          <Sparkles className="w-3 h-3" />
                        )}
                        <span>{isEnrichingLiteCard ? '补全中...' : '一键补全释义与例句'}</span>
                      </button>
                    </div>
                  )}
                </div>

                <div className="flex items-center space-x-2 shrink-0">
                  {showClue && (
                    <button
                      type="button"
                      onClick={() => {
                        setUserInput((prev) => {
                          if (!prev) return liteCard.expression;
                          return `${prev} ${liteCard.expression}`;
                        });
                      }}
                      className="text-[11px] px-2.5 py-1 rounded-lg bg-[#FFFEFA] dark:bg-stone-700 text-amber-800 dark:text-amber-300 border border-[#EAE2D6] dark:border-stone-600 hover:border-amber-500 font-medium transition-all shadow-2xs cursor-pointer"
                    >
                      + 填入
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowClue(!showClue)}
                    className="text-[11px] text-stone-400 hover:text-stone-700 dark:hover:text-stone-300 flex items-center space-x-1 cursor-pointer"
                  >
                    {showClue ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showClue ? '盲测' : '提示'}</span>
                  </button>
                </div>
              </div>

              {enrichLiteError && (
                <div
                  className={`p-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2.5 ${
                    enrichLiteQuotaBlocked
                      ? 'bg-[#FAF6F0] dark:bg-amber-950/30 border-amber-300/80 dark:border-amber-800/60 text-amber-950 dark:text-amber-200'
                      : 'bg-rose-50/90 dark:bg-rose-950/35 border-rose-200/80 dark:border-rose-900/60 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  <div className="flex items-start space-x-2 min-w-0">
                    <AlertCircle
                      className={`w-3.5 h-3.5 shrink-0 mt-0.5 ${
                        enrichLiteQuotaBlocked ? 'text-amber-600 dark:text-amber-400' : ''
                      }`}
                    />
                    <span className="leading-relaxed">{enrichLiteError}</span>
                  </div>
                  {enrichLiteQuotaBlocked ? (
                    quota?.mode === 'user' ? (
                      onOpenCreditPack ? (
                        <button
                          type="button"
                          onClick={() => onOpenCreditPack(enrichLiteError || undefined)}
                          className="px-3 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          兑换 / 获取永久额度包
                        </button>
                      ) : null
                    ) : onOpenAuth ? (
                      <button
                        type="button"
                        onClick={() => onOpenAuth('register')}
                        className="px-3 py-1 rounded-lg bg-amber-600 text-white text-[11px] font-semibold hover:bg-amber-700 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        登录解锁首周额度
                      </button>
                    ) : null
                  ) : (
                    <button
                      type="button"
                      onClick={handleEnrichLiteCard}
                      disabled={isEnrichingLiteCard}
                      className="px-2.5 py-1 rounded-lg bg-white dark:bg-stone-800 border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-[11px] font-semibold hover:bg-rose-100/70 transition-colors cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      点击重试
                    </button>
                  )}
                </div>
              )}

              {/* Optional Inspiration Topic Helper */}
              <div className="pt-2.5 border-t border-[#EAE2D6]/80 dark:border-stone-700/60">
                {!showInspiration ? (
                  <button
                    type="button"
                    onClick={handleRequestInspiration}
                    className="inline-flex items-center space-x-1.5 text-xs font-medium text-amber-800 dark:text-amber-300 hover:text-amber-950 dark:hover:text-amber-200 transition-colors cursor-pointer"
                  >
                    <Lightbulb className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>没灵感？给个新话题</span>
                  </button>
                ) : (
                  <div className="rounded-xl bg-[#FFFEFA] dark:bg-stone-900/70 border border-amber-200/80 dark:border-amber-900/50 p-3 space-y-1.5 animate-in fade-in">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center space-x-1 text-[11px] font-semibold text-amber-800 dark:text-amber-400">
                        <Lightbulb className="w-3 h-3" />
                        <span>可选灵感（不必照翻，可自由发挥）</span>
                      </span>
                      <div className="flex items-center space-x-2">
                        <button
                          type="button"
                          onClick={handleRequestInspiration}
                          disabled={isLoadingInspiration}
                          className="text-[11px] font-medium text-amber-700 dark:text-amber-300 hover:underline flex items-center space-x-1 cursor-pointer disabled:opacity-50"
                        >
                          <Shuffle className="w-3 h-3" />
                          <span>
                            换一个
                            {inspirationTopics.length > 1
                              ? ` (${(inspirationIdx % inspirationTopics.length) + 1}/${inspirationTopics.length})`
                              : ''}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowInspiration(false)}
                          className="text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 cursor-pointer"
                          title="收起灵感"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs sm:text-sm text-stone-700 dark:text-stone-200 leading-relaxed">
                      {isLoadingInspiration ? '正在为你构思一个生活新话题...' : currentInspirationTopic}
                    </p>

                    {!isLoadingInspiration &&
                      currentInspiration &&
                      (currentInspiration.keywords.length > 0 || currentInspiration.starter) && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => setShowInspirationHints((prev) => !prev)}
                            className="inline-flex items-center space-x-1 text-[11px] font-medium text-amber-800/90 dark:text-amber-300 hover:text-amber-950 dark:hover:text-amber-200 transition-colors cursor-pointer"
                          >
                            <span>{showInspirationHints ? '收起词提示' : '给点词'}</span>
                            {showInspirationHints ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>

                          {showInspirationHints && (
                            <div className="mt-2 pt-2 border-t border-amber-200/60 dark:border-amber-900/40 space-y-2 animate-in fade-in">
                              {currentInspiration.keywords.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] text-stone-400 dark:text-stone-500">
                                    可用词：
                                  </span>
                                  {currentInspiration.keywords.map((kw, idx) => (
                                    <button
                                      key={`${kw}-${idx}`}
                                      type="button"
                                      onClick={() => handleInsertHintSnippet(kw, false)}
                                      className="inline-flex items-center px-2 py-0.5 rounded-lg bg-[#FAF6F0] hover:bg-amber-100/80 dark:bg-stone-800 dark:hover:bg-amber-950/60 text-amber-900 dark:text-amber-200 border border-amber-200/80 dark:border-amber-800/60 text-xs font-medium transition-colors cursor-pointer"
                                      title="点击插入到输入框"
                                    >
                                      + {kw}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {currentInspiration.starter && (
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                  <span className="text-stone-400 dark:text-stone-500">
                                    开头参考：
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleInsertHintSnippet(currentInspiration.starter!, true)
                                    }
                                    className="text-left px-2 py-0.5 rounded-lg bg-stone-50 hover:bg-amber-50 dark:bg-stone-800/80 dark:hover:bg-amber-950/50 text-stone-700 dark:text-stone-200 border border-stone-200/80 dark:border-stone-700 font-serif italic transition-colors cursor-pointer"
                                    title="点击带入句首"
                                  >
                                    {currentInspiration.starter}
                                  </button>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {practiceMode !== 'freewrite' ? (
          hasRealExamples && currentExample ? (
            <InteractivePracticeStage
              key={`${liteCard.id}-${liteIndex}-${liteRoundNonce}-${practiceMode}`}
              mode={practiceMode}
              card={liteCard}
              example={currentExample}
              allCards={cards}
              combo={sessionCombo}
              onExerciseOutcome={handleExerciseOutcome}
              onAdvance={handleLiteProgress}
            />
          ) : null
        ) : (
          <>

        {/* Input & Voice Production Area */}
        <div className="space-y-3 relative z-10">
          <div className="relative rounded-2xl border border-[#EAE2D6] dark:border-stone-700 bg-white dark:bg-stone-950/60 focus-within:border-amber-600 focus-within:ring-2 focus-within:ring-amber-500/20 transition-all">
            <textarea
              value={userInput}
              onChange={(e) => setUserInput(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  handleEvaluateLite();
                }
              }}
              rows={2}
              placeholder="输入或说出你的英文句子；卡壳的词可以直接写中文，AI 会帮你补成地道英文..."
              className="w-full p-4 pr-10 rounded-2xl bg-transparent text-stone-900 dark:text-stone-100 placeholder-stone-400 dark:placeholder-stone-500 text-sm resize-none focus:outline-none leading-relaxed"
            />

            {userInput.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setUserInput('');
                  setEvaluation(null);
                  setEvalError(null);
                  setSavedToHistory(false);
                  setLastSubmittedMixedChinese(false);
                  attemptRecordIdRef.current = null;
                }}
                className="absolute top-3.5 right-3.5 p-1 rounded-full text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
                title="清空"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}

            <div className="flex items-center justify-between px-3.5 py-2 border-t border-[#EFE8DC] dark:border-stone-800/80 text-xs">
              <button
                type="button"
                onClick={toggleVoiceRecording}
                disabled={isTranscribing}
                className={`inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-all cursor-pointer disabled:opacity-75 disabled:cursor-wait ${
                  isListening
                    ? 'bg-rose-500 text-white shadow-sm'
                    : isTranscribing
                    ? 'bg-amber-100 dark:bg-amber-950/70 text-amber-800 dark:text-amber-200 border border-amber-300/70 dark:border-amber-800/70'
                    : 'bg-[#F6EBDA] hover:bg-[#EFE0C9] dark:bg-amber-950/60 dark:hover:bg-amber-900 text-[#8A4B0F] dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60'
                }`}
              >
                {isListening ? (
                  <>
                    <Square className="w-3 h-3 fill-current" />
                    <span className="font-mono tabular-nums">
                      录音中 0:{String(recordingSeconds).padStart(2, '0')} · 点击结束
                    </span>
                  </>
                ) : isTranscribing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700 dark:text-amber-300" />
                    <span>正在转写语音...</span>
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                    <span>
                      {quota?.mode === 'user' ? '说出句子 (语音转文字 · 1 点)' : '说出句子 (语音转文字)'}
                    </span>
                  </>
                )}
              </button>

              <span className="text-[11px] text-stone-400 font-mono tabular-nums">
                {userInput.trim().split(/\s+/).filter(Boolean).length} 词
              </span>
            </div>
          </div>

          {speechError && (
            <p className="text-xs text-amber-700 dark:text-amber-300 px-1">
              {speechError}
            </p>
          )}

          {quota &&
            (quota.mode === 'user'
              ? quota.remaining + (quota.paidCredits || 0) < 2
              : quota.remaining === 0) && (
            <div className="p-3 rounded-xl bg-[#F6EBDA]/75 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/60 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center space-x-1.5">
                <Zap className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400 shrink-0" />
                <span>
                  {quota.mode === 'guest'
                    ? `${quota.limit} 次游客 AI 评测已用完，注册内测账号可享首周每日 10 点免费额度，也可切换选词填空或翻卡速记继续免费练习。`
                    : quota.limit > 0
                    ? '旗舰模型自由造句精批需 2 点/次，当前今日免费与额度包合计不足 2 点（明日刷新），您可兑换永久额度包，或免费使用选词填空、意群拼句与翻卡速记。'
                    : '旗舰模型自由造句精批需 2 点/次，当前永久额度包不足 2 点。请兑换额度包继续使用自由造句 AI 批改，基础复习模式永久免费。'}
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
                        ? '旗舰模型自由造句精批需 2 点/次，首周今日剩余点数与额度包不足（明日自动刷新），兑换永久额度包即可立即继续。'
                        : '旗舰模型自由造句精批需 2 点/次，永久额度包余额不足，兑换额度包即可继续使用。'
                    )
                  }
                  className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold text-[11px] shrink-0 cursor-pointer whitespace-nowrap"
                >
                  兑换 / 获取额度包
                </button>
              ) : null}
            </div>
          )}

          {evalError && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
              <span>{evalError}</span>
              <button
                type="button"
                disabled={isEvaluating}
                onClick={handleEvaluateLite}
                className="font-semibold underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                {isEvaluating ? '重试中...' : '重试'}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-stone-400 dark:text-stone-500">
              旗舰模型自由造句精批 2 点/次，录入/补全/语音 1 点/次
            </span>

            <div className="flex items-center space-x-2.5 ml-auto">
              {quota && (
                <span className="text-[11px] text-stone-400 font-mono tabular-nums hidden sm:inline">
                  {quota.mode === 'guest'
                    ? `体验剩余 ${quota.remaining}/${quota.limit}`
                    : quota.limit > 0
                    ? `AI 剩余 ${quota.remaining}/${quota.limit} 点${
                        (quota.paidCredits || 0) > 0 ? ` · 额度包 +${quota.paidCredits} 点` : ''
                      }`
                    : `额度包 ${quota.paidCredits || 0} 点`}
                </span>
              )}
              <button
                type="button"
                onClick={handleEvaluateLite}
                disabled={!userInput.trim() || isEvaluating}
                className={`py-2 px-5 rounded-xl font-semibold text-xs transition-all shadow-xs flex items-center space-x-1.5 cursor-pointer whitespace-nowrap ${
                  userInput.trim() && !isEvaluating
                    ? 'bg-amber-600 hover:bg-amber-700 text-white hover:scale-101'
                    : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-400 cursor-not-allowed'
                }`}
              >
                {isEvaluating ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5 animate-spin" />
                    <span>AI 评测中...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5" />
                    <span>
                      {quota?.mode === 'user'
                        ? '提交 AI 检验语感 (2 点)'
                        : '提交 AI 检验语感'}
                    </span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* AI Evaluation */}
        {evaluation && (
          <div className="p-4 sm:p-5 rounded-2xl bg-[#FAF6F0] dark:bg-amber-950/25 border border-amber-200/80 dark:border-amber-900/60 space-y-3 animate-in fade-in relative z-10">
            {evaluation._usedFallbackModel && (
              <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-[#F6EBDA]/80 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-2.5 py-1.5">
                旗舰节点瞬时繁忙，已自动切换极速模型完成批改（本次仅扣 {evaluation._pointsCharged ?? 1} 点）
              </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`text-base font-bold font-serif ${
                    evaluation.score >= 90
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : evaluation.score >= 75
                      ? 'text-amber-800 dark:text-amber-300'
                      : 'text-rose-700 dark:text-rose-400'
                  }`}
                >
                  {evaluation.score} 分
                </span>
                <span
                  className={`text-xs font-semibold ${
                    evaluation.score >= 90
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : evaluation.score >= 75
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-rose-600 dark:text-rose-400'
                  }`}
                >
                  {evaluation.score >= 90
                    ? '🌟 超地道运用！'
                    : evaluation.score >= 75
                    ? '✨ 表达自然！'
                    : '💡 仍需补全或完善'}
                </span>

                {evaluation.usesTargetExpression === false ? (
                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                    <AlertCircle className="w-3 h-3" />
                    <span>未用到目标表达</span>
                  </span>
                ) : evaluation.isSentenceComplete === false ? (
                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60">
                    <AlertCircle className="w-3 h-3" />
                    <span>句子还不够完整</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60">
                    <CheckCircle2 className="w-3 h-3" />
                    <span>完整自然</span>
                  </span>
                )}

                {lastSubmittedMixedChinese && evaluation.usesTargetExpression !== false && (
                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-100/80 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200/80 dark:border-amber-800/60">
                    <Sparkles className="w-3 h-3" />
                    <span>已帮补全中文词</span>
                  </span>
                )}

                {savedToHistory && (
                  <span className="inline-flex items-center space-x-1 text-[11px] font-medium text-stone-500 dark:text-stone-400">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                    <span>已记入造句集</span>
                  </span>
                )}
              </div>

              <button
                type="button"
                onClick={() => speakEnglish(evaluation.nativeAlternative)}
                className="inline-flex items-center space-x-1 text-xs text-amber-800 hover:text-amber-950 dark:text-amber-300 font-medium cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5" />
                <span>听润色发音</span>
              </button>
            </div>

            {evaluation.missingParts && evaluation.missingParts.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50/70 dark:bg-rose-950/30 border border-rose-200/80 dark:border-rose-900/50 space-y-1">
                <div className="text-[11px] font-bold text-rose-800 dark:text-rose-300 flex items-center space-x-1">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>句子完善建议：</span>
                </div>
                <ul className="list-disc list-inside text-xs text-rose-700 dark:text-rose-200 space-y-0.5">
                  {evaluation.missingParts.map((part, idx) => (
                    <li key={idx}>{part}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="text-xs text-stone-600 dark:text-stone-300 leading-relaxed">
              {evaluation.feedback}
            </p>

            <div className="p-3 rounded-xl bg-[#FFFEFA] dark:bg-stone-900/80 border border-[#EAE2D6] dark:border-amber-900/50 space-y-1">
              <div className="text-[10px] uppercase tracking-wider font-bold text-amber-800 dark:text-amber-400">
                母语者地道润色（保留你的原意）：
              </div>
              <p className="text-sm font-serif font-semibold text-stone-900 dark:text-stone-100 italic">
                "{evaluation.nativeAlternative}"
              </p>
              {evaluation.nativeZhTranslation && (
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  {evaluation.nativeZhTranslation}
                </p>
              )}
              {evaluation.alternativeAnalysis && (
                <p className="text-[11px] text-stone-500 dark:text-stone-400 pt-1">
                  💡 {evaluation.alternativeAnalysis}
                </p>
              )}
            </div>

            {/* Save as My Example (takes over future Cloze & Chunk review) */}
            {selectedExampleCandidate?.en && (
              <div className="pt-2.5 border-t border-amber-200/70 dark:border-amber-900/50 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {canSaveOriginalVersion &&
                  normalizeEnglishPhrase(userInput) !==
                    normalizeEnglishPhrase(evaluation.nativeAlternative) ? (
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 border border-[#EAE2D6] dark:border-stone-700 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setSaveExampleChoice('original');
                          setJustSavedAsMyExample(false);
                        }}
                        className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                          saveExampleChoice === 'original'
                            ? 'bg-[#FFFEFA] dark:bg-stone-700 text-amber-900 dark:text-amber-300 shadow-2xs'
                            : 'text-stone-500 dark:text-stone-400 hover:text-stone-800'
                        }`}
                      >
                        存我的原句
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSaveExampleChoice('polished');
                          setJustSavedAsMyExample(false);
                        }}
                        className={`px-2 py-1 rounded-md font-medium transition-colors cursor-pointer ${
                          saveExampleChoice === 'polished'
                            ? 'bg-[#FFFEFA] dark:bg-stone-700 text-amber-900 dark:text-amber-300 shadow-2xs'
                            : 'text-stone-500 dark:text-stone-400 hover:text-stone-800'
                        }`}
                      >
                        存润色版
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] text-stone-500 dark:text-stone-400">
                      {lastSubmittedMixedChinese
                        ? '已自动为你补成纯英文润色版，存入后将用于后续填空与拼句复习'
                        : '存入后，后续「选词填空」与「意群拼句」将优先用这句复习'}
                    </span>
                  )}

                  {isCandidateAlreadySaved || justSavedAsMyExample ? (
                    <span className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 text-xs font-semibold">
                      <BookmarkCheck className="w-3.5 h-3.5" />
                      <span>已存为我的例句</span>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSaveAsMyExample}
                      className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl bg-[#FFFEFA] hover:bg-amber-50 dark:bg-stone-800 dark:hover:bg-stone-700 text-amber-900 dark:text-amber-300 border border-amber-300 dark:border-amber-700 text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                    >
                      <Bookmark className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                      <span>存为我的例句</span>
                    </button>
                  )}
                </div>

                {(isCandidateAlreadySaved || justSavedAsMyExample) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-700 dark:text-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/30 rounded-xl px-3 py-2">
                    <span>此后这张卡的填空和拼句都会用你存下的例句出题。</span>
                    <div className="flex items-center space-x-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setExampleIdx(0);
                          setPracticeMode('cloze');
                        }}
                        className="font-semibold underline hover:text-emerald-900 dark:hover:text-emerald-200 cursor-pointer"
                      >
                        用这句填空
                      </button>
                      <span className="text-emerald-300 dark:text-emerald-700">·</span>
                      <button
                        type="button"
                        onClick={() => {
                          setExampleIdx(0);
                          setPracticeMode('chunks');
                        }}
                        className="font-semibold underline hover:text-emerald-900 dark:hover:text-emerald-200 cursor-pointer"
                      >
                        用这句拼句
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

            {/* 2-Option Progress Footer */}
            <div className="pt-2 border-t border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between gap-3 relative z-10">
              <button
                type="button"
                onClick={() => handleLiteProgress('again')}
                className="flex-1 py-2.5 px-4 rounded-xl border border-[#EAE2D6] dark:border-amber-900/50 bg-[#FAF6F0] dark:bg-amber-950/20 hover:bg-[#F3ECE1] text-stone-700 dark:text-amber-200 text-xs font-medium transition-all text-center cursor-pointer"
              >
                <span>稍显迟疑 · 稍后巩固</span>
              </button>

              <button
                type="button"
                onClick={() => handleLiteProgress('good')}
                className="flex-1 py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-xs transition-all flex items-center justify-center space-x-1 cursor-pointer hover:scale-101"
              >
                <span>已掌握 · 下一句</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
