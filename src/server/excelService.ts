import ExcelJS from "exceljs";
import type {
  Collocation,
  ExampleSentence,
  ExpressionCard,
  MasteryStage,
  UserSentenceRecord,
} from "../types/card";

export interface ParsedImportExample {
  en: string;
  zh: string;
  pinned?: boolean;
}

export interface ParsedImportRow {
  rowIndex: number;
  expression: string;
  phoneticUs: string;
  chineseMeaning: string;
  register: "日常生活" | "职场";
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

export interface ParsedSpreadsheetResult {
  rows: ParsedImportRow[];
  totalDataRows: number;
  skippedEmpty: number;
  dedupedInFile: number;
  sheetName: string;
}

const MASTERY_LABELS: Record<MasteryStage, string> = {
  new: "新收录",
  learning: "学习中",
  reviewing: "复习中",
  mastered: "已掌握",
};

const MASTERY_STYLE_MAP: Record<
  MasteryStage,
  { fill: string; font: string }
> = {
  new: { fill: "F5F5F4", font: "57534E" },
  learning: { fill: "FEF3C7", font: "92400E" },
  reviewing: { fill: "E0F2FE", font: "075985" },
  mastered: { fill: "DCFCE7", font: "166534" },
};

function normalizeCategory(register?: string, tags?: string[]): "日常生活" | "职场" {
  const combined = `${register || ""} ${(tags || []).join(" ")}`.toLowerCase();
  if (
    combined.includes("职场") ||
    combined.includes("工作") ||
    combined.includes("商务") ||
    combined.includes("办公") ||
    combined.includes("面试") ||
    combined.includes("work") ||
    combined.includes("business") ||
    combined.includes("office")
  ) {
    return "职场";
  }
  return "日常生活";
}

function parseMasteryStage(raw?: string): MasteryStage {
  const v = (raw || "").trim().toLowerCase();
  if (v === "mastered" || v.includes("已掌握") || v.includes("掌握")) return "mastered";
  if (v === "reviewing" || v.includes("复习")) return "reviewing";
  if (v === "learning" || v.includes("学习")) return "learning";
  return "new";
}

function normalizeSentenceKey(text: string): string {
  return (text || "")
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ");
}

function hasChineseChars(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

function getBestEnglishFromSentenceRecord(rec?: UserSentenceRecord): string {
  if (!rec) return "";
  const native = (rec.nativeAlternative || "").trim();
  if (native && !hasChineseChars(native)) return native;
  const raw = (rec.sentence || "").trim();
  if (raw && !hasChineseChars(raw)) return raw;
  return native || raw;
}

function formatUserExamplesCell(card: ExpressionCard): string {
  const examples = Array.isArray(card.examples) ? card.examples : [];
  const userExamples = examples.filter((eg) => eg && eg.en && eg.source === "user");
  const pinned = userExamples.filter((eg) => eg.pinned);
  const regular = userExamples.filter((eg) => !eg.pinned);
  const orderedUserExamples = [...pinned, ...regular];

  const lines: string[] = [];
  const seenKeys = new Set<string>();

  for (const eg of orderedUserExamples) {
    const en = eg.en.trim();
    const key = normalizeSentenceKey(en);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const prefix = eg.pinned ? "★ " : "• ";
    const zh = (eg.zh || "").trim();
    lines.push(zh ? `${prefix}${en} | ${zh}` : `${prefix}${en}`);
  }

  // Also include historical userSentences not yet promoted so personal practice is never omitted
  const history = Array.isArray(card.userSentences) ? card.userSentences : [];
  for (const rec of history) {
    const bestEn = getBestEnglishFromSentenceRecord(rec);
    const bestKey = normalizeSentenceKey(bestEn);
    const rawKey = normalizeSentenceKey(rec.sentence || "");
    if (!bestKey || seenKeys.has(bestKey) || (rawKey && seenKeys.has(rawKey))) continue;
    seenKeys.add(bestKey);
    lines.push(`• ${bestEn}`);
  }

  return lines.join("\n");
}

function formatSystemExamplesCell(card: ExpressionCard): string {
  const examples = Array.isArray(card.examples) ? card.examples : [];
  const systemExamples = examples
    .filter((eg) => eg && eg.en && eg.source !== "user")
    .slice(0, 2);

  return systemExamples
    .map((eg, idx) => {
      const en = eg.en.trim();
      const zh = (eg.zh || "").trim();
      return zh ? `${idx + 1}. ${en}\n   ${zh}` : `${idx + 1}. ${en}`;
    })
    .join("\n");
}

function isPlaceholderExportMeaning(meaning?: string | null): boolean {
  const trimmed = (meaning || "").trim();
  if (!trimmed) return true;
  return trimmed === "待补充释义" || trimmed.startsWith("拼写待确认");
}

function formatCollocationsCell(card: ExpressionCard): string {
  const list = Array.isArray(card.collocations) ? card.collocations : [];
  return list
    .filter((col) => col && col.phrase)
    .map((col) => {
      const phrase = col.phrase.trim();
      const rawTr = (col.translation || "").trim();
      const tr = isPlaceholderExportMeaning(rawTr) ? "" : rawTr;
      return tr ? `• ${phrase}：${tr}` : `• ${phrase}`;
    })
    .join("\n");
}

function formatUsageNotesCell(card: ExpressionCard): string {
  const parts: string[] = [];
  const enDef = (card.englishDefinition || "").trim();
  const rawNuance = (card.nuance || "").trim();
  const nuance = isTemplateInstructionNote(rawNuance) ? "" : rawNuance;
  if (enDef) parts.push(`【英文释义】${enDef}`);
  if (nuance) parts.push(nuance);
  return parts.join("\n");
}

function estimateRowHeight(texts: { text: string; colWidth: number }[]): number {
  let maxLines = 1;
  for (const item of texts) {
    const raw = item.text || "";
    if (!raw) continue;
    const paragraphs = raw.split(/\r?\n/);
    let totalLines = 0;
    const effectiveCharsPerLine = Math.max(8, Math.floor(item.colWidth * 0.85));
    for (const p of paragraphs) {
      // CJK characters are roughly ~1.8x width of Latin chars
      let weightedLen = 0;
      for (const ch of p) {
        weightedLen += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 1.85 : 1;
      }
      totalLines += Math.max(1, Math.ceil(weightedLen / effectiveCharsPerLine));
    }
    if (totalLines > maxLines) maxLines = totalLines;
  }
  return Math.min(260, Math.max(28, maxLines * 17 + 12));
}

const THIN_WARM_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFEAE2D6" } },
  left: { style: "thin", color: { argb: "FFEAE2D6" } },
  bottom: { style: "thin", color: { argb: "FFEAE2D6" } },
  right: { style: "thin", color: { argb: "FFEAE2D6" } },
};

const HEADER_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FFD6C7B2" } },
  left: { style: "thin", color: { argb: "FFE5D9C8" } },
  bottom: { style: "medium", color: { argb: "FFC7B299" } },
  right: { style: "thin", color: { argb: "FFE5D9C8" } },
};

export async function buildExportWorkbookBuffer(
  cards: ExpressionCard[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PhraseFolio";
  workbook.created = new Date();
  workbook.modified = new Date();

  const sheet = workbook.addWorksheet("我的表达库", {
    views: [{ state: "frozen", ySplit: 1 }],
    pageSetup: {
      paperSize: 9, // A4
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: "1:1",
    },
  });

  const columns: { header: string; key: string; width: number }[] = [
    { header: "地道表达", key: "expression", width: 24 },
    { header: "美式音标", key: "phoneticUs", width: 18 },
    { header: "中文释义", key: "chineseMeaning", width: 24 },
    { header: "场景分类", key: "category", width: 12 },
    { header: "词性/难度", key: "posLevel", width: 16 },
    { header: "地道搭配", key: "collocations", width: 28 },
    { header: "我的例句", key: "userExamples", width: 44 },
    { header: "系统参考例句", key: "systemExamples", width: 44 },
    { header: "用法解析", key: "usageNotes", width: 38 },
    { header: "掌握状态", key: "mastery", width: 12 },
  ];

  sheet.columns = columns;

  // Header row styling
  const headerRow = sheet.getRow(1);
  headerRow.height = 32;
  headerRow.eachCell((cell) => {
    cell.font = {
      name: "Microsoft YaHei",
      size: 11,
      bold: true,
      color: { argb: "FF78350F" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFF5EFE6" },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: "left",
      wrapText: true,
    };
    cell.border = HEADER_BORDER;
  });
  // Center short tag headers
  for (const colIdx of [4, 5, 10]) {
    headerRow.getCell(colIdx).alignment = {
      vertical: "middle",
      horizontal: "center",
      wrapText: true,
    };
  }

  // Enable AutoFilter across A1:J1
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columns.length },
  };

  // Populate data rows
  const stageCounts: Record<MasteryStage, number> = {
    new: 0,
    learning: 0,
    reviewing: 0,
    mastered: 0,
  };
  const categoryCounts: Record<"日常生活" | "职场", number> = {
    日常生活: 0,
    职场: 0,
  };
  let totalUserSentences = 0;

  cards.forEach((card, index) => {
    const category = normalizeCategory(card.register, card.tags);
    const stage: MasteryStage =
      card.masteryStage && MASTERY_LABELS[card.masteryStage]
        ? card.masteryStage
        : "new";
    stageCounts[stage] += 1;
    categoryCounts[category] += 1;

    const userExCount = Array.isArray(card.examples)
      ? card.examples.filter((eg) => eg?.source === "user" && eg.en).length
      : 0;
    const histCount = Array.isArray(card.userSentences)
      ? card.userSentences.length
      : 0;
    totalUserSentences += Math.max(userExCount, histCount);

    const posParts = [card.partOfSpeech?.trim(), card.level?.trim()].filter(Boolean);
    const posLevel = posParts.join(" · ");
    const collocations = formatCollocationsCell(card);
    const userExamples = formatUserExamplesCell(card);
    const systemExamples = formatSystemExamplesCell(card);
    const usageNotes = formatUsageNotesCell(card);

    const rowData = {
      expression: (card.expression || "").trim(),
      phoneticUs: (card.phoneticUs || "").trim(),
      chineseMeaning: isPlaceholderExportMeaning(card.chineseMeaning)
        ? ""
        : (card.chineseMeaning || "").trim(),
      category,
      posLevel,
      collocations,
      userExamples,
      systemExamples,
      usageNotes,
      mastery: MASTERY_LABELS[stage],
    };

    const row = sheet.addRow(rowData);
    const isEven = index % 2 === 1;
    const baseFill = isEven ? "FFFAF6F0" : "FFFFFEFA";

    row.height = estimateRowHeight([
      { text: rowData.expression, colWidth: 24 },
      { text: rowData.chineseMeaning, colWidth: 24 },
      { text: rowData.collocations, colWidth: 28 },
      { text: rowData.userExamples, colWidth: 44 },
      { text: rowData.systemExamples, colWidth: 44 },
      { text: rowData.usageNotes, colWidth: 38 },
    ]);

    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: baseFill },
      };
      cell.border = THIN_WARM_BORDER;
      cell.alignment = {
        vertical: "top",
        horizontal:
          colNumber === 4 || colNumber === 5 || colNumber === 10
            ? "center"
            : "left",
        wrapText: true,
      };

      if (colNumber === 1) {
        cell.font = {
          name: "Georgia",
          size: 11,
          bold: true,
          color: { argb: "FF1C1917" },
        };
      } else if (colNumber === 2) {
        cell.font = {
          name: "Segoe UI",
          size: 10,
          color: { argb: "FF78716C" },
        };
      } else if (colNumber === 3) {
        cell.font = {
          name: "Microsoft YaHei",
          size: 10.5,
          bold: true,
          color: { argb: "FF292524" },
        };
      } else if (colNumber === 7) {
        cell.font = {
          name: "Microsoft YaHei",
          size: 10,
          color: { argb: "FF78350F" },
        };
      } else if (colNumber === 10) {
        const stStyle = MASTERY_STYLE_MAP[stage];
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: `FF${stStyle.fill}` },
        };
        cell.font = {
          name: "Microsoft YaHei",
          size: 10,
          bold: true,
          color: { argb: `FF${stStyle.font}` },
        };
      } else {
        cell.font = {
          name: "Microsoft YaHei",
          size: 10,
          color: { argb: "FF44403C" },
        };
      }
    });
  });

  // Sheet 2: 词库概览 (keeps sheet 1 pristine for direct re-import)
  const overview = workbook.addWorksheet("词库概览", {
    views: [{ showGridLines: true }],
  });
  overview.columns = [
    { header: "统计维度", key: "label", width: 22 },
    { header: "数值 / 说明", key: "value", width: 52 },
  ];

  const ovHeader = overview.getRow(1);
  ovHeader.height = 30;
  ovHeader.eachCell((cell) => {
    cell.font = {
      name: "Microsoft YaHei",
      size: 11,
      bold: true,
      color: { argb: "FF78350F" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFF5EFE6" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = HEADER_BORDER;
  });

  const exportDateStr = new Date().toLocaleString("zh-CN", {
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

  const overviewRows = [
    { label: "导出时间", value: exportDateStr },
    { label: "收录表达总数", value: `${cards.length} 条` },
    { label: "累计个人例句/造句", value: `${totalUserSentences} 条` },
    {
      label: "掌握状态分布",
      value: `已掌握 ${stageCounts.mastered} · 复习中 ${stageCounts.reviewing} · 学习中 ${stageCounts.learning} · 新收录 ${stageCounts.new}`,
    },
    {
      label: "场景分类分布",
      value: `日常生活 ${categoryCounts["日常生活"]} 条 · 职场 ${categoryCounts["职场"]} 条`,
    },
    {
      label: "双向编辑提示",
      value:
        "你可以直接在「我的表达库」工作表中新增表达、补充「我的例句」或修改释义，然后直接在应用内「导入数据 → Excel 批量导入」导回，系统会自动去重合并并 AI 补全缺失的音标与释义。",
    },
    {
      label: "完整算法备份说明",
      value:
        "如需保留艾宾浩斯复习间隔、下次复习日期及完整 AI 批改历史，请使用应用内的「完整数据备份 (.json)」。",
    },
  ];

  overviewRows.forEach((item, idx) => {
    const r = overview.addRow(item);
    r.height = idx >= 5 ? 46 : 26;
    const fillHex = idx % 2 === 1 ? "FFFAF6F0" : "FFFFFEFA";
    r.eachCell((cell, colNumber) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: fillHex },
      };
      cell.border = THIN_WARM_BORDER;
      cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      cell.font = {
        name: "Microsoft YaHei",
        size: 10.5,
        bold: colNumber === 1,
        color: { argb: colNumber === 1 ? "FF57534E" : "FF1C1917" },
      };
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

export async function buildTemplateWorkbookBuffer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "PhraseFolio";
  workbook.created = new Date();

  // Sheet 1: 批量导入表 (5 concise columns, only col 1 required)
  const sheet = workbook.addWorksheet("批量导入表", {
    views: [{ state: "frozen", ySplit: 1 }],
  });

  sheet.columns = [
    { header: "地道表达（必填）", key: "expression", width: 28 },
    { header: "中文释义（选填）", key: "chineseMeaning", width: 24 },
    { header: "场景分类（选填）", key: "category", width: 18 },
    { header: "我的例句（选填）", key: "userExamples", width: 46 },
    { header: "用法备注（选填）", key: "nuance", width: 38 },
  ];

  const headerRow = sheet.getRow(1);
  headerRow.height = 32;
  headerRow.eachCell((cell, colNumber) => {
    cell.font = {
      name: "Microsoft YaHei",
      size: 11,
      bold: true,
      color: { argb: colNumber === 1 ? "FF92400E" : "FF57534E" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: colNumber === 1 ? "FFFEF3C7" : "FFF5EFE6" },
    };
    cell.alignment = {
      vertical: "middle",
      horizontal: colNumber === 3 ? "center" : "left",
      wrapText: true,
    };
    cell.border = HEADER_BORDER;
  });

  // Two sample rows illustrating both full entry & expression-only AI auto-fill
  const sampleRows = [
    {
      expression: "on the same page",
      chineseMeaning: "达成共识、步调一致",
      category: "职场",
      userExamples:
        "Let's have a quick sync to make sure we're on the same page. | 咱们快速对齐一下，确保想法一致。",
      nuance: "开会前或推进合作时高频使用，比 agree 更地道自然。",
    },
    {
      expression: "wind down",
      chineseMeaning: "",
      category: "日常生活",
      userExamples: "",
      nuance: "示例：只填「地道表达」即可，导入时会自动 AI 补全音标、释义与例句",
    },
  ];

  sampleRows.forEach((sample, idx) => {
    const r = sheet.addRow(sample);
    r.height = 42;
    const bg = idx % 2 === 1 ? "FFFAF6F0" : "FFFFFEFA";
    r.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: bg },
      };
      cell.border = THIN_WARM_BORDER;
      cell.alignment = {
        vertical: "top",
        horizontal: colNumber === 3 ? "center" : "left",
        wrapText: true,
      };
      cell.font = {
        name: colNumber === 1 ? "Georgia" : "Microsoft YaHei",
        size: 10.5,
        bold: colNumber === 1,
        color: { argb: colNumber === 1 ? "FF1C1917" : "FF57534E" },
      };
    });
  });

  // Add Excel dropdown validation for column C (场景分类) on rows 2..300
  for (let rowNum = 2; rowNum <= 300; rowNum += 1) {
    sheet.getCell(`C${rowNum}`).dataValidation = {
      type: "list",
      allowBlank: true,
      formulae: ['"日常生活,职场"'],
      showErrorMessage: true,
      errorTitle: "分类提示",
      error: "请从下拉列表选择「日常生活」或「职场」，也可以留空由 AI 自动判断。",
    };
  }

  // Sheet 2: 填写说明
  const guide = workbook.addWorksheet("填写说明");
  guide.columns = [
    { header: "项目", key: "topic", width: 22 },
    { header: "填写规则与导入说明", key: "detail", width: 72 },
  ];

  const guideHeader = guide.getRow(1);
  guideHeader.height = 30;
  guideHeader.eachCell((cell) => {
    cell.font = {
      name: "Microsoft YaHei",
      size: 11,
      bold: true,
      color: { argb: "FF78350F" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFF5EFE6" },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
    cell.border = HEADER_BORDER;
  });

  const guideLines = [
    {
      topic: "1. 最省心用法",
      detail:
        "只有第 1 列「地道表达（必填）」必须填写，其余 4 列均可留空！导入时系统会自动调用 AI 批量补全美式/英式音标、中文释义、英文释义、高频搭配与生活例句。",
    },
    {
      topic: "2. 填写中文释义",
      detail:
        "如果你在表格里已经写了「中文释义」或「用法备注」，AI 会优先保留你的自定义内容，仅补全缺失的音标、搭配与参考例句。",
    },
    {
      topic: "3. 场景分类下拉",
      detail:
        "C 列支持下拉选择「日常生活」或「职场」；留空时将由 AI 根据表达语境自动归类。",
    },
    {
      topic: "4. 多条「我的例句」",
      detail:
        "支持在同一个单元格内填多条例句：按 Alt+Enter（Mac 为 Option+Enter）换行分隔；若想同时带中文翻译，可写成「英文句子 | 中文翻译」格式。",
    },
    {
      topic: "5. 去重与安全合并",
      detail:
        "批量导入采用增量合并，绝不会覆盖现有词库或清空复习进度。若某表达已存在，默认跳过，也可在导入预览页勾选「把新增个人例句合并进已有卡片」。",
    },
    {
      topic: "6. 支持导出表回导",
      detail:
        "使用本应用「导出 Excel 词库 (.xlsx)」生成的表格，修改后无需复制到模板中，可直接上传导入。",
    },
  ];

  guideLines.forEach((item, idx) => {
    const r = guide.addRow(item);
    r.height = 42;
    const bg = idx % 2 === 1 ? "FFFAF6F0" : "FFFFFEFA";
    r.eachCell((cell, colNumber) => {
      cell.fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: bg },
      };
      cell.border = THIN_WARM_BORDER;
      cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      cell.font = {
        name: "Microsoft YaHei",
        size: 10.5,
        bold: colNumber === 1,
        color: { argb: colNumber === 1 ? "FF78350F" : "FF292524" },
      };
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer);
}

// ============================================================================
// Spreadsheet (.xlsx / .csv) Import Parser
// ============================================================================

function parseCsvRecords(csvText: string): string[][] {
  const text = csvText.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function cellValueToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "number" || typeof val === "boolean") return String(val).trim();
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === "object") {
    if ("richText" in val && Array.isArray(val.richText)) {
      return val.richText.map((r) => r.text || "").join("").trim();
    }
    if ("text" in val && typeof val.text === "string") {
      return val.text.trim();
    }
    if ("result" in val && val.result !== undefined && val.result !== null) {
      return String(val.result).trim();
    }
  }
  return String(val).trim();
}

type ColumnRole =
  | "expression"
  | "phoneticUs"
  | "chineseMeaning"
  | "category"
  | "posLevel"
  | "collocations"
  | "userExamples"
  | "systemExamples"
  | "englishDefinition"
  | "nuance"
  | "mastery";

function detectColumnRole(rawHeader: string): ColumnRole | null {
  const h = rawHeader
    .trim()
    .toLowerCase()
    .replace(/（.*?）|\(.*?\)/g, "")
    .replace(/[\s_\-:：/]/g, "");

  if (!h) return null;

  if (
    h === "地道表达" ||
    h === "表达" ||
    h === "英语表达" ||
    h === "英文表达" ||
    h === "词条" ||
    h === "单词" ||
    h === "短语" ||
    h === "expression" ||
    h === "phrase" ||
    h === "word" ||
    h === "term" ||
    h === "idiom"
  ) {
    return "expression";
  }
  if (
    h === "美式音标" ||
    h === "音标" ||
    h === "phonetic" ||
    h === "phoneticus" ||
    h === "ipa"
  ) {
    return "phoneticUs";
  }
  if (
    h === "中文释义" ||
    h === "释义" ||
    h === "中文" ||
    h === "翻译" ||
    h === "意思" ||
    h === "含义" ||
    h === "chinesemeaning" ||
    h === "meaning" ||
    h === "translation" ||
    h === "chinese"
  ) {
    return "chineseMeaning";
  }
  if (
    h === "场景分类" ||
    h === "分类" ||
    h === "场景" ||
    h === "标签" ||
    h === "语域" ||
    h === "语域语气" ||
    h === "register" ||
    h === "category" ||
    h === "tag" ||
    h === "tags"
  ) {
    return "category";
  }
  if (h === "词性难度" || h === "词性" || h === "难度" || h === "partofspeech" || h === "pos" || h === "level") {
    return "posLevel";
  }
  if (h === "地道搭配" || h === "搭配" || h === "常见搭配" || h === "collocations" || h === "collocation") {
    return "collocations";
  }
  if (h === "我的例句" || h === "个人例句" || h === "造句" || h === "我的造句" || h === "userexamples" || h === "mysentences") {
    return "userExamples";
  }
  if (h === "系统参考例句" || h === "参考例句" || h === "系统例句" || h === "例句" || h === "examples" || h === "example") {
    return "systemExamples";
  }
  if (h === "英文释义" || h === "englishdefinition" || h === "definition") {
    return "englishDefinition";
  }
  if (
    h === "用法解析" ||
    h === "用法备注" ||
    h === "备注" ||
    h === "用法" ||
    h === "说明" ||
    h === "nuance" ||
    h === "note" ||
    h === "notes"
  ) {
    return "nuance";
  }
  if (h === "掌握状态" || h === "掌握阶段" || h === "状态" || h === "masterystage" || h === "mastery") {
    return "mastery";
  }
  return null;
}

function parseUserExamplesFromCell(raw: string): ParsedImportExample[] {
  if (!raw.trim()) return [];
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const results: ParsedImportExample[] = [];
  for (const line of lines) {
    const pinned = line.startsWith("★") || line.startsWith("⭐");
    const cleaned = line
      .replace(/^[★⭐•\-·\d.)、\s]+/, "")
      .trim();
    if (!cleaned) continue;

    // Support "English sentence | Chinese note" or "English sentence ｜ Chinese note"
    const pipeParts = cleaned.split(/\s*[|｜]\s*/);
    if (pipeParts.length >= 2 && pipeParts[0].trim()) {
      results.push({
        en: pipeParts[0].trim(),
        zh: pipeParts.slice(1).join(" ").trim(),
        pinned,
      });
      continue;
    }

    // Support "English sentence (中文翻译)"
    const parenMatch = cleaned.match(/^(.+?)\s*[（(]([^()（）]*[\u4e00-\u9fff][^()（）]*)[）)]\s*$/);
    if (parenMatch) {
      results.push({
        en: parenMatch[1].trim(),
        zh: parenMatch[2].trim(),
        pinned,
      });
      continue;
    }

    results.push({
      en: cleaned,
      zh: "",
      pinned,
    });
  }

  return results.slice(0, 15);
}

function parseSystemExamplesFromCell(raw: string): ParsedImportExample[] {
  if (!raw.trim()) return [];

  // Format 1: multi-line numbered pairs ("1. En...\n   Zh...")
  const rawLines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (rawLines.length >= 2) {
    const pairs: ParsedImportExample[] = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i].replace(/^\d+[.)、]\s*/, "").trim();
      if (!line) continue;
      const nextLine = rawLines[i + 1]?.trim() || "";
      const nextIsTranslation =
        nextLine &&
        !/^\d+[.)、]\s*/.test(nextLine) &&
        hasChineseChars(nextLine) &&
        !/^[A-Za-z]/.test(nextLine);
      if (nextIsTranslation) {
        pairs.push({ en: line, zh: nextLine });
        i += 1;
      } else {
        const pipeParts = line.split(/\s*[|｜]\s*/);
        if (pipeParts.length >= 2) {
          pairs.push({ en: pipeParts[0].trim(), zh: pipeParts.slice(1).join(" ").trim() });
        } else {
          pairs.push({ en: line, zh: "" });
        }
      }
    }
    if (pairs.length > 0) return pairs.slice(0, 2);
  }

  // Format 2: legacy CSV semicolon-separated "En (Zh); En2 (Zh2)"
  const segments = raw
    .split(/\s*[;；]\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  return segments.slice(0, 2).map((seg) => {
    const parenMatch = seg.match(/^(.+?)\s*[（(]([^()（）]+)[）)]\s*$/);
    if (parenMatch) {
      return { en: parenMatch[1].trim(), zh: parenMatch[2].trim() };
    }
    return { en: seg, zh: "" };
  });
}

function parseCollocationsFromCell(raw: string): Collocation[] {
  if (!raw.trim()) return [];
  const pieces = raw
    .split(/\r?\n|[;；]/)
    .map((s) => s.replace(/^[•\-·\s]+/, "").trim())
    .filter(Boolean);

  return pieces
    .map((piece) => {
      const colonParts = piece.split(/\s*[：:]\s*/);
      if (colonParts.length >= 2 && colonParts[0].trim()) {
        return {
          phrase: colonParts[0].trim(),
          translation: colonParts.slice(1).join("：").trim(),
        };
      }
      const parenMatch = piece.match(/^(.+?)\s*[（(]([^()（）]+)[）)]\s*$/);
      if (parenMatch) {
        return {
          phrase: parenMatch[1].trim(),
          translation: parenMatch[2].trim(),
        };
      }
      return { phrase: piece, translation: "" };
    })
    .filter((c) => c.phrase)
    .slice(0, 5);
}

function isTemplateInstructionNote(line: string): boolean {
  const trimmed = (line || "").trim();
  if (!trimmed) return false;
  return (
    /^示例\s*[：:].*(?:只填|自动\s*AI\s*补全|导入时)/i.test(trimmed) ||
    trimmed.includes("只填「地道表达」即可")
  );
}

function parseUsageNotesFromCell(raw: string): {
  englishDefinition: string;
  nuance: string;
} {
  if (!raw.trim()) return { englishDefinition: "", nuance: "" };
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let englishDefinition = "";
  const nuanceLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith("【英文释义】")) {
      englishDefinition = line.replace("【英文释义】", "").trim();
    } else if (!isTemplateInstructionNote(line)) {
      nuanceLines.push(line);
    }
  }

  return {
    englishDefinition,
    nuance: nuanceLines.join("\n").trim(),
  };
}

export async function parseImportedSpreadsheet(
  fileBuffer: Buffer,
  fileName: string
): Promise<ParsedSpreadsheetResult> {
  const lowerName = (fileName || "").toLowerCase();
  let matrix: string[][] = [];
  let sheetName = "Sheet1";

  if (lowerName.endsWith(".csv") || lowerName.endsWith(".txt")) {
    const csvText = fileBuffer.toString("utf8");
    matrix = parseCsvRecords(csvText);
    sheetName = "CSV";
  } else {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(fileBuffer as unknown as ArrayBuffer);

    // Prefer our known data sheet names if multiple sheets exist
    const preferredSheet =
      workbook.getWorksheet("批量导入表") ||
      workbook.getWorksheet("我的表达库") ||
      workbook.worksheets.find((ws) => ws.name !== "填写说明" && ws.name !== "词库概览") ||
      workbook.worksheets[0];

    if (!preferredSheet) {
      return {
        rows: [],
        totalDataRows: 0,
        skippedEmpty: 0,
        dedupedInFile: 0,
        sheetName: "",
      };
    }

    sheetName = preferredSheet.name;
    const colCount = Math.max(1, preferredSheet.columnCount || 12);
    preferredSheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      for (let c = 1; c <= colCount; c += 1) {
        cells.push(cellValueToString(row.getCell(c).value));
      }
      if (cells.some((v) => v.length > 0)) {
        matrix.push(cells);
      }
    });
  }

  if (matrix.length === 0) {
    return {
      rows: [],
      totalDataRows: 0,
      skippedEmpty: 0,
      dedupedInFile: 0,
      sheetName,
    };
  }

  // Detect whether row 0 is a header row
  const firstRow = matrix[0];
  const roleMap = new Map<ColumnRole, number>();
  firstRow.forEach((cellText, idx) => {
    const role = detectColumnRole(cellText);
    if (role && !roleMap.has(role)) {
      roleMap.set(role, idx);
    }
  });

  const hasDetectedHeader = roleMap.size > 0;
  if (!hasDetectedHeader) {
    // Graceful fallback: headerless file -> Col 0 = expression, Col 1 = chineseMeaning, Col 2 = category, Col 3 = userExamples
    roleMap.set("expression", 0);
    if (firstRow.length > 1) roleMap.set("chineseMeaning", 1);
    if (firstRow.length > 2) roleMap.set("category", 2);
    if (firstRow.length > 3) roleMap.set("userExamples", 3);
  } else if (!roleMap.has("expression")) {
    roleMap.set("expression", 0);
  }

  const dataRows = hasDetectedHeader ? matrix.slice(1) : matrix;
  const maxRows = 200;
  const seenExpressions = new Set<string>();
  const parsedRows: ParsedImportRow[] = [];
  let skippedEmpty = 0;
  let dedupedInFile = 0;

  const getVal = (row: string[], role: ColumnRole): string => {
    const idx = roleMap.get(role);
    if (idx === undefined) return "";
    return (row[idx] || "").trim();
  };

  for (let i = 0; i < dataRows.length && parsedRows.length < maxRows; i += 1) {
    const rawRow = dataRows[i];
    const expression = getVal(rawRow, "expression").replace(/\s+/g, " ").trim();
    if (!expression) {
      skippedEmpty += 1;
      continue;
    }

    const exprKey = expression.toLowerCase();
    if (seenExpressions.has(exprKey)) {
      dedupedInFile += 1;
      continue;
    }
    seenExpressions.add(exprKey);

    const phoneticUs = getVal(rawRow, "phoneticUs");
    const chineseMeaning = getVal(rawRow, "chineseMeaning");
    const rawCategory = getVal(rawRow, "category");
    const register = normalizeCategory(rawCategory);
    const rawPosLevel = getVal(rawRow, "posLevel");
    let partOfSpeech = "";
    let level = "";
    if (rawPosLevel) {
      const parts = rawPosLevel.split(/\s*[·|/]\s*/).filter(Boolean);
      for (const p of parts) {
        if (/^(A1|A2|B1|B2|C1|C2)$/i.test(p)) {
          level = p.toUpperCase();
        } else if (!partOfSpeech) {
          partOfSpeech = p;
        }
      }
    }

    const collocations = parseCollocationsFromCell(getVal(rawRow, "collocations"));
    const userExamples = parseUserExamplesFromCell(getVal(rawRow, "userExamples"));
    const systemExamples = parseSystemExamplesFromCell(getVal(rawRow, "systemExamples"));
    const explicitEnDef = getVal(rawRow, "englishDefinition");
    const rawNuance = getVal(rawRow, "nuance");
    const parsedUsage = parseUsageNotesFromCell(rawNuance);
    const englishDefinition = explicitEnDef || parsedUsage.englishDefinition;
    const nuance = parsedUsage.nuance;
    const masteryStage = parseMasteryStage(getVal(rawRow, "mastery"));

    const hasUntranslatedExamples =
      userExamples.some((eg) => eg.en && !eg.zh) ||
      systemExamples.some((eg) => eg.en && !eg.zh);

    const missingFields: string[] = [];
    if (!phoneticUs) missingFields.push("音标");
    if (!chineseMeaning) missingFields.push("中文释义");
    if (collocations.length === 0) missingFields.push("搭配");
    if (systemExamples.length === 0) missingFields.push("例句");
    if (hasUntranslatedExamples) missingFields.push("例句翻译");

    const needsAiEnrich =
      !phoneticUs ||
      !chineseMeaning ||
      collocations.length === 0 ||
      systemExamples.length === 0 ||
      hasUntranslatedExamples;

    parsedRows.push({
      rowIndex: hasDetectedHeader ? i + 2 : i + 1,
      expression,
      phoneticUs,
      chineseMeaning,
      register,
      partOfSpeech,
      level,
      englishDefinition,
      nuance,
      collocations,
      userExamples,
      systemExamples,
      masteryStage,
      needsAiEnrich,
      missingFields,
    });
  }

  return {
    rows: parsedRows,
    totalDataRows: dataRows.length,
    skippedEmpty,
    dedupedInFile,
    sheetName,
  };
}
