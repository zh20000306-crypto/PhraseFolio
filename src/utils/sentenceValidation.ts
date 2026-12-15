export interface SentenceValidationResult {
  valid: boolean;
  reason?: string;
}

const REPEATED_CHAR_WORD_RE = /^([a-zA-Z])\1{2,}$/;

/**
 * Lightweight, zero-cost validation to prevent accidental 1-word or gibberish
 * submissions (e.g. "ggg", "123", "a") from wasting AI points and latency.
 */
export function validateFreewriteSentence(rawInput: string): SentenceValidationResult {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      reason: '请先写下一句英语（或中英混写句子）再提交，本次未消耗点数。',
    };
  }

  const englishWords = trimmed.match(/[a-zA-Z]+(?:'[a-zA-Z]+)*/g) || [];
  const chineseChars = trimmed.match(/[\u4e00-\u9fff]/g) || [];
  const hasChinese = chineseChars.length > 0;

  if (englishWords.length === 0 && chineseChars.length === 0) {
    return {
      valid: false,
      reason: '请输入包含英文单词的完整句子（不能仅含数字或符号），本次未消耗点数。',
    };
  }

  // Catch obvious keyboard-mashing like "ggg", "aaaa", "kkk hhh"
  if (
    !hasChinese &&
    englishWords.length > 0 &&
    englishWords.every((w) => w.length === 1 || REPEATED_CHAR_WORD_RE.test(w))
  ) {
    return {
      valid: false,
      reason: '检测到无效重复字符，请用目标表达写一句真实的完整句子（本次未消耗点数）。',
    };
  }

  // Pure English requires at least 2 words for a meaningful sentence check
  if (!hasChinese && englishWords.length < 2) {
    return {
      valid: false,
      reason: '请至少输入包含 2 个以上单词的完整句子再提交精批（当前内容过短，未消耗点数）。',
    };
  }

  // Mixed Chinese-English requires at least 4 total meaningful units (English words + Chinese chars)
  if (hasChinese && englishWords.length + chineseChars.length < 4) {
    return {
      valid: false,
      reason: '句子过短，请补充更完整的语境后再提交精批（支持中英混写，本次未消耗点数）。',
    };
  }

  return { valid: true };
}
