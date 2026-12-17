import { ExampleSentence, ExpressionCard, UserSentenceRecord } from '../types/card';

function normalizeSentenceKey(text: string): string {
  return (text || '')
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ');
}

export function isUserExample(example?: ExampleSentence | null): boolean {
  return Boolean(example && example.source === 'user');
}

export function getUserExamples(card?: ExpressionCard | null): ExampleSentence[] {
  if (!card || !Array.isArray(card.examples)) return [];
  const raw = card.examples.filter((eg) => eg && eg.en && eg.source === 'user');
  const pinned = raw.filter((eg) => Boolean(eg.pinned));
  const regular = raw.filter((eg) => !eg.pinned);
  return [...pinned, ...regular];
}

export function getSystemExamples(card?: ExpressionCard | null): ExampleSentence[] {
  if (!card || !Array.isArray(card.examples)) return [];
  return card.examples.filter((eg) => eg && eg.en && eg.source !== 'user');
}

/**
 * Returns examples ordered with user's own saved examples first, followed by system reference examples.
 * Used in Flashcard Quick Study and Card Detail views so personal examples take priority while
 * keeping system examples accessible as reference and fallback.
 */
export function getOrderedCardExamples(card?: ExpressionCard | null): ExampleSentence[] {
  if (!card) return [];
  const userExamples = getUserExamples(card);
  const systemExamples = getSystemExamples(card);
  return [...userExamples, ...systemExamples];
}

export function isPlaceholderMeaning(meaning?: string | null): boolean {
  const trimmed = (meaning || '').trim();
  if (!trimmed) return true;
  if (trimmed === '待补充释义') return true;
  if (trimmed.startsWith('拼写待确认')) return true;
  return false;
}

export function hasRealChineseMeaning(card?: ExpressionCard | null): boolean {
  return Boolean(card && !isPlaceholderMeaning(card.chineseMeaning));
}

export function isTemplatePlaceholderNuance(nuance?: string | null): boolean {
  const trimmed = (nuance || '').trim();
  if (!trimmed) return false;
  return (
    /^示例\s*[：:].*(?:只填|自动\s*AI\s*补全|导入时)/i.test(trimmed) ||
    trimmed.includes('只填「地道表达」即可')
  );
}

export function getCleanNuance(nuance?: string | null): string {
  const trimmed = (nuance || '').trim();
  if (!trimmed || isTemplatePlaceholderNuance(trimmed)) return '';
  return trimmed;
}

/**
 * Returns the exact pool of examples to use in 今日轻练 (选词填空 / 意群拼句).
 * Rule: Once a card has any user-saved 「我的例句」, ONLY those user examples are used for
 * cloze & chunk review (no longer using system examples). When none exist (or all are deleted),
 * it falls back seamlessly to system examples.
 */
export function getPracticeExamples(card?: ExpressionCard | null): {
  examples: ExampleSentence[];
  usingUserExamples: boolean;
  hasRealExamples: boolean;
} {
  if (!card) {
    return { examples: [], usingUserExamples: false, hasRealExamples: false };
  }

  const userExamples = getUserExamples(card);
  if (userExamples.length > 0) {
    return {
      examples: userExamples,
      usingUserExamples: true,
      hasRealExamples: true,
    };
  }

  const systemExamples = getSystemExamples(card);
  if (systemExamples.length > 0) {
    return {
      examples: systemExamples.slice(0, 2),
      usingUserExamples: false,
      hasRealExamples: true,
    };
  }

  const realMeaning = !isPlaceholderMeaning(card.chineseMeaning)
    ? card.chineseMeaning.trim()
    : '';

  return {
    examples: [
      {
        scene: `[${card.register || '日常生活'} / 待补全语境]`,
        scenarioDescription: '',
        zh: realMeaning ? `在生活中想表达“${realMeaning}”的真实情境。` : '',
        en: `${card.expression}`,
        source: 'system',
      },
    ],
    usingUserExamples: false,
    hasRealExamples: false,
  };
}

export function isSentenceAlreadySavedAsUserExample(
  card: ExpressionCard | null | undefined,
  en: string
): boolean {
  const targetKey = normalizeSentenceKey(en);
  if (!card || !targetKey) return false;
  return getUserExamples(card).some((eg) => normalizeSentenceKey(eg.en) === targetKey);
}

/**
 * Prepends a newly saved 「我的例句」 to card.examples while preserving system examples
 * as fallback (up to 20 user examples + up to 2 system examples).
 */
export function addUserExampleToCard(
  card: ExpressionCard,
  newExample: Omit<ExampleSentence, 'source'>
): ExpressionCard {
  const cleanEn = (newExample.en || '').trim();
  if (!cleanEn) return card;

  const targetKey = normalizeSentenceKey(cleanEn);
  const existingUserRaw = (card.examples || []).filter(
    (eg) => eg && eg.en && eg.source === 'user'
  );
  const existingMatch = existingUserRaw.find(
    (eg) => normalizeSentenceKey(eg.en) === targetKey
  );

  const entry: ExampleSentence = {
    id:
      newExample.id ||
      existingMatch?.id ||
      `user-eg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    en: cleanEn,
    zh: (newExample.zh || '').trim(),
    zhHighlight: (newExample.zhHighlight || '').trim(),
    scene: newExample.scene || '我的例句',
    scenarioDescription: newExample.scenarioDescription || '',
    source: 'user',
    pinned: newExample.pinned ?? existingMatch?.pinned ?? false,
    createdAt: newExample.createdAt || new Date().toISOString().slice(0, 10),
  };

  const existingUser = existingUserRaw.filter(
    (eg) => normalizeSentenceKey(eg.en) !== targetKey
  );
  const existingSystem = getSystemExamples(card).slice(0, 2);

  return {
    ...card,
    examples: [entry, ...existingUser.slice(0, 19), ...existingSystem],
  };
}

/**
 * Toggles the pinned (⭐ 主力句) state on a user-saved 「我的例句」.
 */
export function togglePinUserExampleOnCard(
  card: ExpressionCard,
  target: ExampleSentence
): ExpressionCard {
  const targetKey = normalizeSentenceKey(target.en);
  const nextExamples = (card.examples || []).map((eg) => {
    if (eg.source !== 'user') return eg;
    const isMatch =
      target.id && eg.id ? eg.id === target.id : normalizeSentenceKey(eg.en) === targetKey;
    if (!isMatch) return eg;
    return {
      ...eg,
      pinned: !eg.pinned,
    };
  });

  return {
    ...card,
    examples: nextExamples,
  };
}

/**
 * Removes a user-saved 「我的例句」 from card.examples.
 * System examples stay intact so deleting the last custom example smoothly falls back to system ones.
 */
export function removeUserExampleFromCard(
  card: ExpressionCard,
  target: ExampleSentence
): ExpressionCard {
  const targetKey = normalizeSentenceKey(target.en);
  const nextExamples = (card.examples || []).filter((eg) => {
    if (eg.source !== 'user') return true;
    if (target.id && eg.id) return eg.id !== target.id;
    return normalizeSentenceKey(eg.en) !== targetKey;
  });

  return {
    ...card,
    examples: nextExamples,
  };
}

/**
 * Finds the matching UserSentenceRecord (AI score, original sentence, feedback)
 * for a saved 「我的例句」 so users can expand the original AI critique inline.
 */
export function findMatchingSentenceRecord(
  card: ExpressionCard | null | undefined,
  example: ExampleSentence
): UserSentenceRecord | null {
  if (!card || !Array.isArray(card.userSentences) || card.userSentences.length === 0) {
    return null;
  }
  const targetKey = normalizeSentenceKey(example.en);
  if (!targetKey) return null;

  for (const rec of card.userSentences) {
    if (
      normalizeSentenceKey(rec.nativeAlternative || '') === targetKey ||
      normalizeSentenceKey(rec.sentence || '') === targetKey
    ) {
      return rec;
    }
  }
  return null;
}

export interface InspirationTopic {
  text: string;
  keywords: string[];
  starter?: string;
}

const GENERIC_SCENARIO_PLACEHOLDER_PATTERNS = [
  /请在真实场景中用/,
  /写一个句子/,
  /造一个自然完整的英文句子/,
  /在日常生活中运用此表达/,
];

export function containsChineseCharacters(text?: string | null): boolean {
  if (!text) return false;
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * Filters out legacy placeholder prompts like `请在真实场景中用 "xxx" 写一个句子。`
 * so free-writing inspiration always shows concrete everyday-life scenes.
 */
export function isRealInspirationTopic(topic?: string | null): boolean {
  if (!topic || typeof topic !== 'string') return false;
  const trimmed = topic.trim();
  if (trimmed.length < 12) return false;
  if (/[：:，,、""“‘]\s*$/.test(trimmed)) return false;
  if (/(?:说|问道|表示|回答|提醒|叮嘱)\s*[：:]?\s*$/.test(trimmed)) return false;
  return !GENERIC_SCENARIO_PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(trimmed));
}

export function normalizeInspirationTopic(raw: any): InspirationTopic | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!isRealInspirationTopic(text)) return null;
    return { text, keywords: [] };
  }
  if (typeof raw === 'object') {
    const text = typeof raw.text === 'string' ? raw.text.trim() : '';
    if (!isRealInspirationTopic(text)) return null;
    const keywords = Array.isArray(raw.keywords)
      ? raw.keywords
          .map((k: any) => String(k || '').trim())
          .filter((k: string) => k.length > 0 && k.length <= 40)
          .slice(0, 3)
      : [];
    const starter =
      typeof raw.starter === 'string' && raw.starter.trim().length > 0
        ? raw.starter.trim().slice(0, 120)
        : undefined;
    return { text, keywords, starter };
  }
  return null;
}

/**
 * Zero-latency fallback micro-topics (with clickable keywords & sentence starters)
 * for Free-Writing inspiration when AI scenario generation is unavailable.
 */
export function getFallbackInspirationTopics(card: ExpressionCard): InspirationTopic[] {
  const meaning = hasRealChineseMeaning(card) ? card.chineseMeaning : card.expression;
  const isWork = card.register === '职场';
  if (isWork) {
    return [
      {
        text: `[工作沟通]：最近工作上遇到一件让你印象深刻的小事，试着用这个表达说出“${meaning}”的感受`,
        keywords: ['at work', 'earlier today', 'honestly'],
        starter: 'Earlier today at work, ...',
      },
      {
        text: `[同事闲聊]：午休喝咖啡或下班路上和同事吐槽/分享近况，顺口带出一句包含它的英文`,
        keywords: ['during lunch', 'my coworker', 'by the way'],
        starter: 'During lunch, I told my coworker that ...',
      },
      {
        text: `[项目协作]：回想最近一次开会、对需求或赶截止日期的瞬间，用它表达你的真实态度`,
        keywords: ['in the meeting', 'this week', 'make sure'],
        starter: 'In the meeting this week, ...',
      },
      {
        text: `[下班复盘]：给朋友发消息总结今天上班发生的小插曲，把“${meaning}”自然放进句子里`,
        keywords: ['after work', 'today was', 'finally'],
        starter: 'After a long day at work, ...',
      },
    ];
  }
  return [
    {
      text: `[朋友聊天]：和好朋友发微信或见面聊天时，结合最近发生的一件事说出“${meaning}”的感觉`,
      keywords: ['my friend', 'yesterday', 'to be honest'],
      starter: 'Yesterday, I told my friend ...',
    },
    {
      text: `[周末生活]：想想你上个周末或这周末的安排，用它随口描述一个真实的画面`,
      keywords: ['this weekend', 'hang out', 'so relaxing'],
      starter: 'This weekend, I just want to ...',
    },
    {
      text: `[出门日常]：回想一次逛街、探店、看电影或出游时的小插曲，用它讲给朋友听`,
      keywords: ['last night', 'didn’t expect', 'ended up'],
      starter: 'Last night, I didn’t expect ...',
    },
    {
      text: `[居家日常]：在家里和家人、伴侣或室友日常互动时，什么瞬间会脱口而出这句话？`,
      keywords: ['at home', 'every time', 'in the end'],
      starter: 'At home, whenever ...',
    },
  ];
}
