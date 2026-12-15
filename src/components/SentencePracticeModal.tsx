import React, { useEffect, useState } from 'react';
import {
  X,
  Sparkles,
  Send,
  Volume2,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  History,
  PenTool,
  BookOpen,
} from 'lucide-react';
import { ExpressionCard, SentenceEvaluationResult, UserSentenceRecord } from '../types/card';
import { prefetchCardAudio, prefetchEnglishAudio, speakEnglish } from '../utils/audio';
import { isQuotaLimitError, postJson } from '../utils/api';
import { validateFreewriteSentence } from '../utils/sentenceValidation';

interface SentencePracticeModalProps {
  card: ExpressionCard;
  isOpen: boolean;
  onClose: () => void;
  onSaveSentence: (cardId: string, record: UserSentenceRecord) => void;
}

export const SentencePracticeModal: React.FC<SentencePracticeModalProps> = ({
  card,
  isOpen,
  onClose,
  onSaveSentence,
}) => {
  // Input & Evaluation State
  const [userSentence, setUserSentence] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [evaluation, setEvaluation] = useState<SentenceEvaluationResult | null>(null);
  const [hasSaved, setHasSaved] = useState(false);

  // History Browsing (上一句 / 下一句)
  const historySentences = card.userSentences || [];
  const [historyIdx, setHistoryIdx] = useState(0);
  const [activeTab, setActiveTab] = useState<'write' | 'history'>('write');

  // Silently pre-warm card expression & examples when modal opens
  useEffect(() => {
    if (!isOpen) return;
    prefetchCardAudio(card, { priority: 'high' });
  }, [isOpen, card.id, card.expression]);

  // Pre-warm evaluated sentence & native polish immediately on AI response
  useEffect(() => {
    if (!isOpen || !evaluation) return;
    if (evaluation.nativeAlternative) {
      prefetchEnglishAudio(evaluation.nativeAlternative, 'us', 'high');
    }
    if (userSentence.trim()) {
      prefetchEnglishAudio(userSentence.trim(), 'us', 'normal');
    }
  }, [isOpen, evaluation?.nativeAlternative, userSentence]);

  // Pre-warm current & next historical sentence audio when browsing history
  useEffect(() => {
    if (!isOpen || activeTab !== 'history' || historySentences.length === 0) return;
    const targets = [historySentences[historyIdx], historySentences[historyIdx + 1]].filter(Boolean);
    for (const item of targets) {
      if (item.sentence) prefetchEnglishAudio(item.sentence, 'us', 'high');
      if (item.nativeAlternative) prefetchEnglishAudio(item.nativeAlternative, 'us', 'high');
    }
  }, [isOpen, activeTab, historyIdx, historySentences]);

  if (!isOpen) return null;

  const handleInsertPhrase = (phrase: string) => {
    setUserSentence((prev) => {
      if (!prev) return phrase;
      return `${prev} ${phrase}`;
    });
  };

  const handleEvaluate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userSentence.trim() || isSubmitting) return;

    const inputCheck = validateFreewriteSentence(userSentence);
    if (!inputCheck.valid) {
      setErrorMsg(inputCheck.reason || '请输入完整的句子后再提交精批（本次未消耗点数）。');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const data = await postJson<SentenceEvaluationResult>('/api/evaluate-sentence', {
        expression: card.expression,
        userSentence: userSentence.trim(),
      });

      setEvaluation(data);
      setHasSaved(false);
    } catch (err: any) {
      if (!isQuotaLimitError(err)) {
        console.warn('Sentence modal evaluate failed:', err?.message || err);
      }
      setErrorMsg(err?.message || '批改失败，请重试');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSaveToCard = () => {
    if (!evaluation) return;

    const newRecord: UserSentenceRecord = {
      id: `sent-${Date.now()}`,
      sentence: userSentence.trim(),
      promptScenario: '自主实战造句',
      score: evaluation.score,
      status: evaluation.status,
      isGrammaticallyCorrect: evaluation.isGrammaticallyCorrect,
      isCollocationNatural: evaluation.isCollocationNatural,
      feedback: evaluation.feedback,
      nativeAlternative: evaluation.nativeAlternative,
      alternativeAnalysis: evaluation.alternativeAnalysis,
      praisePoints: evaluation.praisePoints,
      createdAt: new Date().toISOString().split('T')[0],
    };

    onSaveSentence(card.id, newRecord);
    setHasSaved(true);
    setHistoryIdx(0); // point to newest
  };

  const handleResetForAnother = () => {
    setUserSentence('');
    setEvaluation(null);
    setHasSaved(false);
    setErrorMsg(null);
  };

  const currentHistorySentence = historySentences[historyIdx];

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-stone-950/70 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-in fade-in duration-200">
      <div className="bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl max-w-2xl w-full border border-[#EAE2D6] dark:border-stone-800 shadow-2xl overflow-hidden my-auto max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#EAE2D6] dark:border-stone-800 flex items-center justify-between bg-[#FAF6F0]/90 dark:bg-stone-900/70">
          <div className="flex items-center space-x-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 dark:bg-amber-400/10 text-amber-800 dark:text-amber-400 flex items-center justify-center font-bold">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-stone-900 dark:text-stone-100 text-base">
                自主造句实战与 AI 地道润色
              </h3>
              <p className="text-xs text-stone-500 dark:text-stone-400">
                自由自主造句 · 无需场景提示约束 · AI 直接基于你的原句与表达优化为纯正母语表达
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {historySentences.length > 0 && (
              <div className="flex bg-[#F3ECE1] dark:bg-stone-800 p-0.5 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setActiveTab('write')}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                    activeTab === 'write'
                      ? 'bg-[#FFFEFA] dark:bg-stone-700 text-amber-900 dark:text-amber-300 shadow-sm'
                      : 'text-stone-500 hover:text-stone-800'
                  }`}
                >
                  <span className="flex items-center space-x-1">
                    <PenTool className="w-3 h-3" />
                    <span>写新句子</span>
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className={`px-2.5 py-1 rounded-md font-medium transition-colors ${
                    activeTab === 'history'
                      ? 'bg-[#FFFEFA] dark:bg-stone-700 text-amber-900 dark:text-amber-300 shadow-sm'
                      : 'text-stone-500 hover:text-stone-800'
                  }`}
                >
                  <span className="flex items-center space-x-1">
                    <History className="w-3 h-3" />
                    <span>历史造句 ({historySentences.length})</span>
                  </span>
                </button>
              </div>
            )}

            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Tab 1: Write New Sentence */}
        {activeTab === 'write' && (
          <div className="p-5 overflow-y-auto flex-1 space-y-4">
            {/* Target expression summary */}
            <div className="p-4 rounded-xl bg-[#FAF6F0] dark:bg-amber-950/20 border border-[#EAE2D6] dark:border-amber-900/40">
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-xl font-bold font-serif text-stone-900 dark:text-stone-100">
                      {card.expression}
                    </span>
                    <button
                      type="button"
                      onClick={() => speakEnglish(card.expression)}
                      className="p-1 rounded text-amber-700 dark:text-amber-400 hover:bg-[#F6EBDA] dark:hover:bg-amber-900/50 transition-colors"
                      title="播放发音"
                    >
                      <Volume2 className="w-4 h-4" />
                    </button>
                    <span className="text-xs text-stone-500 font-mono">
                      {card.phoneticUs}
                    </span>
                  </div>
                  <div className="text-xs text-stone-700 dark:text-stone-300 mt-1 font-medium">
                    释义：{card.chineseMeaning}
                  </div>
                </div>
                <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[#F6EBDA] dark:bg-amber-900/50 text-[#8A4B0F] dark:text-amber-200">
                  {card.register}
                </span>
              </div>

              {/* English definition if available */}
              {card.englishDefinition && (
                <div className="mt-2 text-xs font-serif italic text-stone-600 dark:text-stone-300">
                  "{card.englishDefinition}"
                </div>
              )}

              {/* Quick collocation chips */}
              {card.collocations && card.collocations.length > 0 && (
                <div className="mt-3 pt-3 border-t border-[#EAE2D6] dark:border-amber-900/40 flex flex-wrap gap-1.5 items-center">
                  <span className="text-[11px] font-medium text-stone-500 dark:text-stone-400">
                    高频搭配：
                  </span>
                  {card.collocations.map((col, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleInsertPhrase(col.phrase)}
                      className="text-xs px-2.5 py-0.5 rounded-lg bg-[#FFFEFA] dark:bg-stone-800 border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:border-amber-400 hover:text-amber-800 transition-colors cursor-pointer"
                    >
                      + {col.phrase}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Input Form */}
            <form onSubmit={handleEvaluate} className="space-y-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-stone-800 dark:text-stone-200 flex items-center space-x-1.5">
                    <PenTool className="w-3.5 h-3.5 text-amber-700" />
                    <span>自由造句实战 (Free Writing)</span>
                  </label>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => handleInsertPhrase(card.expression)}
                      className="text-xs text-amber-700 dark:text-amber-400 hover:underline font-medium cursor-pointer"
                    >
                      + 插入 "{card.expression}"
                    </button>
                    {userSentence && (
                      <button
                        type="button"
                        onClick={() => {
                          setUserSentence('');
                          setEvaluation(null);
                          setErrorMsg(null);
                          setHasSaved(false);
                        }}
                        className="text-xs text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-stone-500 dark:text-stone-400">
                  请按你想表达的任何想法自由造句。AI 导师将直接基于你的句子与用词，量身润色为地道母语表达。
                </p>
              </div>

              <div className="relative">
                <textarea
                  value={userSentence}
                  onChange={(e) => {
                    const val = e.target.value;
                    setUserSentence(val);
                    if (!val.trim()) {
                      setEvaluation(null);
                      setErrorMsg(null);
                      setHasSaved(false);
                    } else if (hasSaved) {
                      setHasSaved(false);
                    }
                  }}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleEvaluate(e);
                    }
                  }}
                  placeholder={`用 "${card.expression}" 自由写下你想说的一句英语... (支持按 Cmd/Ctrl + Enter 快捷提交)`}
                  rows={3}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800 text-stone-900 dark:text-stone-100 placeholder-stone-400 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 transition-all font-sans leading-relaxed"
                  disabled={isSubmitting}
                />
              </div>

              {errorMsg && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200 text-xs flex items-center justify-between gap-2">
                  <div className="flex items-center space-x-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                    <span>{errorMsg}</span>
                  </div>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={(e) => handleEvaluate(e)}
                    className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-medium text-xs shrink-0 cursor-pointer disabled:cursor-not-allowed shadow-sm whitespace-nowrap"
                  >
                    {isSubmitting ? '重试中...' : '立即重试'}
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={isSubmitting || !userSentence.trim()}
                className="w-full py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:bg-stone-200 dark:disabled:bg-stone-800 disabled:text-stone-400 text-white font-medium text-sm flex items-center justify-center space-x-2 shadow-md shadow-amber-600/20 transition-all cursor-pointer disabled:cursor-not-allowed"
              >
                {isSubmitting ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>AI 极速深度批改中 (语法 · 地道度 · 润色)...</span>
                  </>
                ) : evaluation ? (
                  <>
                    <Send className="w-4 h-4" />
                    <span>重新提交 AI 智能批改 (2 点)</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>提交 AI 智能批改 (2 点)</span>
                  </>
                )}
              </button>
              <p className="text-[11px] text-center text-stone-400 dark:text-stone-500">
                旗舰模型自由造句精批 2 点/次，录入/补全/语音 1 点/次
              </p>
            </form>

            {/* Evaluation Result View */}
            {evaluation && (
              <div className="space-y-4 pt-2 border-t border-[#EAE2D6] dark:border-stone-800 animate-in fade-in slide-in-from-bottom-2 duration-300">
                {evaluation._usedFallbackModel && (
                  <div className="text-[11px] text-amber-800 dark:text-amber-300 bg-[#F6EBDA]/80 dark:bg-amber-950/50 border border-amber-200/70 dark:border-amber-800/50 rounded-lg px-3 py-1.5">
                    旗舰节点瞬时繁忙，已自动切换极速模型完成批改（本次仅扣 {evaluation._pointsCharged ?? 1} 点）
                  </div>
                )}
                {/* Score banner */}
                <div className="p-4 rounded-xl bg-gradient-to-r from-stone-900 to-stone-800 dark:from-stone-800 dark:to-stone-950 text-white flex items-center justify-between shadow-lg">
                  <div className="flex items-center space-x-3">
                    <div className="w-12 h-12 rounded-xl bg-amber-600 flex items-center justify-center text-white font-extrabold text-xl shadow-inner font-serif">
                      {evaluation.score}
                    </div>
                    <div>
                      <div className="flex items-center space-x-2">
                        <span className="font-bold text-sm">地道度评分</span>
                        <span
                          className={`text-xs px-2 py-0.5 rounded-full font-semibold ${
                            evaluation.score >= 90
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                              : evaluation.score >= 75
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                              : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                          }`}
                        >
                          {evaluation.score >= 90
                            ? '🌟 极度地道'
                            : evaluation.score >= 75
                            ? '👍 自然流畅'
                            : '💡 尚有提升空间'}
                        </span>
                      </div>
                      <div className="flex items-center space-x-3 text-xs text-stone-300 mt-1">
                        <span className="flex items-center space-x-1">
                          {evaluation.isGrammaticallyCorrect ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 text-rose-400" />
                          )}
                          <span>语法正确</span>
                        </span>
                        <span>•</span>
                        <span className="flex items-center space-x-1">
                          {evaluation.isCollocationNatural ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <AlertCircle className="w-3.5 h-3.5 text-amber-400" />
                          )}
                          <span>搭配地道</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => speakEnglish(userSentence)}
                    className="p-2 rounded-lg bg-stone-700/60 hover:bg-stone-700 text-stone-200 transition-colors cursor-pointer"
                    title="朗读你的造句"
                  >
                    <Volume2 className="w-4 h-4" />
                  </button>
                </div>

                {/* Feedback */}
                <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/60 space-y-1.5">
                  <div className="text-xs font-semibold text-stone-500 dark:text-stone-400 uppercase tracking-wider">
                    👨‍🏫 导师点评与语感解析
                  </div>
                  <p className="text-xs sm:text-sm text-stone-800 dark:text-stone-200 leading-relaxed whitespace-pre-line">
                    {evaluation.feedback}
                  </p>
                  {evaluation.praisePoints && evaluation.praisePoints.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {evaluation.praisePoints.map((point, i) => (
                        <span
                          key={i}
                          className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/50"
                        >
                          ✓ {point}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Native Polish Alternative */}
                {evaluation.nativeAlternative && (
                  <div className="p-4 rounded-xl bg-[#F6EBDA]/55 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-bold text-[#8A4B0F] dark:text-amber-300 flex items-center space-x-1.5">
                          <Sparkles className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                          <span>母语者地道润色 (Native Polish)</span>
                        </span>
                        <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-[#F6EBDA] dark:bg-amber-900/70 text-[#8A4B0F] dark:text-amber-200">
                          保持使用「{card.expression}」
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => speakEnglish(evaluation.nativeAlternative)}
                        className="p-1 rounded text-amber-700 dark:text-amber-300 hover:bg-[#F6EBDA] cursor-pointer"
                        title="朗读润色句子"
                      >
                        <Volume2 className="w-4 h-4" />
                      </button>
                    </div>
                    <p className="text-sm font-medium text-stone-900 dark:text-stone-100 italic font-serif">
                      "{evaluation.nativeAlternative}"
                    </p>
                    <p className="text-xs text-[#8A4B0F] dark:text-amber-300/90 leading-relaxed">
                      <span className="font-semibold">升级亮点：</span>
                      {evaluation.alternativeAnalysis}
                    </p>
                  </div>
                )}

                {/* Actions */}
                <div className="flex items-center space-x-3 pt-2">
                  {!hasSaved ? (
                    <button
                      type="button"
                      onClick={handleSaveToCard}
                      className="flex-1 py-2.5 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-medium text-sm flex items-center justify-center space-x-1.5 shadow-md shadow-amber-600/20 transition-all cursor-pointer"
                    >
                      <BookmarkCheck className="w-4 h-4" />
                      <span>保存我的造句到卡片</span>
                    </button>
                  ) : (
                    <div className="flex-1 py-2 px-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-300 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold text-center flex items-center justify-center space-x-1">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>已保存至该表达的历史造句库！</span>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={handleResetForAnother}
                    className="py-2.5 px-4 rounded-xl bg-[#F3ECE1] dark:bg-stone-800 hover:bg-[#EAE2D6] text-stone-700 dark:text-stone-300 text-sm font-medium flex items-center space-x-1 transition-colors cursor-pointer"
                    title="清空当前输入，继续写新句子"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>清空继续造句</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Tab 2: Historical Sentences Navigation (上一句 / 下一句) */}
        {activeTab === 'history' && (
          <div className="p-5 overflow-y-auto flex-1 space-y-4">
            {historySentences.length === 0 ? (
              <div className="py-12 text-center text-stone-400 space-y-2">
                <BookOpen className="w-8 h-8 mx-auto opacity-50" />
                <p className="text-sm font-medium">暂无历史造句记录</p>
              </div>
            ) : (
              <div className="space-y-4">
                {/* Navigation Bar: 上一句 / 下一句 */}
                <div className="flex items-center justify-between p-3 rounded-xl bg-[#F3ECE1] dark:bg-stone-800/80 border border-[#EAE2D6] dark:border-stone-700">
                  <button
                    type="button"
                    onClick={() => setHistoryIdx((prev) => Math.max(0, prev - 1))}
                    disabled={historyIdx === 0}
                    className="px-3 py-1.5 rounded-lg bg-[#FFFEFA] dark:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed flex items-center space-x-1 shadow-sm transition-all cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>上一句</span>
                  </button>

                  <div className="text-xs font-bold font-mono text-stone-600 dark:text-stone-300">
                    造句记录 {historyIdx + 1} / {historySentences.length}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setHistoryIdx((prev) =>
                        Math.min(historySentences.length - 1, prev + 1)
                      )
                    }
                    disabled={historyIdx >= historySentences.length - 1}
                    className="px-3 py-1.5 rounded-lg bg-[#FFFEFA] dark:bg-stone-700 text-stone-700 dark:text-stone-200 text-xs font-semibold disabled:opacity-40 disabled:cursor-not-allowed flex items-center space-x-1 shadow-sm transition-all cursor-pointer"
                  >
                    <span>下一句</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Current Active Historical Sentence Card */}
                {currentHistorySentence && (
                  <div className="p-4 rounded-2xl bg-[#FAF6F0] dark:bg-stone-800/50 border border-[#EAE2D6] dark:border-stone-700 space-y-3">
                    {/* Scenario */}
                    {currentHistorySentence.promptScenario && (
                      <div className="p-2.5 rounded-lg bg-[#F6EBDA]/70 dark:bg-amber-950/30 border border-amber-200/60 dark:border-amber-900/30 text-xs text-[#8A4B0F] dark:text-amber-200">
                        <span className="font-bold">场景语境：</span>
                        {currentHistorySentence.promptScenario}
                      </div>
                    )}

                    {/* Sentence text */}
                    <div className="flex items-start justify-between">
                      <div className="space-y-1">
                        <div className="text-xs text-stone-400">
                          造句时间：{currentHistorySentence.createdAt}
                        </div>
                        <p className="text-base font-serif font-bold text-stone-900 dark:text-stone-100">
                          "{currentHistorySentence.sentence}"
                        </p>
                      </div>

                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-mono font-extrabold px-2.5 py-1 rounded-full bg-amber-600 text-white">
                          {currentHistorySentence.score}分
                        </span>
                        <button
                          type="button"
                          onClick={() => speakEnglish(currentHistorySentence.sentence)}
                          className="p-1.5 rounded-lg bg-[#F3ECE1] dark:bg-stone-700 text-stone-600 dark:text-stone-200 cursor-pointer"
                        >
                          <Volume2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    {/* Feedback */}
                    <div className="p-3 rounded-xl bg-[#FFFEFA] dark:bg-stone-900 border border-[#EAE2D6] dark:border-stone-800 text-xs text-stone-700 dark:text-stone-300 space-y-1">
                      <span className="font-bold text-stone-900 dark:text-stone-100">
                        导师批改反馈：
                      </span>
                      <p className="leading-relaxed">{currentHistorySentence.feedback}</p>
                    </div>

                    {/* Native polish */}
                    {currentHistorySentence.nativeAlternative && (
                      <div className="p-3 rounded-xl bg-[#F6EBDA]/60 dark:bg-amber-950/40 border border-amber-200/70 dark:border-amber-900/50 text-xs text-stone-900 dark:text-amber-200 space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[#8A4B0F] dark:text-amber-300">
                            母语者润色版本：
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              speakEnglish(currentHistorySentence.nativeAlternative)
                            }
                            className="text-amber-700 dark:text-amber-400 cursor-pointer"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <p className="font-serif italic font-semibold text-sm">
                          "{currentHistorySentence.nativeAlternative}"
                        </p>
                        {currentHistorySentence.alternativeAnalysis && (
                          <p className="text-[11px] opacity-80 pt-0.5">
                            亮点：{currentHistorySentence.alternativeAnalysis}
                          </p>
                        )}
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
  );
};
