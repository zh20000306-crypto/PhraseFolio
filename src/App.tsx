import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Cloud, CheckCircle2, X } from 'lucide-react';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
  ExpressionCard,
  UserSentenceRecord,
} from './types/card';
import { QuotaStatus, UserAccount } from './types/user';
import { createInitialCards, INITIAL_CARDS, isStarterCard } from './presets/starterCards';
import { Navbar } from './components/Navbar';
import { ReviewSession } from './components/ReviewSession';
import { CardsLibrary } from './components/CardsLibrary';
import type { ImportCardsResult } from './components/ImportCardsModal';
import { AddExpressionView } from './components/AddExpressionView';
import { CardDetailModal } from './components/CardDetailModal';
import { AuthModal } from './components/AuthModal';
import { CreditPackModal } from './components/CreditPackModal';
import { AdminAnalyticsDashboard } from './components/AdminAnalyticsDashboard';
import { applyDailyCheckIn, formatDate, getEffectiveStreak } from './utils/srs';
import { normalizeEnglishPhrase } from './utils/highlightMatcher';
import { getCachedWordLookup, lookupWordWithCache } from './utils/wordLookup';
import {
  onGuestTrialExceeded,
  onQuotaUpdated,
  postJson,
  setApiAuthToken,
} from './utils/api';
import {
  deleteCloudCard,
  fetchCloudCards,
  fetchSessionAndQuota,
  loadGuestDraft,
  logoutSession,
  recordServerCheckIn,
  saveCloudCard,
  saveCloudSentence,
  saveGuestDraft,
  syncLocalCardsToCloud,
  updateCloudCard,
} from './utils/auth';
import {
  loadReviewGoals,
  ReviewGoals,
  saveReviewGoals,
} from './utils/reviewSettings';

export default function App() {
  const [initialDraft] = useState(() => loadGuestDraft());

  // User session token strictly held in React memory (HttpOnly cookie maintains session across refreshes)
  const [userToken, setUserToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(null);
  const [quota, setQuota] = useState<QuotaStatus | null>(null);

  const formatCollectedSceneTag = useCallback((rawScene?: string): string => {
    const cleaned = (rawScene || '').replace(/^\[|\]$/g, '').trim();
    if (!cleaned || cleaned === '真实场景' || cleaned === '真实语境' || cleaned === '例句划词收藏') {
      return '原句收藏';
    }
    if (cleaned.startsWith('原句收藏')) return cleaned;
    return `原句收藏 · ${cleaned}`;
  }, []);

  const hydratePresetHighlights = useCallback(
    (list: ExpressionCard[]): ExpressionCard[] => {
      const presetMap = new Map(INITIAL_CARDS.map((c) => [c.id, c]));
      // Build lookup of full bilingual sentences across current library + presets to backfill previously collected cards
      const fullSentenceMap = new Map<
        string,
        { zh: string; scene: string; scenarioDescription?: string }
      >();
      for (const sourceCard of [...INITIAL_CARDS, ...list]) {
        if (!Array.isArray(sourceCard.examples)) continue;
        for (const eg of sourceCard.examples) {
          const enKey = eg.en?.trim();
          const zhText = eg.zh?.trim();
          if (!enKey || !zhText) continue;
          const isGlossOnly =
            eg.scene === '[例句划词收藏]' ||
            (sourceCard.chineseMeaning && zhText === sourceCard.chineseMeaning.trim());
          if (isGlossOnly) continue;
          const existing = fullSentenceMap.get(enKey);
          if (!existing || zhText.length > existing.zh.length) {
            fullSentenceMap.set(enKey, {
              zh: zhText,
              scene: eg.scene,
              scenarioDescription: eg.scenarioDescription,
            });
          }
        }
      }

      return list.map((card) => {
        if (!Array.isArray(card.examples)) return card;
        const preset = presetMap.get(card.id);
        let changed = false;

        const nextExamples = card.examples.map((eg) => {
          let updatedEg = eg;

          // Backfill full Chinese sentence for previously collected cards that only saved the dictionary gloss
          const isCollectedGlossOnly =
            eg.scene === '[例句划词收藏]' ||
            (eg.scene?.startsWith('原句收藏') &&
              card.chineseMeaning &&
              eg.zh?.trim() === card.chineseMeaning.trim());

          if (isCollectedGlossOnly && eg.en) {
            const fullSource = fullSentenceMap.get(eg.en.trim());
            if (fullSource && fullSource.zh.length > (eg.zh?.trim().length || 0)) {
              const validExistingHighlight =
                eg.zhHighlight && fullSource.zh.includes(eg.zhHighlight)
                  ? eg.zhHighlight
                  : undefined;
              changed = true;
              updatedEg = {
                ...updatedEg,
                zh: fullSource.zh,
                zhHighlight: validExistingHighlight,
                scene: formatCollectedSceneTag(fullSource.scene),
                scenarioDescription:
                  updatedEg.scenarioDescription || fullSource.scenarioDescription || '',
              };
            } else if (eg.scene === '[例句划词收藏]') {
              changed = true;
              updatedEg = { ...updatedEg, scene: '原句收藏' };
            }
          }

          if (preset && !updatedEg.zhHighlight) {
            const matchedPresetEg = preset.examples.find(
              (p) => p.en === updatedEg.en && p.zhHighlight && updatedEg.zh?.includes(p.zhHighlight)
            );
            if (matchedPresetEg?.zhHighlight) {
              changed = true;
              updatedEg = { ...updatedEg, zhHighlight: matchedPresetEg.zhHighlight };
            }
          }

          return updatedEg;
        });

        return changed ? { ...card, examples: nextExamples } : card;
      });
    },
    [formatCollectedSceneTag]
  );

  const [cards, setCards] = useState<ExpressionCard[]>(() =>
    hydratePresetHighlights(initialDraft.cards)
  );
  const [guestStarterDismissed, setGuestStarterDismissed] = useState<boolean>(
    () => Boolean(initialDraft.starterDismissed)
  );
  const [streak, setStreak] = useState<number>(() => initialDraft.streak);
  const [lastActiveDate, setLastActiveDate] = useState<string | null>(
    () => initialDraft.lastActiveDate
  );
  const lastServerCheckInDateRef = useRef<string | null>(null);
  const displayStreak = getEffectiveStreak(streak, lastActiveDate);

  const [currentTab, setCurrentTab] = useState<'review' | 'library' | 'add'>('review');
  const [reviewGoals, setReviewGoals] = useState<ReviewGoals>(() => loadReviewGoals());
  const [priorityReviewCardId, setPriorityReviewCardId] = useState<string | null>(null);
  const [activeDetailCardId, setActiveDetailCardId] = useState<string | null>(null);

  const activeDetailCard = activeDetailCardId
    ? cards.find((c) => c.id === activeDetailCardId) || null
    : null;

  // Auth modal & permanent credit-pack modal state
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [isCreditPackModalOpen, setIsCreditPackModalOpen] = useState(false);
  const [creditPackReason, setCreditPackReason] = useState<string | null>(null);
  const [syncToast, setSyncToast] = useState<string | null>(null);

  const openCreditPackModal = useCallback((reason?: string) => {
    setCreditPackReason(reason || null);
    setIsCreditPackModalOpen(true);
  }, []);

  // Hidden admin-only console state (session token strictly held in React memory)
  const checkAdminUrlTrigger = () => {
    if (typeof window === 'undefined') return false;
    const hash = window.location.hash.toLowerCase();
    const params = new URLSearchParams(window.location.search);
    return hash === '#admin' || params.get('admin') === '1';
  };

  const [isAdminViewOpen, setIsAdminViewOpen] = useState<boolean>(() => checkAdminUrlTrigger());
  const [adminToken, setAdminToken] = useState<string | null>(null);

  useEffect(() => {
    setApiAuthToken(userToken);
  }, [userToken]);

  // Restore HttpOnly cookie session + cloud library and fetch initial quota on mount
  const refreshSession = useCallback(async () => {
    try {
      const res = await fetchSessionAndQuota();
      setQuota(res.quota);
      if (res.user) {
        setCurrentUser(res.user);
        setStreak(res.user.streak || 0);
        setLastActiveDate(res.user.lastActiveDate || null);
        lastServerCheckInDateRef.current = res.user.lastActiveDate || null;
        try {
          const cloudCards = await fetchCloudCards();
          setCards(hydratePresetHighlights(cloudCards));
        } catch (err) {
          console.warn('Cloud cards restore warning:', err);
        }
      }
    } catch {
      // ignore initial offline errors
    }
  }, []);

  useEffect(() => {
    refreshSession();
  }, [refreshSession]);

  // Subscribe to live quota updates and 2-trial guest gate triggers
  useEffect(() => {
    const offQuota = onQuotaUpdated((nextQuota) => {
      setQuota(nextQuota);
    });
    const offGuest = onGuestTrialExceeded((message, nextQuota) => {
      if (nextQuota) setQuota(nextQuota);
      setAuthNotice(message);
      setAuthModalMode('register');
      setIsAuthModalOpen(true);
    });
    return () => {
      offQuota();
      offGuest();
    };
  }, []);

  // Auto-dismiss brief sync toast (longer duration for detailed import notices so users can read them)
  useEffect(() => {
    if (!syncToast) return;
    const durationMs = syncToast.length > 35 ? 10000 : 5500;
    const timer = setTimeout(() => setSyncToast(null), durationMs);
    return () => clearTimeout(timer);
  }, [syncToast]);

  useEffect(() => {
    const handleHashChange = () => {
      if (checkAdminUrlTrigger()) {
        setIsAdminViewOpen(true);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handleOpenAdmin = () => {
    setIsAdminViewOpen(true);
  };

  const handleExitAdmin = () => {
    setIsAdminViewOpen(false);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      let changed = false;
      if (url.hash.toLowerCase() === '#admin') {
        url.hash = '';
        changed = true;
      }
      if (url.searchParams.has('admin')) {
        url.searchParams.delete('admin');
        changed = true;
      }
      if (changed) {
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    }
  };

  // Handle successful login or invite-code registration -> auto merge & sync local cards
  const handleAuthSuccess = async (payload: {
    token: string;
    user: UserAccount;
    quota: QuotaStatus;
  }) => {
    setApiAuthToken(payload.token);
    setUserToken(payload.token);
    setCurrentUser(payload.user);
    setQuota(payload.quota);
    setAuthNotice(null);

    try {
      const existingCloudCards = await fetchCloudCards().catch(() => []);
      // Avoid polluting a returning user's existing cloud library with untouched guest starter cards
      const cardsToSync =
        existingCloudCards.length > 0
          ? cards.filter(
              (c) =>
                !isStarterCard(c) ||
                (c.repetition || 0) > 0 ||
                (c.reviewHistory?.length || 0) > 0 ||
                (c.userSentences?.length || 0) > 0
            )
          : cards;

      const syncRes = await syncLocalCardsToCloud(
        cardsToSync,
        streak,
        lastActiveDate,
        payload.token
      );
      const mergedCards = syncRes.cards || [];
      const syncedUser = syncRes.user || payload.user;
      setCards(hydratePresetHighlights(mergedCards));
      setCurrentUser(syncedUser);
      setStreak(syncedUser.streak || 0);
      setLastActiveDate(syncedUser.lastActiveDate || null);
      lastServerCheckInDateRef.current = syncedUser.lastActiveDate || null;

      if (syncRes.syncedCardsCount > 0 || syncRes.syncedSentencesCount > 0) {
        setSyncToast(
          `已自动同步云端词库（合并 ${syncRes.syncedCardsCount} 张词卡、${syncRes.syncedSentencesCount} 条造句记录）`
        );
      } else {
        setSyncToast(`欢迎回来，${syncedUser.name}！云端词库已就绪`);
      }
    } catch {
      setStreak(payload.user.streak || 0);
      setLastActiveDate(payload.user.lastActiveDate || null);
      lastServerCheckInDateRef.current = payload.user.lastActiveDate || null;
      setSyncToast(`已登录 ${payload.user.name}，后续操作将自动同步至云端`);
    }
  };

  const handleLogout = async () => {
    await logoutSession();
    setUserToken(null);
    setCurrentUser(null);
    lastServerCheckInDateRef.current = null;
    const guestDraft = loadGuestDraft();
    setCards(guestDraft.cards);
    setGuestStarterDismissed(Boolean(guestDraft.starterDismissed));
    setStreak(guestDraft.streak);
    setLastActiveDate(guestDraft.lastActiveDate);
    setSyncToast('已退出账号，当前切换为游客体验模式');
    try {
      const res = await fetchSessionAndQuota();
      setQuota(res.quota);
    } catch {
      // ignore
    }
  };

  // Persist local draft ONLY while in guest mode (never store auth secrets)
  useEffect(() => {
    if (!currentUser) {
      saveGuestDraft(cards, streak, lastActiveDate, guestStarterDismissed);
    }
  }, [cards, streak, lastActiveDate, guestStarterDismissed, currentUser]);

  // True calendar-day streak check-in: at most once per day on genuine study completion
  const triggerDailyCheckIn = useCallback(() => {
    const todayStr = formatDate();
    const next = applyDailyCheckIn(streak, lastActiveDate, todayStr);

    if (next.streak !== streak || next.lastActiveDate !== lastActiveDate) {
      setStreak(next.streak);
      setLastActiveDate(next.lastActiveDate);
    }

    if (currentUser && lastServerCheckInDateRef.current !== todayStr) {
      lastServerCheckInDateRef.current = todayStr;
      recordServerCheckIn(todayStr)
        .then((res) => {
          setCurrentUser(res.user);
          setStreak(res.streak);
          setLastActiveDate(res.lastActiveDate);
          lastServerCheckInDateRef.current = res.lastActiveDate;
        })
        .catch((err) => {
          lastServerCheckInDateRef.current = lastActiveDate;
          console.warn('Daily check-in sync warning:', err);
        });
    }
  }, [streak, lastActiveDate, currentUser]);

  const handleAddCard = (newCard: ExpressionCard) => {
    setCards((prev) => [newCard, ...prev]);
    if (currentUser) {
      saveCloudCard(newCard).catch((err) =>
        console.warn('Cloud card save warning:', err)
      );
    }
  };

  const handleUpdateCard = (updatedCard: ExpressionCard) => {
    setCards((prev) =>
      prev.map((c) => (c.id === updatedCard.id ? updatedCard : c))
    );
    if (currentUser) {
      updateCloudCard(updatedCard).catch((err) =>
        console.warn('Cloud card update warning:', err)
      );
    }
    if (updatedCard.lastReviewedAt === formatDate()) {
      triggerDailyCheckIn();
    }
  };

  const handleDeleteCard = (cardId: string) => {
    setCards((prev) => {
      const next = prev.filter((c) => c.id !== cardId);
      if (!currentUser && next.length === 0) {
        setGuestStarterDismissed(true);
      }
      return next;
    });
    if (activeDetailCardId === cardId) {
      setActiveDetailCardId(null);
    }
    if (currentUser) {
      deleteCloudCard(cardId).catch((err) =>
        console.warn('Cloud delete warning:', err)
      );
    }
  };

  const handleRemoveStarterCards = (): ExpressionCard[] => {
    const removed = cards.filter(isStarterCard);
    if (removed.length === 0) return [];
    const removedIds = new Set(removed.map((c) => c.id));
    setCards((prev) => prev.filter((c) => !removedIds.has(c.id)));
    if (!currentUser) {
      setGuestStarterDismissed(true);
    }
    if (activeDetailCardId && removedIds.has(activeDetailCardId)) {
      setActiveDetailCardId(null);
    }
    if (currentUser) {
      void Promise.allSettled(
        removed.map((c) =>
          deleteCloudCard(c.id).catch((err) =>
            console.warn('Cloud starter delete warning:', err)
          )
        )
      );
    }
    return removed;
  };

  const handleRestoreCards = (restoredCards: ExpressionCard[]) => {
    if (restoredCards.length === 0) return;
    if (!currentUser) {
      setGuestStarterDismissed(false);
    }
    setCards((prev) => {
      const existingIds = new Set(prev.map((c) => c.id));
      const toAdd = restoredCards.filter((c) => !existingIds.has(c.id));
      return [...prev, ...toAdd];
    });
    if (currentUser) {
      void Promise.allSettled(
        restoredCards.map((c) =>
          saveCloudCard(c).catch((err) =>
            console.warn('Cloud starter restore warning:', err)
          )
        )
      );
    }
  };

  const handleLoadStarterCards = (): number => {
    const starters = createInitialCards();
    const existingIds = new Set(cards.map((c) => c.id));
    const existingExprs = new Set(cards.map((c) => c.expression.trim().toLowerCase()));
    const toAdd = starters.filter(
      (s) => !existingIds.has(s.id) && !existingExprs.has(s.expression.trim().toLowerCase())
    );
    if (toAdd.length === 0) return 0;
    handleRestoreCards(toAdd);
    return toAdd.length;
  };

  const handleSaveSentence = (cardId: string, record: UserSentenceRecord) => {
    setCards((prev) =>
      prev.map((c) => {
        if (c.id !== cardId) return c;
        const existingList = c.userSentences || [];
        const existingIdx = existingList.findIndex((item) => item.id === record.id);
        if (existingIdx >= 0) {
          const nextList = [...existingList];
          nextList[existingIdx] = record;
          return { ...c, userSentences: nextList };
        }
        return {
          ...c,
          userSentences: [record, ...existingList],
        };
      })
    );

    if (currentUser) {
      saveCloudSentence(cardId, record).catch((err) =>
        console.warn('Cloud sentence sync warning:', err)
      );
    }

    triggerDailyCheckIn();
  };

  const handleImportCards = (result: ImportCardsResult) => {
    setCards(result.nextCards);
    if (currentUser) {
      if (result.mode === 'replace') {
        syncLocalCardsToCloud(result.nextCards, streak, lastActiveDate).catch((err) =>
          console.warn('Cloud import replace sync warning:', err)
        );
      } else {
        void (async () => {
          for (const card of result.addedCards) {
            await saveCloudCard(card).catch((err) =>
              console.warn('Cloud import card save warning:', err)
            );
          }
          for (const card of result.updatedCards) {
            await updateCloudCard(card).catch((err) =>
              console.warn('Cloud import card update warning:', err)
            );
          }
        })();
      }
    }
  };

  const collectedVocab = useMemo<CollectedVocabItem[]>(
    () =>
      cards.map((c) => ({
        expression: c.expression,
        chineseMeaning: c.chineseMeaning,
      })),
    [cards]
  );

  const handleCollectExpressionFromSentence = async (
    rawExpr: string,
    context?: CollectSentenceContext,
    existingLookup?: DictionaryLookupResult | null
  ): Promise<CollectedVocabItem | void> => {
    const cleanExpr = rawExpr
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '')
      .replace(/\s+/g, ' ');
    if (!cleanExpr) return;

    const normalized = cleanExpr.toLowerCase();
    const existingCard = cards.find(
      (c) => c.expression.trim().toLowerCase().replace(/\s+/g, ' ') === normalized
    );
    if (existingCard) {
      setSyncToast(`「${cleanExpr}」已在你的复习词库中`);
      return {
        expression: existingCard.expression,
        chineseMeaning: existingCard.chineseMeaning,
      };
    }

    const contextEn = context?.en?.trim() || '';
    const contextZh = context?.zh?.trim() || '';
    const isPhrase = cleanExpr.includes(' ');
    const today = formatDate();

    const buildEnrichedFields = (
      lookup: DictionaryLookupResult | null,
      alignedZh: string
    ) => {
      const primaryMeaning =
        lookup?.contextualMeaning ||
        lookup?.definitions?.[0]?.meaning ||
        '例句划选收藏表达';
      const primaryEnDef =
        lookup?.definitions?.find((d) => d.enDef)?.enDef ||
        `Useful English ${isPhrase ? 'phrase' : 'word'} collected from real context.`;
      const collocations =
        lookup?.commonPhrases && lookup.commonPhrases.length > 0
          ? lookup.commonPhrases.slice(0, 3).map((p) => ({
              phrase: p.phrase,
              translation: p.meaning,
            }))
          : [{ phrase: cleanExpr, translation: primaryMeaning }];

      const fullZh = contextZh || primaryMeaning;
      const candidateZhHighlight =
        alignedZh ||
        (lookup?.zhHighlight && fullZh.includes(lookup.zhHighlight) ? lookup.zhHighlight : '');
      const validZhHighlight =
        candidateZhHighlight && fullZh.includes(candidateZhHighlight)
          ? candidateZhHighlight
          : primaryMeaning && fullZh.includes(primaryMeaning)
          ? primaryMeaning
          : undefined;

      return {
        phoneticUs: lookup?.phoneticUs || '',
        phoneticUk: lookup?.phoneticUk || '',
        partOfSpeech: lookup?.partOfSpeech || (isPhrase ? '短语 / phrase' : '单词 / word'),
        chineseMeaning: primaryMeaning,
        englishDefinition: primaryEnDef,
        nuance: lookup?.contextualMeaning
          ? `在例句语境中表示“${lookup.contextualMeaning}”，非常适合日常口语直接复用。`
          : '从真实英语例句中划选收藏的地道表达，已自动加入艾宾浩斯复习计划。',
        collocations,
        fullZh,
        validZhHighlight,
      };
    };

    // 1. Check prefetched / already-resolved lookup synchronously for 0ms instant collect
    const immediateLookup =
      existingLookup || getCachedWordLookup(cleanExpr, contextEn, contextZh) || null;
    const immediateAlignedZh =
      context?.zhHighlight?.trim() ||
      (immediateLookup?.zhHighlight && contextZh.includes(immediateLookup.zhHighlight)
        ? immediateLookup.zhHighlight.trim()
        : '');
    const initialFields = buildEnrichedFields(immediateLookup, immediateAlignedZh);

    const cardId = `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newCard: ExpressionCard = {
      id: cardId,
      expression: cleanExpr,
      phoneticUs: initialFields.phoneticUs,
      phoneticUk: initialFields.phoneticUk,
      partOfSpeech: initialFields.partOfSpeech,
      chineseMeaning: initialFields.chineseMeaning,
      englishDefinition: initialFields.englishDefinition,
      register: '日常生活',
      level: 'B2',
      nuance: initialFields.nuance,
      collocations: initialFields.collocations,
      examples: contextEn
        ? [
            {
              scene: formatCollectedSceneTag(context?.scene),
              scenarioDescription: context?.scenarioDescription || '',
              en: contextEn,
              zh: initialFields.fullZh,
              zhHighlight: initialFields.validZhHighlight,
            },
          ]
        : [],
      memoryHook: '',
      sentencePrompt: `请在日常对话中用 "${cleanExpr}" 造一个句子。`,
      sentenceScenarios: [],
      userSentences: [],
      tags: ['日常生活'],
      starred: true,
      createdAt: today,
      repetition: 0,
      intervalDays: 1,
      easeFactor: 2.5,
      nextReviewDate: today,
      lastReviewedAt: null,
      reviewHistory: [],
      masteryStage: 'new',
    };

    // Immediately persist & confirm so the user sees zero wait
    handleAddCard(newCard);
    setSyncToast(`已收藏「${cleanExpr}」到你的复习词库`);

    // 2. If dictionary details or Chinese highlight weren't ready yet, enrich silently in background
    const needsLookup = !immediateLookup;
    const needsAlign = Boolean(contextEn && contextZh && !initialFields.validZhHighlight);
    if (needsLookup || needsAlign) {
      const userSnapshot = currentUser;
      void (async () => {
        try {
          const resolvedLookup = immediateLookup
            ? immediateLookup
            : await lookupWordWithCache(
                cleanExpr,
                contextEn || undefined,
                contextZh || undefined
              ).catch(() => null);

          let resolvedAlignedZh =
            immediateAlignedZh ||
            (resolvedLookup?.zhHighlight && contextZh.includes(resolvedLookup.zhHighlight)
              ? resolvedLookup.zhHighlight.trim()
              : '');

          if (!resolvedAlignedZh && contextEn && contextZh) {
            if (context?.alignedZhPromise) {
              resolvedAlignedZh = await context.alignedZhPromise.catch(() => '');
            } else {
              resolvedAlignedZh = await postJson<{ zhHighlight?: string }>(
                '/api/align-highlight',
                {
                  expression: cleanExpr,
                  en: contextEn,
                  zh: contextZh,
                }
              )
                .then((res) =>
                  typeof res?.zhHighlight === 'string' ? res.zhHighlight.trim() : ''
                )
                .catch(() => '');
            }
          }

          const enriched = buildEnrichedFields(resolvedLookup, resolvedAlignedZh);
          let syncedCloud = false;

          setCards((prev) => {
            if (!prev.some((c) => c.id === cardId)) return prev;
            return prev.map((c) => {
              if (c.id !== cardId) return c;
              const nextExamples =
                c.examples.length > 0
                  ? c.examples.map((eg, idx) =>
                      idx === 0
                        ? {
                            ...eg,
                            zh: eg.zh || enriched.fullZh,
                            zhHighlight: eg.zhHighlight || enriched.validZhHighlight,
                          }
                        : eg
                    )
                  : c.examples;

              const merged: ExpressionCard = {
                ...c,
                phoneticUs: c.phoneticUs || enriched.phoneticUs,
                phoneticUk: c.phoneticUk || enriched.phoneticUk,
                partOfSpeech:
                  c.partOfSpeech === '单词 / word' || c.partOfSpeech === '短语 / phrase'
                    ? enriched.partOfSpeech
                    : c.partOfSpeech,
                chineseMeaning:
                  c.chineseMeaning === '例句划选收藏表达'
                    ? enriched.chineseMeaning
                    : c.chineseMeaning,
                englishDefinition:
                  c.englishDefinition?.startsWith('Useful English ')
                    ? enriched.englishDefinition
                    : c.englishDefinition,
                nuance:
                  c.nuance.startsWith('从真实英语例句中划选收藏')
                    ? enriched.nuance
                    : c.nuance,
                collocations:
                  c.collocations.length <= 1 &&
                  c.collocations[0]?.phrase === cleanExpr
                    ? enriched.collocations
                    : c.collocations,
                examples: nextExamples,
              };
              if (userSnapshot && !syncedCloud) {
                syncedCloud = true;
                queueMicrotask(() => {
                  updateCloudCard(merged).catch((err) =>
                    console.warn('Cloud card enrich sync warning:', err)
                  );
                });
              }
              return merged;
            });
          });
        } catch {
          // non-fatal background enrichment failure
        }
      })();
    }

    return {
      expression: cleanExpr,
      chineseMeaning: initialFields.chineseMeaning,
    };
  };

  const handleUncollectExpressionFromSentence = (rawExpr: string) => {
    const norm = normalizeEnglishPhrase(rawExpr);
    if (!norm) return;

    const matchingCards = cards.filter(
      (c) => normalizeEnglishPhrase(c.expression) === norm
    );
    if (matchingCards.length === 0) return;

    for (const card of matchingCards) {
      handleDeleteCard(card.id);
    }
    setSyncToast(`已取消收藏「${matchingCards[0].expression}」`);
  };

  const handlePracticeCardNow = (cardId: string) => {
    setActiveDetailCardId(null);
    setPriorityReviewCardId(cardId);
    setCurrentTab('review');
  };

  if (isAdminViewOpen) {
    return (
      <AdminAnalyticsDashboard
        token={adminToken}
        onTokenChange={setAdminToken}
        onExit={handleExitAdmin}
      />
    );
  }

  const handleUpdateReviewGoals = (nextGoals: ReviewGoals) => {
    const saved = saveReviewGoals(nextGoals);
    setReviewGoals(saved);
  };

  return (
    <div className="min-h-screen bg-[#FAF6F0] dark:bg-stone-950 text-stone-900 dark:text-stone-100 flex flex-col font-sans transition-colors selection:bg-amber-500/20 selection:text-amber-900 dark:selection:text-amber-200">
      {/* Top Navbar */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={setCurrentTab}
        cards={cards}
        streak={displayStreak}
        user={currentUser}
        quota={quota}
        reviewGoals={reviewGoals}
        onUpdateReviewGoals={handleUpdateReviewGoals}
        onOpenAuth={(mode) => {
          setAuthNotice(null);
          setAuthModalMode(mode || 'login');
          setIsAuthModalOpen(true);
        }}
        onOpenCreditPack={openCreditPackModal}
        onUserUpdated={(updated) => setCurrentUser(updated)}
        onLogout={handleLogout}
        onOpenAdmin={handleOpenAdmin}
      />

      {/* Brief Sync Toast */}
      {syncToast && (
        <div className="max-w-6xl w-full mx-auto px-4 sm:px-6 pt-3">
          <div className="px-4 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-emerald-800 dark:text-emerald-200 text-xs flex items-center justify-between gap-3">
            <div className="flex items-center space-x-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>{syncToast}</span>
            </div>
            <button
              type="button"
              onClick={() => setSyncToast(null)}
              className="p-0.5 text-emerald-600 hover:text-emerald-900 dark:text-emerald-400 cursor-pointer"
              aria-label="关闭提示"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content Viewport */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {currentTab === 'review' && (
          <ReviewSession
            cards={cards}
            onUpdateCard={handleUpdateCard}
            onSaveSentence={handleSaveSentence}
            onCollectExpression={handleCollectExpressionFromSentence}
            onUncollectExpression={handleUncollectExpressionFromSentence}
            onNavigateToAdd={() => setCurrentTab('add')}
            streak={displayStreak}
            quota={quota}
            onOpenAuth={(mode) => {
              setAuthNotice(null);
              setAuthModalMode(mode || 'register');
              setIsAuthModalOpen(true);
            }}
            onOpenCreditPack={openCreditPackModal}
            priorityCardId={priorityReviewCardId}
            onPriorityCardConsumed={() => setPriorityReviewCardId(null)}
            reviewGoals={reviewGoals}
          />
        )}

        {currentTab === 'library' && (
          <CardsLibrary
            cards={cards}
            quota={quota}
            onSelectCard={(c) => setActiveDetailCardId(c.id)}
            onDeleteCard={handleDeleteCard}
            onRemoveStarterCards={handleRemoveStarterCards}
            onRestoreCards={handleRestoreCards}
            onLoadStarterCards={handleLoadStarterCards}
            onImportCards={handleImportCards}
            onNavigateToAdd={() => setCurrentTab('add')}
            onOpenAuth={(mode) => {
              setAuthNotice(null);
              setAuthModalMode(mode || 'register');
              setIsAuthModalOpen(true);
            }}
            onOpenCreditPack={openCreditPackModal}
          />
        )}

        {currentTab === 'add' && (
          <AddExpressionView
            existingCards={cards}
            quota={quota}
            onAddCard={handleAddCard}
            onCollectExpression={handleCollectExpressionFromSentence}
            onUncollectExpression={handleUncollectExpressionFromSentence}
            onOpenExistingCard={(card) => setActiveDetailCardId(card.id)}
            onPracticeCard={handlePracticeCardNow}
            onOpenAuth={(mode) => {
              setAuthNotice(null);
              setAuthModalMode(mode || 'register');
              setIsAuthModalOpen(true);
            }}
            onOpenCreditPack={openCreditPackModal}
          />
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-[#EAE2D6] dark:border-stone-800/80 py-6 px-4 bg-[#FFFEFA]/80 dark:bg-stone-900/70 text-center text-xs text-stone-500 dark:text-stone-400">
        <div className="max-w-6xl mx-auto flex items-center justify-center">
          <div className="flex items-center space-x-2">
            <span className="font-serif font-bold text-stone-800 dark:text-stone-200 tracking-tight">
              PhraseFolio
            </span>
            <span>· 积累地道表达 · 地道生活语境与艾宾浩斯智能复习</span>
            {currentUser && (
              <span className="hidden sm:inline-flex items-center space-x-1 text-emerald-700 dark:text-emerald-400">
                <Cloud className="w-3 h-3" />
                <span>云端同步</span>
              </span>
            )}
          </div>
        </div>
      </footer>

      {/* Card Detail Modal */}
      {activeDetailCard && (
        <CardDetailModal
          card={activeDetailCard}
          onClose={() => setActiveDetailCardId(null)}
          onNavigateToReview={() => handlePracticeCardNow(activeDetailCard.id)}
          onUpdateCard={handleUpdateCard}
          collectedVocab={collectedVocab}
          onCollectExpression={handleCollectExpressionFromSentence}
          onUncollectExpression={handleUncollectExpressionFromSentence}
        />
      )}

      {/* User Login & Closed-Beta Invite Registration Modal */}
      <AuthModal
        isOpen={isAuthModalOpen}
        onClose={() => {
          setIsAuthModalOpen(false);
          setAuthNotice(null);
        }}
        onAuthSuccess={handleAuthSuccess}
        initialMode={authModalMode}
        noticeMessage={authNotice}
      />

      {/* Permanent AI Credit Pack & Self-Service Redemption Modal */}
      <CreditPackModal
        isOpen={isCreditPackModalOpen}
        onClose={() => {
          setIsCreditPackModalOpen(false);
          setCreditPackReason(null);
        }}
        user={currentUser}
        quota={quota}
        reasonMessage={creditPackReason}
        onRedeemSuccess={(creditsAdded) => {
          setSyncToast(`永久额度包兑换成功：+${creditsAdded} 次 AI 额度已到账！`);
        }}
      />
    </div>
  );
}
