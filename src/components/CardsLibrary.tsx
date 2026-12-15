import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  Volume2,
  Clock,
  Download,
  Upload,
  Trash2,
  CheckCircle2,
  BookOpen,
  Plus,
  ArrowUpDown,
  FileText,
  Table,
  ChevronDown,
  Loader2,
  Sparkles,
  RotateCcw,
} from 'lucide-react';
import { ExpressionCard } from '../types/card';
import { QuotaStatus } from '../types/user';
import { isStarterCard } from '../presets/starterCards';
import { prefetchCardAudio, speakEnglish } from '../utils/audio';
import { isDue } from '../utils/srs';
import {
  getCleanNuance,
  getUserExamples,
  hasRealChineseMeaning,
} from '../utils/userExamples';
import { ImportCardsModal, ImportCardsResult } from './ImportCardsModal';

interface CardsLibraryProps {
  cards: ExpressionCard[];
  quota?: QuotaStatus | null;
  onSelectCard: (card: ExpressionCard) => void;
  onDeleteCard: (id: string) => void;
  onRemoveStarterCards?: () => ExpressionCard[];
  onRestoreCards?: (cards: ExpressionCard[]) => void;
  onLoadStarterCards?: () => number;
  onImportCards: (result: ImportCardsResult) => void;
  onNavigateToAdd: () => void;
  onOpenAuth?: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
}

export const CardsLibrary: React.FC<CardsLibraryProps> = ({
  cards,
  quota = null,
  onSelectCard,
  onDeleteCard,
  onRemoveStarterCards,
  onRestoreCards,
  onLoadStarterCards,
  onImportCards,
  onNavigateToAdd,
  onOpenAuth,
  onOpenCreditPack,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterMode, setFilterMode] = useState<
    'all' | 'due' | 'learning' | 'mastered'
  >('all');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'default' | 'due_first' | 'newest' | 'most_sentences'>('default');

  // Standardized categories: strictly 日常生活 and 职场
  const standardTags = ['日常生活', '职场'];

  // Helper to get normalized tag for a card
  const getCardCategory = (c: ExpressionCard): string => {
    const reg = (c.register || '').toLowerCase();
    const tags = (c.tags || []).join(' ').toLowerCase();
    if (reg.includes('职场') || reg.includes('工作') || reg.includes('商务') || reg.includes('办公') || tags.includes('职场') || tags.includes('工作')) {
      return '职场';
    }
    return '日常生活';
  };

  // Filtered and sorted cards
  const normalizedQuery = searchTerm.trim().toLowerCase();
  const filteredCards = cards
    .filter((card) => {
      if (normalizedQuery) {
        const matchesExpr = card.expression.toLowerCase().includes(normalizedQuery);
        const matchesMeaning = (card.chineseMeaning || '').toLowerCase().includes(normalizedQuery);
        const matchesEngDef = (card.englishDefinition || '').toLowerCase().includes(normalizedQuery);
        const matchesCollocations = (card.collocations || []).some(
          (col) =>
            (col.phrase || '').toLowerCase().includes(normalizedQuery) ||
            (col.translation || '').toLowerCase().includes(normalizedQuery)
        );
        if (!matchesExpr && !matchesMeaning && !matchesEngDef && !matchesCollocations) {
          return false;
        }
      }

      // Tag filter (strictly 日常生活 or 职场)
      if (tagFilter && getCardCategory(card) !== tagFilter) {
        return false;
      }

      // Status filter
      if (filterMode === 'due') {
        return isDue(card.nextReviewDate);
      }
      if (filterMode === 'learning') {
        return card.masteryStage !== 'mastered';
      }
      if (filterMode === 'mastered') {
        return card.masteryStage === 'mastered';
      }

      return true;
    })
    .sort((a, b) => {
      if (sortBy === 'due_first') {
        const aDue = isDue(a.nextReviewDate) ? 0 : 1;
        const bDue = isDue(b.nextReviewDate) ? 0 : 1;
        if (aDue !== bDue) return aDue - bDue;
        return (a.nextReviewDate || '').localeCompare(b.nextReviewDate || '');
      }
      if (sortBy === 'newest') {
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      }
      if (sortBy === 'most_sentences') {
        return getUserExamples(b).length - getUserExamples(a).length;
      }
      return 0;
    });

  // Gently pre-warm the top visible cards (expression + example sentences) in the library
  const visibleWarmKey = filteredCards
    .slice(0, 6)
    .map((c) => c.id)
    .join(',');
  useEffect(() => {
    if (!visibleWarmKey) return;
    const timer = window.setTimeout(() => {
      for (const card of filteredCards.slice(0, 6)) {
        prefetchCardAudio(card, { priority: 'normal' });
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [visibleWarmKey]);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [undoStarterCards, setUndoStarterCards] = useState<ExpressionCard[] | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const starterCount = cards.filter(isStarterCard).length;

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = (msg: string, durationMs = 3500, withUndoCards?: ExpressionCard[]) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToastMsg(msg);
    setUndoStarterCards(withUndoCards && withUndoCards.length > 0 ? withUndoCards : null);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMsg(null);
      setUndoStarterCards(null);
    }, durationMs);
  };

  const handleDeleteWithConfirm = (e: React.MouseEvent, card: ExpressionCard) => {
    e.stopPropagation();
    if (confirmDeleteId === card.id) {
      onDeleteCard(card.id);
      setConfirmDeleteId(null);
      showToast(`已从词库中移除 "${card.expression}"`);
    } else {
      setConfirmDeleteId(card.id);
      setTimeout(() => {
        setConfirmDeleteId((prev) => (prev === card.id ? null : prev));
      }, 4000);
    }
  };

  const handleOneClickRemoveStarters = () => {
    if (!onRemoveStarterCards) return;
    const removed = onRemoveStarterCards();
    if (removed.length === 0) return;
    showToast(
      `已移除 ${removed.length} 张预置示例卡，现在是完全属于你的干净词库`,
      6000,
      removed
    );
  };

  const handleUndoRemoveStarters = () => {
    if (!undoStarterCards || !onRestoreCards) return;
    const count = undoStarterCards.length;
    onRestoreCards(undoStarterCards);
    setUndoStarterCards(null);
    showToast(`已恢复 ${count} 张预置示例卡`);
  };

  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isExportingExcel, setIsExportingExcel] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showExportMenu) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [showExportMenu]);

  const handleExportJSON = () => {
    const dataStr =
      'data:text/json;charset=utf-8,' +
      encodeURIComponent(JSON.stringify(cards, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute('download', `nativeflow-cards-${Date.now()}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
    setShowExportMenu(false);
    showToast('词库与造句数据已成功导出为本地 JSON 备份文件！');
  };

  const handleExportAnki = () => {
    const rows = cards.map((c) => {
      const front = `${c.expression}<br><small style="color:#666">${c.phoneticUs || ''}</small>`;
      const collocationsHtml = (c.collocations || [])
        .map((col) => `• <b>${col.phrase}</b>: ${col.translation}`)
        .join('<br>');
      const examplesHtml = (c.examples || [])
        .slice(0, 2)
        .map((ex) => `<i>"${ex.en}"</i><br>${ex.zh}`)
        .join('<br><br>');
      const sentencesHtml = (c.userSentences || [])
        .slice(0, 2)
        .map(
          (s) =>
            `✍️ <b>造句</b>: "${s.sentence}" (${s.score}分)<br>💎 <b>润色</b>: "${s.nativeAlternative || ''}"`
        )
        .join('<br><br>');

      const englishDefHtml = c.englishDefinition
        ? `<div style="color:#555;font-style:italic;margin-bottom:6px;">"${c.englishDefinition}"</div>`
        : '';
      const cleanMeaning = hasRealChineseMeaning(c) ? c.chineseMeaning.trim() : '';
      const cleanNuance = getCleanNuance(c.nuance);
      const headerLabel = cleanMeaning
        ? `[${c.register || '日常'} · ${cleanMeaning}]`
        : `[${c.register || '日常'}]`;
      const back = `<b>${headerLabel}</b><br>${englishDefHtml}${cleanNuance}<br><hr>${collocationsHtml ? `<b>常见搭配：</b><br>${collocationsHtml}<br><hr>` : ''}${examplesHtml ? `<b>语境例句：</b><br>${examplesHtml}<br><hr>` : ''}${sentencesHtml ? `<b>实战造句：</b><br>${sentencesHtml}` : ''}`;

      const cleanFront = front.replace(/\t/g, ' ').replace(/\n/g, ' ');
      const cleanBack = back.replace(/\t/g, ' ').replace(/\n/g, ' ');
      return `${cleanFront}\t${cleanBack}\t${(c.tags || []).join(' ')}`;
    });

    const fileContent = `#separator:tab\n#html:true\n#tags column:3\n${rows.join('\n')}`;
    const blob = new Blob([fileContent], {
      type: 'text/tab-separated-values;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nativeflow-anki-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
    showToast('已生成 Anki 专用词包文件 (.txt)，支持在 Anki 中直接一键导入！');
  };

  const handleExportExcel = async () => {
    if (isExportingExcel) return;
    setIsExportingExcel(true);
    try {
      const resp = await fetch('/api/export/xlsx', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'NativeFlow-Client',
        },
        credentials: 'include',
        body: JSON.stringify({ cards }),
      });

      if (!resp.ok) {
        let msg = '导出 Excel 失败，请稍后重试';
        try {
          const errJson = await resp.json();
          if (errJson?.error) msg = errJson.error;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }

      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nativeflow-cards-${dateStamp}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setShowExportMenu(false);
      showToast('已导出精美样式 Excel 词库 (.xlsx)，支持筛选、打印及修改后直接回导！');
    } catch (err: any) {
      showToast(err?.message || '导出 Excel 失败，请稍后重试');
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleCompleteImport = (result: ImportCardsResult) => {
    onImportCards(result);
    showToast(result.summaryText);
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      {/* Header & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-stone-900 dark:text-stone-100 font-serif">
            我的地道表达卡片库
          </h2>
          <p className="text-xs sm:text-sm text-stone-500 mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <span>
              已收录 {cards.length} 条表达 · 累计造句{' '}
              {cards.reduce((acc, c) => acc + (c.userSentences?.length || 0), 0)} 次
            </span>
            {starterCount === 0 && onLoadStarterCards && (
              <>
                <span className="text-stone-300 dark:text-stone-600">·</span>
                <button
                  type="button"
                  onClick={() => {
                    const added = onLoadStarterCards();
                    if (added > 0) {
                      showToast(`已加载 ${added} 张预置示例卡，随时可一键移除`);
                    }
                  }}
                  className="text-amber-700 dark:text-amber-400 hover:underline font-medium cursor-pointer"
                >
                  加载 6 张示例卡
                </button>
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Export Dropdown */}
          <div className="relative" ref={exportMenuRef}>
            <button
              type="button"
              onClick={() => setShowExportMenu((prev) => !prev)}
              className="px-3 py-2 rounded-xl bg-[#FFFEFA] dark:bg-stone-800 border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-[#FAF6F0] dark:hover:bg-stone-700 text-xs font-medium flex items-center space-x-1.5 transition-colors shadow-2xs cursor-pointer whitespace-nowrap"
              title="多格式导出卡片"
            >
              <Download className="w-3.5 h-3.5" />
              <span>导出词库</span>
              <ChevronDown className="w-3 h-3 text-stone-400" />
            </button>

            {showExportMenu && (
              <div className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-56 max-w-[calc(100vw-2rem)] bg-[#FFFEFA] dark:bg-stone-800 rounded-2xl shadow-xl border border-[#EAE2D6] dark:border-stone-700 py-2 z-30 animate-in fade-in zoom-in-95 duration-150">
                <button
                  onClick={handleExportAnki}
                  className="w-full text-left px-3.5 py-2 text-xs text-stone-700 dark:text-stone-200 hover:bg-[#F6EBDA] dark:hover:bg-amber-950/40 hover:text-amber-900 dark:hover:text-amber-300 flex items-start space-x-2.5 transition-colors cursor-pointer"
                >
                  <FileText className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  <div>
                    <div className="font-semibold">Anki 词包格式 (.txt)</div>
                    <div className="text-[10px] text-stone-400">制表符分隔 · 完美导入Anki</div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={isExportingExcel}
                  onClick={handleExportExcel}
                  className="w-full text-left px-3.5 py-2 text-xs text-stone-700 dark:text-stone-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 hover:text-emerald-800 dark:hover:text-emerald-300 flex items-start space-x-2.5 transition-colors cursor-pointer disabled:opacity-60"
                >
                  {isExportingExcel ? (
                    <Loader2 className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0 animate-spin" />
                  ) : (
                    <Table className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  )}
                  <div>
                    <div className="font-semibold">
                      {isExportingExcel ? '正在生成 Excel...' : 'Excel 词库表 (.xlsx)'}
                    </div>
                    <div className="text-[10px] text-stone-400">精美样式 · 含我的例句与筛选</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={handleExportJSON}
                  className="w-full text-left px-3.5 py-2 text-xs text-stone-700 dark:text-stone-200 hover:bg-[#FAF6F0] dark:hover:bg-stone-700 flex items-start space-x-2.5 border-t border-[#EFE8DC] dark:border-stone-700/60 transition-colors cursor-pointer"
                >
                  <Download className="w-4 h-4 text-stone-500 mt-0.5 shrink-0" />
                  <div>
                    <div className="font-semibold">完整数据备份 (.json)</div>
                    <div className="text-[10px] text-stone-400">全量卡片与复习算法状态</div>
                  </div>
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsImportModalOpen(true)}
            className="px-3 py-2 rounded-xl bg-[#FFFEFA] dark:bg-stone-800 border border-[#EAE2D6] dark:border-stone-700 text-stone-700 dark:text-stone-300 hover:bg-[#FAF6F0] dark:hover:bg-stone-700 text-xs font-medium flex items-center space-x-1.5 transition-colors shadow-2xs cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导入数据</span>
          </button>

          <button
            onClick={onNavigateToAdd}
            className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center space-x-1.5 shadow-sm transition-all cursor-pointer hover:scale-101 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>录入表达</span>
          </button>
        </div>
      </div>

      {/* Toast Notification Banner */}
      {toastMsg && (
        <div className="p-3 rounded-xl bg-[#F6EBDA] dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-[#8A4B0F] dark:text-amber-200 text-xs font-semibold flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-1 duration-200">
          <div className="flex items-center space-x-2">
            <CheckCircle2 className="w-4 h-4 text-amber-600 shrink-0" />
            <span>{toastMsg}</span>
          </div>
          <div className="flex items-center space-x-2 shrink-0">
            {undoStarterCards && onRestoreCards && (
              <button
                type="button"
                onClick={handleUndoRemoveStarters}
                className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-lg bg-[#FFFEFA] dark:bg-stone-900 border border-amber-300/80 dark:border-amber-700 text-amber-800 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-900/40 text-[11px] font-semibold transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>撤销</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setToastMsg(null);
                setUndoStarterCards(null);
              }}
              className="text-amber-700 hover:text-amber-900 dark:hover:text-amber-100 text-xs cursor-pointer"
              aria-label="关闭提示"
            >
              ✕
            </button>
          </div>
        </div>
      )}

      {/* Lightweight Starter Cards Cleanup Entry */}
      {starterCount > 0 && onRemoveStarterCards && (
        <div className="px-3.5 py-2.5 rounded-xl bg-[#FFFEFA] dark:bg-stone-900/80 border border-[#EAE2D6] dark:border-stone-800 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
          <div className="flex items-center space-x-2 text-stone-600 dark:text-stone-300">
            <Sparkles className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              当前含{' '}
              <strong className="font-semibold text-stone-800 dark:text-stone-100 tabular-nums">
                {starterCount}
              </strong>{' '}
              张预置示例卡，助你快速体验复习；想完全使用自己的词库？
            </span>
          </div>
          <button
            type="button"
            onClick={handleOneClickRemoveStarters}
            className="self-start sm:self-auto px-2.5 py-1 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800 text-stone-700 dark:text-stone-200 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 dark:hover:border-rose-800 dark:hover:bg-rose-950/40 dark:hover:text-rose-300 text-[11px] font-medium inline-flex items-center space-x-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Trash2 className="w-3 h-3" />
            <span>一键移除示例卡</span>
          </button>
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="bg-[#FFFEFA] dark:bg-stone-900 p-4 rounded-2xl border border-[#EAE2D6] dark:border-stone-800 shadow-xs space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 text-stone-400 absolute left-3.5 top-3.5" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="搜索英文表达、搭配、或中文释义..."
            className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0]/60 dark:bg-stone-800/50 text-stone-900 dark:text-stone-100 text-sm focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm('')}
              className="text-xs text-stone-400 hover:text-stone-600 absolute right-3 top-3.5 cursor-pointer"
            >
              清空
            </button>
          )}
        </div>

        {/* Status Filters */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            onClick={() => setFilterMode('all')}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
              filterMode === 'all'
                ? 'bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900 shadow-xs'
                : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-[#EAE2D6]'
            }`}
          >
            全部 ({cards.length})
          </button>

          <button
            onClick={() => setFilterMode('due')}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center space-x-1 cursor-pointer ${
              filterMode === 'due'
                ? 'bg-rose-600 text-white shadow-xs'
                : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-[#EAE2D6]'
            }`}
          >
            <Clock className="w-3 h-3" />
            <span>
              待复习 ({cards.filter((c) => isDue(c.nextReviewDate)).length})
            </span>
          </button>

          <button
            onClick={() => setFilterMode('learning')}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
              filterMode === 'learning'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-[#EAE2D6]'
            }`}
          >
            学习中 ({cards.filter((c) => c.masteryStage !== 'mastered').length})
          </button>

          <button
            onClick={() => setFilterMode('mastered')}
            className={`text-xs px-3 py-1.5 rounded-lg font-medium transition-colors cursor-pointer ${
              filterMode === 'mastered'
                ? 'bg-emerald-600 text-white shadow-xs'
                : 'bg-[#F3ECE1] dark:bg-stone-800 text-stone-600 dark:text-stone-300 hover:bg-[#EAE2D6]'
            }`}
          >
            已掌握 ({cards.filter((c) => c.masteryStage === 'mastered').length})
          </button>
        </div>

        {/* Tag filters + Sort control */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#EFE8DC] dark:border-stone-800 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-stone-400">标签分类：</span>
            {tagFilter && (
              <button
                type="button"
                onClick={() => setTagFilter(null)}
                className="text-[11px] px-2 py-0.5 rounded-md bg-[#EAE2D6] dark:bg-stone-700 text-stone-700 dark:text-stone-200 cursor-pointer"
              >
                ✕ 全部标签
              </button>
            )}
            {standardTags.map((tag, idx) => {
              const count = cards.filter((c) => getCardCategory(c) === tag).length;
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setTagFilter(tag === tagFilter ? null : tag)}
                  className={`text-[11px] px-2.5 py-0.5 rounded-lg border transition-colors cursor-pointer flex items-center space-x-1 ${
                    tagFilter === tag
                      ? 'border-amber-600 bg-[#F6EBDA] text-[#8A4B0F] dark:bg-amber-950/60 dark:text-amber-300 font-semibold'
                      : 'border-[#EAE2D6] dark:border-stone-700 text-stone-600 dark:text-stone-300 hover:border-amber-400'
                  }`}
                >
                  <span>#{tag}</span>
                  <span className="opacity-70 text-[10px] font-mono tabular-nums">({count})</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center space-x-1.5 text-stone-500">
            <ArrowUpDown className="w-3.5 h-3.5 text-stone-400 shrink-0" />
            <select
              aria-label="卡片排序方式"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="text-xs px-2 py-1 rounded-lg border border-[#EAE2D6] dark:border-stone-700 bg-[#FAF6F0] dark:bg-stone-800 text-stone-700 dark:text-stone-200 focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer"
            >
              <option value="default">默认排序</option>
              <option value="due_first">待复习优先</option>
              <option value="newest">最近录入</option>
              <option value="most_sentences">造句最多</option>
            </select>
          </div>
        </div>
      </div>

      {/* Cards Grid */}
      {filteredCards.length === 0 ? (
        <div className="py-16 text-center border-2 border-dashed border-[#EAE2D6] dark:border-stone-800 rounded-3xl p-8 space-y-3">
          <BookOpen className="w-10 h-10 text-stone-300 dark:text-stone-600 mx-auto" />
          <h3 className="text-base font-bold text-stone-700 dark:text-stone-300">
            {cards.length === 0 ? '词库还是空的' : '没有找到匹配的表达卡片'}
          </h3>
          <p className="text-xs text-stone-400 max-w-sm mx-auto">
            {cards.length === 0
              ? '你可以立刻录入自己想掌握的英语表达，或先加载 6 张预置示例卡体验复习流程。'
              : '尝试更换搜索词或重置筛选条件，也可以立刻录入一条新的英语表达！'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {(searchTerm || filterMode !== 'all' || tagFilter) && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setFilterMode('all');
                  setTagFilter(null);
                }}
                className="px-4 py-2 rounded-xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-medium cursor-pointer"
              >
                重置筛选
              </button>
            )}
            {cards.length === 0 && onLoadStarterCards && (
              <button
                type="button"
                onClick={() => {
                  const added = onLoadStarterCards();
                  if (added > 0) {
                    showToast(`已加载 ${added} 张预置示例卡，随时可一键移除`);
                  }
                }}
                className="px-4 py-2 rounded-xl bg-[#F3ECE1] hover:bg-[#EAE2D6] dark:bg-stone-800 text-stone-700 dark:text-stone-200 text-xs font-medium inline-flex items-center space-x-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                <span>加载 6 张示例卡</span>
              </button>
            )}
            <button
              type="button"
              onClick={onNavigateToAdd}
              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-xs cursor-pointer"
            >
              录入新表达
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredCards.map((card) => {
            const due = isDue(card.nextReviewDate);
            const categoryTag = getCardCategory(card);

            return (
              <div
                key={card.id}
                onMouseEnter={() => prefetchCardAudio(card, { priority: 'high' })}
                onFocus={() => prefetchCardAudio(card, { priority: 'high' })}
                className="bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl p-5 border border-[#EAE2D6] dark:border-stone-800 shadow-xs hover:shadow-md transition-all space-y-3 relative group flex flex-col justify-between"
              >
                <div>
                  {/* Top Bar */}
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center space-x-1.5">
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-[#F6EBDA] dark:bg-amber-950/60 text-[#8A4B0F] dark:text-amber-300 border border-amber-200/70 dark:border-amber-900/60">
                        {categoryTag}
                      </span>
                      {isStarterCard(card) && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#F3ECE1] dark:bg-stone-800 text-stone-500 dark:text-stone-400 border border-[#EAE2D6] dark:border-stone-700">
                          示例
                        </span>
                      )}
                      {due && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 flex items-center space-x-1 border border-rose-200/60 dark:border-rose-900/60">
                          <Clock className="w-2.5 h-2.5" />
                          <span>待复习</span>
                        </span>
                      )}
                      {card.masteryStage === 'mastered' && (
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center space-x-1 border border-emerald-200/60 dark:border-emerald-900/60">
                          <CheckCircle2 className="w-2.5 h-2.5" />
                          <span>已掌握</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center space-x-1">
                      {confirmDeleteId === card.id ? (
                        <button
                          onClick={(e) => handleDeleteWithConfirm(e, card)}
                          className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-bold animate-pulse shadow-xs cursor-pointer"
                          title="再次点击确认删除"
                        >
                          确认删除?
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={(e) => handleDeleteWithConfirm(e, card)}
                          className="p-1.5 rounded-lg text-stone-400 sm:text-stone-300 hover:text-rose-500 transition-colors opacity-75 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                          title="删除卡片"
                          aria-label={`删除 ${card.expression}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Expression and pronunciation */}
                  <div className="flex items-baseline space-x-2">
                    <h3
                      onClick={() => onSelectCard(card)}
                      className="text-xl font-bold font-serif text-stone-900 dark:text-stone-100 hover:text-amber-800 dark:hover:text-amber-400 cursor-pointer transition-colors"
                    >
                      {card.expression}
                    </h3>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        speakEnglish(card.expression);
                      }}
                      className="text-stone-400 hover:text-amber-700 p-1 cursor-pointer"
                      title="发音"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-xs text-stone-400 font-mono">
                      {card.phoneticUs}
                    </span>
                  </div>

                  {/* Meaning & English definition */}
                  <div className="mt-1 space-y-0.5">
                    {hasRealChineseMeaning(card) ? (
                      <p className="text-sm font-bold text-stone-800 dark:text-stone-200 line-clamp-1">
                        {card.chineseMeaning}
                      </p>
                    ) : (
                      <p className="text-xs text-stone-400 dark:text-stone-500 italic line-clamp-1">
                        {(card.chineseMeaning || '').startsWith('拼写待确认')
                          ? '拼写待确认 · 点击详情编辑'
                          : '暂未补充中文释义'}
                      </p>
                    )}
                    {card.englishDefinition && (
                      <p className="text-xs text-stone-500 dark:text-stone-400 font-serif italic line-clamp-1">
                        "{card.englishDefinition}"
                      </p>
                    )}
                  </div>

                  {/* Sample example preview */}
                  {card.examples?.[0] && (
                    <p className="text-xs text-stone-600 dark:text-stone-400 mt-2 font-serif italic line-clamp-2 bg-[#FAF6F0] dark:bg-stone-800/40 p-2.5 rounded-xl border border-[#EFE8DC] dark:border-stone-800">
                      "{card.examples[0].en}"
                    </p>
                  )}
                </div>

                {/* Footer stats & actions */}
                {(() => {
                  const mySentenceCount = getUserExamples(card).length;
                  return (
                    <div className="pt-3 border-t border-[#EFE8DC] dark:border-stone-800 flex items-center justify-between text-xs">
                      <div className="flex items-center space-x-2 text-stone-400">
                        <span className="font-mono">间隔: {card.intervalDays}天</span>
                        {mySentenceCount > 0 && (
                          <>
                            <span>•</span>
                            <span className="text-amber-800/80 dark:text-amber-300/80 font-medium tabular-nums">
                              {mySentenceCount} 条例句
                            </span>
                          </>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => onSelectCard(card)}
                        className="px-3 py-1 rounded-lg bg-[#F3ECE1] dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-[#EAE2D6] dark:hover:bg-stone-700 font-medium cursor-pointer whitespace-nowrap transition-colors"
                      >
                        详情
                      </button>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {/* Dual-Mode Import Modal (Excel/CSV batch + template + AI enrichment & JSON restore) */}
      <ImportCardsModal
        isOpen={isImportModalOpen}
        existingCards={cards}
        quota={quota}
        onClose={() => setIsImportModalOpen(false)}
        onCompleteImport={handleCompleteImport}
        onOpenCardDetail={onSelectCard}
        onOpenAuth={onOpenAuth}
        onOpenCreditPack={onOpenCreditPack}
      />
    </div>
  );
};
