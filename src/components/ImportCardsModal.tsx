import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  FileJson,
  Download,
  Loader2,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  RefreshCw,
  Pencil,
  Check,
  Trash2,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import {
  Collocation,
  ExampleSentence,
  ExpressionCard,
  MasteryStage,
  UserSentenceRecord,
} from '../types/card';
import { QuotaStatus } from '../types/user';
import { isQuotaLimitError, postJson } from '../utils/api';
import { formatDate } from '../utils/srs';
import { addUserExampleToCard } from '../utils/userExamples';

export interface ImportCardsResult {
  nextCards: ExpressionCard[];
  mode: 'merge' | 'replace';
  addedCards: ExpressionCard[];
  updatedCards: ExpressionCard[];
  summaryText: string;
}

interface ParsedImportExample {
  en: string;
  zh: string;
  pinned?: boolean;
}

interface ParsedImportRow {
  rowIndex: number;
  expression: string;
  phoneticUs: string;
  chineseMeaning: string;
  register: '日常生活' | '职场';
  partOfSpeech: string;
  level: string;
  englishDefinition: string;
  nuance: string;
  collocations: Collocation[];
  userExamples: ParsedImportExample[];
  systemExamples: ParsedImportExample[];
  masteryStage: MasteryStage;
  needsAiEnrich: boolean;
  missingFields: string[];
}

interface ParsedSpreadsheetResponse {
  rows: ParsedImportRow[];
  totalDataRows: number;
  skippedEmpty: number;
  dedupedInFile: number;
  sheetName: string;
}

interface EnrichedExpressionData {
  spellingStatus?: 'valid' | 'corrected' | 'unrecognized';
  expression?: string;
  phoneticUs?: string;
  phoneticUk?: string;
  partOfSpeech?: string;
  chineseMeaning?: string;
  englishDefinition?: string;
  register?: string;
  tags?: string[];
  level?: string;
  nuance?: string;
  memoryHook?: string;
  collocations?: Collocation[];
  examples?: ExampleSentence[];
  translatedExamples?: Array<{ en: string; zh: string; zhHighlight?: string }>;
}

interface PostImportReport {
  summaryText: string;
  corrections: Array<{ from: string; to: string; card: ExpressionCard }>;
  unrecognized: Array<{ expression: string; card: ExpressionCard }>;
  quotaSkippedCount?: number;
  quotaNotice?: string | null;
  failedBatches?: number;
}

interface ImportCardsModalProps {
  isOpen: boolean;
  existingCards: ExpressionCard[];
  quota?: QuotaStatus | null;
  onClose: () => void;
  onCompleteImport: (result: ImportCardsResult) => void;
  onOpenCardDetail?: (card: ExpressionCard) => void;
  onOpenAuth?: (mode?: 'login' | 'register') => void;
  onOpenCreditPack?: (reason?: string) => void;
}

function normalizeExprKey(expr: string): string {
  return (expr || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export const ImportCardsModal: React.FC<ImportCardsModalProps> = ({
  isOpen,
  existingCards,
  quota = null,
  onClose,
  onCompleteImport,
  onOpenCardDetail,
  onOpenAuth,
  onOpenCreditPack,
}) => {
  const [mode, setMode] = useState<'excel' | 'json'>('excel');

  // Excel mode state
  const [excelFileName, setExcelFileName] = useState<string>('');
  const [parsedSheet, setParsedSheet] = useState<ParsedSpreadsheetResponse | null>(null);
  const [isParsingExcel, setIsParsingExcel] = useState(false);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [autoAiEnrich, setAutoAiEnrich] = useState(true);
  const [mergeDuplicateExamples, setMergeDuplicateExamples] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
    label: string;
  } | null>(null);
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);
  const [editingExprValue, setEditingExprValue] = useState<string>('');
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [previewPageSize, setPreviewPageSize] = useState<number>(10);
  const [importReport, setImportReport] = useState<PostImportReport | null>(null);

  // JSON mode state
  const [jsonFileName, setJsonFileName] = useState<string>('');
  const [parsedJsonCards, setParsedJsonCards] = useState<ExpressionCard[] | null>(null);
  const [jsonStrategy, setJsonStrategy] = useState<'merge' | 'replace'>('merge');

  // Shared error / drag state
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const excelInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const previewTableScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isImporting) {
        onClose();
      }
    };
    document.addEventListener('keydown', handleEsc);
    return () => document.removeEventListener('keydown', handleEsc);
  }, [isOpen, isImporting, onClose]);

  // Reset all temporary upload, preview, pagination, and error state whenever the modal closes
  useEffect(() => {
    if (isOpen) return;
    setMode('excel');
    setExcelFileName('');
    setParsedSheet(null);
    setIsParsingExcel(false);
    setAutoAiEnrich(true);
    setMergeDuplicateExamples(true);
    setImportProgress(null);
    setEditingRowIndex(null);
    setEditingExprValue('');
    setPreviewPage(1);
    setPreviewPageSize(10);
    setImportReport(null);
    setJsonFileName('');
    setParsedJsonCards(null);
    setJsonStrategy('merge');
    setErrorMsg(null);
    setIsDragging(false);
    if (excelInputRef.current) excelInputRef.current.value = '';
    if (jsonInputRef.current) jsonInputRef.current.value = '';
  }, [isOpen]);

  const existingByKey = useMemo(() => {
    const map = new Map<string, ExpressionCard>();
    for (const c of existingCards) {
      const key = normalizeExprKey(c.expression);
      if (key && !map.has(key)) map.set(key, c);
    }
    return map;
  }, [existingCards]);

  const excelStats = useMemo(() => {
    if (!parsedSheet) {
      return {
        newRows: [] as ParsedImportRow[],
        duplicateRows: [] as ParsedImportRow[],
        duplicateWithExamples: [] as ParsedImportRow[],
        needsEnrichCount: 0,
      };
    }
    const newRows: ParsedImportRow[] = [];
    const duplicateRows: ParsedImportRow[] = [];
    const duplicateWithExamples: ParsedImportRow[] = [];
    let needsEnrichCount = 0;

    for (const row of parsedSheet.rows) {
      const key = normalizeExprKey(row.expression);
      if (existingByKey.has(key)) {
        duplicateRows.push(row);
        if (row.userExamples.length > 0) {
          duplicateWithExamples.push(row);
        }
      } else {
        newRows.push(row);
        if (row.needsAiEnrich) needsEnrichCount += 1;
      }
    }

    return { newRows, duplicateRows, duplicateWithExamples, needsEnrichCount };
  }, [parsedSheet, existingByKey]);

  const isGuestMode = !quota || quota.mode === 'guest';
  const availableBatchQuota = useMemo<number | null>(() => {
    if (!quota) return null;
    if (quota.mode === 'guest') return 0;
    return Math.max(0, (quota.batchRemaining ?? 0) + (quota.paidCredits ?? 0));
  }, [quota]);

  const quotaExceedsBeforeImport =
    autoAiEnrich &&
    excelStats.needsEnrichCount > 0 &&
    availableBatchQuota !== null &&
    excelStats.needsEnrichCount > availableBatchQuota;

  const jsonStats = useMemo(() => {
    if (!parsedJsonCards) return null;
    let newCount = 0;
    let overlapCount = 0;
    let totalSentences = 0;

    for (const c of parsedJsonCards) {
      const key = normalizeExprKey(c.expression || '');
      if (!key) continue;
      if (existingByKey.has(key)) {
        overlapCount += 1;
      } else {
        newCount += 1;
      }
      totalSentences += Array.isArray(c.userSentences) ? c.userSentences.length : 0;
    }

    return {
      total: parsedJsonCards.length,
      newCount,
      overlapCount,
      totalSentences,
    };
  }, [parsedJsonCards, existingByKey]);

  const totalPreviewRows = parsedSheet?.rows.length || 0;
  const totalPreviewPages = Math.max(1, Math.ceil(totalPreviewRows / previewPageSize));
  const safePreviewPage = Math.min(previewPage, totalPreviewPages);
  const previewStartIndex = (safePreviewPage - 1) * previewPageSize;
  const previewEndIndex = Math.min(totalPreviewRows, previewStartIndex + previewPageSize);
  const pagedPreviewRows = useMemo(
    () => (parsedSheet ? parsedSheet.rows.slice(previewStartIndex, previewEndIndex) : []),
    [parsedSheet, previewStartIndex, previewEndIndex]
  );

  useEffect(() => {
    if (previewPage > totalPreviewPages) {
      setPreviewPage(totalPreviewPages);
    }
  }, [previewPage, totalPreviewPages]);

  if (!isOpen) return null;

  const handleChangePreviewPage = (nextPage: number) => {
    const clamped = Math.max(1, Math.min(totalPreviewPages, nextPage));
    setPreviewPage(clamped);
    setEditingRowIndex(null);
    setEditingExprValue('');
    previewTableScrollRef.current?.scrollTo({ top: 0 });
  };

  const handleChangePreviewPageSize = (nextSize: number) => {
    const anchorRowOffset = (safePreviewPage - 1) * previewPageSize;
    const nextPage = Math.floor(anchorRowOffset / nextSize) + 1;
    setPreviewPageSize(nextSize);
    setPreviewPage(nextPage);
    setEditingRowIndex(null);
    setEditingExprValue('');
    previewTableScrollRef.current?.scrollTo({ top: 0 });
  };

  const resetExcelState = () => {
    setExcelFileName('');
    setParsedSheet(null);
    setErrorMsg(null);
    setImportProgress(null);
    setEditingRowIndex(null);
    setEditingExprValue('');
    setPreviewPage(1);
    setImportReport(null);
    if (excelInputRef.current) excelInputRef.current.value = '';
  };

  const handleCloseModal = () => {
    setImportReport(null);
    setEditingRowIndex(null);
    setEditingExprValue('');
    onClose();
  };

  const handleStartEditPreviewRow = (row: ParsedImportRow) => {
    setEditingRowIndex(row.rowIndex);
    setEditingExprValue(row.expression);
  };

  const handleSaveEditPreviewRow = (rowIndex: number) => {
    const cleaned = editingExprValue.trim().replace(/\s+/g, ' ');
    if (!cleaned) {
      setEditingRowIndex(null);
      return;
    }
    setParsedSheet((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        rows: prev.rows.map((r) =>
          r.rowIndex === rowIndex ? { ...r, expression: cleaned } : r
        ),
      };
    });
    setEditingRowIndex(null);
    setEditingExprValue('');
  };

  const handleDeletePreviewRow = (rowIndex: number) => {
    setParsedSheet((prev) => {
      if (!prev) return prev;
      const nextRows = prev.rows.filter((r) => r.rowIndex !== rowIndex);
      if (nextRows.length === 0) return null;
      return { ...prev, rows: nextRows };
    });
    if (editingRowIndex === rowIndex) {
      setEditingRowIndex(null);
      setEditingExprValue('');
    }
  };

  const resetJsonState = () => {
    setJsonFileName('');
    setParsedJsonCards(null);
    setErrorMsg(null);
    if (jsonInputRef.current) jsonInputRef.current.value = '';
  };

  const handleDownloadTemplate = async () => {
    setIsDownloadingTemplate(true);
    setErrorMsg(null);
    try {
      const resp = await fetch('/api/import/template.xlsx', {
        method: 'GET',
        credentials: 'include',
      });
      if (!resp.ok) {
        throw new Error('模板下载失败，请稍后重试');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'nativeflow-import-template.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setErrorMsg(err?.message || '模板下载失败，请稍后重试');
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const processExcelFile = async (file: File) => {
    const lower = file.name.toLowerCase();
    if (!lower.endsWith('.xlsx') && !lower.endsWith('.csv') && !lower.endsWith('.txt')) {
      setErrorMsg('请上传 .xlsx 或 .csv 格式的表格文件');
      return;
    }
    if (file.size > 6 * 1024 * 1024) {
      setErrorMsg('文件大小超过 6MB 限制，请拆分后导入');
      return;
    }

    setErrorMsg(null);
    setIsParsingExcel(true);
    setExcelFileName(file.name);

    try {
      const arrayBuffer = await file.arrayBuffer();
      const base64 = arrayBufferToBase64(arrayBuffer);
      const parsed = await postJson<ParsedSpreadsheetResponse>('/api/import/parse', {
        fileName: file.name,
        base64,
      });

      if (!parsed.rows || parsed.rows.length === 0) {
        setParsedSheet(null);
        setErrorMsg('表格中未识别到有效的英文表达，请确认第 1 列「地道表达」已填写内容');
        return;
      }

      setParsedSheet(parsed);
      setPreviewPage(1);
      setEditingRowIndex(null);
      setEditingExprValue('');
    } catch (err: any) {
      setParsedSheet(null);
      setErrorMsg(err?.message || '解析表格失败，请检查文件格式是否为标准 .xlsx 或 .csv');
    } finally {
      setIsParsingExcel(false);
    }
  };

  const processJsonFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.json')) {
      setErrorMsg('请上传 .json 格式的完整备份文件');
      return;
    }
    setErrorMsg(null);
    setJsonFileName(file.name);

    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed) || parsed.length === 0) {
        setParsedJsonCards(null);
        setErrorMsg('JSON 文件格式有误或不包含任何卡片数据');
        return;
      }
      const validCards = parsed.filter(
        (item: any) => item && typeof item.expression === 'string' && item.expression.trim()
      ) as ExpressionCard[];

      if (validCards.length === 0) {
        setParsedJsonCards(null);
        setErrorMsg('未在 JSON 文件中找到有效的表达卡片');
        return;
      }
      setParsedJsonCards(validCards);
    } catch {
      setParsedJsonCards(null);
      setErrorMsg('JSON 解析失败，请确认文件完整未损坏');
    }
  };

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    if (isImporting || isParsingExcel) return;
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    if (mode === 'excel') {
      void processExcelFile(file);
    } else {
      void processJsonFile(file);
    }
  };

  const handleConfirmExcelImport = async () => {
    if (!parsedSheet) return;
    const { newRows, duplicateWithExamples } = excelStats;
    const canMergeAnyDuplicates = mergeDuplicateExamples && duplicateWithExamples.length > 0;

    if (newRows.length === 0 && !canMergeAnyDuplicates) {
      setErrorMsg('表格中的所有表达均已存在于你的词库中，没有可新增的内容');
      return;
    }

    setIsImporting(true);
    setErrorMsg(null);

    try {
      const enrichedMap = new Map<string, EnrichedExpressionData>();
      const rowsNeedingAi = autoAiEnrich
        ? newRows.filter((r) => r.needsAiEnrich)
        : [];

      let aiFailedBatches = 0;
      let aiQuotaSkippedTotal = 0;
      let aiQuotaNotice: string | null = null;

      if (rowsNeedingAi.length > 0) {
        const batchSize = 6;
        let completed = 0;
        setImportProgress({
          done: 0,
          total: rowsNeedingAi.length,
          label: `正在调用 AI 批量补全音标、释义与地道例句 (0 / ${rowsNeedingAi.length})...`,
        });

        for (let i = 0; i < rowsNeedingAi.length; i += batchSize) {
          const chunk = rowsNeedingAi.slice(i, i + batchSize);
          try {
            const resp = await postJson<{
              enrichedByKey?: Record<string, EnrichedExpressionData>;
              quotaSkippedCount?: number;
              quotaNotice?: string | null;
            }>('/api/enrich-expressions-batch', {
              items: chunk.map((r) => ({
                expression: r.expression,
                chineseMeaning: r.chineseMeaning,
                register: r.register,
                examplesToTranslate: [
                  ...r.userExamples.filter((eg) => eg.en && !eg.zh).map((eg) => eg.en),
                  ...r.systemExamples.filter((eg) => eg.en && !eg.zh).map((eg) => eg.en),
                ].slice(0, 6),
              })),
            });

            if (resp?.enrichedByKey) {
              for (const [k, v] of Object.entries(resp.enrichedByKey)) {
                enrichedMap.set(normalizeExprKey(k), v);
              }
            }
            if (typeof resp?.quotaSkippedCount === 'number' && resp.quotaSkippedCount > 0) {
              aiQuotaSkippedTotal += resp.quotaSkippedCount;
            }
            if (resp?.quotaNotice && !aiQuotaNotice) {
              aiQuotaNotice = resp.quotaNotice;
            }
          } catch (err: any) {
            if (isQuotaLimitError(err)) {
              aiQuotaSkippedTotal += chunk.length;
              if (!aiQuotaNotice) {
                aiQuotaNotice = err?.message || '批量补全未缓存词的 AI 额度已用完（命中公共缓存仍免费）。';
              }
            } else {
              console.warn('Batch AI enrich chunk warning:', err);
              aiFailedBatches += 1;
            }
          }

          completed = Math.min(rowsNeedingAi.length, i + chunk.length);
          setImportProgress({
            done: completed,
            total: rowsNeedingAi.length,
            label: `正在调用 AI 批量补全音标、释义与地道例句 (${completed} / ${rowsNeedingAi.length})...`,
          });
        }
      }

      const today = formatDate();
      const addedCards: ExpressionCard[] = [];
      const addedKeys = new Set<string>();
      const spellingCorrections: Array<{ from: string; to: string; card: ExpressionCard }> = [];
      const unrecognizedItems: Array<{ expression: string; card: ExpressionCard }> = [];

      for (const row of newRows) {
        const key = normalizeExprKey(row.expression);
        const aiData = enrichedMap.get(key);
        const isUnrecognized = aiData?.spellingStatus === 'unrecognized';
        const aiCanonical = !isUnrecognized
          ? (aiData?.expression || '').trim().replace(/\s+/g, ' ')
          : '';
        const finalExpression = aiCanonical || row.expression;
        const finalKey = normalizeExprKey(finalExpression);

        // If AI corrected a typo into an expression that already exists in library or this batch, skip duplicate
        const wasCorrected = !isUnrecognized && finalKey !== key;
        if (wasCorrected) {
          if (existingByKey.has(finalKey) || addedKeys.has(finalKey)) {
            continue;
          }
        }
        addedKeys.add(finalKey);

        const isPhrase = finalExpression.includes(' ');

        const register =
          row.register === '职场'
            ? '职场'
            : aiData?.register === '职场'
            ? '职场'
            : '日常生活';

        const chineseMeaning =
          row.chineseMeaning ||
          (!isUnrecognized ? aiData?.chineseMeaning : '') ||
          (isUnrecognized ? '拼写待确认（点击详情编辑）' : '');

        const phoneticUs = row.phoneticUs || (!isUnrecognized ? aiData?.phoneticUs : '') || '';
        const phoneticUk = !isUnrecognized ? aiData?.phoneticUk || '' : '';
        const partOfSpeech =
          row.partOfSpeech ||
          (!isUnrecognized ? aiData?.partOfSpeech : '') ||
          (isUnrecognized ? '待确认' : isPhrase ? '常用表达' : '高频词汇');
        const level = row.level || aiData?.level || 'B2';
        const englishDefinition =
          row.englishDefinition || (!isUnrecognized ? aiData?.englishDefinition : '') || '';
        const nuance =
          row.nuance ||
          (!isUnrecognized ? aiData?.nuance : '') ||
          (isUnrecognized
            ? '导入时未能识别该拼写，请在卡片顶部点击「编辑表达」修正拼写并重新拉取音标与例句。'
            : '');

        const collocations: Collocation[] =
          row.collocations.length > 0
            ? row.collocations
            : !isUnrecognized && Array.isArray(aiData?.collocations) && aiData.collocations.length > 0
            ? aiData.collocations
            : isUnrecognized || !chineseMeaning
            ? []
            : [{ phrase: finalExpression, translation: chineseMeaning }];

        const translatedByEn = new Map<string, { zh: string; zhHighlight: string }>();
        if (Array.isArray(aiData?.translatedExamples)) {
          for (const te of aiData.translatedExamples) {
            const enKey = normalizeExprKey(te?.en || '');
            const zhVal = (te?.zh || '').trim();
            if (enKey && zhVal) {
              translatedByEn.set(enKey, {
                zh: zhVal,
                zhHighlight: (te?.zhHighlight || '').trim(),
              });
            }
          }
        }

        const userExampleItems: ExampleSentence[] = row.userExamples.map((eg, idx) => {
          const translated = !eg.zh ? translatedByEn.get(normalizeExprKey(eg.en)) : undefined;
          return {
            id: `user-eg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}-${idx}`,
            en: eg.en,
            zh: eg.zh || translated?.zh || '',
            zhHighlight: translated?.zhHighlight || '',
            scene: '我的例句',
            source: 'user',
            pinned: Boolean(eg.pinned),
            createdAt: today,
          };
        });

        const systemExampleItems: ExampleSentence[] =
          row.systemExamples.length > 0
            ? row.systemExamples.slice(0, 2).map((eg) => {
                const translated = !eg.zh ? translatedByEn.get(normalizeExprKey(eg.en)) : undefined;
                return {
                  en: eg.en,
                  zh: eg.zh || translated?.zh || '',
                  zhHighlight: translated?.zhHighlight || '',
                  scene: `[${register} / 导入参考]`,
                  source: 'system' as const,
                };
              })
            : !isUnrecognized && Array.isArray(aiData?.examples) && aiData.examples.length > 0
            ? aiData.examples.slice(0, 2).map((eg) => ({
                en: eg.en,
                zh: eg.zh || '',
                zhHighlight: eg.zhHighlight || '',
                scene: eg.scene || `[${register} / 真实语境]`,
                scenarioDescription: eg.scenarioDescription || '',
                source: 'system' as const,
              }))
            : [];

        const newCard: ExpressionCard = {
          id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          expression: finalExpression,
          phoneticUs,
          phoneticUk,
          partOfSpeech,
          chineseMeaning,
          englishDefinition,
          register,
          level,
          nuance,
          collocations,
          examples: [...userExampleItems, ...systemExampleItems],
          memoryHook: !isUnrecognized ? aiData?.memoryHook || '' : '',
          sentencePrompt: `请在真实场景中用 "${finalExpression}" 造一个句子。`,
          sentenceScenarios: [],
          userSentences: [],
          tags: [register],
          starred: false,
          createdAt: today,
          repetition: 0,
          intervalDays: 1,
          easeFactor: 2.5,
          nextReviewDate: today,
          lastReviewedAt: null,
          reviewHistory: [],
          masteryStage: row.masteryStage || 'new',
        };

        addedCards.push(newCard);
        if (wasCorrected) {
          spellingCorrections.push({
            from: row.expression,
            to: finalExpression,
            card: newCard,
          });
        }
        if (isUnrecognized) {
          unrecognizedItems.push({
            expression: row.expression,
            card: newCard,
          });
        }
      }

      // Optionally merge new user examples from duplicate rows into existing cards
      const updatedCardsMap = new Map<string, ExpressionCard>();
      let mergedDuplicateCardsCount = 0;

      if (canMergeAnyDuplicates) {
        for (const dupRow of duplicateWithExamples) {
          const existing = existingByKey.get(normalizeExprKey(dupRow.expression));
          if (!existing) continue;
          let updated = existing;
          for (const eg of dupRow.userExamples) {
            updated = addUserExampleToCard(updated, {
              en: eg.en,
              zh: eg.zh || '',
              scene: '我的例句',
              pinned: Boolean(eg.pinned),
              createdAt: today,
            });
          }
          if (updated !== existing) {
            updatedCardsMap.set(existing.id, updated);
            mergedDuplicateCardsCount += 1;
          }
        }
      }

      const nextExisting = existingCards.map((c) => updatedCardsMap.get(c.id) || c);
      const nextCards = [...addedCards, ...nextExisting];
      const updatedCards = Array.from(updatedCardsMap.values());

      const enrichedSuccessCount = newRows.filter((r) => {
        const hit = enrichedMap.get(normalizeExprKey(r.expression));
        return hit && hit.spellingStatus !== 'unrecognized';
      }).length;

      const summaryParts: string[] = [];
      if (addedCards.length > 0) {
        summaryParts.push(`新增 ${addedCards.length} 条表达`);
      }
      if (enrichedSuccessCount > 0) {
        summaryParts.push(`AI 自动补全 ${enrichedSuccessCount} 条音标与释义`);
      }
      if (spellingCorrections.length > 0) {
        summaryParts.push(`自动修正拼写 ${spellingCorrections.length} 条`);
      }
      if (unrecognizedItems.length > 0) {
        summaryParts.push(`${unrecognizedItems.length} 条拼写待确认`);
      }
      if (mergedDuplicateCardsCount > 0) {
        summaryParts.push(`合并 ${mergedDuplicateCardsCount} 张已有卡片的个人例句`);
      }
      if (aiQuotaSkippedTotal > 0) {
        summaryParts.push(
          `${aiQuotaSkippedTotal} 条未命中缓存词暂保留基础词条（${aiQuotaNotice || '批量 AI 额度不足，可兑换永久额度包'}）`
        );
      }
      if (aiFailedBatches > 0) {
        summaryParts.push(`部分表达补全超时，已先保留基础词条`);
      }

      const summaryText = `批量导入完成：${summaryParts.join('，')}。`;
      onCompleteImport({
        nextCards,
        mode: 'merge',
        addedCards,
        updatedCards,
        summaryText,
      });

      if (
        spellingCorrections.length > 0 ||
        unrecognizedItems.length > 0 ||
        aiQuotaSkippedTotal > 0 ||
        aiFailedBatches > 0
      ) {
        setImportReport({
          summaryText,
          corrections: spellingCorrections,
          unrecognized: unrecognizedItems,
          quotaSkippedCount: aiQuotaSkippedTotal,
          quotaNotice: aiQuotaNotice,
          failedBatches: aiFailedBatches,
        });
        setParsedSheet(null);
      } else {
        handleCloseModal();
      }
    } catch (err: any) {
      setErrorMsg(err?.message || '导入过程中出现异常，请稍后重试');
    } finally {
      setIsImporting(false);
      setImportProgress(null);
    }
  };

  const handleConfirmJsonImport = () => {
    if (!parsedJsonCards || parsedJsonCards.length === 0) return;

    if (jsonStrategy === 'replace') {
      onCompleteImport({
        nextCards: parsedJsonCards,
        mode: 'replace',
        addedCards: parsedJsonCards,
        updatedCards: [],
        summaryText: `已从 JSON 备份恢复全部 ${parsedJsonCards.length} 张表达卡片与复习进度。`,
      });
      onClose();
      return;
    }

    // Safe merge mode: add missing cards + merge missing userSentences onto overlapping cards
    const addedCards: ExpressionCard[] = [];
    const updatedMap = new Map<string, ExpressionCard>();

    for (const incoming of parsedJsonCards) {
      const key = normalizeExprKey(incoming.expression || '');
      if (!key) continue;
      const existing = existingByKey.get(key);
      if (!existing) {
        addedCards.push(incoming);
      } else if (Array.isArray(incoming.userSentences) && incoming.userSentences.length > 0) {
        const existingSentenceIds = new Set(
          (existing.userSentences || []).map((s) => s.id)
        );
        const missingSentences: UserSentenceRecord[] = incoming.userSentences.filter(
          (s) => s && s.id && !existingSentenceIds.has(s.id)
        );
        if (missingSentences.length > 0) {
          updatedMap.set(existing.id, {
            ...existing,
            userSentences: [...missingSentences, ...(existing.userSentences || [])],
          });
        }
      }
    }

    const nextExisting = existingCards.map((c) => updatedMap.get(c.id) || c);
    const nextCards = [...addedCards, ...nextExisting];

    onCompleteImport({
      nextCards,
      mode: 'merge',
      addedCards,
      updatedCards: Array.from(updatedMap.values()),
      summaryText: `JSON 合并完成：新增 ${addedCards.length} 张表达卡片${
        updatedMap.size > 0 ? `，补充 ${updatedMap.size} 张已有卡片的造句记录` : ''
      }。`,
    });
    onClose();
  };

  const excelActionCount =
    excelStats.newRows.length +
    (mergeDuplicateExamples ? excelStats.duplicateWithExamples.length : 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isImporting) handleCloseModal();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-modal-title"
        className="w-full max-w-2xl bg-[#FFFEFA] dark:bg-stone-900 rounded-2xl border border-[#EAE2D6] dark:border-stone-800 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 border-b border-[#EFE8DC] dark:border-stone-800 flex items-start justify-between gap-4">
          <div>
            <h3
              id="import-modal-title"
              className="text-lg font-bold font-serif text-stone-900 dark:text-stone-100"
            >
              导入词库数据
            </h3>
            <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">
              支持 Excel / CSV 批量新增表达，或通过 JSON 恢复完整备份
            </p>
          </div>
          <button
            type="button"
            disabled={isImporting}
            onClick={handleCloseModal}
            aria-label="关闭导入弹窗"
            className="p-1.5 rounded-lg text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher (hidden when viewing post-import spelling report) */}
        {!importReport && (
          <div className="px-6 pt-4">
            <div className="inline-flex items-center p-1 rounded-xl bg-[#F3ECE1] dark:bg-stone-800 border border-[#EAE2D6]/70 dark:border-stone-700/60">
              <button
                type="button"
                disabled={isImporting}
                onClick={() => {
                  setMode('excel');
                  setErrorMsg(null);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'excel'
                    ? 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-2xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>Excel / CSV 批量导入</span>
              </button>

              <button
                type="button"
                disabled={isImporting}
                onClick={() => {
                  setMode('json');
                  setErrorMsg(null);
                }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold flex items-center space-x-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  mode === 'json'
                    ? 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-900 dark:text-stone-100 shadow-2xs'
                    : 'text-stone-600 dark:text-stone-400 hover:text-stone-900 dark:hover:text-stone-200'
                }`}
              >
                <FileJson className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                <span>JSON 完整备份恢复</span>
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="px-6 py-4 overflow-y-auto space-y-4 flex-1">
          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 text-xs flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {importReport ? (
            /* Post-Import Persistent Report: Quota Skips, Timeout Notices, Spelling Corrections & Unrecognized Review */
            <div className="space-y-4">
              <div className="px-4 py-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 flex items-start space-x-2.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                <div className="text-xs text-emerald-900 dark:text-emerald-200 font-medium leading-relaxed">
                  {importReport.summaryText}
                </div>
              </div>

              {(importReport.quotaSkippedCount || 0) > 0 && (
                <div className="p-4 rounded-xl bg-[#FAF6F0] dark:bg-amber-950/25 border border-amber-300/80 dark:border-amber-800/60 space-y-2.5">
                  <div className="flex items-start space-x-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="space-y-1 text-xs">
                      <div className="font-semibold text-amber-950 dark:text-amber-200">
                        有 {importReport.quotaSkippedCount} 条未命中共享缓存的表达暂未 AI 补全
                      </div>
                      <p className="text-stone-600 dark:text-stone-300 leading-relaxed">
                        {importReport.quotaNotice ||
                          '当前未缓存词批量 AI 补全额度已用完（命中公共词库缓存仍免费不扣次数）。'}{' '}
                        这些表达已全部安全保存为基础英文词条，不会丢失；获取额度后可在复习页或卡片详情中一键补全。
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pl-6">
                    {isGuestMode && onOpenAuth ? (
                      <button
                        type="button"
                        onClick={() => onOpenAuth('register')}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        登录解锁首周 10 词/天
                      </button>
                    ) : !isGuestMode && onOpenCreditPack ? (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenCreditPack(
                            importReport.quotaNotice ||
                              `本次导入有 ${importReport.quotaSkippedCount} 条未缓存词因额度不足暂未补全，兑换永久额度包后可随时补全。`
                          )
                        }
                        className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                      >
                        兑换 / 获取永久额度包
                      </button>
                    ) : null}
                  </div>
                </div>
              )}

              {(importReport.failedBatches || 0) > 0 && (
                <div className="px-4 py-3 rounded-xl bg-stone-100/80 dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700 text-xs text-stone-600 dark:text-stone-300 flex items-start space-x-2">
                  <AlertTriangle className="w-4 h-4 text-stone-500 shrink-0 mt-0.5" />
                  <span className="leading-relaxed">
                    有部分批次在 AI 补全时请求超时，对应表达已先保存为基础词条，稍后可在复习页或词库详情中点「一键补全」。
                  </span>
                </div>
              )}

              {importReport.corrections.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-stone-800 dark:text-stone-200">
                    已自动修正拼写（{importReport.corrections.length} 条）
                  </div>
                  <div className="divide-y divide-[#EFE8DC] dark:divide-stone-800 rounded-xl border border-[#EAE2D6] dark:border-stone-800 bg-[#FAF6F0]/50 dark:bg-stone-800/30">
                    {importReport.corrections.map((item) => (
                      <div
                        key={item.card.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="line-through text-stone-400 font-serif">
                            {item.from}
                          </span>
                          <ArrowRight className="w-3 h-3 text-amber-600 shrink-0" />
                          <span className="font-serif font-bold text-stone-900 dark:text-stone-100">
                            {item.to}
                          </span>
                          {item.card.chineseMeaning && (
                            <span className="text-stone-500 dark:text-stone-400">
                              · {item.card.chineseMeaning}
                            </span>
                          )}
                        </div>
                        {onOpenCardDetail && (
                          <button
                            type="button"
                            onClick={() => {
                              handleCloseModal();
                              onOpenCardDetail(item.card);
                            }}
                            className="text-[11px] font-medium text-amber-700 dark:text-amber-400 hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            查看/修改
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {importReport.unrecognized.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-amber-900 dark:text-amber-300 flex items-center space-x-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    <span>
                      以下 {importReport.unrecognized.length} 条未能识别拼写（已按原样入库，建议手动修正）
                    </span>
                  </div>
                  <div className="divide-y divide-amber-200/60 dark:divide-amber-900/50 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20">
                    {importReport.unrecognized.map((item) => (
                      <div
                        key={item.card.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="font-serif font-bold text-stone-900 dark:text-stone-100">
                          {item.expression}
                        </span>
                        {onOpenCardDetail && (
                          <button
                            type="button"
                            onClick={() => {
                              handleCloseModal();
                              onOpenCardDetail(item.card);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#FFFEFA] dark:bg-stone-900 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 hover:bg-amber-100/60 text-[11px] font-semibold whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            去修改拼写
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : mode === 'excel' ? (
            <>
              {/* Template Download Strip */}
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 px-4 py-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700/70">
                <div className="space-y-0.5">
                  <div className="text-xs font-semibold text-stone-800 dark:text-stone-200">
                    只需填「地道表达」即可批量导入
                  </div>
                  <p className="text-[11px] text-stone-500 dark:text-stone-400 leading-relaxed">
                    留空的音标、释义与例句会在导入时自动 AI 补全；也支持直接上传导出的 .xlsx 词库表。
                  </p>
                </div>
                <button
                  type="button"
                  disabled={isDownloadingTemplate || isImporting}
                  onClick={handleDownloadTemplate}
                  className="px-3 py-2 rounded-lg bg-[#FFFEFA] dark:bg-stone-900 border border-[#D6C7B2] dark:border-stone-600 hover:border-amber-600 text-stone-800 dark:text-stone-200 text-xs font-semibold flex items-center space-x-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {isDownloadingTemplate ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-700" />
                  ) : (
                    <Download className="w-3.5 h-3.5 text-amber-700 dark:text-amber-400" />
                  )}
                  <span>下载导入模板 (.xlsx)</span>
                </button>
              </div>

              {/* Upload Dropzone OR Preview */}
              {!parsedSheet ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleFileDrop}
                  onClick={() => !isParsingExcel && excelInputRef.current?.click()}
                  className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
                    isDragging
                      ? 'border-amber-600 bg-[#F6EBDA]/40 dark:bg-amber-950/20'
                      : 'border-[#DFD5C5] dark:border-stone-700 hover:border-amber-500/80 bg-[#FAF6F0]/40 dark:bg-stone-800/30'
                  }`}
                >
                  <input
                    ref={excelInputRef}
                    type="file"
                    accept=".xlsx,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void processExcelFile(f);
                      e.target.value = '';
                    }}
                  />
                  {isParsingExcel ? (
                    <div className="space-y-2 py-2">
                      <Loader2 className="w-7 h-7 animate-spin text-amber-600 mx-auto" />
                      <div className="text-sm font-semibold text-stone-700 dark:text-stone-200">
                        正在解析表格 {excelFileName}...
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <Upload className="w-7 h-7 text-stone-400 mx-auto" />
                      <div className="text-sm font-semibold text-stone-800 dark:text-stone-200">
                        点击选择或拖拽 Excel / CSV 文件到此处
                      </div>
                      <p className="text-xs text-stone-500 dark:text-stone-400">
                        支持 .xlsx 与 .csv · 增量合并绝不覆盖现有词库 · 单次最多 200 条
                      </p>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {/* Parsed Summary Header */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#EFE8DC] dark:border-stone-800">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-600 dark:text-stone-300 tabular-nums">
                      <span className="font-semibold text-stone-900 dark:text-stone-100 truncate max-w-[200px]">
                        {excelFileName}
                      </span>
                      <span aria-hidden="true" className="text-stone-300">·</span>
                      <span>识别 {parsedSheet.rows.length} 条</span>
                      <span aria-hidden="true" className="text-stone-300">·</span>
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                        新增 {excelStats.newRows.length} 条
                      </span>
                      {excelStats.needsEnrichCount > 0 && (
                        <>
                          <span aria-hidden="true" className="text-stone-300">·</span>
                          <span className="text-amber-800 dark:text-amber-300 font-semibold">
                            待 AI 补全 {excelStats.needsEnrichCount} 条
                          </span>
                        </>
                      )}
                      {excelStats.duplicateRows.length > 0 && (
                        <>
                          <span aria-hidden="true" className="text-stone-300">·</span>
                          <span className="text-stone-500">
                            词库已有 {excelStats.duplicateRows.length} 条
                          </span>
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={isImporting}
                      onClick={resetExcelState}
                      className="text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 flex items-center space-x-1 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重新选文件</span>
                    </button>
                  </div>

                  {/* Preview Table (supports inline edit & delete before importing) */}
                  <div className="rounded-xl border border-[#EAE2D6] dark:border-stone-800 overflow-hidden">
                    <div className="px-3 py-1.5 bg-[#FAF6F0]/80 dark:bg-stone-800/40 border-b border-[#EFE8DC] dark:border-stone-800 text-[11px] text-stone-500 dark:text-stone-400">
                      提示：若发现拼写有误，可直接点击表达行内修改或删除，无需回到 Excel 重改
                    </div>
                    <div ref={previewTableScrollRef} className="max-h-64 overflow-y-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead className="sticky top-0 bg-[#F5EFE6] dark:bg-stone-800 text-stone-700 dark:text-stone-300 border-b border-[#E5D9C8] dark:border-stone-700">
                          <tr>
                            <th className="py-2 px-3 font-semibold w-[32%]">地道表达</th>
                            <th className="py-2 px-3 font-semibold w-[28%]">中文释义</th>
                            <th className="py-2 px-3 font-semibold w-[12%]">分类</th>
                            <th className="py-2 px-3 font-semibold w-[20%]">导入处理</th>
                            <th className="py-2 px-2 font-semibold w-[8%] text-right">操作</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFE8DC] dark:divide-stone-800/80">
                          {pagedPreviewRows.map((row) => {
                            const isDup = existingByKey.has(normalizeExprKey(row.expression));
                            const isEditing = editingRowIndex === row.rowIndex;
                            return (
                              <tr
                                key={`${row.rowIndex}-${row.expression}`}
                                className={
                                  isDup
                                    ? 'bg-stone-50/70 dark:bg-stone-900/40 text-stone-400'
                                    : 'bg-[#FFFEFA] dark:bg-stone-900 text-stone-800 dark:text-stone-200'
                                }
                              >
                                <td className="py-2 px-3 font-serif font-semibold">
                                  {isEditing ? (
                                    <div className="flex items-center space-x-1">
                                      <input
                                        type="text"
                                        autoFocus
                                        value={editingExprValue}
                                        onChange={(e) => setEditingExprValue(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault();
                                            handleSaveEditPreviewRow(row.rowIndex);
                                          } else if (e.key === 'Escape') {
                                            e.stopPropagation();
                                            setEditingRowIndex(null);
                                          }
                                        }}
                                        onBlur={() => handleSaveEditPreviewRow(row.rowIndex)}
                                        className="w-full px-2 py-0.5 text-xs font-serif rounded-md border border-amber-500 bg-white dark:bg-stone-800 text-stone-900 dark:text-stone-100 focus:outline-none"
                                      />
                                      <button
                                        type="button"
                                        onMouseDown={(e) => {
                                          e.preventDefault();
                                          handleSaveEditPreviewRow(row.rowIndex);
                                        }}
                                        className="p-1 text-emerald-600 hover:text-emerald-700 cursor-pointer"
                                        aria-label="保存修改"
                                      >
                                        <Check className="w-3.5 h-3.5" />
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={isImporting}
                                      onClick={() => handleStartEditPreviewRow(row)}
                                      className="group inline-flex items-center space-x-1 text-left hover:text-amber-800 dark:hover:text-amber-300 transition-colors cursor-pointer disabled:cursor-default"
                                      title="点击行内修改表达拼写"
                                    >
                                      <span>{row.expression}</span>
                                      <Pencil className="w-3 h-3 text-stone-300 group-hover:text-amber-600 shrink-0" />
                                    </button>
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  {row.chineseMeaning ? (
                                    <span>{row.chineseMeaning}</span>
                                  ) : isDup ? (
                                    <span className="text-stone-400">—</span>
                                  ) : (
                                    <span className="text-amber-700 dark:text-amber-400 italic">
                                      {autoAiEnrich ? 'AI 自动补全' : '留空占位'}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-stone-500 dark:text-stone-400 whitespace-nowrap">
                                  {row.register}
                                </td>
                                <td className="py-2 px-3">
                                  {isDup ? (
                                    mergeDuplicateExamples && row.userExamples.length > 0 ? (
                                      <span className="text-amber-700 dark:text-amber-400">
                                        已有 · 合并 {row.userExamples.length} 条例句
                                      </span>
                                    ) : (
                                      <span>已有 · 跳过</span>
                                    )
                                  ) : row.needsAiEnrich && autoAiEnrich ? (
                                    <span className="text-emerald-700 dark:text-emerald-400">
                                      新增 · AI 补全{row.missingFields.slice(0, 2).join('/')}
                                    </span>
                                  ) : (
                                    <span className="text-emerald-700 dark:text-emerald-400">
                                      直接新增
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-2 text-right">
                                  <button
                                    type="button"
                                    disabled={isImporting}
                                    onClick={() => handleDeletePreviewRow(row.rowIndex)}
                                    className="p-1 rounded-md text-stone-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors cursor-pointer disabled:opacity-30"
                                    title="从本次导入中移除"
                                    aria-label={`移除 ${row.expression}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {totalPreviewRows > 10 && (
                      <div className="px-3 py-2 bg-[#FAF6F0] dark:bg-stone-800/50 border-t border-[#EFE8DC] dark:border-stone-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-500 dark:text-stone-400">
                        <span className="tabular-nums">
                          第 {previewStartIndex + 1}–{previewEndIndex} 条 / 共 {totalPreviewRows} 条（确认后全量导入）
                        </span>
                        <div className="flex items-center space-x-2">
                          <label className="inline-flex items-center space-x-1">
                            <span>每页</span>
                            <select
                              value={previewPageSize}
                              disabled={isImporting}
                              onChange={(e) => handleChangePreviewPageSize(Number(e.target.value))}
                              aria-label="每页预览条数"
                              className="px-1.5 py-0.5 rounded-md border border-[#DFD5C5] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-stone-700 dark:text-stone-200 text-[11px] font-medium focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer disabled:opacity-40"
                            >
                              <option value={10}>10 条</option>
                              <option value={20}>20 条</option>
                              <option value={50}>50 条</option>
                            </select>
                          </label>
                          <div className="inline-flex items-center space-x-1">
                            <button
                              type="button"
                              disabled={safePreviewPage <= 1 || isImporting}
                              onClick={() => handleChangePreviewPage(safePreviewPage - 1)}
                              aria-label="上一页"
                              className="p-1 rounded-md border border-[#DFD5C5] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="px-1.5 font-medium text-stone-700 dark:text-stone-300 tabular-nums">
                              {safePreviewPage} / {totalPreviewPages}
                            </span>
                            <button
                              type="button"
                              disabled={safePreviewPage >= totalPreviewPages || isImporting}
                              onClick={() => handleChangePreviewPage(safePreviewPage + 1)}
                              aria-label="下一页"
                              className="p-1 rounded-md border border-[#DFD5C5] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                            >
                              <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Options */}
                  <div className="space-y-2 pt-1">
                    {excelStats.needsEnrichCount > 0 && (
                      <div className="space-y-2">
                        <label className="flex items-start space-x-2.5 text-xs text-stone-700 dark:text-stone-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            disabled={isImporting}
                            checked={autoAiEnrich}
                            onChange={(e) => setAutoAiEnrich(e.target.checked)}
                            className="mt-0.5 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                          />
                          <span>
                            导入时自动调用 AI 批量补全缺失的音标、中英释义、搭配与参考例句（共{' '}
                            <strong className="tabular-nums">{excelStats.needsEnrichCount}</strong> 条）
                          </span>
                        </label>

                        {quotaExceedsBeforeImport && availableBatchQuota !== null && (
                          <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-amber-950/30 border border-amber-300/80 dark:border-amber-800/60 text-xs space-y-2">
                            <div className="flex items-start space-x-2 text-amber-950 dark:text-amber-200">
                              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                              <div className="leading-relaxed space-y-1">
                                <div className="font-semibold">
                                  {isGuestMode
                                    ? `提示：游客模式暂不支持未缓存词批量 AI 补全（本次待补全 ${excelStats.needsEnrichCount} 条）`
                                    : availableBatchQuota === 0
                                    ? `提示：当前未缓存词 AI 补全额度为 0 条（本次待补全 ${excelStats.needsEnrichCount} 条）`
                                    : `提示：本次待补全 ${excelStats.needsEnrichCount} 条，当前最多可 AI 补全 ${availableBatchQuota} 条未缓存词`}
                                </div>
                                <p className="text-[11px] text-stone-600 dark:text-stone-300">
                                  {isGuestMode
                                    ? '命中公共词库缓存的表达仍会免费自动补全，未命中缓存的表达将先以基础英文词条入库。登录后可享首周每日 10 个未缓存词 AI 补全。'
                                    : availableBatchQuota === 0
                                    ? '命中公共词库缓存的表达仍会免费自动补全，其余未命中缓存的表达将先以基础英文词条入库；您可先兑换永久额度包，或导入后再逐条补全。'
                                    : `命中公共词库缓存的表达免费且不占额度；未命中缓存的表达最多补全 ${availableBatchQuota} 条，超出部分将先以基础英文词条入库，稍后可随时补全。`}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 pl-6">
                              {isGuestMode && onOpenAuth ? (
                                <button
                                  type="button"
                                  disabled={isImporting}
                                  onClick={() => onOpenAuth('register')}
                                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                >
                                  登录解锁首周 10 词/天
                                </button>
                              ) : !isGuestMode && onOpenCreditPack ? (
                                <button
                                  type="button"
                                  disabled={isImporting}
                                  onClick={() =>
                                    onOpenCreditPack(
                                      `本次表格有 ${excelStats.needsEnrichCount} 条待 AI 补全，当前可用未缓存补全额度为 ${availableBatchQuota} 条。兑换永久额度包后可立即一次全部补全。`
                                    )
                                  }
                                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                >
                                  兑换 / 获取永久额度包
                                </button>
                              ) : null}

                              <button
                                type="button"
                                disabled={isImporting}
                                onClick={() => setAutoAiEnrich(false)}
                                className="px-2.5 py-1 rounded-lg border border-[#DDD3C3] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-900 text-stone-600 dark:text-stone-300 hover:bg-[#F3ECE1] dark:hover:bg-stone-800 text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                              >
                                先仅导入基础英文词条
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {excelStats.duplicateWithExamples.length > 0 && (
                      <label className="flex items-start space-x-2.5 text-xs text-stone-700 dark:text-stone-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          disabled={isImporting}
                          checked={mergeDuplicateExamples}
                          onChange={(e) => setMergeDuplicateExamples(e.target.checked)}
                          className="mt-0.5 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
                        />
                        <span>
                          遇到词库已存在的表达时，把表格中新增的「我的例句」合并进原卡片（共{' '}
                          <strong className="tabular-nums">
                            {excelStats.duplicateWithExamples.length}
                          </strong>{' '}
                          张，保留原有复习进度）
                        </span>
                      </label>
                    )}
                  </div>

                  {/* AI Batch Progress Bar */}
                  {importProgress && (
                    <div className="p-3.5 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/70 border border-[#E5D9C8] dark:border-stone-700 space-y-2">
                      <div className="flex items-center justify-between text-xs text-stone-700 dark:text-stone-200">
                        <span className="flex items-center space-x-1.5 font-medium">
                          <Sparkles className="w-3.5 h-3.5 text-amber-600 animate-pulse" />
                          <span>{importProgress.label}</span>
                        </span>
                        <span className="font-mono tabular-nums text-stone-500">
                          {Math.round(
                            (importProgress.done / Math.max(1, importProgress.total)) * 100
                          )}
                          %
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[#EAE2D6] dark:bg-stone-700 overflow-hidden">
                        <div
                          className="h-full bg-amber-600 transition-all duration-300"
                          style={{
                            width: `${Math.max(
                              6,
                              Math.round(
                                (importProgress.done / Math.max(1, importProgress.total)) * 100
                              )
                            )}%`,
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            /* JSON Restore Mode */
            <>
              {!parsedJsonCards ? (
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleFileDrop}
                  onClick={() => jsonInputRef.current?.click()}
                  className={`rounded-xl border-2 border-dashed p-8 text-center transition-colors cursor-pointer ${
                    isDragging
                      ? 'border-amber-600 bg-[#F6EBDA]/40 dark:bg-amber-950/20'
                      : 'border-[#DFD5C5] dark:border-stone-700 hover:border-amber-500/80 bg-[#FAF6F0]/40 dark:bg-stone-800/30'
                  }`}
                >
                  <input
                    ref={jsonInputRef}
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void processJsonFile(f);
                      e.target.value = '';
                    }}
                  />
                  <div className="space-y-2">
                    <FileJson className="w-7 h-7 text-stone-400 mx-auto" />
                    <div className="text-sm font-semibold text-stone-800 dark:text-stone-200">
                      选择通过「完整数据备份 (.json)」导出的文件
                    </div>
                    <p className="text-xs text-stone-500 dark:text-stone-400">
                      包含完整艾宾浩斯复习间隔、复习历史与所有 AI 批改记录
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between px-4 py-3 rounded-xl bg-[#FAF6F0] dark:bg-stone-800/60 border border-[#EAE2D6] dark:border-stone-700">
                    <div className="space-y-0.5">
                      <div className="text-xs font-semibold text-stone-900 dark:text-stone-100 flex items-center space-x-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                        <span>{jsonFileName}</span>
                      </div>
                      {jsonStats && (
                        <div className="text-[11px] text-stone-500 dark:text-stone-400 tabular-nums">
                          共 {jsonStats.total} 张卡片 · 新增 {jsonStats.newCount} 张 · 重叠{' '}
                          {jsonStats.overlapCount} 张 · 含 {jsonStats.totalSentences} 条造句记录
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={resetJsonState}
                      className="text-xs text-stone-500 hover:text-stone-800 dark:hover:text-stone-200 flex items-center space-x-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>重选</span>
                    </button>
                  </div>

                  {/* Merge vs Replace Radio */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-stone-700 dark:text-stone-300">
                      选择恢复方式
                    </div>
                    <label
                      className={`flex items-start space-x-3 p-3.5 rounded-xl border transition-colors cursor-pointer ${
                        jsonStrategy === 'merge'
                          ? 'border-amber-600 bg-[#FAF6F0] dark:bg-amber-950/20'
                          : 'border-[#EAE2D6] dark:border-stone-700 hover:border-stone-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="json-strategy"
                        checked={jsonStrategy === 'merge'}
                        onChange={() => setJsonStrategy('merge')}
                        className="mt-0.5 text-amber-600 focus:ring-amber-500"
                      />
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-stone-900 dark:text-stone-100">
                          合并导入（推荐）
                        </div>
                        <p className="text-[11px] text-stone-500 dark:text-stone-400">
                          保留当前词库和复习进度，仅补充备份中缺失的表达卡片与造句历史。
                        </p>
                      </div>
                    </label>

                    <label
                      className={`flex items-start space-x-3 p-3.5 rounded-xl border transition-colors cursor-pointer ${
                        jsonStrategy === 'replace'
                          ? 'border-rose-500 bg-rose-50/50 dark:bg-rose-950/20'
                          : 'border-[#EAE2D6] dark:border-stone-700 hover:border-stone-300'
                      }`}
                    >
                      <input
                        type="radio"
                        name="json-strategy"
                        checked={jsonStrategy === 'replace'}
                        onChange={() => setJsonStrategy('replace')}
                        className="mt-0.5 text-rose-600 focus:ring-rose-500"
                      />
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold text-stone-900 dark:text-stone-100">
                          完全覆盖当前词库
                        </div>
                        <p className="text-[11px] text-stone-500 dark:text-stone-400">
                          将使用此备份文件完全替换现有 {existingCards.length} 张卡片与复习状态，建议仅在跨设备迁移时使用。
                        </p>
                      </div>
                    </label>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-[#EFE8DC] dark:border-stone-800 bg-[#FAF6F0]/60 dark:bg-stone-900/80 flex items-center justify-end gap-2.5">
          {importReport ? (
            <button
              type="button"
              onClick={handleCloseModal}
              className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer whitespace-nowrap"
            >
              我知道了，完成
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isImporting}
                onClick={handleCloseModal}
                className="px-4 py-2 rounded-xl border border-[#EAE2D6] dark:border-stone-700 bg-[#FFFEFA] dark:bg-stone-800 text-stone-700 dark:text-stone-300 hover:bg-[#F3ECE1] text-xs font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                取消
              </button>

              {mode === 'excel' ? (
                <button
                  type="button"
                  disabled={!parsedSheet || excelActionCount === 0 || isImporting}
                  onClick={handleConfirmExcelImport}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {isImporting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>正在导入与补全...</span>
                    </>
                  ) : (
                    <>
                      {autoAiEnrich && excelStats.needsEnrichCount > 0 ? (
                        <Sparkles className="w-3.5 h-3.5" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {autoAiEnrich && excelStats.needsEnrichCount > 0
                          ? quotaExceedsBeforeImport && availableBatchQuota !== null
                            ? availableBatchQuota === 0
                              ? `继续导入（仅公共缓存补全 · ${excelActionCount} 条）`
                              : `继续导入（最多补全 ${availableBatchQuota} 条未缓存 · 共 ${excelActionCount} 条）`
                            : `确认导入并 AI 补全 (${excelActionCount} 条)`
                          : `确认导入 (${excelActionCount} 条)`}
                      </span>
                    </>
                  )}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!parsedJsonCards || parsedJsonCards.length === 0}
                  onClick={handleConfirmJsonImport}
                  className={`px-4 py-2 rounded-xl text-white text-xs font-semibold flex items-center space-x-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap ${
                    jsonStrategy === 'replace'
                      ? 'bg-rose-600 hover:bg-rose-700'
                      : 'bg-amber-600 hover:bg-amber-700'
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>
                    {jsonStrategy === 'replace'
                      ? `确认覆盖恢复 (${parsedJsonCards?.length || 0} 张)`
                      : `确认合并恢复 (${jsonStats?.newCount || 0} 张新增)`}
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
