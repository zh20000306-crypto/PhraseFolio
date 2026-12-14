import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Volume2, Copy, Check, RefreshCw } from 'lucide-react';
import {
  CollectSentenceContext,
  CollectedVocabItem,
  DictionaryLookupResult,
} from '../types/card';
import { prefetchEnglishAudio, speakEnglish } from '../utils/audio';
import { postJson } from '../utils/api';
import {
  buildChineseHighlightSegments,
  hasLocalChineseMeaningMatch,
  matchEnglishPhraseIndices,
  normalizeEnglishPhrase,
  readZhAlignCache,
  tokenizeEnglishSentence,
  writeZhAlignCache,
} from '../utils/highlightMatcher';
import { WordDictionaryPopover } from './WordDictionaryPopover';
import {
  getCachedWordLookup,
  lookupWordWithCache,
} from '../utils/wordLookup';

interface InteractiveExampleSentenceProps {
  sentence: string;
  translation?: string;
  zhHighlight?: string;
  expression?: string;
  targetChineseMeaning?: string;
  targetCollocationHints?: string[];
  sceneTag?: string;
  metaLabel?: string;
  headerActions?: React.ReactNode;
  scenarioDescription?: string;
  collectedVocab?: CollectedVocabItem[];
  onCollectExpression?: (
    expr: string,
    context?: CollectSentenceContext,
    lookupData?: DictionaryLookupResult | null
  ) => Promise<CollectedVocabItem | void> | CollectedVocabItem | void;
  onUncollectExpression?: (expr: string) => Promise<void> | void;
  onCopy?: () => void;
  isCopied?: boolean;
}

export const InteractiveExampleSentence: React.FC<InteractiveExampleSentenceProps> = ({
  sentence,
  translation,
  zhHighlight,
  expression,
  targetChineseMeaning,
  targetCollocationHints = [],
  sceneTag,
  metaLabel,
  headerActions,
  scenarioDescription,
  collectedVocab = [],
  onCollectExpression,
  onUncollectExpression,
  onCopy,
  isCopied = false,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const wordRefs = useRef<Record<number, HTMLSpanElement | null>>({});

  // Selected word index range (inclusive)
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [toolbarPos, setToolbarPos] = useState<{
    left: number;
    top: number;
  } | null>(null);

  // Dragging state: direct drag across words OR dragging left/right blue handles
  const dragModeRef = useRef<'none' | 'range' | 'handle-start' | 'handle-end'>('none');
  const dragAnchorRef = useRef<number>(0);

  // Dictionary popover state (opened on clicking "释义")
  const [lookupWord, setLookupWord] = useState<string | null>(null);

  // Local optimistic collected items so newly saved words highlight immediately in both EN & ZH
  const [localCollected, setLocalCollected] = useState<CollectedVocabItem[]>([]);
  const [isCollecting, setIsCollecting] = useState(false);

  const { tokens, wordTokens } = useMemo(() => tokenizeEnglishSentence(sentence), [sentence]);

  // Combined collected vocabulary lookup (normalized expression -> item)
  const allCollectedItems = useMemo(() => {
    const map = new Map<string, CollectedVocabItem>();
    for (const item of collectedVocab) {
      const norm = normalizeEnglishPhrase(item.expression);
      if (norm) map.set(norm, item);
    }
    for (const item of localCollected) {
      const norm = normalizeEnglishPhrase(item.expression);
      if (norm) {
        const prev = map.get(norm);
        map.set(norm, {
          expression: item.expression,
          chineseMeaning: item.chineseMeaning || prev?.chineseMeaning,
        });
      }
    }
    return map;
  }, [collectedVocab, localCollected]);

  // 1. Target core expression English indices (Deep Warm Amber bold)
  const targetWordIndices = useMemo(() => {
    if (!expression) return new Set<number>();
    return matchEnglishPhraseIndices(wordTokens, expression, true);
  }, [wordTokens, expression]);

  // 2. Collected vocabulary English indices (Warm Botanical Teal bold) + spans + matched items
  const { collectedWordIndices, collectedSpans, matchedCollectedItems } = useMemo(() => {
    const indices = new Set<number>();
    const spans: Array<{ start: number; end: number; expression: string; norm: string }> = [];
    const matchedItems: Array<{ norm: string; expression: string; chineseMeaning?: string }> = [];
    const mainExprNorm = expression ? normalizeEnglishPhrase(expression) : '';

    // Sort longest phrase first for clean non-overlapping phrase matching
    const sortedEntries = Array.from(allCollectedItems.entries()).sort(
      (a, b) => b[0].split(' ').length - a[0].split(' ').length
    );

    for (const [norm, item] of sortedEntries) {
      if (!norm) continue;
      // Core expression keeps Deep Warm Amber priority
      if (mainExprNorm && norm === mainExprNorm) continue;

      const matched = matchEnglishPhraseIndices(wordTokens, item.expression, true);
      if (matched.size === 0) continue;

      const sortedIdx = Array.from(matched)
        .filter((wIdx) => !targetWordIndices.has(wIdx))
        .sort((a, b) => a - b);

      if (sortedIdx.length === 0) continue;

      // Group contiguous indices into spans so multi-word & inflected collected phrases can be uncollected cleanly
      let spanStart = sortedIdx[0];
      let spanPrev = sortedIdx[0];
      for (let i = 1; i <= sortedIdx.length; i++) {
        const cur = sortedIdx[i];
        if (cur !== spanPrev + 1) {
          spans.push({ start: spanStart, end: spanPrev, expression: item.expression, norm });
          if (cur !== undefined) {
            spanStart = cur;
            spanPrev = cur;
          }
        } else {
          spanPrev = cur;
        }
      }

      sortedIdx.forEach((wIdx) => {
        indices.add(wIdx);
      });

      matchedItems.push({
        norm,
        expression: item.expression,
        chineseMeaning: item.chineseMeaning,
      });
    }

    return {
      collectedWordIndices: indices,
      collectedSpans: spans,
      matchedCollectedItems: matchedItems,
    };
  }, [wordTokens, allCollectedItems, expression, targetWordIndices]);

  // Auto-aligned zhHighlight fallback for paraphrased translations on existing cards
  const alignCacheKey =
    expression && translation
      ? `${normalizeEnglishPhrase(expression)}:::${translation.trim()}`
      : '';
  const [resolvedZhHighlight, setResolvedZhHighlight] = useState<string>(() => {
    if (zhHighlight) return zhHighlight;
    if (!alignCacheKey) return '';
    return readZhAlignCache(alignCacheKey) || '';
  });

  useEffect(() => {
    if (zhHighlight) {
      setResolvedZhHighlight(zhHighlight);
      return;
    }
    if (!alignCacheKey) {
      setResolvedZhHighlight('');
      return;
    }
    const cached = readZhAlignCache(alignCacheKey);
    setResolvedZhHighlight(cached || '');
  }, [zhHighlight, alignCacheKey]);

  const effectiveZhHighlight = zhHighlight || resolvedZhHighlight;

  // Auto-aligned Chinese highlights for collected words/phrases matched in this sentence
  const [resolvedCollectedZhMap, setResolvedCollectedZhMap] = useState<Record<string, string>>({});
  const inFlightAlignKeysRef = useRef<Set<string>>(new Set());

  const alignExpressionInSentence = useCallback(
    async (expr: string): Promise<string> => {
      if (!expr || !translation) return '';
      const norm = normalizeEnglishPhrase(expr);
      if (!norm) return '';
      const key = `${norm}:::${translation.trim()}`;
      const cached = readZhAlignCache(key);
      if (cached !== undefined) {
        if (cached) {
          setResolvedCollectedZhMap((prev) => (prev[key] === cached ? prev : { ...prev, [key]: cached }));
        }
        return cached;
      }
      if (inFlightAlignKeysRef.current.has(key)) return '';
      inFlightAlignKeysRef.current.add(key);

      try {
        const res = await postJson<{ zhHighlight?: string }>('/api/align-highlight', {
          expression: expr,
          en: sentence,
          zh: translation,
        });
        const matched = typeof res?.zhHighlight === 'string' ? res.zhHighlight.trim() : '';
        writeZhAlignCache(key, matched);
        if (matched) {
          setResolvedCollectedZhMap((prev) => ({ ...prev, [key]: matched }));
        }
        return matched;
      } catch {
        return '';
      } finally {
        inFlightAlignKeysRef.current.delete(key);
      }
    },
    [sentence, translation]
  );

  // Align any collected vocabulary in this sentence whose dictionary meaning doesn't appear verbatim in the Chinese translation
  useEffect(() => {
    if (!translation || matchedCollectedItems.length === 0) return;

    const trimmedZh = translation.trim();
    for (const item of matchedCollectedItems) {
      const key = `${item.norm}:::${trimmedZh}`;
      const cached = readZhAlignCache(key);
      if (cached !== undefined) {
        if (cached && resolvedCollectedZhMap[key] !== cached) {
          setResolvedCollectedZhMap((prev) => ({ ...prev, [key]: cached }));
        }
        continue;
      }
      // If dictionary meaning already matches verbatim in translation, no need to call alignment API
      if (hasLocalChineseMeaningMatch(translation, item.chineseMeaning)) {
        continue;
      }
      alignExpressionInSentence(item.expression);
    }
  }, [translation, matchedCollectedItems, resolvedCollectedZhMap, alignExpressionInSentence]);

  const { explicitCollectedHighlights, fallbackCollectedMeanings } = useMemo(() => {
    const explicitList: string[] = [];
    const fallbackList: string[] = [];
    if (!translation) {
      return { explicitCollectedHighlights: explicitList, fallbackCollectedMeanings: fallbackList };
    }
    const trimmedZh = translation.trim();
    for (const item of matchedCollectedItems) {
      const key = `${item.norm}:::${trimmedZh}`;
      const aligned = resolvedCollectedZhMap[key] || readZhAlignCache(key) || '';
      if (aligned && translation.includes(aligned)) {
        explicitList.push(aligned);
      } else if (item.chineseMeaning) {
        fallbackList.push(item.chineseMeaning);
      }
    }
    return {
      explicitCollectedHighlights: explicitList,
      fallbackCollectedMeanings: fallbackList,
    };
  }, [translation, matchedCollectedItems, resolvedCollectedZhMap]);

  // 3. Synchronized Chinese translation segments (Deep Warm Amber for core, Warm Teal for collected)
  const { segments: chineseSegments, hasTargetMatch } = useMemo(() => {
    if (!translation) return { segments: [], hasTargetMatch: false };
    return buildChineseHighlightSegments(translation, {
      zhHighlight: effectiveZhHighlight,
      targetChineseMeaning,
      extraTargetHints: targetCollocationHints,
      explicitCollectedHighlights,
      matchedCollectedMeanings: fallbackCollectedMeanings,
    });
  }, [
    translation,
    effectiveZhHighlight,
    targetChineseMeaning,
    targetCollocationHints,
    explicitCollectedHighlights,
    fallbackCollectedMeanings,
  ]);

  // If an older/paraphrased example has no local Chinese match for the core expression, silently align once
  useEffect(() => {
    if (!expression || !translation || effectiveZhHighlight || hasTargetMatch || !alignCacheKey) {
      return;
    }
    if (readZhAlignCache(alignCacheKey) !== undefined) {
      return;
    }

    let cancelled = false;
    postJson<{ zhHighlight?: string }>('/api/align-highlight', {
      expression,
      en: sentence,
      zh: translation,
    })
      .then((res) => {
        if (cancelled) return;
        const matched = typeof res?.zhHighlight === 'string' ? res.zhHighlight.trim() : '';
        writeZhAlignCache(alignCacheKey, matched);
        if (matched) {
          setResolvedZhHighlight(matched);
        }
      })
      .catch(() => {
        // silent fallback
      });

    return () => {
      cancelled = true;
    };
  }, [expression, sentence, translation, effectiveZhHighlight, hasTargetMatch, alignCacheKey]);

  // Extract selected substring cleanly
  const selectedText = useMemo(() => {
    if (!selection) return '';
    const startTokenIdx = tokens.findIndex((t) => t.wordIndex === selection.start);
    const endTokenIdx = tokens.findIndex((t) => t.wordIndex === selection.end);
    if (startTokenIdx === -1 || endTokenIdx === -1 || endTokenIdx < startTokenIdx) return '';
    return tokens
      .slice(startTokenIdx, endTokenIdx + 1)
      .map((t) => t.text)
      .join('')
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '')
      .replace(/\s+/g, ' ');
  }, [selection, tokens]);

  const isSelectedPhrase = selection ? selection.end > selection.start : false;
  const selectedNorm = selectedText ? normalizeEnglishPhrase(selectedText) : '';
  const mainExprNorm = expression ? normalizeEnglishPhrase(expression) : '';

  const isSelectedCoreExpression = useMemo(() => {
    if (!selection || !expression || !selectedNorm) return false;
    if (mainExprNorm && selectedNorm === mainExprNorm) return true;
    if (targetWordIndices.size > 0) {
      let allInTarget = true;
      for (let i = selection.start; i <= selection.end; i++) {
        if (!targetWordIndices.has(i)) {
          allInTarget = false;
          break;
        }
      }
      if (allInTarget && selection.end - selection.start + 1 === targetWordIndices.size) {
        return true;
      }
    }
    return false;
  }, [selection, expression, selectedNorm, mainExprNorm, targetWordIndices]);

  const selectedCollectedItem = useMemo<CollectedVocabItem | null>(() => {
    if (!selection || !selectedNorm || isSelectedCoreExpression) return null;
    const exact = allCollectedItems.get(selectedNorm);
    if (exact) return exact;
    const spanMatch = collectedSpans.find(
      (s) => s.start === selection.start && s.end === selection.end
    );
    if (spanMatch) {
      return allCollectedItems.get(spanMatch.norm) || { expression: spanMatch.expression };
    }
    return null;
  }, [selection, selectedNorm, isSelectedCoreExpression, allCollectedItems, collectedSpans]);

  const isSelectedCollected = Boolean(selectedCollectedItem);

  // Reset selection and silently pre-warm sentence audio across all pages
  useEffect(() => {
    setSelection(null);
    setLookupWord(null);
    if (sentence) {
      prefetchEnglishAudio(sentence, 'us', 'high');
    }
  }, [sentence]);

  // Silently pre-warm free audio only for selected word/phrase; dictionary lookup runs only when explicitly opened to avoid draining AI credits
  useEffect(() => {
    if (!selectedText) return;
    const timer = window.setTimeout(() => {
      prefetchEnglishAudio(selectedText, 'us', 'high');
    }, 120);
    return () => window.clearTimeout(timer);
  }, [selectedText]);

  // Position the dark floating toolbar above the selected word(s)
  const updateToolbarPosition = useCallback(() => {
    if (!selection || !containerRef.current) {
      setToolbarPos(null);
      return;
    }

    const startEl = wordRefs.current[selection.start];
    const endEl = wordRefs.current[selection.end];
    if (!startEl || !endEl) return;

    const containerRect = containerRef.current.getBoundingClientRect();
    const startRect = startEl.getBoundingClientRect();
    const endRect = endEl.getBoundingClientRect();

    const selLeft = Math.min(startRect.left, endRect.left) - containerRect.left;
    const selRight = Math.max(startRect.right, endRect.right) - containerRect.left;
    const selTop = Math.min(startRect.top, endRect.top) - containerRect.top;
    const selBottom = Math.max(startRect.bottom, endRect.bottom) - containerRect.top;

    const toolbarWidth = toolbarRef.current?.offsetWidth || 256;
    const toolbarHeight = toolbarRef.current?.offsetHeight || 44;

    const idealLeft = (selLeft + selRight) / 2 - toolbarWidth / 2;
    const maxLeft = Math.max(8, containerRect.width - toolbarWidth - 8);
    const clampedLeft = Math.min(Math.max(8, idealLeft), maxLeft);

    const topAbove = selTop - toolbarHeight - 14;
    const finalTop = topAbove >= 4 ? topAbove : selBottom + 14;

    setToolbarPos({ left: clampedLeft, top: finalTop });
  }, [selection]);

  useEffect(() => {
    updateToolbarPosition();
    const raf = requestAnimationFrame(updateToolbarPosition);
    window.addEventListener('resize', updateToolbarPosition);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', updateToolbarPosition);
    };
  }, [updateToolbarPosition, selectedText, isSelectedCollected]);

  // Dismiss selection on outside click or Escape
  useEffect(() => {
    if (!selection) return;
    const handleOutside = (e: PointerEvent) => {
      if (lookupWord) return;
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setSelection(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !lookupWord) {
        setSelection(null);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selection, lookupWord]);

  const findWordIndexFromPoint = useCallback((clientX: number, clientY: number): number | null => {
    const el = document.elementFromPoint(clientX, clientY);
    const wordEl = el?.closest?.('[data-word-idx]') as HTMLElement | null;
    if (wordEl && containerRef.current?.contains(wordEl)) {
      const idx = Number(wordEl.dataset.wordIdx);
      if (!Number.isNaN(idx)) return idx;
    }

    let bestIdx: number | null = null;
    let bestDist = Infinity;
    for (const [k, span] of Object.entries(wordRefs.current)) {
      if (!span) continue;
      const rect = span.getBoundingClientRect();
      const dy = Math.abs(clientY - (rect.top + rect.height / 2));
      if (dy > rect.height * 1.4) continue;
      const dx =
        clientX < rect.left
          ? rect.left - clientX
          : clientX > rect.right
          ? clientX - rect.right
          : 0;
      const dist = dx + dy * 2;
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = Number(k);
      }
    }
    return bestIdx;
  }, []);

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const mode = dragModeRef.current;
      if (mode === 'none') return;

      const idx = findWordIndexFromPoint(e.clientX, e.clientY);
      if (idx === null) return;

      if (mode === 'range') {
        const anchor = dragAnchorRef.current;
        setSelection({
          start: Math.min(anchor, idx),
          end: Math.max(anchor, idx),
        });
      } else if (mode === 'handle-start') {
        setSelection((prev) => {
          if (!prev) return prev;
          return {
            start: Math.min(idx, prev.end),
            end: Math.max(idx, prev.end),
          };
        });
      } else if (mode === 'handle-end') {
        setSelection((prev) => {
          if (!prev) return prev;
          return {
            start: Math.min(prev.start, idx),
            end: Math.max(prev.start, idx),
          };
        });
      }
    };

    const handlePointerUp = () => {
      dragModeRef.current = 'none';
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [findWordIndexFromPoint]);

  const handleWordPointerDown = (e: React.PointerEvent, wordIdx: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setLookupWord(null);

    if (selection && selection.start === wordIdx && selection.end === wordIdx) {
      dragModeRef.current = 'range';
      dragAnchorRef.current = wordIdx;
      return;
    }

    dragModeRef.current = 'range';
    dragAnchorRef.current = wordIdx;

    // If tapping a word inside a collected multi-word phrase, select the full collected span so 取消收藏 is 1 tap
    const collectedSpan = collectedSpans.find(
      (s) => wordIdx >= s.start && wordIdx <= s.end && s.end > s.start
    );
    if (collectedSpan) {
      setSelection({ start: collectedSpan.start, end: collectedSpan.end });
      return;
    }

    setSelection({ start: wordIdx, end: wordIdx });
  };

  const handleDragHandlePointerDown = (
    e: React.PointerEvent,
    side: 'handle-start' | 'handle-end'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    dragModeRef.current = side;
  };

  const handleOpenLookup = () => {
    if (!selectedText) return;
    setLookupWord(selectedText);
  };

  const handleCollect = async (
    targetExpr?: string,
    lookupData?: DictionaryLookupResult | null
  ) => {
    const expr = (targetExpr || selectedText).trim();
    if (!expr || isCollecting) return;
    const norm = normalizeEnglishPhrase(expr);
    if (!norm || allCollectedItems.has(norm)) return;

    const cachedLookup =
      lookupData || getCachedWordLookup(expr, sentence, translation) || null;
    const alignKey = translation ? `${norm}:::${translation.trim()}` : '';
    const immediateAligned =
      (cachedLookup?.zhHighlight && translation?.includes(cachedLookup.zhHighlight)
        ? cachedLookup.zhHighlight
        : '') ||
      (alignKey ? readZhAlignCache(alignKey) || '' : '');

    if (immediateAligned && alignKey) {
      setResolvedCollectedZhMap((prev) =>
        prev[alignKey] === immediateAligned ? prev : { ...prev, [alignKey]: immediateAligned }
      );
    }

    // Optimistic local state so EN word highlights warm teal in <10ms
    const immediateMeaning =
      cachedLookup?.contextualMeaning || cachedLookup?.definitions?.[0]?.meaning;
    setLocalCollected((prev) => {
      if (prev.some((item) => normalizeEnglishPhrase(item.expression) === norm)) {
        return prev;
      }
      return [...prev, { expression: expr, chineseMeaning: immediateMeaning }];
    });

    // Background bilingual highlight alignment (never blocks collection button or UI)
    const alignPromise: Promise<string> = !translation
      ? Promise.resolve('')
      : immediateAligned
      ? Promise.resolve(immediateAligned)
      : lookupWordWithCache(expr, sentence, translation)
          .then((res) => {
            const fromLookup =
              typeof res?.zhHighlight === 'string' && translation.includes(res.zhHighlight)
                ? res.zhHighlight.trim()
                : '';
            if (fromLookup && alignKey) {
              writeZhAlignCache(alignKey, fromLookup);
              setResolvedCollectedZhMap((prev) => ({ ...prev, [alignKey]: fromLookup }));
              return fromLookup;
            }
            if (hasLocalChineseMeaningMatch(translation, res?.contextualMeaning)) {
              return '';
            }
            return alignExpressionInSentence(expr);
          })
          .catch(() => alignExpressionInSentence(expr));

    const collectContext: CollectSentenceContext = {
      en: sentence,
      zh: translation,
      zhHighlight: immediateAligned || undefined,
      alignedZhPromise: alignPromise,
      scene: sceneTag,
      scenarioDescription,
      sourceExpression: expression,
    };

    if (onCollectExpression) {
      try {
        await onCollectExpression(expr, collectContext, cachedLookup);
      } catch (err) {
        console.warn('Collect expression warning:', err);
      }
    }
  };

  const handleUncollect = async (targetExpr?: string, dismissSelection = true) => {
    if (isCollecting) return;
    const canonicalExpr = targetExpr
      ? (() => {
          const norm = normalizeEnglishPhrase(targetExpr);
          if (selectedNorm && norm === selectedNorm && selectedCollectedItem) {
            return selectedCollectedItem.expression;
          }
          return allCollectedItems.get(norm)?.expression || targetExpr;
        })()
      : selectedCollectedItem?.expression || selectedText;

    const norm = normalizeEnglishPhrase(canonicalExpr);
    if (!norm) return;

    setIsCollecting(true);
    try {
      setLocalCollected((prev) =>
        prev.filter((item) => normalizeEnglishPhrase(item.expression) !== norm)
      );
      if (onUncollectExpression) {
        await onUncollectExpression(canonicalExpr);
      }
      if (dismissSelection) {
        setSelection(null);
      }
    } finally {
      setIsCollecting(false);
    }
  };

  const getLookupAnchorRect = useCallback((): DOMRect | null => {
    if (selection) {
      const startEl = wordRefs.current[selection.start];
      const endEl = wordRefs.current[selection.end];
      if (startEl && endEl) {
        const s = startEl.getBoundingClientRect();
        const e = endEl.getBoundingClientRect();
        const left = Math.min(s.left, e.left);
        const top = Math.min(s.top, e.top);
        const right = Math.max(s.right, e.right);
        const bottom = Math.max(s.bottom, e.bottom);
        return new DOMRect(left, top, right - left, bottom - top);
      }
    }
    return containerRef.current?.getBoundingClientRect() || null;
  }, [selection]);

  return (
    <div
      ref={containerRef}
      onClick={(e) => {
        if (e.target === e.currentTarget) setSelection(null);
      }}
      className="p-4 sm:p-5 rounded-2xl border bg-[#FAF6F0] dark:bg-stone-800/40 border-[#EAE2D6] dark:border-stone-800 transition-colors space-y-2.5 relative"
    >
      {/* Floating Dark Selection Action Pill */}
      {selection && selectedText && !lookupWord && (
        <div
          ref={toolbarRef}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          style={
            toolbarPos
              ? { left: `${toolbarPos.left}px`, top: `${toolbarPos.top}px` }
              : { visibility: 'hidden', left: 0, top: 0 }
          }
          className="absolute z-30 flex items-center gap-2 pl-2.5 pr-1.5 py-1.5 rounded-full bg-[#1B222C] text-white shadow-xl shadow-stone-950/25 border border-white/10 animate-in fade-in zoom-in-95 duration-150 select-none max-w-[calc(100%-16px)]"
        >
          <span className="px-2 py-0.5 rounded-full bg-white/14 text-stone-200 text-[11px] font-medium whitespace-nowrap shrink-0">
            {isSelectedPhrase ? '短语' : '单词'}
          </span>

          <span className="text-[13px] font-semibold tracking-tight text-white truncate max-w-[130px] sm:max-w-[180px]">
            {selectedText}
          </span>

          <span className="w-px h-4 bg-white/20 shrink-0" />

          <button
            type="button"
            onClick={handleOpenLookup}
            className="px-2 py-1 text-[13px] font-medium text-stone-100 hover:text-amber-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            释义
          </button>

          {isSelectedCoreExpression ? (
            <span className="px-3 py-1 rounded-full text-[12px] font-medium bg-amber-500/20 text-amber-300 whitespace-nowrap shrink-0">
              当前表达
            </span>
          ) : (
            <button
              type="button"
              onClick={() => (isSelectedCollected ? handleUncollect() : handleCollect())}
              disabled={isCollecting}
              className={`px-3.5 py-1 rounded-full text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 flex items-center space-x-1 cursor-pointer disabled:opacity-60 ${
                isSelectedCollected
                  ? 'bg-rose-500/25 hover:bg-rose-500/40 text-rose-200 hover:text-white'
                  : 'bg-white/15 hover:bg-white/25 text-white'
              }`}
            >
              {isCollecting ? (
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <span>{isSelectedCollected ? '取消收藏' : '收藏'}</span>
              )}
            </button>
          )}
        </div>
      )}

      {/* Top Header Row with Scene Tag and Utility Buttons */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center space-x-2 min-w-0">
          {sceneTag && (
            <span className="text-xs font-semibold px-2.5 py-1 rounded-md bg-[#F6EBDA] dark:bg-amber-950/60 text-[#8A4B0F] dark:text-amber-300 border border-amber-200/70 dark:border-amber-900/60 truncate">
              {sceneTag}
            </span>
          )}
          {metaLabel && (
            <span className="text-[11px] font-mono text-stone-400 dark:text-stone-500 shrink-0">
              {metaLabel}
            </span>
          )}
        </div>

        <div className="flex items-center space-x-1 shrink-0" onClick={(e) => e.stopPropagation()}>
          {headerActions}
          {onCopy && (
            <button
              type="button"
              onClick={onCopy}
              className="p-1.5 rounded-lg text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-[#FFFEFA] dark:hover:bg-stone-700 transition-colors cursor-pointer"
              title="复制例句"
              aria-label="复制例句"
            >
              {isCopied ? (
                <Check className="w-3.5 h-3.5 text-teal-600" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => speakEnglish(sentence)}
            className="p-1.5 rounded-lg text-stone-400 hover:text-amber-700 dark:hover:text-amber-300 hover:bg-[#FFFEFA] dark:hover:bg-stone-700 transition-colors cursor-pointer"
            title="朗读此例句"
            aria-label="朗读此例句"
          >
            <Volume2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scenario Description if present */}
      {scenarioDescription && (
        <div className="text-xs text-amber-900 dark:text-amber-200 font-medium bg-[#F6EBDA]/60 dark:bg-amber-500/10 px-2.5 py-1 rounded-lg border border-amber-200/60 dark:border-amber-800/40">
          <span className="font-semibold text-amber-800 dark:text-amber-300">💡 适用语境：</span>
          <span>{scenarioDescription}</span>
        </div>
      )}

      {/* Interactive Tokenized English Sentence */}
      <div className="relative pt-1 select-none">
        <p className="text-[15px] sm:text-base font-serif text-stone-900 dark:text-stone-100 leading-[1.9] font-medium">
          {tokens.map((token, idx) => {
            if (!token.isWord) {
              const prevWord = tokens
                .slice(0, idx)
                .reverse()
                .find((t) => t.isWord);
              const nextWord = tokens.slice(idx + 1).find((t) => t.isWord);
              const isInsideSelection =
                Boolean(selection) &&
                prevWord !== undefined &&
                nextWord !== undefined &&
                prevWord.wordIndex >= selection!.start &&
                nextWord.wordIndex <= selection!.end;

              const isInsideTarget =
                prevWord !== undefined &&
                nextWord !== undefined &&
                targetWordIndices.has(prevWord.wordIndex) &&
                targetWordIndices.has(nextWord.wordIndex);

              const isInsideCollected =
                !isInsideTarget &&
                prevWord !== undefined &&
                nextWord !== undefined &&
                collectedWordIndices.has(prevWord.wordIndex) &&
                collectedWordIndices.has(nextWord.wordIndex);

              return (
                <span
                  key={idx}
                  className={`${
                    isInsideSelection ? 'bg-[#3B82F6]/22 dark:bg-blue-500/30 py-0.5 ' : ''
                  }${
                    isInsideTarget
                      ? 'text-amber-700 dark:text-amber-300 font-bold'
                      : isInsideCollected
                      ? 'text-teal-700 dark:text-teal-300 font-bold'
                      : ''
                  }`}
                >
                  {token.text}
                </span>
              );
            }

            const wIdx = token.wordIndex;
            const isSelected =
              selection !== null && wIdx >= selection.start && wIdx <= selection.end;
            const isStart = selection !== null && wIdx === selection.start;
            const isEnd = selection !== null && wIdx === selection.end;
            const isTarget = targetWordIndices.has(wIdx);
            const isCollected = !isTarget && collectedWordIndices.has(wIdx);

            return (
              <span
                key={idx}
                ref={(el) => {
                  wordRefs.current[wIdx] = el;
                }}
                data-word-idx={wIdx}
                onPointerDown={(e) => handleWordPointerDown(e, wIdx)}
                className={`relative inline-block cursor-pointer transition-colors py-0.5 ${
                  isSelected
                    ? `bg-[#3B82F6]/22 dark:bg-blue-500/30 ${
                        isTarget
                          ? 'text-amber-700 dark:text-amber-300 font-bold'
                          : isCollected
                          ? 'text-teal-700 dark:text-teal-300 font-bold'
                          : 'text-stone-950 dark:text-white'
                      }`
                    : isTarget
                    ? 'text-amber-700 dark:text-amber-300 font-bold hover:bg-amber-500/12 dark:hover:bg-amber-400/15 rounded-xs'
                    : isCollected
                    ? 'text-teal-700 dark:text-teal-300 font-bold hover:bg-teal-500/12 dark:hover:bg-teal-400/15 rounded-xs'
                    : 'hover:bg-amber-500/10 dark:hover:bg-amber-400/12 rounded-xs'
                } ${isStart ? 'rounded-l-[3px]' : ''} ${isEnd ? 'rounded-r-[3px]' : ''}`}
              >
                {isStart && (
                  <span
                    onPointerDown={(e) => handleDragHandlePointerDown(e, 'handle-start')}
                    title="拖动调整起点"
                    className="absolute -left-[2px] top-0 bottom-0 w-[2px] bg-[#2563EB] z-20 touch-none cursor-ew-resize"
                  >
                    <span className="absolute -top-[9px] -left-[5px] w-3 h-3 rounded-full bg-[#2563EB] ring-2 ring-white dark:ring-stone-900 shadow-xs" />
                  </span>
                )}

                {token.text}

                {isEnd && (
                  <span
                    onPointerDown={(e) => handleDragHandlePointerDown(e, 'handle-end')}
                    title="拖动调整终点"
                    className="absolute -right-[2px] top-0 bottom-0 w-[2px] bg-[#2563EB] z-20 touch-none cursor-ew-resize"
                  >
                    <span className="absolute -bottom-[9px] -left-[5px] w-3 h-3 rounded-full bg-[#2563EB] ring-2 ring-white dark:ring-stone-900 shadow-xs" />
                  </span>
                )}
              </span>
            );
          })}
        </p>
      </div>

      {/* Synchronized Highlighted Chinese Translation */}
      {translation && (
        <p className="text-xs sm:text-sm text-stone-500 dark:text-stone-400 leading-relaxed">
          {chineseSegments.map((seg, idx) => {
            if (seg.kind === 'target') {
              return (
                <span
                  key={idx}
                  className="text-amber-700 dark:text-amber-300 font-semibold"
                >
                  {seg.text}
                </span>
              );
            }
            if (seg.kind === 'collected') {
              return (
                <span
                  key={idx}
                  className="text-teal-700 dark:text-teal-300 font-semibold"
                >
                  {seg.text}
                </span>
              );
            }
            return <React.Fragment key={idx}>{seg.text}</React.Fragment>;
          })}
        </p>
      )}

      {/* Subtle Discovery Hint */}
      <div className="pt-0.5 text-[11px] text-stone-400 dark:text-stone-500">
        点选单词或拖动划选短语
      </div>

      {/* Word / Phrase Dictionary Popover (opened via "释义", anchored right next to the selected word) */}
      {lookupWord && (
        <WordDictionaryPopover
          word={lookupWord}
          sentenceContext={sentence}
          sentenceTranslation={translation}
          getAnchorRect={getLookupAnchorRect}
          isAlreadyCollected={
            lookupWord === selectedText
              ? isSelectedCollected
              : allCollectedItems.has(normalizeEnglishPhrase(lookupWord))
          }
          isCoreExpression={
            lookupWord === selectedText
              ? isSelectedCoreExpression
              : Boolean(mainExprNorm && normalizeEnglishPhrase(lookupWord) === mainExprNorm)
          }
          onClose={() => {
            setLookupWord(null);
            setSelection(null);
          }}
          onAddExpression={(expr, lookupData) => handleCollect(expr, lookupData)}
          onRemoveExpression={(expr) => handleUncollect(expr, false)}
        />
      )}
    </div>
  );
};
