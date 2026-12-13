import { ExpressionCard } from '../types/card';
import {
  matchEnglishPhraseSpans,
  normalizeEnglishPhrase,
  tokenizeEnglishSentence,
} from './highlightMatcher';
import { isPlaceholderMeaning } from './userExamples';

export type PracticeStageMode = 'cloze' | 'chunks' | 'freewrite';

export interface ClozeOption {
  id: string;
  text: string;
  isCorrect: boolean;
  hintMeaning?: string;
}

export interface ClozeExercise {
  beforeText: string;
  afterText: string;
  answerText: string;
  fullSentence: string;
  hasInlineBlank: boolean;
  options: ClozeOption[];
}

export interface ChunkTile {
  id: string;
  text: string;
  isTargetExpression?: boolean;
  isDistractor?: boolean;
}

export interface ChunkExercise {
  fullSentence: string;
  correctChunks: ChunkTile[];
  bankTiles: ChunkTile[];
  hasDistractor: boolean;
}

// Curated fallback distractors when user library has very few cards
const FALLBACK_MULTI_WORD_DISTRACTORS = [
  'play it by ear',
  'call it a day',
  'get the hang of',
  'cut to the chase',
  'take it for granted',
  'in the same boat',
  'on the same page',
  'hit the nail on the head',
  'make ends meet',
  'burn the midnight oil',
  'keep an eye on',
  'sleep on it',
  'break the ice',
  'ring a bell',
  'under the weather',
  'down to earth',
];

const FALLBACK_SINGLE_WORD_DISTRACTORS = [
  'settled',
  'arranged',
  'handled',
  'sorted',
  'picked',
  'skipped',
  'covered',
  'wrapped',
  'shifted',
  'backed',
  'spontaneous',
  'genuine',
  'subtle',
  'hectic',
  'cozy',
  'smooth',
];

// Natural clause/phrase boundary starters for clean 2-3 word English chunking
const CHUNK_BOUNDARY_STARTERS = new Set([
  'to',
  'for',
  'with',
  'without',
  'in',
  'on',
  'at',
  'from',
  'into',
  'about',
  'after',
  'before',
  'during',
  'because',
  'since',
  'while',
  'when',
  'where',
  'if',
  'unless',
  'although',
  'though',
  'but',
  'and',
  'or',
  'so',
  'yet',
  'that',
  'which',
  'who',
]);

/**
 * Automatically chooses the optimal scaffolding stage based on SRS repetition count:
 * - repetition 0 (new/reset): Stage 1 Word-Bank Cloze (lowest friction, instant activation)
 * - repetition 1–2 (familiarizing): Stage 2 Semantic Chunk Builder (active word-order assembly)
 * - repetition 3+ (confident): Stage 3 Free Writing / Speaking with AI evaluation
 */
export function getRecommendedPracticeMode(card?: ExpressionCard | null): PracticeStageMode {
  if (!card) return 'cloze';
  const rep = Number(card.repetition || 0);
  if (rep <= 0) return 'cloze';
  if (rep <= 2) return 'chunks';
  return 'freewrite';
}

export function getStageMeta(mode: PracticeStageMode): {
  label: string;
  shortLabel: string;
  description: string;
} {
  if (mode === 'cloze') {
    return {
      label: '选词填空',
      shortLabel: '填空',
      description: '选出最地道的表达填入语境空缺',
    };
  }
  if (mode === 'chunks') {
    return {
      label: '意群拼句',
      shortLabel: '拼句',
      description: '按语序点选词块，拼出完整地道英文',
    };
  }
  return {
    label: '自由造句',
    shortLabel: '造句',
    description: '独立说出或写出你的英文句子，AI 实时检验',
  };
}

/**
 * Deterministic seeded PRNG so option order stays stable during renders for a given card+sentence
 */
function seededHash(str: string): number {
  let hash = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function deterministicShuffle<T>(items: T[], seedStr: string): T[] {
  const arr = [...items];
  let seed = seededHash(seedStr) || 1;
  for (let i = arr.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

interface TokenSpanRange {
  startTokenIdx: number;
  endTokenIdx: number;
  matchedText: string;
}

function findAllTargetTokenRanges(sentence: string, expression: string): TokenSpanRange[] {
  const { tokens, wordTokens } = tokenizeEnglishSentence(sentence);
  const spans = matchEnglishPhraseSpans(wordTokens, expression, true);

  if (spans.length === 0) {
    return [];
  }

  const wordIdxToTokenIdx = new Map<number, number>();
  for (let i = 0; i < tokens.length; i += 1) {
    const tk = tokens[i];
    if (tk.isWord) {
      wordIdxToTokenIdx.set(tk.wordIndex, i);
    }
  }

  const ranges: TokenSpanRange[] = [];
  for (const span of spans) {
    const firstTokenIdx = wordIdxToTokenIdx.get(span.startWordIndex);
    const lastTokenIdx = wordIdxToTokenIdx.get(span.endWordIndex);
    if (firstTokenIdx === undefined || lastTokenIdx === undefined || firstTokenIdx > lastTokenIdx) {
      continue;
    }
    const matchedText = tokens
      .slice(firstTokenIdx, lastTokenIdx + 1)
      .map((t) => t.text)
      .join('')
      .trim();
    if (matchedText) {
      ranges.push({ startTokenIdx: firstTokenIdx, endTokenIdx: lastTokenIdx, matchedText });
    }
  }

  return ranges;
}

function findTargetTokenRange(sentence: string, expression: string): TokenSpanRange | null {
  const ranges = findAllTargetTokenRanges(sentence, expression);
  return ranges.length > 0 ? ranges[0] : null;
}

function matchCapitalization(candidate: string, reference: string): string {
  if (!candidate || !reference) return candidate;
  const firstRef = reference[0];
  const isRefCapitalized =
    firstRef === firstRef.toUpperCase() && firstRef !== firstRef.toLowerCase();
  if (isRefCapitalized) {
    return candidate[0].toUpperCase() + candidate.slice(1);
  }
  return candidate;
}

/**
 * Builds Stage 1: Word-Bank Cloze exercise from a card and example sentence.
 * Blanks out the exact matched (possibly inflected) expression in the sentence and generates
 * 3 smart distractors from the user's library (with curated fallback pool).
 * Never leaks the unmasked English sentence when the expression cannot be matched verbatim.
 */
export function buildClozeExercise(
  card: ExpressionCard,
  sentence: string,
  allCards: ExpressionCard[]
): ClozeExercise {
  const cleanSentence = (sentence || '').trim();
  const { tokens } = tokenizeEnglishSentence(cleanSentence);
  const ranges = findAllTargetTokenRanges(cleanSentence, card.expression);
  const range = ranges.length > 0 ? ranges[0] : null;

  let beforeText = '';
  let afterText = '';
  let answerText = card.expression.trim();
  let hasInlineBlank = false;

  if (range) {
    hasInlineBlank = true;
    beforeText = tokens
      .slice(0, range.startTokenIdx)
      .map((t) => t.text)
      .join('');

    // Mask any additional occurrences of the same expression later in the sentence so they never leak the answer
    if (ranges.length > 1) {
      const extraRanges = ranges.slice(1);
      let cursor = range.endTokenIdx + 1;
      const parts: string[] = [];
      for (const extra of extraRanges) {
        if (extra.startTokenIdx < cursor) continue;
        parts.push(
          tokens
            .slice(cursor, extra.startTokenIdx)
            .map((t) => t.text)
            .join('')
        );
        parts.push('______');
        cursor = extra.endTokenIdx + 1;
      }
      parts.push(
        tokens
          .slice(cursor)
          .map((t) => t.text)
          .join('')
      );
      afterText = parts.join('');
    } else {
      afterText = tokens
        .slice(range.endTokenIdx + 1)
        .map((t) => t.text)
        .join('');
    }

    answerText = range.matchedText;
  } else {
    // Leak-proof fallback: never show the unmasked English sentence next to the blank slot
    hasInlineBlank = false;
    beforeText = '';
    afterText = '';
    answerText = card.expression.trim();
  }

  const targetNorm = normalizeEnglishPhrase(answerText);
  const targetExprNorm = normalizeEnglishPhrase(card.expression);
  const targetWordCount = answerText.split(/\s+/).filter(Boolean).length;
  const isSingleWord = targetWordCount <= 1;

  // Gather candidate distractors from the user's own library first
  const seen = new Set<string>([targetNorm, targetExprNorm]);
  const libraryCandidates: Array<{ text: string; score: number; meaning?: string }> = [];

  for (const other of allCards) {
    if (other.id === card.id) continue;
    const norm = normalizeEnglishPhrase(other.expression);
    if (!norm || seen.has(norm)) continue;
    const otherWords = other.expression.trim().split(/\s+/).filter(Boolean).length;
    // Prefer similar length (single-word with single-word, idiom with idiom) and same register
    let score = 0;
    if ((otherWords <= 1) === isSingleWord) score += 3;
    if (Math.abs(otherWords - targetWordCount) <= 1) score += 2;
    if (other.register === card.register) score += 1;
    libraryCandidates.push({
      text: matchCapitalization(other.expression.trim(), answerText),
      score,
      meaning: isPlaceholderMeaning(other.chineseMeaning)
        ? undefined
        : other.chineseMeaning.trim(),
    });
  }

  // Deterministic tie-breaking + top selection
  const shuffledLib = deterministicShuffle(
    libraryCandidates,
    `${card.id}:${cleanSentence}:lib`
  ).sort((a, b) => b.score - a.score);

  const distractors: ClozeOption[] = [];
  for (const item of shuffledLib) {
    if (distractors.length >= 3) break;
    const norm = normalizeEnglishPhrase(item.text);
    if (seen.has(norm)) continue;
    seen.add(norm);
    distractors.push({
      id: `opt-lib-${distractors.length}`,
      text: item.text,
      isCorrect: false,
      hintMeaning: item.meaning,
    });
  }

  // Fill remaining slots from curated fallback pool if user has < 4 cards
  const fallbackPool = deterministicShuffle(
    isSingleWord ? FALLBACK_SINGLE_WORD_DISTRACTORS : FALLBACK_MULTI_WORD_DISTRACTORS,
    `${card.id}:${cleanSentence}:fallback`
  );
  for (const raw of fallbackPool) {
    if (distractors.length >= 3) break;
    const norm = normalizeEnglishPhrase(raw);
    if (seen.has(norm)) continue;
    seen.add(norm);
    distractors.push({
      id: `opt-fb-${distractors.length}`,
      text: matchCapitalization(raw, answerText),
      isCorrect: false,
    });
  }

  const allOptions: ClozeOption[] = deterministicShuffle(
    [
      {
        id: 'opt-correct',
        text: answerText,
        isCorrect: true,
        hintMeaning: card.chineseMeaning,
      },
      ...distractors,
    ],
    `${card.id}:${cleanSentence}:opts`
  );

  return {
    beforeText,
    afterText,
    answerText,
    fullSentence: cleanSentence,
    hasInlineBlank,
    options: allOptions,
  };
}

/**
 * Splits a non-target clause into natural 2-3 word semantic chunks while preserving punctuation.
 */
function splitClauseIntoSemanticChunks(clause: string): string[] {
  const trimmed = clause.trim();
  if (!trimmed) return [];

  const rawWords = trimmed.split(/\s+/).filter(Boolean);
  if (rawWords.length <= 2) {
    return [rawWords.join(' ')];
  }

  const chunks: string[] = [];
  let current: string[] = [];

  for (let i = 0; i < rawWords.length; i += 1) {
    const word = rawWords[i];
    const cleanLower = word.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
    const endsWithMajorPunct = /[,.;:!?—–]$/.test(word);

    // Start a fresh chunk before natural phrase starters if current chunk already has >= 2 words
    if (
      current.length >= 2 &&
      CHUNK_BOUNDARY_STARTERS.has(cleanLower) &&
      rawWords.length - i >= 2
    ) {
      chunks.push(current.join(' '));
      current = [word];
      if (endsWithMajorPunct) {
        chunks.push(current.join(' '));
        current = [];
      }
      continue;
    }

    current.push(word);

    // End chunk cleanly at punctuation or once it reaches 3 words (leaving at least 2 words if possible)
    const remaining = rawWords.length - 1 - i;
    if (endsWithMajorPunct) {
      chunks.push(current.join(' '));
      current = [];
    } else if (current.length >= 3 && remaining >= 2) {
      chunks.push(current.join(' '));
      current = [];
    } else if (current.length >= 2 && remaining === 2) {
      chunks.push(current.join(' '));
      current = [];
    }
  }

  if (current.length > 0) {
    // Avoid dangling 1-word non-punctuation tail if previous chunk is short
    if (current.length === 1 && chunks.length > 0) {
      const prev = chunks[chunks.length - 1];
      const prevEndsPunct = /[,.;:!?—–]$/.test(prev);
      if (!prevEndsPunct && prev.split(/\s+/).length <= 2) {
        chunks[chunks.length - 1] = `${prev} ${current[0]}`;
      } else {
        chunks.push(current[0]);
      }
    } else {
      chunks.push(current.join(' '));
    }
  }

  return chunks;
}

/**
 * Builds Stage 2: Semantic Chunk Builder exercise (4–7 intact phrase tiles).
 * Locks the target expression into a single atomic chunk so users internalize it as one unit.
 */
export function buildChunkExercise(
  card: ExpressionCard,
  sentence: string,
  allCards: ExpressionCard[]
): ChunkExercise {
  const cleanSentence = (sentence || '').trim();
  const { tokens } = tokenizeEnglishSentence(cleanSentence);
  const range = findTargetTokenRange(cleanSentence, card.expression);

  const rawChunks: Array<{ text: string; isTargetExpression: boolean }> = [];

  if (range) {
    const beforeStr = tokens
      .slice(0, range.startTokenIdx)
      .map((t) => t.text)
      .join('')
      .trim();

    // Attach immediately trailing punctuation (e.g. "." or ",") onto the target expression if adjacent
    let endIdx = range.endTokenIdx;
    let targetStr = range.matchedText;
    if (
      endIdx + 1 < tokens.length &&
      !tokens[endIdx + 1].isWord &&
      /^[,.;:!?]+$/.test(tokens[endIdx + 1].text.trim())
    ) {
      targetStr = `${targetStr}${tokens[endIdx + 1].text.trim()}`;
      endIdx += 1;
    }

    const afterStr = tokens
      .slice(endIdx + 1)
      .map((t) => t.text)
      .join('')
      .trim();

    for (const c of splitClauseIntoSemanticChunks(beforeStr)) {
      rawChunks.push({ text: c, isTargetExpression: false });
    }
    rawChunks.push({ text: targetStr, isTargetExpression: true });
    for (const c of splitClauseIntoSemanticChunks(afterStr)) {
      rawChunks.push({ text: c, isTargetExpression: false });
    }
  } else {
    for (const c of splitClauseIntoSemanticChunks(cleanSentence)) {
      rawChunks.push({ text: c, isTargetExpression: false });
    }
  }

  // Balance chunk count into the sweet spot: 4 to 7 tiles
  // 1) If > 7 tiles, merge shortest adjacent non-target chunks
  while (rawChunks.length > 7) {
    let bestIdx = -1;
    let bestLen = Infinity;
    for (let i = 0; i < rawChunks.length - 1; i += 1) {
      if (rawChunks[i].isTargetExpression || rawChunks[i + 1].isTargetExpression) continue;
      const combinedLen = rawChunks[i].text.length + rawChunks[i + 1].text.length;
      if (combinedLen < bestLen) {
        bestLen = combinedLen;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    rawChunks.splice(bestIdx, 2, {
      text: `${rawChunks[bestIdx].text} ${rawChunks[bestIdx + 1].text}`,
      isTargetExpression: false,
    });
  }

  // 2) If < 4 tiles, split the longest non-target multi-word chunk once
  while (rawChunks.length < 4) {
    let splitIdx = -1;
    let maxWords = 1;
    for (let i = 0; i < rawChunks.length; i += 1) {
      if (rawChunks[i].isTargetExpression) continue;
      const wc = rawChunks[i].text.split(/\s+/).filter(Boolean).length;
      if (wc > maxWords) {
        maxWords = wc;
        splitIdx = i;
      }
    }
    if (splitIdx === -1) break;
    const words = rawChunks[splitIdx].text.split(/\s+/).filter(Boolean);
    const mid = Math.ceil(words.length / 2);
    rawChunks.splice(
      splitIdx,
      1,
      { text: words.slice(0, mid).join(' '), isTargetExpression: false },
      { text: words.slice(mid).join(' '), isTargetExpression: false }
    );
  }

  const correctChunks: ChunkTile[] = rawChunks.map((item, idx) => ({
    id: `chunk-${idx}`,
    text: item.text,
    isTargetExpression: item.isTargetExpression,
    isDistractor: false,
  }));

  // Add 1 subtle distractor only when card.repetition >= 2 so Stage 2 ramps gently
  let distractorTile: ChunkTile | null = null;
  if (Number(card.repetition || 0) >= 2) {
    const existingNorms = new Set(correctChunks.map((c) => normalizeEnglishPhrase(c.text)));
    const otherCards = deterministicShuffle(
      allCards.filter((c) => c.id !== card.id),
      `${card.id}:${cleanSentence}:chunk-dist`
    );
    for (const other of otherCards) {
      const norm = normalizeEnglishPhrase(other.expression);
      if (norm && !existingNorms.has(norm)) {
        distractorTile = {
          id: 'chunk-distractor',
          text: other.expression.trim(),
          isDistractor: true,
        };
        break;
      }
    }
    if (!distractorTile) {
      const fb = deterministicShuffle(
        FALLBACK_MULTI_WORD_DISTRACTORS,
        `${card.id}:${cleanSentence}:chunk-fb`
      ).find((phrase) => !existingNorms.has(normalizeEnglishPhrase(phrase)));
      if (fb) {
        distractorTile = {
          id: 'chunk-distractor',
          text: fb,
          isDistractor: true,
        };
      }
    }
  }

  const pool = distractorTile ? [...correctChunks, distractorTile] : [...correctChunks];
  let bankTiles = deterministicShuffle(pool, `${card.id}:${cleanSentence}:bank`);

  // Ensure the shuffled order isn't accidentally identical to the answer order
  if (
    bankTiles.length > 1 &&
    correctChunks.every((c, i) => bankTiles[i]?.id === c.id)
  ) {
    bankTiles = [...bankTiles.slice(1), bankTiles[0]];
  }

  return {
    fullSentence: cleanSentence,
    correctChunks,
    bankTiles,
    hasDistractor: Boolean(distractorTile),
  };
}

export function normalizeComparableSentence(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s+/g, ' ');
}

export interface MeaningQuizOption {
  id: string;
  meaning: string;
  isCorrect: boolean;
  sourceExpression?: string;
}

export interface MeaningQuizExercise {
  options: MeaningQuizOption[];
}

const FALLBACK_MEANING_DISTRACTORS: Array<{ expression: string; meaning: string }> = [
  { expression: 'play it by ear', meaning: '见机行事；走一步看一步' },
  { expression: 'call it a day', meaning: '今天就到这里；收工' },
  { expression: 'get the hang of', meaning: '掌握窍门；逐渐上手' },
  { expression: 'cut to the chase', meaning: '直奔主题；开门见山' },
  { expression: 'take it for granted', meaning: '习以为常；把……当成理所当然' },
  { expression: 'on the same page', meaning: '达成共识；想法一致' },
  { expression: 'hit the nail on the head', meaning: '一针见血；说到点子上' },
  { expression: 'sleep on it', meaning: '睡一觉再决定；考虑一晚' },
  { expression: 'break the ice', meaning: '打破僵局；活跃气氛' },
  { expression: 'ring a bell', meaning: '听起来耳熟；有点印象' },
  { expression: 'under the weather', meaning: '身体有点不舒服；状态欠佳' },
  { expression: 'down to earth', meaning: '脚踏实地；接地气' },
];

/**
 * Builds a 4-choice Chinese meaning recognition card (不背单词-style recovery)
 * when a user marks an expression as "忘记了" during Flashcard Quick Study.
 */
export function buildMeaningQuizExercise(
  card: ExpressionCard,
  allCards: ExpressionCard[],
  seedSuffix = '1'
): MeaningQuizExercise | null {
  if (!card || isPlaceholderMeaning(card.chineseMeaning)) {
    return null;
  }
  const targetMeaning = card.chineseMeaning.trim();
  const targetNorm = targetMeaning.toLowerCase();
  const usedMeanings = new Set<string>([targetNorm]);
  const distractors: MeaningQuizOption[] = [];

  // Prefer cards with the same register first for plausible semantic distractors
  const sameRegister = deterministicShuffle(
    allCards.filter(
      (c) =>
        c.id !== card.id &&
        (c.register || '').trim() === (card.register || '').trim() &&
        !isPlaceholderMeaning(c.chineseMeaning)
    ),
    `${card.id}:${seedSuffix}:same-reg`
  );

  const otherCards = deterministicShuffle(
    allCards.filter(
      (c) =>
        c.id !== card.id &&
        (c.register || '').trim() !== (card.register || '').trim() &&
        !isPlaceholderMeaning(c.chineseMeaning)
    ),
    `${card.id}:${seedSuffix}:other-reg`
  );

  for (const candidate of [...sameRegister, ...otherCards]) {
    if (distractors.length >= 3) break;
    const meaning = candidate.chineseMeaning.trim();
    const norm = meaning.toLowerCase();
    if (!meaning || usedMeanings.has(norm)) continue;
    usedMeanings.add(norm);
    distractors.push({
      id: `mq-dist-${candidate.id}`,
      meaning,
      isCorrect: false,
      sourceExpression: candidate.expression,
    });
  }

  if (distractors.length < 3) {
    const fallbacks = deterministicShuffle(
      FALLBACK_MEANING_DISTRACTORS,
      `${card.id}:${seedSuffix}:fb`
    );
    for (let i = 0; i < fallbacks.length && distractors.length < 3; i += 1) {
      const fb = fallbacks[i];
      const norm = fb.meaning.toLowerCase();
      if (usedMeanings.has(norm)) continue;
      if (normalizeEnglishPhrase(fb.expression) === normalizeEnglishPhrase(card.expression)) {
        continue;
      }
      usedMeanings.add(norm);
      distractors.push({
        id: `mq-fb-${i}`,
        meaning: fb.meaning,
        isCorrect: false,
        sourceExpression: fb.expression,
      });
    }
  }

  const options = deterministicShuffle<MeaningQuizOption>(
    [
      {
        id: `mq-correct-${card.id}`,
        meaning: targetMeaning || card.expression,
        isCorrect: true,
        sourceExpression: card.expression,
      },
      ...distractors,
    ],
    `${card.id}:${seedSuffix}:opts`
  );

  return { options };
}
