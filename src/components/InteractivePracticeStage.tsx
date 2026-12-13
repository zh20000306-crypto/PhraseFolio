import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Flame,
  Lightbulb,
  RotateCcw,
  Volume2,
} from 'lucide-react';
import {
  ExampleSentence,
  ExpressionCard,
  ReviewGrade,
} from '../types/card';
import {
  buildChunkExercise,
  buildClozeExercise,
  normalizeComparableSentence,
} from '../utils/reviewExercise';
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
import { isPlaceholderMeaning } from '../utils/userExamples';

interface InteractivePracticeStageProps {
  mode: 'cloze' | 'chunks';
  card: ExpressionCard;
  example: ExampleSentence;
  allCards: ExpressionCard[];
  combo: number;
  onExerciseOutcome: (outcome: {
    isCorrect: boolean;
    isFirstTry: boolean;
    usedHint: boolean;
  }) => number; // returns updated combo count
  onAdvance: (grade: ReviewGrade) => void;
}

interface ChunkDragVisualState {
  tileId: string;
  text: string;
  source: 'placed' | 'bank';
  fromIdx: number; // -1 if from bank
  x: number;
  y: number;
  insertIdx: number | null;
  visualAnchorIdx: number | null;
  visualSide: 'left' | 'right' | null;
  isOutsideTray: boolean;
}

interface PendingDragSession {
  pointerId: number;
  tileId: string;
  text: string;
  source: 'placed' | 'bank';
  fromIdx: number;
  startX: number;
  startY: number;
  hasMoved: boolean;
}

export const InteractivePracticeStage: React.FC<InteractivePracticeStageProps> = ({
  mode,
  card,
  example,
  allCards,
  combo,
  onExerciseOutcome,
  onAdvance,
}) => {
  const rawSentence = (example.en || '').trim();

  const clozeExercise = useMemo(
    () => (mode === 'cloze' ? buildClozeExercise(card, rawSentence, allCards) : null),
    [mode, card, rawSentence, allCards]
  );

  const chunkExercise = useMemo(
    () => (mode === 'chunks' ? buildChunkExercise(card, rawSentence, allCards) : null),
    [mode, card, rawSentence, allCards]
  );

  // Guaranteed non-empty English sentence for TTS playback
  const speakableSentence = useMemo(() => {
    if (rawSentence) return rawSentence;
    if (clozeExercise?.fullSentence) return clozeExercise.fullSentence;
    if (chunkExercise?.correctChunks?.length) {
      return chunkExercise.correctChunks.map((c) => c.text).join(' ');
    }
    return card.expression || '';
  }, [rawSentence, clozeExercise, chunkExercise, card.expression]);

  // Cloze state
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);

  // Chunks state
  const [placedTileIds, setPlacedTileIds] = useState<string[]>([]);
  const [dragVisual, setDragVisual] = useState<ChunkDragVisualState | null>(null);

  // Shared attempt & feedback state
  const [status, setStatus] = useState<'idle' | 'wrong' | 'correct'>('idle');
  const [wrongCount, setWrongCount] = useState(0);
  const [usedHint, setUsedHint] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const [shakeSeq, setShakeSeq] = useState(0);
  const [solvedCombo, setSolvedCombo] = useState(0);
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);

  const audioTimerRef = useRef<number | null>(null);
  const trayRef = useRef<HTMLDivElement | null>(null);
  const slotRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingDragRef = useRef<PendingDragSession | null>(null);
  const placedTileIdsRef = useRef<string[]>(placedTileIds);
  placedTileIdsRef.current = placedTileIds;
  const statusRef = useRef(status);
  statusRef.current = status;

  // Reset local exercise state whenever card, example, or mode changes
  useEffect(() => {
    setSelectedOptionId(null);
    setPlacedTileIds([]);
    setDragVisual(null);
    pendingDragRef.current = null;
    setStatus('idle');
    setWrongCount(0);
    setUsedHint(false);
    setFeedbackMsg(null);
    setShakeSeq(0);
    setSolvedCombo(0);
    setIsPlayingAudio(false);

    if (audioTimerRef.current) {
      window.clearTimeout(audioTimerRef.current);
      audioTimerRef.current = null;
    }

    if (speakableSentence) {
      prefetchEnglishAudio(speakableSentence, 'us', 'high');
    }

    return () => {
      if (audioTimerRef.current) {
        window.clearTimeout(audioTimerRef.current);
        audioTimerRef.current = null;
      }
      stopSpeaking();
    };
  }, [card.id, speakableSentence, mode]);

  const playNativeSentence = (textToSpeak?: string) => {
    const target = (textToSpeak || speakableSentence || '').trim();
    if (!target) return;
    if (audioTimerRef.current) {
      window.clearTimeout(audioTimerRef.current);
      audioTimerRef.current = null;
    }
    unlockAudioForSpeech();
    setIsPlayingAudio(true);
    speakEnglish(target, 'us', () => {
      setIsPlayingAudio(false);
    });
  };

  const scheduleSentenceSpeech = () => {
    if (!speakableSentence) return;
    // Unlock Web Audio synchronously while still inside the click/Enter handler
    unlockAudioForSpeech();
    if (audioTimerRef.current) {
      window.clearTimeout(audioTimerRef.current);
    }
    audioTimerRef.current = window.setTimeout(() => {
      audioTimerRef.current = null;
      setIsPlayingAudio(true);
      speakEnglish(speakableSentence, 'us', () => {
        setIsPlayingAudio(false);
      });
    }, 240);
  };

  // ==========================================
  // Cloze Handlers
  // ==========================================
  const selectedClozeOption = useMemo(() => {
    if (!clozeExercise || !selectedOptionId) return null;
    return clozeExercise.options.find((o) => o.id === selectedOptionId) || null;
  }, [clozeExercise, selectedOptionId]);

  const handleSelectClozeOption = (optId: string) => {
    if (status === 'correct') return;
    if (selectedOptionId === optId) {
      playTileTapSound(true);
      setSelectedOptionId(null);
      if (status === 'wrong') {
        setStatus('idle');
        setFeedbackMsg(null);
      }
      return;
    }
    playTileTapSound(false);
    setSelectedOptionId(optId);
    if (status === 'wrong') {
      setStatus('idle');
      setFeedbackMsg(null);
    }
  };

  const handleCheckCloze = () => {
    if (!clozeExercise || !selectedClozeOption || status === 'correct') return;

    if (selectedClozeOption.isCorrect) {
      const isFirstTry = wrongCount === 0;
      const nextCombo = onExerciseOutcome({ isCorrect: true, isFirstTry, usedHint });
      setSolvedCombo(nextCombo);
      setStatus('correct');
      setFeedbackMsg(null);
      playCorrectSound(nextCombo);
      scheduleSentenceSpeech();
    } else {
      const nextWrong = wrongCount + 1;
      setWrongCount(nextWrong);
      setStatus('wrong');
      setShakeSeq((s) => s + 1);
      onExerciseOutcome({ isCorrect: false, isFirstTry: false, usedHint });
      playWrongSound();

      if (selectedClozeOption.hintMeaning) {
        setFeedbackMsg(
          `“${selectedClozeOption.text}” 意思是「${selectedClozeOption.hintMeaning}」，换一个贴合当前语境的表达试试！`
        );
      } else {
        setFeedbackMsg('这个表达不太贴合当前语境，再换一个试试！');
      }
    }
  };

  const handleRevealClozeAnswer = () => {
    if (!clozeExercise) return;
    const correctOpt = clozeExercise.options.find((o) => o.isCorrect);
    if (!correctOpt) return;
    setUsedHint(true);
    setSelectedOptionId(correctOpt.id);
    setStatus('correct');
    setFeedbackMsg(null);
    setSolvedCombo(0);
    onExerciseOutcome({ isCorrect: false, isFirstTry: false, usedHint: true });
    playTileTapSound(false);
    scheduleSentenceSpeech();
  };

  // ==========================================
  // Chunk Builder Handlers + Drag-to-Insert
  // ==========================================
  const chunkTileMap = useMemo(() => {
    const map = new Map<
      string,
      { id: string; text: string; isTargetExpression?: boolean; isDistractor?: boolean }
    >();
    if (chunkExercise) {
      for (const tile of chunkExercise.bankTiles) {
        map.set(tile.id, tile);
      }
    }
    return map;
  }, [chunkExercise]);

  const placedTiles = useMemo(
    () =>
      placedTileIds
        .map((id) => chunkTileMap.get(id))
        .filter((t): t is NonNullable<typeof t> => Boolean(t)),
    [placedTileIds, chunkTileMap]
  );

  // Per-slot alignment evaluation when status === 'wrong' so users see exactly where order diverged
  const chunkSlotVerdicts = useMemo(() => {
    if (status !== 'wrong' || !chunkExercise) return [];
    let diverged = false;
    return placedTiles.map((tile, idx) => {
      if (tile.isDistractor) {
        diverged = true;
        return 'wrong' as const;
      }
      const expected = chunkExercise.correctChunks[idx];
      if (
        !diverged &&
        expected &&
        normalizeComparableSentence(tile.text) === normalizeComparableSentence(expected.text)
      ) {
        return 'ok' as const;
      }
      diverged = true;
      return 'wrong' as const;
    });
  }, [status, chunkExercise, placedTiles]);

  const handleTapBankTile = (tileId: string) => {
    if (statusRef.current === 'correct') return;
    if (placedTileIdsRef.current.includes(tileId)) return;
    playTileTapSound(false);
    setPlacedTileIds((prev) => (prev.includes(tileId) ? prev : [...prev, tileId]));
    if (statusRef.current === 'wrong') {
      setStatus('idle');
      setFeedbackMsg(null);
    }
  };

  const handleRemovePlacedTile = (tileId: string) => {
    if (statusRef.current === 'correct') return;
    playTileTapSound(true);
    setPlacedTileIds((prev) => prev.filter((id) => id !== tileId));
    if (statusRef.current === 'wrong') {
      setStatus('idle');
      setFeedbackMsg(null);
    }
  };

  /**
   * Computes row-aware insertion index and stable visual anchor inside the Answer Tray
   * without shifting DOM layout while dragging.
   */
  const computeDropTarget = (
    clientX: number,
    clientY: number,
    source: 'placed' | 'bank',
    fromIdx: number
  ): {
    insertIdx: number | null;
    visualAnchorIdx: number | null;
    visualSide: 'left' | 'right' | null;
    isOutsideTray: boolean;
  } => {
    const trayEl = trayRef.current;
    if (!trayEl) {
      return { insertIdx: null, visualAnchorIdx: null, visualSide: null, isOutsideTray: true };
    }

    const trayRect = trayEl.getBoundingClientRect();
    const padX = 32;
    const padY = 40;
    const insideTray =
      clientX >= trayRect.left - padX &&
      clientX <= trayRect.right + padX &&
      clientY >= trayRect.top - padY &&
      clientY <= trayRect.bottom + padY;

    if (!insideTray) {
      return { insertIdx: null, visualAnchorIdx: null, visualSide: null, isOutsideTray: true };
    }

    const currentIds = placedTileIdsRef.current;
    if (currentIds.length === 0) {
      return { insertIdx: 0, visualAnchorIdx: null, visualSide: null, isOutsideTray: false };
    }

    const measured: Array<{ idx: number; rect: DOMRect; dy: number }> = [];
    for (let i = 0; i < currentIds.length; i += 1) {
      const el = slotRefs.current[i];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const dy =
        clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
      measured.push({ idx: i, rect, dy });
    }

    if (measured.length === 0) {
      return { insertIdx: 0, visualAnchorIdx: null, visualSide: null, isOutsideTray: false };
    }

    const minDy = Math.min(...measured.map((m) => m.dy));
    const rowItems = measured
      .filter((m) => m.dy <= minDy + 14)
      .sort((a, b) => a.rect.left - b.rect.left);

    let insertIdx = rowItems[rowItems.length - 1].idx + 1;
    let visualAnchorIdx: number | null = rowItems[rowItems.length - 1].idx;
    let visualSide: 'left' | 'right' | null = 'right';

    for (const item of rowItems) {
      const midX = (item.rect.left + item.rect.right) / 2;
      if (clientX < midX) {
        insertIdx = item.idx;
        visualAnchorIdx = item.idx;
        visualSide = 'left';
        break;
      }
    }

    // Hide visual bar if dropping a placed tile right back onto its own current position
    if (source === 'placed' && (insertIdx === fromIdx || insertIdx === fromIdx + 1)) {
      return { insertIdx, visualAnchorIdx: null, visualSide: null, isOutsideTray: false };
    }

    return { insertIdx, visualAnchorIdx, visualSide, isOutsideTray: false };
  };

  // Global pointer listeners while a chunk drag/tap interaction is active
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const session = pendingDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;

      const dx = e.clientX - session.startX;
      const dy = e.clientY - session.startY;
      if (!session.hasMoved) {
        if (Math.hypot(dx, dy) < 6) return;
        session.hasMoved = true;
      }

      e.preventDefault();
      const drop = computeDropTarget(e.clientX, e.clientY, session.source, session.fromIdx);
      setDragVisual({
        tileId: session.tileId,
        text: session.text,
        source: session.source,
        fromIdx: session.fromIdx,
        x: e.clientX,
        y: e.clientY,
        insertIdx: drop.insertIdx,
        visualAnchorIdx: drop.visualAnchorIdx,
        visualSide: drop.visualSide,
        isOutsideTray: drop.isOutsideTray,
      });
    };

    const finishDrag = (e: PointerEvent, cancelled: boolean) => {
      const session = pendingDragRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      pendingDragRef.current = null;
      setDragVisual(null);

      if (cancelled || statusRef.current === 'correct') return;

      // Short tap without dragging -> keep crisp 1-tap toggle behavior
      if (!session.hasMoved) {
        if (session.source === 'placed') {
          handleRemovePlacedTile(session.tileId);
        } else {
          handleTapBankTile(session.tileId);
        }
        return;
      }

      const drop = computeDropTarget(e.clientX, e.clientY, session.source, session.fromIdx);

      if (session.source === 'placed') {
        if (drop.isOutsideTray) {
          // Dragged out of tray -> return tile to bank
          handleRemovePlacedTile(session.tileId);
          return;
        }
        if (drop.insertIdx !== null) {
          const prev = placedTileIdsRef.current;
          const fromIdx = prev.indexOf(session.tileId);
          if (fromIdx === -1) return;
          let toIdx = drop.insertIdx;
          if (fromIdx < toIdx) toIdx -= 1;
          if (fromIdx === toIdx) return; // Dropped back in same spot: preserve current verdicts

          const next = [...prev];
          const [moved] = next.splice(fromIdx, 1);
          next.splice(toIdx, 0, moved);
          playTileTapSound(false);
          setPlacedTileIds(next);
          if (statusRef.current === 'wrong') {
            setStatus('idle');
            setFeedbackMsg(null);
          }
        }
      } else {
        // Dragged from word bank directly into a specific slot in the Answer Tray
        if (!drop.isOutsideTray && drop.insertIdx !== null) {
          const prev = placedTileIdsRef.current;
          if (prev.includes(session.tileId)) return;
          const next = [...prev];
          next.splice(drop.insertIdx, 0, session.tileId);
          playTileTapSound(false);
          setPlacedTileIds(next);
          if (statusRef.current === 'wrong') {
            setStatus('idle');
            setFeedbackMsg(null);
          }
        }
      }
    };

    const handlePointerUp = (e: PointerEvent) => finishDrag(e, false);
    const handlePointerCancel = (e: PointerEvent) => finishDrag(e, true);

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
    };
  }, []);

  const handleChunkPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    tile: { id: string; text: string },
    source: 'placed' | 'bank',
    fromIdx: number
  ) => {
    if (status === 'correct') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    pendingDragRef.current = {
      pointerId: e.pointerId,
      tileId: tile.id,
      text: tile.text,
      source,
      fromIdx,
      startX: e.clientX,
      startY: e.clientY,
      hasMoved: false,
    };
  };

  const handleResetChunks = () => {
    if (status === 'correct' || placedTileIds.length === 0) return;
    playTileTapSound(true);
    setPlacedTileIds([]);
    setStatus('idle');
    setFeedbackMsg(null);
  };

  const handleHintNextChunk = () => {
    if (!chunkExercise || status === 'correct') return;
    setUsedHint(true);

    // Keep valid matching prefix, remove any misplaced suffix, then append the next exact correct chunk
    const validPrefixIds: string[] = [];
    for (let i = 0; i < placedTileIds.length; i += 1) {
      const tile = chunkTileMap.get(placedTileIds[i]);
      const expected = chunkExercise.correctChunks[i];
      if (
        tile &&
        !tile.isDistractor &&
        expected &&
        normalizeComparableSentence(tile.text) === normalizeComparableSentence(expected.text)
      ) {
        validPrefixIds.push(tile.id);
      } else {
        break;
      }
    }

    const nextExpected = chunkExercise.correctChunks[validPrefixIds.length];
    if (!nextExpected) return;

    const nextIds = [...validPrefixIds, nextExpected.id];
    playTileTapSound(false);
    setPlacedTileIds(nextIds);
    setStatus('idle');
    setFeedbackMsg('已为你放入下一块正确意群，继续拼完它吧！');
  };

  const handleCheckChunks = () => {
    if (!chunkExercise || placedTiles.length === 0 || status === 'correct') return;

    const assembled = normalizeComparableSentence(placedTiles.map((t) => t.text).join(' '));
    const expected = normalizeComparableSentence(
      chunkExercise.correctChunks.map((t) => t.text).join(' ')
    );
    const hasDistractorPicked = placedTiles.some((t) => t.isDistractor);

    if (!hasDistractorPicked && assembled === expected) {
      const isFirstTry = wrongCount === 0;
      const nextCombo = onExerciseOutcome({ isCorrect: true, isFirstTry, usedHint });
      setSolvedCombo(nextCombo);
      setStatus('correct');
      setFeedbackMsg(null);
      playCorrectSound(nextCombo);
      scheduleSentenceSpeech();
    } else {
      const nextWrong = wrongCount + 1;
      setWrongCount(nextWrong);
      setStatus('wrong');
      setShakeSeq((s) => s + 1);
      onExerciseOutcome({ isCorrect: false, isFirstTry: false, usedHint });
      playWrongSound();

      if (hasDistractorPicked) {
        setFeedbackMsg('句中选入了多余的干扰词块，点击红色词块或拖出答题区即可移回。');
      } else if (placedTiles.length < chunkExercise.correctChunks.length) {
        setFeedbackMsg(
          `还差 ${chunkExercise.correctChunks.length - placedTiles.length} 个词块没拼完，继续点选或拖入下方词块吧！`
        );
      } else {
        setFeedbackMsg('语序有一点小偏差：绿色词块位置正确，直接拖动红色词块即可插入正确位置（点击可移回）。');
      }
    }
  };

  const handleRevealChunkAnswer = () => {
    if (!chunkExercise) return;
    setUsedHint(true);
    setPlacedTileIds(chunkExercise.correctChunks.map((c) => c.id));
    setStatus('correct');
    setFeedbackMsg(null);
    setSolvedCombo(0);
    onExerciseOutcome({ isCorrect: false, isFirstTry: false, usedHint: true });
    playTileTapSound(false);
    scheduleSentenceSpeech();
  };

  // Keyboard shortcuts: 1-4 for Cloze options, Enter to check or continue
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (mode === 'cloze' && clozeExercise && status !== 'correct') {
        const numIdx = Number(e.key) - 1;
        if (
          numIdx >= 0 &&
          numIdx < clozeExercise.options.length &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey
        ) {
          e.preventDefault();
          handleSelectClozeOption(clozeExercise.options[numIdx].id);
          return;
        }
      }

      if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        if (status === 'correct') {
          e.preventDefault();
          onAdvance(usedHint ? 'hard' : 'good');
        } else if (mode === 'cloze' && selectedOptionId) {
          e.preventDefault();
          handleCheckCloze();
        } else if (
          mode === 'chunks' &&
          chunkExercise &&
          placedTileIds.length >= chunkExercise.correctChunks.length
        ) {
          e.preventDefault();
          handleCheckChunks();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const displayCombo = status === 'correct' ? solvedCombo : combo;

  return (
    <div className="space-y-4 relative z-10">
      {/* ========================================== */}
      {/* STAGE 1: WORD-BANK CLOZE (选词填空)        */}
      {/* ========================================== */}
      {mode === 'cloze' && clozeExercise && (
        <div className="space-y-4">
          {/* Sentence with Inline Interactive Blank */}
          <div
            key={`cloze-box-${shakeSeq}`}
            className={`p-4 sm:p-5 rounded-2xl border transition-colors ${
              status === 'correct'
                ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
                : status === 'wrong'
                ? 'bg-rose-50/45 dark:bg-rose-950/20 border-rose-300 dark:border-rose-800/70 animate-gentle-shake'
                : 'bg-[#FAF6F0] dark:bg-stone-800/50 border-[#EAE2D6] dark:border-stone-700/70'
            }`}
          >
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold text-stone-400 dark:text-stone-500">
                {clozeExercise.hasInlineBlank
                  ? '点击下方词块，填入最地道的英文表达'
                  : '根据上方中文语境，选出最地道的英文表达'}
              </span>
              {status === 'correct' && (
                <button
                  type="button"
                  onClick={() => playNativeSentence(clozeExercise.fullSentence)}
                  className={`inline-flex items-center space-x-1 text-xs font-medium cursor-pointer transition-colors ${
                    isPlayingAudio
                      ? 'text-amber-700 dark:text-amber-300'
                      : 'text-emerald-700 dark:text-emerald-300 hover:underline'
                  }`}
                >
                  <Volume2 className={`w-3.5 h-3.5 ${isPlayingAudio ? 'animate-pulse' : ''}`} />
                  <span>{isPlayingAudio ? '原声播放中...' : '重听原声'}</span>
                </button>
              )}
            </div>

            <p className="text-base sm:text-lg font-serif text-stone-900 dark:text-stone-100 leading-[2.05] tracking-tight">
              {clozeExercise.hasInlineBlank && <span>{clozeExercise.beforeText}</span>}
              <button
                type="button"
                disabled={status === 'correct' || !selectedClozeOption}
                onClick={() =>
                  selectedClozeOption && handleSelectClozeOption(selectedClozeOption.id)
                }
                className={`inline-flex items-center justify-center align-baseline ${
                  clozeExercise.hasInlineBlank ? 'mx-1' : ''
                } px-3 py-0.5 rounded-xl font-serif text-base sm:text-lg transition-all min-w-[110px] ${
                  status === 'correct'
                    ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-900 dark:text-emerald-200 border border-emerald-400 font-bold cursor-default'
                    : status === 'wrong' && selectedClozeOption
                    ? 'bg-rose-100 dark:bg-rose-900/50 text-rose-800 dark:text-rose-200 border border-rose-400 font-bold cursor-pointer'
                    : selectedClozeOption
                    ? 'bg-[#FFFEFA] dark:bg-stone-900 text-[#8A4B0F] dark:text-amber-300 border-2 border-amber-500 font-bold shadow-xs cursor-pointer hover:bg-amber-50/70'
                    : 'bg-[#FFFEFA]/70 dark:bg-stone-900/50 text-stone-400 dark:text-stone-500 border-2 border-dashed border-[#D3C7B4] dark:border-stone-600 text-xs font-sans font-medium cursor-default'
                }`}
                title={selectedClozeOption && status !== 'correct' ? '点击移回词块' : undefined}
              >
                {selectedClozeOption
                  ? selectedClozeOption.text
                  : clozeExercise.hasInlineBlank
                  ? '选词填入'
                  : '选择表达'}
              </button>
              {clozeExercise.hasInlineBlank && <span>{clozeExercise.afterText}</span>}
            </p>

            {!clozeExercise.hasInlineBlank &&
              status === 'correct' &&
              clozeExercise.fullSentence && (
                <p className="mt-3 pt-3 border-t border-emerald-200/80 dark:border-emerald-800/60 text-sm sm:text-base font-serif text-stone-700 dark:text-stone-200 leading-relaxed">
                  {clozeExercise.fullSentence}
                </p>
              )}
          </div>

          {/* 2x2 Tactile Word Bank */}
          {status !== 'correct' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {clozeExercise.options.map((opt, idx) => {
                const isSelected = selectedOptionId === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handleSelectClozeOption(opt.id)}
                    className={`min-h-[46px] px-4 py-2.5 rounded-2xl text-left font-serif text-sm sm:text-base font-semibold transition-all duration-150 flex items-center justify-between gap-2 cursor-pointer select-none ${
                      isSelected
                        ? 'bg-[#F3ECE1]/80 dark:bg-stone-800/80 border border-dashed border-amber-400/80 text-amber-800/60 dark:text-amber-300/60'
                        : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-800 dark:text-stone-100 border border-[#DDD3C3] dark:border-stone-700 border-b-[3px] hover:border-amber-500 hover:text-amber-900 dark:hover:text-amber-300 active:border-b active:translate-y-[2px]'
                    }`}
                  >
                    <span className="flex items-center space-x-2.5 min-w-0">
                      <span className="w-5 h-5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 text-[11px] font-mono font-bold text-stone-500 dark:text-stone-400 flex items-center justify-center shrink-0 tabular-nums">
                        {idx + 1}
                      </span>
                      <span className="truncate">{opt.text}</span>
                    </span>
                    {isSelected && (
                      <span className="text-[11px] font-sans font-medium text-amber-700 dark:text-amber-400 shrink-0">
                        已填入
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================== */}
      {/* STAGE 2: SEMANTIC CHUNK BUILDER (意群拼句)  */}
      {/* ========================================== */}
      {mode === 'chunks' && chunkExercise && (
        <div className="space-y-4">
          {/* Answer Assembly Tray (supports direct drag-and-insert reordering) */}
          <div
            ref={trayRef}
            key={`chunk-tray-${shakeSeq}`}
            className={`min-h-[96px] p-4 rounded-2xl border transition-colors flex flex-col justify-between gap-2.5 ${
              status === 'correct'
                ? 'bg-emerald-50/60 dark:bg-emerald-950/25 border-emerald-300 dark:border-emerald-800/70'
                : dragVisual && !dragVisual.isOutsideTray
                ? 'bg-amber-50/45 dark:bg-amber-950/20 border-amber-400 dark:border-amber-600/80 ring-2 ring-amber-400/20'
                : status === 'wrong'
                ? 'bg-rose-50/45 dark:bg-rose-950/20 border-rose-300 dark:border-rose-800/70 animate-gentle-shake'
                : 'bg-[#FAF6F0] dark:bg-stone-800/50 border-[#EAE2D6] dark:border-stone-700/70'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-[11px] text-stone-400 dark:text-stone-500">
              <span>
                {status === 'correct'
                  ? '完整地道句子'
                  : placedTiles.length >= 2
                  ? '拖动词块可插入任意位置 · 点击移回'
                  : chunkExercise.hasDistractor
                  ? '点选或拖入下方词块拼句（含 1 个干扰词块）'
                  : '点选或拖入下方意群词块，按语序拼出完整句子'}
              </span>
              <span className="font-mono tabular-nums shrink-0">
                {placedTiles.length} / {chunkExercise.correctChunks.length} 块
              </span>
            </div>

            {placedTiles.length === 0 ? (
              <div
                className={`py-2 text-xs italic transition-colors ${
                  dragVisual && !dragVisual.isOutsideTray
                    ? 'text-amber-700 dark:text-amber-300 font-medium not-italic'
                    : 'text-stone-400 dark:text-stone-500'
                }`}
              >
                {dragVisual && !dragVisual.isOutsideTray
                  ? '松手即可放入这里…'
                  : '点击或拖动下方词块填入这里…'}
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2.5 py-0.5">
                {placedTiles.map((tile, idx) => {
                  const verdict = chunkSlotVerdicts[idx];
                  const isBeingDragged =
                    dragVisual?.source === 'placed' && dragVisual.tileId === tile.id;
                  const showLeftBar =
                    dragVisual !== null &&
                    !dragVisual.isOutsideTray &&
                    dragVisual.visualAnchorIdx === idx &&
                    dragVisual.visualSide === 'left';
                  const showRightBar =
                    dragVisual !== null &&
                    !dragVisual.isOutsideTray &&
                    dragVisual.visualAnchorIdx === idx &&
                    dragVisual.visualSide === 'right';

                  const tileTone = isBeingDragged
                    ? 'bg-[#F3ECE1]/70 dark:bg-stone-800/60 text-stone-400 border-dashed border-amber-400 opacity-45'
                    : status === 'correct'
                    ? 'bg-emerald-100/90 dark:bg-emerald-900/50 text-emerald-900 dark:text-emerald-100 border-emerald-400/80 cursor-default'
                    : verdict === 'ok'
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-300 cursor-grab active:cursor-grabbing'
                    : verdict === 'wrong'
                    ? 'bg-rose-100/90 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-400 cursor-grab active:cursor-grabbing'
                    : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-900 dark:text-stone-100 border-[#D8CEBE] dark:border-stone-600 hover:border-amber-500 cursor-grab active:cursor-grabbing';

                  return (
                    <div key={tile.id} className="relative inline-flex items-center">
                      {showLeftBar && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -left-[7px] top-0.5 bottom-0.5 w-1 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.65)] z-20"
                        />
                      )}

                      <button
                        ref={(el) => {
                          slotRefs.current[idx] = el;
                        }}
                        type="button"
                        disabled={status === 'correct'}
                        onPointerDown={(e) => handleChunkPointerDown(e, tile, 'placed', idx)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            handleRemovePlacedTile(tile.id);
                          }
                        }}
                        className={`min-h-[40px] px-3 py-1.5 rounded-xl border text-sm sm:text-base font-serif font-medium shadow-2xs transition-colors duration-150 inline-flex items-center select-none ${
                          status !== 'correct' ? 'touch-none' : ''
                        } ${tileTone}`}
                        title={
                          status !== 'correct'
                            ? '拖动插入到任意位置，或点击移回词块区'
                            : undefined
                        }
                      >
                        <span>{tile.text}</span>
                      </button>

                      {showRightBar && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute -right-[7px] top-0.5 bottom-0.5 w-1 rounded-full bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.65)] z-20"
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bank Utility Row + Spatially Stable Chunk Word Bank */}
          {status !== 'correct' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs px-0.5">
                <button
                  type="button"
                  onClick={handleHintNextChunk}
                  className="inline-flex items-center space-x-1 text-amber-800 dark:text-amber-300 hover:text-amber-950 font-medium cursor-pointer transition-colors"
                >
                  <Lightbulb className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>提示下一块</span>
                </button>

                <button
                  type="button"
                  onClick={handleResetChunks}
                  disabled={placedTileIds.length === 0}
                  className="inline-flex items-center space-x-1 text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>清空重拼</span>
                </button>
              </div>

              <div className="flex flex-wrap gap-2.5 pt-0.5">
                {chunkExercise.bankTiles.map((tile) => {
                  const isUsed = placedTileIds.includes(tile.id);
                  const isDraggingFromBank =
                    dragVisual?.source === 'bank' && dragVisual.tileId === tile.id;
                  return (
                    <button
                      key={tile.id}
                      type="button"
                      disabled={isUsed}
                      onPointerDown={(e) => {
                        if (!isUsed) handleChunkPointerDown(e, tile, 'bank', -1);
                      }}
                      onKeyDown={(e) => {
                        if (!isUsed && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          handleTapBankTile(tile.id);
                        }
                      }}
                      aria-hidden={isUsed}
                      tabIndex={isUsed ? -1 : 0}
                      className={`min-h-[44px] px-3.5 py-2 rounded-xl font-serif text-sm sm:text-base font-medium transition-all duration-150 select-none ${
                        isUsed || isDraggingFromBank
                          ? 'bg-[#F3ECE1]/70 dark:bg-stone-800/50 border border-dashed border-[#D8CEBE] dark:border-stone-700 text-transparent pointer-events-none'
                          : 'touch-none bg-[#FFFEFA] dark:bg-stone-900 text-stone-800 dark:text-stone-100 border border-[#DDD3C3] dark:border-stone-700 border-b-[3px] hover:border-amber-500 hover:text-amber-900 dark:hover:text-amber-300 active:border-b active:translate-y-[2px] cursor-grab active:cursor-grabbing'
                      }`}
                    >
                      {tile.text}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Floating Tactile Drag Preview */}
          {dragVisual && (
            <div
              aria-hidden="true"
              className="fixed top-0 left-0 z-50 pointer-events-none"
              style={{
                transform: `translate3d(${dragVisual.x}px, ${dragVisual.y}px, 0) translate(-50%, -50%) scale(1.04)`,
              }}
            >
              <div
                className={`min-h-[42px] px-3.5 py-2 rounded-xl border-2 font-serif text-sm sm:text-base font-semibold shadow-xl inline-flex items-center ${
                  dragVisual.isOutsideTray && dragVisual.source === 'placed'
                    ? 'bg-rose-50 dark:bg-rose-950/90 text-rose-800 dark:text-rose-200 border-rose-400'
                    : 'bg-[#FFFEFA] dark:bg-stone-900 text-amber-950 dark:text-amber-200 border-amber-500'
                }`}
              >
                <span>{dragVisual.text}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ========================================== */}
      {/* FEEDBACK BANNER (WRONG / HINT / CORRECT)   */}
      {/* ========================================== */}
      {feedbackMsg && status !== 'correct' && (
        <div
          className={`p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 animate-in fade-in duration-150 ${
            status === 'wrong'
              ? 'bg-rose-50/80 dark:bg-rose-950/30 border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200'
              : 'bg-[#F6EBDA]/70 dark:bg-amber-950/30 border-amber-200/80 dark:border-amber-800/60 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-start space-x-2 min-w-0">
            {status === 'wrong' ? (
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <Lightbulb className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            )}
            <span className="leading-relaxed">{feedbackMsg}</span>
          </div>

          {wrongCount >= 1 && (
            <button
              type="button"
              onClick={mode === 'cloze' ? handleRevealClozeAnswer : handleRevealChunkAnswer}
              className="text-xs font-semibold underline text-rose-700 dark:text-rose-300 hover:text-rose-900 shrink-0 cursor-pointer"
            >
              直接看答案
            </button>
          )}
        </div>
      )}

      {status === 'correct' && (
        <div className="space-y-3 animate-in fade-in duration-200">
          <div className="p-4 rounded-2xl bg-emerald-50/85 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/70 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-2.5">
              <div className="w-8 h-8 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-2xs">
                <Check className="w-4 h-4 stroke-[2.75]" />
              </div>
              <div>
                <div className="flex items-center space-x-2">
                  <span className="text-sm font-bold text-emerald-900 dark:text-emerald-200">
                    {usedHint
                      ? '已展示完整表达，跟着读一遍加深印象'
                      : displayCombo >= 3
                      ? '语感拉满！连续一次答对'
                      : displayCombo === 2
                      ? '漂亮！连续答对'
                      : '地道准确！'}
                  </span>
                  {displayCombo >= 2 && !usedHint && (
                    <span className="inline-flex items-center space-x-0.5 text-xs font-extrabold text-amber-700 dark:text-amber-300 font-mono tabular-nums animate-combo-pop">
                      <Flame className="w-3.5 h-3.5 fill-amber-500 text-amber-600" />
                      <span>×{displayCombo}</span>
                    </span>
                  )}
                </div>
                <p className="text-xs text-emerald-800/80 dark:text-emerald-300/80 mt-0.5">
                  核心表达：<span className="font-serif font-bold">{card.expression}</span>
                  {!isPlaceholderMeaning(card.chineseMeaning) && (
                    <>（{card.chineseMeaning}）</>
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => playNativeSentence(speakableSentence)}
              className={`px-3.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center space-x-1.5 cursor-pointer transition-colors shrink-0 ${
                isPlayingAudio
                  ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                  : 'bg-[#FFFEFA] dark:bg-stone-800 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300 hover:border-emerald-400'
              }`}
            >
              <Volume2 className={`w-3.5 h-3.5 ${isPlayingAudio ? 'animate-pulse' : ''}`} />
              <span>{isPlayingAudio ? '播放中...' : '听原声'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* PRIMARY ACTION FOOTER                      */}
      {/* ========================================== */}
      <div className="pt-2 border-t border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between gap-3">
        {status !== 'correct' ? (
          <>
            <button
              type="button"
              onClick={() => onAdvance('again')}
              className="py-2.5 px-4 rounded-xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800/60 hover:bg-[#F3ECE1] text-stone-600 dark:text-stone-300 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              跳过 · 稍后巩固
            </button>

            <button
              type="button"
              onClick={mode === 'cloze' ? handleCheckCloze : handleCheckChunks}
              disabled={mode === 'cloze' ? !selectedOptionId : placedTileIds.length === 0}
              className={`flex-1 py-2.5 px-5 rounded-xl font-semibold text-xs sm:text-sm transition-all flex items-center justify-center space-x-1.5 whitespace-nowrap ${
                (mode === 'cloze' ? Boolean(selectedOptionId) : placedTileIds.length > 0)
                  ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-xs cursor-pointer'
                  : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-400 cursor-not-allowed'
              }`}
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{mode === 'cloze' ? '检查答案' : '检查拼句'}</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onAdvance('again')}
              className="py-2.5 px-4 rounded-xl border border-[#EAE2D6] dark:border-amber-900/50 bg-[#FAF6F0] dark:bg-amber-950/20 hover:bg-[#F3ECE1] text-stone-700 dark:text-amber-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
            >
              还不够熟 · 稍后重练
            </button>

            <button
              type="button"
              onClick={() => onAdvance(usedHint ? 'hard' : 'good')}
              className="flex-1 py-2.5 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold shadow-xs transition-all flex items-center justify-center space-x-1.5 cursor-pointer whitespace-nowrap"
            >
              <span>继续下一句</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
};
