export interface Collocation {
  phrase: string;
  translation: string;
  note?: string;
}

export interface ExampleSentence {
  id?: string;
  en: string;
  zh: string;
  zhHighlight?: string;
  scene: string;
  scenarioDescription?: string;
  source?: 'user' | 'system';
  pinned?: boolean;
  createdAt?: string;
}

export interface CollectedVocabItem {
  expression: string;
  chineseMeaning?: string;
}

export interface CollectSentenceContext {
  en: string;
  zh?: string;
  zhHighlight?: string;
  alignedZhPromise?: Promise<string>;
  scene?: string;
  scenarioDescription?: string;
  sourceExpression?: string;
}

export interface UserSentenceRecord {
  id: string;
  sentence: string;
  promptScenario?: string;
  score: number;
  status: 'perfect' | 'natural' | 'minor_slip' | 'needs_work';
  isGrammaticallyCorrect: boolean;
  isCollocationNatural: boolean;
  isSentenceComplete?: boolean;
  missingParts?: string[];
  feedback: string;
  nativeAlternative: string;
  alternativeAnalysis: string;
  praisePoints?: string[];
  zhTranslation?: string;
  zhHighlight?: string;
  createdAt: string;
}

export type MasteryStage = 'new' | 'learning' | 'reviewing' | 'mastered';
export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy';

export interface ReviewHistoryItem {
  date: string;
  grade: ReviewGrade;
  previousInterval: number;
  newInterval: number;
}

export interface ExpressionCard {
  id: string;
  expression: string;
  phoneticUs: string;
  phoneticUk: string;
  partOfSpeech: string;
  chineseMeaning: string;
  englishDefinition?: string;
  register: string;
  level: string;
  nuance: string;
  collocations: Collocation[];
  examples: ExampleSentence[];
  memoryHook: string;
  sentencePrompt: string;
  sentenceScenarios?: string[];
  userSentences: UserSentenceRecord[];
  tags: string[];
  starred: boolean;
  createdAt: string;

  // SRS / Ebbinghaus fields
  repetition: number;
  intervalDays: number;
  easeFactor: number;
  nextReviewDate: string; // ISO date string (YYYY-MM-DD)
  lastReviewedAt: string | null;
  reviewHistory: ReviewHistoryItem[];
  masteryStage: MasteryStage;
}

export interface SentenceEvaluationResult {
  score: number;
  status: 'perfect' | 'natural' | 'minor_slip' | 'needs_work';
  isGrammaticallyCorrect: boolean;
  isCollocationNatural: boolean;
  isSentenceComplete?: boolean;
  usesTargetExpression?: boolean;
  missingParts?: string[];
  feedback: string;
  nativeAlternative: string;
  alternativeAnalysis: string;
  praisePoints?: string[];
  userZhTranslation?: string;
  userZhHighlight?: string;
  nativeZhTranslation?: string;
  nativeZhHighlight?: string;
  _pointsCharged?: number;
  _usedFallbackModel?: boolean;
}

export interface ComboScenario {
  scenarioTitle: string;
  scenarioCategory: string;
  scenarioDescription: string;
  chineseComboExample?: string;
  thoughtStarter?: string;
  modelParagraph?: string;
}

export interface ComboExpressionFeedback {
  expression: string;
  isUsed: boolean;
  isNatural: boolean;
  comment: string;
}

export interface ComboEvaluationResult {
  overallScore: number;
  status: 'perfect' | 'natural' | 'minor_slip' | 'needs_work';
  isAllUsed: boolean;
  expressionFeedbacks: ComboExpressionFeedback[];
  cohesionAndFlow: string;
  nativeAlternative: string;
  alternativeAnalysis: string;
  praisePoints: string[];
}

export interface ComboPracticeRecord {
  id: string;
  expressions: string[];
  scenarioTitle: string;
  scenarioDescription: string;
  userParagraph: string;
  score: number;
  status: 'perfect' | 'natural' | 'minor_slip' | 'needs_work';
  nativeAlternative: string;
  alternativeAnalysis: string;
  createdAt: string;
}

export interface WordTokenAnalysis {
  word: string;
  lemma?: string;
  phonetic?: string;
  partOfSpeech?: string;
  meaning: string;
  isTarget?: boolean;
}

export interface SentenceAnalysisResult {
  sentence: string;
  translation?: string;
  tokens: WordTokenAnalysis[];
  keyPhrases?: { phrase: string; phonetic?: string; meaning: string }[];
  grammarBreakdown?: string;
  nuanceNote?: string;
}

export interface DictionaryLookupResult {
  word: string;
  lemma?: string;
  phoneticUs?: string;
  phoneticUk?: string;
  partOfSpeech?: string;
  contextualMeaning?: string;
  zhHighlight?: string;
  definitions?: { pos?: string; meaning: string; enDef?: string }[];
  commonPhrases?: { phrase: string; meaning: string }[];
  inflections?: string;
}

export interface VlogProsodyWord {
  text: string;
  isStressed?: boolean;
  weakForm?: string;
  isLinkedToNext?: boolean;
  intonationArrow?: '↗' | '↘' | string;
  isKeyExpression?: boolean;
}

export interface VlogHighlightedExpression {
  expression: string;
  chineseMeaning: string;
  nuance?: string;
  collocation?: string;
}

export interface VlogTranscriptLine {
  id: string;
  startSeconds: number;
  endSeconds: number;
  textEn: string;
  textZh: string;
  prosodyTip?: string;
  highlightedExpression?: VlogHighlightedExpression;
  prosodyWords?: VlogProsodyWord[];
}

export interface VlogExpressionRef {
  expression: string;
  meaning: string;
  lineId: string;
}

export interface VlogClip {
  id: string;
  title: string;
  vlogger: string;
  category: string;
  level: string;
  durationSeconds: number;
  videoUrl: string;
  thumbnailUrl: string;
  contextDescription: string;
  expressionsList: VlogExpressionRef[];
  transcript: VlogTranscriptLine[];
}

