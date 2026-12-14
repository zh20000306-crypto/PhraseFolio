import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Volume2,
  BookOpen,
  Plus,
  BookmarkMinus,
  RefreshCw,
} from 'lucide-react';
import { DictionaryLookupResult } from '../types/card';
import { isQuotaLimitError } from '../utils/api';
import { prefetchEnglishAudio, speakEnglish } from '../utils/audio';
import { getCachedWordLookup, lookupWordWithCache } from '../utils/wordLookup';

interface WordDictionaryPopoverProps {
  word: string;
  sentenceContext?: string;
  sentenceTranslation?: string;
  isAlreadyCollected?: boolean;
  isCoreExpression?: boolean;
  getAnchorRect?: () => DOMRect | null;
  onClose: () => void;
  onAddExpression?: (newExpr: string, lookupData?: DictionaryLookupResult | null) => Promise<void> | void;
  onRemoveExpression?: (expr: string) => Promise<void> | void;
}

export const WordDictionaryPopover: React.FC<WordDictionaryPopoverProps> = ({
  word,
  sentenceContext,
  sentenceTranslation,
  isAlreadyCollected = false,
  isCoreExpression = false,
  getAnchorRect,
  onClose,
  onAddExpression,
  onRemoveExpression,
}) => {
  const cleanWord = word
    .trim()
    .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '')
    .replace(/\s+/g, ' ');
  const isPhrase = cleanWord.includes(' ');

  const initialCached = cleanWord
    ? getCachedWordLookup(cleanWord, sentenceContext, sentenceTranslation)
    : null;

  const [data, setData] = useState<DictionaryLookupResult | null>(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [accent, setAccent] = useState<'us' | 'uk'>('us');
  const [isSaving, setIsSaving] = useState(false);
  const [localOverride, setLocalOverride] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Viewport-fixed floating position anchored right next to the selected word
  const [anchorPos, setAnchorPos] = useState<{
    left: number;
    top?: number;
    bottom?: number;
    width: number;
    maxHeight: number;
    placement: 'below' | 'above';
    arrowLeft: number;
  } | null>(null);

  const collected = localOverride !== null ? localOverride : isAlreadyCollected;

  useEffect(() => {
    setLocalOverride(null);
  }, [isAlreadyCollected, cleanWord]);

  const computePosition = useCallback(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const width = Math.min(368, vw - margin * 2);
    const rect = getAnchorRect?.();

    if (!rect || (rect.width === 0 && rect.height === 0)) {
      setAnchorPos({
        left: Math.max(margin, (vw - width) / 2),
        top: Math.max(margin, Math.min(vh * 0.28, vh - 360)),
        width,
        maxHeight: Math.min(380, vh - margin * 2),
        placement: 'below',
        arrowLeft: width / 2,
      });
      return;
    }

    // If the anchored sentence scrolled completely out of the viewport, close cleanly
    if (rect.bottom < -20 || rect.top > vh + 20) {
      onClose();
      return;
    }

    const anchorCenterX = rect.left + rect.width / 2;
    const left = Math.min(Math.max(margin, anchorCenterX - width / 2), vw - width - margin);
    const arrowLeft = Math.min(Math.max(22, anchorCenterX - left), width - 22);

    const gap = 10;
    const spaceBelow = vh - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;

    // Prefer directly below the selected word so the popover sits right next to the sentence
    if (spaceBelow >= 230 || spaceBelow >= spaceAbove) {
      const top = Math.min(Math.max(margin, rect.bottom + gap), vh - 180);
      const maxHeight = Math.max(170, Math.min(380, vh - top - margin));
      setAnchorPos({
        left,
        top,
        width,
        maxHeight,
        placement: 'below',
        arrowLeft,
      });
    } else {
      const bottom = Math.min(Math.max(margin, vh - rect.top + gap), vh - 180);
      const maxHeight = Math.max(170, Math.min(380, vh - bottom - margin));
      setAnchorPos({
        left,
        bottom,
        width,
        maxHeight,
        placement: 'above',
        arrowLeft,
      });
    }
  }, [getAnchorRect, onClose]);

  useEffect(() => {
    computePosition();
    const raf = requestAnimationFrame(computePosition);
    const handleReposition = () => computePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [computePosition]);

  useEffect(() => {
    if (!cleanWord) return;

    let isMounted = true;
    setLocalOverride(null);
    speakEnglish(cleanWord, accent);

    const cached = getCachedWordLookup(cleanWord, sentenceContext, sentenceTranslation);
    if (cached) {
      setData(cached);
      setLoading(false);
      return () => {
        isMounted = false;
      };
    }

    setLoading(true);
    setData(null);

    lookupWordWithCache(cleanWord, sentenceContext, sentenceTranslation)
      .then((resData) => {
        if (!isMounted) return;
        setData(resData);
      })
      .catch((err) => {
        if (!isMounted) return;
        console.warn('Word lookup warning:', err?.message || err);
        setData({
          word: cleanWord,
          lemma: cleanWord,
          phoneticUs: '',
          contextualMeaning: isQuotaLimitError(err)
            ? err.message
            : '词典请求暂时繁忙，可直接听发音或点击收藏加入词库',
          definitions: [],
        });
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [cleanWord, sentenceContext, sentenceTranslation]);

  // Pre-warm UK pronunciation and common collocations once dictionary data resolves
  useEffect(() => {
    if (!data) return;
    if (data.phoneticUk && cleanWord) {
      prefetchEnglishAudio(cleanWord, 'uk', 'normal');
    }
    if (Array.isArray(data.commonPhrases)) {
      for (const cp of data.commonPhrases.slice(0, 3)) {
        if (cp?.phrase) prefetchEnglishAudio(cp.phrase, accent, 'normal');
      }
    }
  }, [data, cleanWord, accent]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handleOutsidePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const timer = window.setTimeout(() => {
      document.addEventListener('pointerdown', handleOutsidePointerDown);
    }, 0);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', handleOutsidePointerDown);
    };
  }, [onClose]);

  const handlePlay = (targetWord?: string, acc: 'us' | 'uk' = accent) => {
    const textToSpeak = targetWord || cleanWord;
    speakEnglish(textToSpeak, acc);
  };

  const handleToggleCollect = async () => {
    if (isCoreExpression || isSaving) return;
    if (collected) {
      if (!onRemoveExpression) return;
      setIsSaving(true);
      try {
        await onRemoveExpression(cleanWord);
        setLocalOverride(false);
      } finally {
        setIsSaving(false);
      }
      return;
    }

    if (!onAddExpression) return;
    setIsSaving(true);
    try {
      await onAddExpression(cleanWord, data);
      setLocalOverride(true);
    } finally {
      setIsSaving(false);
    }
  };

  const popoverContent = (
    <div
      ref={containerRef}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={
        anchorPos
          ? {
              position: 'fixed',
              left: `${anchorPos.left}px`,
              ...(anchorPos.top !== undefined ? { top: `${anchorPos.top}px` } : {}),
              ...(anchorPos.bottom !== undefined ? { bottom: `${anchorPos.bottom}px` } : {}),
              width: `${anchorPos.width}px`,
              maxHeight: `${anchorPos.maxHeight}px`,
            }
          : { position: 'fixed', visibility: 'hidden', left: 0, top: 0 }
      }
      className="z-[70] flex flex-col bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl border border-[#DFD5C5] dark:border-stone-700 shadow-2xl shadow-stone-950/20 ring-1 ring-stone-900/5 animate-in fade-in zoom-in-95 duration-150"
    >
      {/* Anchor Caret Pointing Directly to the Selected Word */}
      {anchorPos && (
        <span
          aria-hidden="true"
          style={{ left: `${anchorPos.arrowLeft - 6}px` }}
          className={`absolute w-3 h-3 rotate-45 border-[#DFD5C5] dark:border-stone-700 pointer-events-none ${
            anchorPos.placement === 'below'
              ? '-top-[7px] bg-[#FAF6F0] dark:bg-stone-800 border-l border-t'
              : '-bottom-[7px] bg-[#FAF6F0] dark:bg-stone-800 border-r border-b'
          }`}
        />
      )}

      {/* Header Bar */}
      <div className="px-3.5 py-2.5 border-b border-[#EFE8DC] dark:border-stone-800 bg-[#FAF6F0] dark:bg-stone-800/70 rounded-t-2xl flex items-center justify-between shrink-0 relative z-10">
        <div className="flex items-center space-x-1.5">
          <BookOpen className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
          <h3 className="text-xs font-bold text-stone-600 dark:text-stone-300 tracking-wide">
            {isPhrase ? '短语释义' : '单词释义'}
          </h3>
        </div>

        <div className="flex items-center space-x-1.5">
          {/* Accent toggle */}
          <div className="flex p-0.5 rounded-lg bg-[#EFE8DC] dark:bg-stone-700/60 text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => {
                setAccent('us');
                handlePlay(undefined, 'us');
              }}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                accent === 'us'
                  ? 'bg-[#FFFEFA] dark:bg-stone-800 text-amber-700 dark:text-amber-400 shadow-2xs'
                  : 'text-stone-500'
              }`}
            >
              美音
            </button>
            <button
              type="button"
              onClick={() => {
                setAccent('uk');
                handlePlay(undefined, 'uk');
              }}
              className={`px-2 py-0.5 rounded-md transition-colors cursor-pointer ${
                accent === 'uk'
                  ? 'bg-[#FFFEFA] dark:bg-stone-800 text-amber-700 dark:text-amber-400 shadow-2xs'
                  : 'text-stone-500'
              }`}
            >
              英音
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-full text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#EFE8DC] dark:hover:bg-stone-700/60 transition-colors cursor-pointer"
            title="关闭 (Esc)"
            aria-label="关闭释义窗口"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Scrollable Content Body */}
      <div className="p-3.5 sm:p-4 overflow-y-auto space-y-3 flex-1 min-h-0">
        {/* Headword and Collect Button */}
        <div className="flex items-start justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-1.5">
              <h2 className="text-lg sm:text-xl font-bold font-serif text-stone-900 dark:text-stone-100 tracking-tight break-words">
                {cleanWord}
              </h2>
              {data?.lemma &&
                cleanWord.toLowerCase() !== data.lemma.toLowerCase() && (
                  <span className="text-[11px] text-stone-400 italic">
                    (原形: {data.lemma})
                  </span>
                )}
            </div>

            {/* Phonetics row */}
            <div className="flex flex-wrap items-center gap-2.5 mt-1 text-xs">
              <button
                type="button"
                onClick={() => handlePlay(undefined, 'us')}
                className="inline-flex items-center space-x-1 text-amber-700 dark:text-amber-400 hover:underline cursor-pointer"
              >
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
                <span className="font-mono">{data?.phoneticUs || '点击发音'}</span>
                <span className="text-[10px] text-stone-400">美</span>
              </button>
              {data?.phoneticUk && (
                <button
                  type="button"
                  onClick={() => handlePlay(undefined, 'uk')}
                  className="inline-flex items-center space-x-1 text-stone-500 hover:text-amber-600 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-mono">{data.phoneticUk}</span>
                  <span className="text-[10px] text-stone-400">英</span>
                </button>
              )}
            </div>
          </div>

          {/* Collect / Uncollect Button */}
          {(onAddExpression || onRemoveExpression) &&
            (isCoreExpression ? (
              <span className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-[#F6EBDA] dark:bg-amber-950/50 text-[#8A4B0F] dark:text-amber-300 border border-amber-200/70 dark:border-amber-800/60 shrink-0 whitespace-nowrap">
                当前表达
              </span>
            ) : (
              <button
                type="button"
                onClick={handleToggleCollect}
                disabled={isSaving || (collected && !onRemoveExpression)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1 transition-all shrink-0 whitespace-nowrap ${
                  collected
                    ? 'bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-950/50 dark:hover:bg-rose-950/80 dark:text-rose-300 border border-rose-200 dark:border-rose-800/60 cursor-pointer disabled:opacity-60'
                    : 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs cursor-pointer disabled:opacity-60'
                }`}
              >
                {isSaving ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>{collected ? '取消中' : '收藏中'}</span>
                  </>
                ) : collected ? (
                  <>
                    <BookmarkMinus className="w-3.5 h-3.5" />
                    <span>取消收藏</span>
                  </>
                ) : (
                  <>
                    <Plus className="w-3.5 h-3.5" />
                    <span>收藏</span>
                  </>
                )}
              </button>
            ))}
        </div>

        {/* Contextual Meaning Box */}
        <div className="p-3 rounded-xl bg-[#F6EBDA]/70 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900/40 space-y-1">
          <div className="flex items-center justify-between text-[11px] font-bold text-[#8A4B0F] dark:text-amber-300">
            <span>当前例句语境释义</span>
            {loading && (
              <span className="flex items-center space-x-1 text-amber-700 dark:text-amber-400">
                <RefreshCw className="w-3 h-3 animate-spin" />
                <span>查询中...</span>
              </span>
            )}
          </div>
          <p className="text-sm font-semibold text-stone-900 dark:text-stone-100 leading-snug">
            {data?.contextualMeaning || (loading ? '正在结合句子语境解析精准释义...' : '查看释义')}
          </p>
        </div>

        {/* Dictionary Definitions List */}
        {data?.definitions && data.definitions.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">
              词典详释
            </div>
            <div className="space-y-1.5">
              {data.definitions.map((def, idx) => (
                <div
                  key={idx}
                  className="p-2 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/40 border border-[#EAE2D6] dark:border-stone-800 text-xs space-y-0.5"
                >
                  <div className="flex items-baseline space-x-2">
                    {def.pos && (
                      <span className="font-mono font-bold text-amber-700 dark:text-amber-400 text-[11px] shrink-0">
                        {def.pos}
                      </span>
                    )}
                    <span className="text-stone-800 dark:text-stone-200 font-medium">
                      {def.meaning}
                    </span>
                  </div>
                  {def.enDef && (
                    <p className="text-[11px] text-stone-500 font-serif italic pl-3.5">
                      {def.enDef}
                    </p>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Common Collocations */}
        {data?.commonPhrases && data.commonPhrases.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold text-stone-500 uppercase tracking-wider">
              常见搭配
            </div>
            <div className="grid grid-cols-1 gap-1.5">
              {data.commonPhrases.map((cp, idx) => (
                <div
                  key={idx}
                  onClick={() => handlePlay(cp.phrase)}
                  className="p-2 px-2.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/40 border border-[#EAE2D6] dark:border-stone-800 flex items-center justify-between text-xs cursor-pointer hover:border-amber-400 transition-colors group"
                >
                  <div className="flex items-baseline space-x-2 min-w-0">
                    <span className="font-serif font-semibold text-stone-900 dark:text-stone-100 group-hover:text-amber-700 dark:group-hover:text-amber-300">
                      {cp.phrase}
                    </span>
                    <span className="text-stone-500 dark:text-stone-400 text-[11px] truncate">
                      {cp.meaning}
                    </span>
                  </div>
                  <Volume2 className="w-3.5 h-3.5 text-stone-400 group-hover:text-amber-600 shrink-0 ml-2" />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Inflections if available */}
        {data?.inflections && (
          <div className="text-[11px] text-stone-400 pt-1 border-t border-[#EFE8DC] dark:border-stone-800 font-mono">
            变形: {data.inflections}
          </div>
        )}
      </div>

      {/* Compact Footer */}
      <div className="px-3.5 py-2 border-t border-[#EFE8DC] dark:border-stone-800 bg-[#FAF6F0] dark:bg-stone-800/70 rounded-b-2xl flex items-center justify-between text-[11px] text-stone-400 shrink-0 relative z-10">
        <span>不消耗每日 AI 额度</span>
        <button
          type="button"
          onClick={onClose}
          className="px-2.5 py-0.5 rounded-lg bg-stone-900 hover:bg-stone-800 text-white dark:bg-stone-100 dark:text-stone-900 font-semibold cursor-pointer"
        >
          关闭
        </button>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return popoverContent;
  return createPortal(popoverContent, document.body);
};
