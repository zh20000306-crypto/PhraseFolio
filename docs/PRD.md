# NativeFlow（LinguaCraft）全量产品需求文档（PRD）

> **文档说明**：本文档基于线上实际代码全量盘点编写，采用纯 Markdown + Mermaid 格式，可在 Typora、Notion、飞书文档、语雀、Obsidian、VS Code 中直接编辑与二次迭代。  
> **配套可编辑原型文件**：
> - `/docs/PROTOTYPE_FIGMA_MODAO_SCREENS.svg`（**Figma / 墨刀直接拖入编辑**：全软件 9 大分层画板交互原型与跨模块连线，所有文字、卡片、按钮均为独立可编辑图层）
> - `/docs/PROTOTYPE_FIGMA_MODAO_LOGIC_MAP.svg`（**Figma / FigJam / 墨刀直接拖入编辑**：触发源 → 核心状态枢纽 → 下游影响域的 18 条跨模块逻辑关联拓扑图）
> - `/docs/PROTOTYPE_WIREFRAMES.excalidraw`（Excalidraw 可编辑低保真交互原型 + 跨模块连线，支持 excalidraw.com / Obsidian / VS Code Excalidraw 插件直接打开编辑）
> - `/docs/PROTOTYPE_FLOWS.drawio`（Draw.io 多页可编辑图表：第 1 页为全软件低保真页面原型与跳转地图，第 2 页为功能逻辑关联与跨模块影响拓扑，支持 diagrams.net / ProcessOn / Confluence / VS Code Draw.io 插件直接编辑）

---

## 一、产品概览与信息架构

### 1.1 产品定位
- **产品名称**：NativeFlow（应用元数据：`LinguaCraft - 地道英语表达与智能复习`）
- **核心 Slogan**：`把表达用出去 · 生活语境 · 智能复习`
- **核心闭环**：`多渠道收集表达（主动录入 / 批量导入 / 例句划词收藏）` → `AI 语境解析与结构化沉淀` → `SRS 艾宾浩斯智能调度` → `轻练三阶脚手架（选词填空 → 意群拼句 → 自由造句） + 翻卡三阶段巩固` → `我的造句反哺练习题库与个性化例句`

### 1.2 全局信息架构（IA）

```mermaid
flowchart TD
    Root[NativeFlow 顶栏全局导航 Navbar]
    Root --> TabReview[Tab 1: 复习中心<br/>角标: 今日待复习数 dueCards]
    Root --> TabLibrary[Tab 2: 词库管理<br/>角标: 总词条数]
    Root --> TabAdd[Tab 3: 录入表达]
    Root --> Streak[打卡徽章: X天打卡]
    Root --> ProfileMenu[用户菜单 UserProfileMenu]
    Root -.->|Logo 2秒内连点5次 或 #admin / ?admin=1| Admin[隐藏管理控制台<br/>AdminAnalyticsDashboard]

    TabReview --> ModeLite[模式 A: 今日轻练<br/>选词填空 / 意群拼句 / 自由造句]
    TabReview --> ModeFlash[模式 B: 翻卡速记<br/>看英想中 → 四选一 → 看中想英]

    TabLibrary --> SearchFilter[搜索 / 状态筛选 / 分类筛选 / 排序]
    TabLibrary --> CardDetail[卡片详情弹窗 CardDetailModal<br/>统一例句区 / 行内编辑 / 立即练习]
    TabLibrary --> ExportMenu[多格式导出<br/>Anki .txt / 样式 .xlsx / 完整 .json]
    TabLibrary --> ImportModal[双模式导入弹窗 ImportCardsModal<br/>Excel·CSV 批量导入 / JSON 恢复]

    TabAdd --> ManualAdd[手动录入 + 语境备注 + 7个快捷预设]
    TabAdd --> PreviewCard[AI 生成卡片预览 CardView]

    ProfileMenu --> SubSummary[账户概览 & 今日学习进度条]
    ProfileMenu --> SubGoals[每日学习目标设置<br/>翻卡张数 / 轻练句数]
    ProfileMenu --> SubProfile[修改昵称 / 退出登录]
    ProfileMenu --> AuthModal[登录 / 邀请码注册弹窗 AuthModal]

    CardDetail & ModeFlash & PreviewCard -.->|任意例句划词/点词| WordPopover[跨页面划词查词浮层<br/>WordDictionaryPopover<br/>0ms 乐观收藏入库]

    Admin --> AdminTab1[Tab 1: 数据监控<br/>KPI / 漏斗 / 趋势 / API 日志]
    Admin --> AdminTab2[Tab 2: 内测管理<br/>邀请码 / 注册用户 / 共享缓存]
```

---

## 二、用户角色、账号体系与 AI 额度 / 缓存策略

### 2.1 三类角色权限与配额矩阵

| 角色 | 鉴权方式 | 数据存储位置 | 实时 AI 额度 | 免费 / 零消耗接口 | 特殊能力 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **游客（Guest）** | 浏览器 `visitorId` + 服务端 IP 双维度指纹 | 浏览器 `localStorage`（首次进入预置 `INITIAL_CARDS` 种子词条） | **累计 3 次**实时 AI 调用（取 `max(visitorId计数, IP计数)`） | 共享缓存命中、划词查词 `/api/lookup-word`、TTS 朗读 | 可完整体验复习、词库、导入导出；第 4 次需实时调用 AI 时自动弹出注册引导 |
| **内测注册用户（Beta User）** | 邮箱 + 密码 + 有效邀请码注册（默认种子码：`NATIVEFLOW-BETA`）；HttpOnly Session Cookie（7 天有效期）+ 前端内存 Token | 云端 SQLite 数据库（`user_cards`、`sentence_attempts` 等） | **每日 10 次**实时 AI 调用（UTC 00:00 重置） | 命中 `global_expressions` / `word_lookup_cache` 均不扣额度；`/api/lookup-word` 始终免费 | 多端云同步、历史造句持久化、支持修改昵称、支持全量导出与 JSON 覆盖恢复 |
| **管理员（Admin）** | 隐藏入口进入；首次需声明管理员口令（支持 `ADMIN_PASSCODE` 环境变量或数据库加盐哈希），登录后下发内存 Bearer Token | 独立只读/管理态视图 | 不受前端用户额度限制 | 全量聚合查询接口 | 查看业务漏斗、Token 成本与错误日志、导出日志 CSV、签发/启停内测邀请码 |

### 2.2 登录 / 注册数据合并规则（关键逻辑）
当游客在本地产生学习数据后执行**注册或登录**，前端自动触发 `POST /api/cards/sync`：
1. **词卡去重与进度择优**：按规范化英文表达（忽略大小写与多余空格）比对本地与云端词卡；若冲突，**保留 `repetition`（复习轮次）更高的一侧 SRS 进度**，避免覆盖已有记忆曲线。
2. **造句历史合并**：按内容/时间去重合并 `userSentences`，保证游客期写的造句不丢失。
3. **打卡天数合并**：合并双方真实日历打卡天数 `streak` 与最近活跃日 `lastActiveDate`。
4. **退出登录回退**：用户点击退出登录时清除云端会话，并重新载入游客本地 `localStorage` 草稿，不清空游客历史草稿。

### 2.3 AI 额度扣除与 0-Token 缓存旁路机制
- **扣额度接口**：`/api/analyze-expression`（未命中缓存时）、`/api/enrich-expressions-batch`（仅按未命中缓存的词条批次数计费）、`/api/evaluate-sentence`、`/api/generate-scenarios`、`/api/analyze-sentence-words`、`/api/align-highlight`。
- **0-Token 缓存池**：
  - `global_expressions`：跨用户共享的标准化表达解析库。若用户录入表达时**未填写自定义 `contextHint`**，先查共享池，命中则 **0ms 返回、0 Token 消耗、不扣用户额度**；若批量导入时某个表达被判定为 `unrecognized`（疑似拼写错误），**禁止写入共享池**，防止污染公共缓存。
  - `word_lookup_cache`：跨用户共享划词释义缓存。且 `/api/lookup-word` 明确设为免费查词，无论是否命中缓存均不扣用户每日 AI 额度。
- **游客额度耗尽联动**：任一 AI 接口返回游客试用到期错误码 → 触发 `onGuestTrialExceeded` → 自动弹出 `AuthModal` 并锁定在「内测注册」Tab + 顶部提示条引导注册升级。

---

## 三、核心数据模型与持久化架构

### 3.1 前端核心实体：`ExpressionCard`

| 字段 | 类型 | 说明 | 核心下游依赖模块 |
| :--- | :--- | :--- | :--- |
| `id` | `string` | 卡片唯一标识 | 复习队列定位、删卡自愈、云端 CRUD |
| `expression` | `string` | 英文目标表达（如 `come into view`） | 重复检测、选词填空挖空匹配、拼句原子块锁定、划词高亮匹配 |
| `phonetic` | `string` | 音标 | 详情页、翻卡背面、Excel 导出 |
| `meaning` / `englishDefinition` | `string` | 中文释义 / 英文释义 | 翻卡四选一题干与干扰项生成、词库搜索 |
| `collocations` | `string[]` | 常见搭配 | 详情页、翻卡展开解析、词库搜索 |
| `register` | `string` | 语体标签（如口语/正式/职场） | 选词填空与翻卡四选一**同语体干扰项优先采样** |
| `category` | `string` | 标准化场景标签（`#日常生活` / `#职场` 等） | 词库分类筛选、Excel 导出与导入模板下拉枚举 |
| `examples` | `ExampleItem[]` | 统一例句数组，含 `source: 'system' \| 'user'`、`pinned?: boolean`、`en`、`zh`、`highlightEn`、`highlightZh`、`originUserSentenceId` | **核心枢纽**：驱动轻练出题、翻卡首句展示、划词查词容器（规则：上限 20 条用户例句 + 2 条系统例句） |
| `userSentences` | `UserSentenceRecord[]` | 自由造句 AI 批改历史（原句、评分、语法/地道度反馈、润色句） | 详情页「我的例句」合并展示、一键晋升为轻练例句、JSON 备份恢复 |
| `repetition` / `interval` / `easeFactor` / `nextReviewDate` / `lastReviewedAt` | SRS 字段 | 艾宾浩斯记忆曲线状态 | 待复习角标计数、轻练三阶难度路由、词库状态筛选、每日打卡触发 |
| `masteryStage` | `'learning' \| 'mastered'` | 二态掌握阶段 | 词库「学习中/已掌握」筛选、导出概览统计 |
| `starred` | `boolean` | 收藏标记（划词收藏默认 `true`） | 跨页面划词青色高亮渲染 |
| `needsReviewReason` / 拼写标记 | `string` | 导入时 AI 标记为「待确认 / 拼写待确认」 | 词库预警角标、详情页琥珀色高亮「编辑表达」按钮 |

### 3.2 云端 SQLite 数据表（`mvpDb.ts` & `telemetryDb.ts`）
- **账号与权限**：`users`、`user_sessions`、`invite_codes`
- **学习业务**：`user_cards`、`sentence_attempts`
- **共享缓存与限流**：`global_expressions`、`word_lookup_cache`、`ai_quota_usage`
- **可观测与埋点**：前端交互事件表（`review_batch_completed` 等）与 AI API 耗时/Token/成功率日志表

---

## 四、全模块功能需求详解

### 模块 1：复习中心（`ReviewSession`）

顶部提供双模式切换器：**「今日轻练」** 与 **「翻卡速记」**，右侧实时显示本轮进度与连击 Combo。

#### 1.1 模式 A：今日轻练（`daily_lite`）
- **本轮抽题策略**：
  - 数量受 `reviewGoals.liteDailyLimit` 控制（默认 **3** 句，预设 `3 / 5 / 8 / 10`，自定义 `1–50`）。
  - 优先抽取 `getDueCards(cards)`（到期卡片）；若到期卡不足，则从全量词库补齐。
  - 若由「卡片详情 → 立即练习」或「录入成功 → 立即去练这句」带入 `priorityReviewCardId`，**强制将该卡置顶为本轮第 1 题**。
- **三阶自适应脚手架（由 `card.repetition` 自动路由）**：
  1. **一阶 · 选词填空（`cloze`，`repetition === 0`）**：
     - 使用 `highlightMatcher.ts` 5 轮渐进匹配（含原形、常见词形变化、允许 1 字符轻微拼写容错）将目标表达从例句中精准挖空。
     - **防泄题兜底**：若例句中完全未匹配到目标表达（例如导入无例句或例句不包含原词），自动切换为无泄题兜底题型，不直接暴露答案。
     - **干扰项生成**：从用户自有词库抽取 3 个干扰项，优先匹配**相同词数 & 相同 `register` 语体**，不足时由内置精选短语池补齐。
  2. **二阶 · 意群拼句（`chunks`，`repetition` 为 `1–2`）**：
     - 将例句拆分为 4–7 个语义意群块，**目标表达整体锁定为单个不可拆分的原子块**。
     - 支持指针拖拽插入与点击快速切换，提交后逐槽位展示红/绿对齐判定。
     - 当 `repetition >= 2` 时，额外混入 **1 个干扰词块**提升辨析难度。
  3. **三阶 · 自由造句（`freewrite`，`repetition >= 3`）**：
     - 支持键盘输入、**通用麦克风录音 + 服务端 Gemini 语音转写**（`POST /api/transcribe-audio`，支持中英混说、单次上限 30 秒、独立频控不耗 AI 评测额度；未授权或异常时温和降级为打字）、以及**中英混写自动补全**（用户不会说的词可用中文代替，AI 自动转译并润色）。
     - 提供「灵感话题」按钮（调用 `/api/generate-scenarios`），输出带可点击关键词与句首模板的场景卡片；支持盲测模式（隐藏提示）。
     - 提交后调用 `POST /api/evaluate-sentence`，输出评分、语法纠错、地道润色版，**自动写入 `card.userSentences` 并触发当日打卡**。
     - **反哺闭环「存为我的例句」**：若原句为完整纯英文且达标，允许选择「存我的原句」或「存润色版」写入 `card.examples`（`source: 'user'`）。
- **本轮评分、重排队与加练机制**：
  - 完成作答后由用户选择掌握度（`忘记了 again` / `模糊 hard` / `掌握 good` / `轻松 easy`）。
  - 选 `again`：连击归零 + 更新 SRS（次日复习）；仅当**本轮后方仍有其他未练卡片**时将该卡顺延至队列末尾重练 1 次（每卡单批次最多重排队 1 次）；若已是本轮最后 1 张或全库仅 1 张卡，则直接标为待巩固并结束本轮，避免原地重复弹出同一张卡。
  - 点击「手感正热 · 再来 N 句」：生成新一轮批次并清空上轮作答状态，**自动按新批次首张卡的最新 `repetition` 切回推荐复习模式**（`0→选词填空`、`1–2→意群拼句`、`≥3→自由造句`），不滞留在上一轮手动切换的模式下。
  - 完成整批：播放完成音效 + 上报 `review_batch_completed` 埋点。

#### 1.2 模式 B：翻卡速记（`flashcards` · `FlashcardQuickStudy`）
- **本轮抽题策略**：数量受 `reviewGoals.flashDailyLimit` 控制（默认 **10** 张，预设 `5 / 10 / 15 / 20 / 30 / 全部`，自定义 `1–200`）。
- **三阶段巩固状态机（不背单词 + 墨墨式强化）**：
  1. **阶段 1：`recall`（首轮 · 看英想中）**
     - 正面展示英文表达 + TTS 发音 + 1 条纯英文语境例句（优先展示置顶/最新「我的例句」）。
     - 3 档反应按钮（支持快捷键 `1: 忘记了 again`、`2: 有点模糊 hard`、`3: 认识 good`）。点击后原地展开中文释义与例句翻译，**提交前支持反悔重判**，按 `Space`/`Enter` 确认下一张。
     - 若判定 `good / easy`：立即计入本轮 `已掌握 X / Total`（`flashMasteredIds`）。
     - 若判定 `again / hard`：立即更新 SRS，并向队列末尾追加 **阶段 2 巩固任务 `{ kind: 'quiz', attempt: 1 }`**。
  2. **阶段 2：`quiz`（巩固 1/2 · 四选一释义辨析）**
     - `buildMeaningQuizExercise` 从用户词库抽取 3 个同语体优先的中文释义干扰项（不足用内置池补齐）。
     - 答错第 1 次：再次追加 `quiz`（`attempt: 2`）；答对或达尝试上限后推进至 **阶段 3 `zh_recall`**。
  3. **阶段 3：`zh_recall`（巩固 2/2 · 看中文想英文）**
     - 隐藏英文主标题，并**在自评前禁用 `V` 发音快捷键**，确保纯靠中文回忆英文产出。
     - 仅当本阶段自评为 `good / easy` 才计入 `flashMasteredIds`；若仍为 `again / hard`，继续追加 `zh_recall` 但设置 **3 次循环上限兜底（`MAX_ZH_RECALL_ATTEMPTS = 3`）**——第 3 次仍未想起时自动放行推进进度、记入 `flashDeferredIds` 并保持次日优先重点复习，结算页温和展示「本轮速记已完成」与转入明日重点复习的难点词数量，彻底杜绝单个难词无限死循环。
- **卡片内渐进式披露**：底部折叠面板「展开更多解析（英文释义 · 搭配 · 更多例句）」，展开时自动跳过已在上方展示的第 1 条例句避免视觉重复。

---

### 模块 2：词库管理（`CardsLibrary`）与卡片详情（`CardDetailModal` / `CardView`）

#### 2.1 词库列表与筛选
- **多维检索**：实时匹配英文表达、中文释义、英文释义、常见搭配。
- **筛选与排序**：
  - 状态筛选：`全部` / `待复习` / `学习中` / `已掌握`
  - 分类筛选：基于标准化标签（如 `#日常生活`、`#职场`）
  - 排序方式：`默认` / `待复习优先` / `最近录入` / `造句最多`
- **列表项设计**：已移除冗余的「历史造句展开按钮」，信息收口到卡片详情页统一查看；若某卡被标记为拼写待确认，显示醒目提示标签。
- **防误删交互**：删除按钮采用二次点击确认（4 秒未确认自动复位）。

#### 2.2 卡片详情页（`CardDetailModal` + `CardView`）
- **统一例句区（合二为一设计）**：
  - 顶部提供分段切换 Tab：**「我的例句」** 与 **「系统参考」**，**默认仅展开最新 2 条**，其余折叠收起。
  - **「我的例句」合并展示**：既展示已保存的 `source: 'user'` 例句，也合并展示尚未加入练习池的历史 `userSentences`（支持一键点击「加入轻练」晋升为正式用户例句，以及单条原地展开「查看原句与 AI 点评」抽屉）。
  - **⭐ 置顶主力句**：用户可将任意一条我的例句置顶，置顶句始终排在首位。
- **行内编辑表达（`编辑表达`）**：
  - 若卡片存在拼写待确认标记，该按钮自动高亮为琥珀色引导修正。
  - 修改英文表达后提供两个保存分支：
    - `仅保存文字`：仅改标题，保留原有释义与例句。
    - `保存并重拉音标与例句`：调用 `/api/enrich-expressions-batch`，刷新音标、中英释义、搭配与系统例句，同时**严格无损保留所有用户例句、`userSentences` 与 SRS 记忆进度**。
- **快捷入口**：顶部提供「立即练习」按钮，点击后关闭弹窗并跳转复习中心把该卡置于首位。

#### 2.3 多格式导出与双模式导入（`ImportCardsModal` + `excelService.ts`）
- **导出能力（3 种格式）**：
  1. **Anki 制表符 `.txt`**：带 HTML 排版的双面卡片文本，可直接导入 Anki。
  2. **带样式 Excel `.xlsx`（`POST /api/export/xlsx`）**：
     - Sheet 1 `我的表达库`（10 列）：表达、音标、中文释义、英文释义、场景分类、语体、常见搭配、我的例句、系统参考例句、学习状态摘要；配置暖色调表头、自动筛选、冻结首行、列宽自适应与打印排版，且支持修改后**无损闭环重新导入**。
     - Sheet 2 `词库概览`：总词数、已掌握/待复习统计与分类分布。
  3. **完整 `.json` 备份**：全字段序列化，完整保留 `repetition / interval / easeFactor / nextReviewDate` 及全部 `userSentences` 批改记录。
- **导入弹窗（双模式）**：
  - **模式 1：Excel / CSV 批量导入**
    - 提供标准模板下载（`GET /api/import/template.xlsx`）：含 5 列规范表头（第 C 列「场景分类」带下拉数据验证）+ Sheet 2 `填写说明`。
    - 上传 `.xlsx` / `.csv` 后由 `POST /api/import/parse` 解析（单次上限 200 行，自动识别中英文表头）。
    - **导入前预览台**：支持行内直接修改英文表达与删除误填行；若命中已有词库重复词，可勾选「将表格中的用户例句合并进已有卡片」。
    - **批量 AI 补全与拼写错误三层兜底**：
      - 按每批 6 条分片调用 `POST /api/enrich-expressions-batch`，自动补全缺失的音标、释义、搭配与系统例句。
      - **第 1 层（导入前）**：预览表行内人工修改/删除。
      - **第 2 层（导入中 AI 校验）**：返回 `spellingStatus`：
        - `valid`：正常入库并回写 `global_expressions` 缓存；
        - `corrected`：AI 自动修正拼写（如 `come imto view → come into view`），并自动与现有词库做一次二次查重合并；
        - `unrecognized`：AI 无法确认意图时保留原文入库，打上 `拼写待确认` 标记，且**跳过写入全局缓存**。
      - **第 3 层（导入后报告 `PostImportReport`）**：明确列出「已自动修正（原词 → 新词）」与「待确认清单」，每条提供直达链接 `查看/修改` / `去修改拼写`，一键打开详情页行内编辑器处理。
  - **模式 2：JSON 完整备份恢复**
    - `安全合并`：仅新增本地不存在的词卡，并对同名词卡补充缺失的 `userSentences`。
    - `完全覆盖`：清空现有词库并以备份文件全量替换（登录态同步覆盖云端）。

---

### 模块 3：录入表达（`AddExpressionView`）
- **输入区**：目标英文表达 + 可选「语境备注 `contextHint`」（填写后强制走个性化实时 AI 解析，绕过通用缓存）+ 7 个高频快捷预设（`QUICK_PRESETS`）。
  - 点击快捷预设时：若词库中已收录该表达，**直接打开对应卡片详情弹窗**，不重复生成、不浪费 AI 额度。
- **实时查重提醒**：输入过程中实时比对现有词库，若已存在立即显示提示横幅，提供「查看详情」与「立即去练这句」。
- **生成与入库**：调用 `POST /api/analyze-expression` → 复用 `CardView` 实时预览 → 点击「加入我的复习词库」入库，并展示「立即去练这句」主行动按钮。

---

### 模块 4：跨页面划词查词与收藏闭环（`InteractiveExampleSentence` + `WordDictionaryPopover`）
- **挂载范围**：覆盖详情页 `CardView`、翻卡速记 `FlashcardQuickStudy`、录入预览 `AddExpressionView` 中的全部英文例句。
- **交互方式**：单击单词、拖选连续短语、或拖动两端蓝色选区手柄微调起止范围 → 弹出深色悬浮条（展示选中词/短语 + 中文释义 + 收藏/取消收藏按钮）。
- **0ms 乐观收藏闭环**：
  1. 用户点击「收藏」→ 前端 0ms 立即生成新 `ExpressionCard`（`starred: true`、`nextReviewDate = 今天`，自动携带当前来源例句），并立即把该词在**全应用所有例句中渲染为暖青色高亮**。
  2. 后台静默并发请求 `/api/lookup-word`（免费补全音标与释义）与 `/api/align-highlight`（补齐中文例句对应高亮片段），完成后静默更新卡片与云端数据。
  3. 用户再次点击「取消收藏」→ 同步删除词库及云端对应卡片，并全局撤销暖青色高亮。

---

### 模块 5：SRS 艾宾浩斯记忆引擎与每日打卡（`srs.ts` + `App.tsx`）

| 评分档位 | `repetition` 变化 | `interval`（天）变化 | `easeFactor` 变化 | 掌握阶段判定规则 |
| :--- | :--- | :--- | :--- | :--- |
| `again`（忘记） | 归零 `0` | 重置为 `1` | `-0.20`（下限 1.3） | `learning` |
| `hard`（模糊） | `max(1, rep)` | `round(interval * 1.2)` | `-0.15` | 满足 `rep > 0 && (interval >= 21 \|\| rep >= 4)` 则 `mastered`，否则 `learning` |
| `good`（掌握） | `rep + 1` | 序列 `1 → 3 → 7 → round(interval * EF)` | 不变 | 同上 |
| `easy`（轻松） | `rep + 1` | 序列 `2 → 4 → round(interval * EF * 1.3)` | `+0.15` | 同上 |

- **打卡逻辑**：任一卡片在当日完成 SRS 评分更新（`lastReviewedAt === today`）**或**提交任意一条自由造句 AI 批改，均自动调用 `triggerDailyCheckIn()`：同一自然日内仅递增 1 次 `streak`，登录态同步 `POST /api/auth/checkin`；若 `lastActiveDate < 昨天`，顶栏 `getEffectiveStreak` 自动归零展示。

---

### 模块 6：每日学习目标设置（`UserProfileMenu` + `reviewSettings.ts`）
- 入口：顶栏用户菜单（游客与登录用户均可设置）→ `goals` 子视图。
- 可配置项：
  - **翻卡速记每日目标**（`flashDailyLimit`）：默认 10，预设 `5 / 10 / 15 / 20 / 30 / 全部`，自定义 `1–200`。
  - **今日轻练每日目标**（`liteDailyLimit`）：默认 3，预设 `3 / 5 / 8 / 10`，自定义 `1–50`。
- 进度追踪：用户菜单概览页实时计算 `todayStudyTotal / dailyGoalTarget` 渲染当日完成进度条。

---

### 模块 7：隐藏管理员内测控制台（`AdminAnalyticsDashboard`）
- **触发方式**：2 秒内连续点击顶栏 Brand Logo 5 次，或直接访问 `#admin` / `?admin=1`。
- **Tab 1：数据监控**
  - 时间窗口切换：`今日` / `近7天` / `近30天` / `全部`。
  - 4 大核心 KPI：复习完成率、AI 造句题提交率、AI 接口成功率、累计 Token 与实时单次均耗。
  - 复习模式漏斗（`lite` / `flashcard` / `combo`）、每日趋势柱状图、按 API 端点汇总的调用/缓存命中/错误率表。
  - 实时日志筛选（全部 / 实时 AI / 缓存命中 / 失败报错）与一键导出 CSV。
- **Tab 2：内测管理**
  - 创建新邀请码、开关已有邀请码可用状态（`invite_codes`）。
  - 查看所有内测注册用户清单（含各自词卡数、造句数、今日 AI 消耗次数）。
  - 查看 `global_expressions` 共享缓存池条目与累计节省 Token 统计。

---

## 五、核心：全软件功能逻辑关联与跨模块影响矩阵

> 本章节用于产品评审、迭代影响面评估与回归测试。任何一处功能改动，请务必对照下表检查所有**连带影响模块**。

### 5.1 跨模块核心依赖拓扑图

```mermaid
flowchart LR
    subgraph Input["数据入口域"]
        Add[主动录入]
        Import[Excel/CSV/JSON 导入]
        HighlightCollect[划词 0ms 收藏]
        InlineEdit[详情页行内改词]
    end

    subgraph CoreState["核心共享状态枢纽"]
        Cards[(cards 词库总状态)]
        Examples[(card.examples<br/>user vs system + pinned)]
        SRS[(SRS 字段<br/>rep/interval/nextReviewDate)]
        Goals[(reviewGoals<br/>每日目标配置)]
        Auth[(用户身份 & 额度<br/>Guest / Beta)]
        Cache[(global_expressions<br/>共享缓存池)]
    end

    subgraph Downstream["受影响的下游模块"]
        NavBadge[顶栏待复习/总词数/打卡徽章]
        LiteQueue[今日轻练队列 & 三阶题型]
        FlashQueue[翻卡速记队列 & 三阶段巩固]
        Distractors[选词/四选一干扰项采样器]
        GlobalTeal[全应用例句青色高亮]
        LibFilter[词库筛选/排序/预警角标]
        Export[Excel / Anki / JSON 导出]
        AdminPanel[管理后台 KPI 与缓存统计]
    end

    Add & Import & HighlightCollect & InlineEdit --> Cards
    Add & Import & InlineEdit --> Cache
    HighlightCollect --> GlobalTeal
    Cards --> NavBadge & LibFilter & Export & Distractors
    Examples -->|"有 user 例句后独占出题;<br/>pinned 句优先首句"| LiteQueue & FlashQueue
    SRS -->|"rep 决定 3 阶题型;<br/>due 决定角标与抽题"| NavBadge & LiteQueue & FlashQueue & LibFilter
    Goals -->|"修改后即时重建当前批次队列"| LiteQueue & FlashQueue & NavBadge
    Auth -->|"登录合并同步 / 额度耗尽弹窗"| Cards & Cache & AdminPanel
```

### 5.2 18 条强耦合功能影响明细表

| 编号 | 触发操作（模块 A） | 直接状态/数据变化 | 连带影响的下游功能与具体表现（模块 B / C / D） | 边界与兜底规则 |
| :--- | :--- | :--- | :--- | :--- |
| **L01** | 在自由造句页点击 **「存为我的例句」**，或在详情页把历史造句点击 **「加入轻练」** | `card.examples` 新增 `source: 'user'` 条目（上限 20 条） | 1. **今日轻练**：`getPracticeExamples(card)` 一旦检测到存在 >=1 条 `user` 例句，未来该卡的选词填空 & 意群拼句**完全只用用户例句出题，不再使用系统例句**。<br>2. **翻卡速记**：卡片正面首句立即切换为最新/置顶的用户例句。<br>3. **Excel 导出**：写入「我的例句」列。 | 若用户之后删光了所有 `user` 例句，系统自动无缝回退使用 `system` 例句，不会出现无题可出。 |
| **L02** | 在卡片详情页将某条我的例句设为 **「⭐ 置顶主力句」** | 该例句标记 `pinned: true` 并排至列表首位 | 1. **翻卡速记**：正面默认展示该置顶句作为核心语境。<br>2. **今日轻练**：选词填空与拼句优先抽取该置顶句。<br>3. **详情页默认视图**：即便超过 2 条折叠，置顶句永不折叠。 | 仅影响单卡例句排序，不影响 SRS 进度。 |
| **L03** | 在卡片详情页 **「编辑表达」** 并选择「保存并重拉音标与例句」 | 更新 `expression`、`phonetic`、中英释义、`collocations`、替换 `system` 例句，清除拼写待确认标记 | 1. **复习选词填空 & 拼句**：挖空匹配关键词与原子块同步切换为新表达。<br>2. **全应用划词高亮**：旧词青色高亮消失，新词高亮生效。<br>3. **词库预警**：移除「拼写待确认」角标。<br>4. **共享缓存**：若新表达合法，回写 `global_expressions`。 | **严禁破坏用户资产**：严格保留原有 `source: 'user'` 例句、`userSentences` 及全部 SRS 记忆字段。 |
| **L04** | 在任意例句中 **划词点击「收藏」**（0ms 乐观收藏） | 新增 `ExpressionCard`（`starred: true`，`nextReviewDate = 今天`），后台静默补全词典释义与中文高亮对齐 | 1. **全应用例句渲染**：详情页、翻卡页、录入预览页所有包含该词的例句立即出现暖青色高亮。<br>2. **顶栏角标**：词库总数 +1，且因默认今日到期，**待复习角标同步 +1**。<br>3. **复习干扰项池**：该词立即进入其他词的干扰项候选池。 | 若后台 `/api/lookup-word` 或 `/api/align-highlight` 失败，卡片仍保留有效基础结构，不回滚用户的收藏动作。 |
| **L05** | 在划词浮层点击 **「取消收藏」** 或在词库中 **二次确认删除卡片** | 从本地状态 & 云端 SQLite 级联删除该卡及其 `sentence_attempts` | 1. **复习中心队列自愈**：`ReviewSession` 监听 `cards` 变化，自动从进行中的轻练/翻卡队列剔除已删卡片，防止空白卡或崩溃。<br>2. **详情弹窗**：若正打开该卡详情，自动关闭弹窗。<br>3. **全应用划词高亮**：立即移除该词在所有例句中的青色高亮。<br>4. **顶栏角标**：词库总数与待复习数同步扣减。 | 若删除后队列清空，平滑切换至批次完成态或空词库引导态。 |
| **L06** | 在 **今日轻练** 或 **翻卡速记** 完成一张卡的 SRS 评分 | 更新 `repetition`、`interval`、`easeFactor`、`nextReviewDate`、`lastReviewedAt`、`masteryStage` | 1. **轻练下次题型路由**：`rep` 从 0→1 自动由「选词填空」升级为「意群拼句」；从 2→3 自动升级为「自由造句」；评 `again` 归零回退至「选词填空」。<br>2. **每日打卡**：首次当日评分自动触发 `streak + 1` 并同步云端。<br>3. **顶栏待复习角标**：当 `nextReviewDate > 今天` 时角标 -1。<br>4. **词库状态筛选**：达到阈值（`interval >= 21` 或 `rep >= 4`）自动从「学习中」转入「已掌握」。 | 翻卡速记中评 `again / hard` 虽立即提交 SRS，但不会计入本轮 `已掌握`，而是进入 `quiz → zh_recall` 巩固闭环。 |
| **L07** | 在 **今日轻练** 中评为 `again（忘记了）` | 连击 Combo 归零，更新 SRS | 若本轮后方仍有其他未练卡片，当前卡自动追加至批次末尾再练 1 次，分母动态顺延；若已是末卡或单卡词库，则直接结束本轮。 | 同一卡片在单批次内最多重排队 1 次且不原地重复，避免卡死。 |
| **L08** | 在 **翻卡速记** 首轮评为 `again / hard` | 写入 SRS，且不加入 `flashMasteredIds` | 触发三阶段状态机：末尾追加 `quiz`（四选一）→ 完成后追加 `zh_recall`（看中想英，禁用 `V` 发音防作弊）→ 评为 `good / easy` 计入本轮掌握；若 `zh_recall` 连续 3 次仍为 `again / hard`，则记入 `flashDeferredIds` 自动放行并排入明日优先复习。 | 双重防死循环：`quiz` 最多 `attempt: 2`，`zh_recall` 最多 `attempt: 3`。 |
| **L09** | 在自由造句提交 AI 批改（`POST /api/evaluate-sentence`） | 消耗 1 次实时 AI 额度；立即写入 `card.userSentences` | 1. **每日打卡**：即便未点 SRS 评分按钮，提交造句本身即触发 `triggerDailyCheckIn()`。<br>2. **词库排序**：「造句最多」排序权重即时变化。<br>3. **详情页**：立刻在「我的例句」Tab 可见（带展开 AI 批改抽屉与「加入轻练」按钮）。<br>4. **后台监控**：上报造句提交率与 Token 消耗。 | 游客若已用满 3 次实时 AI 额度，提交前拦截并弹出注册弹窗。 |
| **L10** | 在用户菜单修改 **每日学习目标**（`flashDailyLimit` / `liteDailyLimit`） | 写入 `localStorage`（`nativeflow_review_goals_v1`） | 1. **复习中心实时重建**：`ReviewSession` 通过 `prevGoalsRef` 侦测目标变更，**立刻原地重新构建**当前翻卡/轻练队列长度，无需刷新页面。<br>2. **用户菜单进度条**：分母 `dailyGoalTarget` 即时重算，今日完成百分比实时更新。 | 输入值强校验夹逼（翻卡 1–200，轻练 1–50）。 |
| **L11** | 在详情页点击 **「立即练习」** 或录入后点击 **「立即去练这句」** | 设置全局 `priorityReviewCardId`，关闭详情弹窗并切换 Tab 至 `review` | 强制切入 `daily_lite` 模式，并将指定卡片插队至本轮队列第 1 位（即便该卡尚未到期 `nextReviewDate > 今天`）。 | 队列消费完该优先 ID 后自动清空 `priorityReviewCardId`，避免后续切回复习 Tab 重复插队。 |
| **L12** | **游客注册 / 登录账号** | 获取云端 Session，调用 `POST /api/cards/sync` | 1. **词库与进度合并**：按规范化表达去重，保留 `repetition` 更高的 SRS 状态，合并 `userSentences`。<br>2. **打卡天数合并**：取有效连续打卡并同步云端。<br>3. **AI 额度升级**：由游客累计 3 次切换为每日 10 次。<br>4. **所有视图重绘**：顶栏角标、复习队列、划词青色高亮全部基于合并后词库刷新。 | 退出登录时不销毁本地游客草稿，平滑切回游客态。 |
| **L13** | 批量导入时 AI 触发 **拼写纠错（`corrected`）或无法识别（`unrecognized`）** | `corrected` 自动改写为正确拼写；`unrecognized` 保留原文并打标 `拼写待确认` | 1. **二次查重**：`corrected` 后的新表达若与已有词库重名，自动合并而非产生重复卡。<br>2. **共享缓存保护**：`unrecognized` 词条**严禁写入 `global_expressions`**，保护其他内测用户不被垃圾词污染。<br>3. **导入报告直达编辑**：`PostImportReport` 提供直达链接打开详情页并高亮琥珀色编辑按钮。 | 若导入无例句且 AI 补全失败，选词填空启用防泄题兜底，不崩溃。 |
| **L14** | JSON 导入选择 **「完全覆盖」** 模式 | 本地全量替换 `cards` 状态；登录态同步覆写云端词库 | 1. **复习中心**：清空并按新词库重建到期队列。<br>2. **划词高亮**：全应用青色高亮按新词库重算。<br>3. **顶栏角标**：总词数与待复习数全量重算。 | UI 上明确与「安全合并」区分，防止误覆盖已有进度。 |
| **L15** | 主动录入时填写了 **语境备注（`contextHint`）** | 请求携带自定义 `contextHint` | **绕过 `global_expressions` 0-Token 缓存**，强制走实时 AI 生成定制化释义与例句，因此会消耗 1 次实时 AI 额度；不填 `contextHint` 且命中共享池时 0 额度消耗。 | 录入框实时查重与快捷预设点击优先打开已有卡片，减少无谓额度消耗。 |
| **L16** | 词库规模或 `register` 语体分布变化（增/删/改/导入词卡） | 词库词条数、词数分布、语体分布变化 | 直接影响 **今日轻练选词填空** 与 **翻卡四选一** 的干扰项质量（两处均优先从用户自有词库抽取同语体/同词数干扰项，实现「以旧带新」辨析）。 | 词库不足 4 张或无同语体词时，自动用内置高质量短语/释义池补足 3 个干扰项。 |
| **L17** | 管理员在隐藏后台 **停用邀请码** 或 **新建邀请码** | 更新 SQLite `invite_codes` 表状态 | 直接控制前端 `AuthModal` 注册 Tab 的邀请码校验结果；已注册用户不受邀请码停用影响。 | 默认内置种子邀请码 `NATIVEFLOW-BETA` 保证开箱可用。 |
| **L18** | 用户任意实时 AI 调用成功 / 缓存命中 / 报错 | 写入 `ai_quota_usage` 与 `telemetryDb` 日志表 | 1. 顶栏用户菜单 `AI X/10`（或游客 `体验 X/3`）实时刷新。<br>2. 管理员后台 KPI（成功率、Token 均耗、缓存节省率）与日志列表即时反映。 | `/api/lookup-word` 命中与否均不扣额度，不引发游客注册拦截弹窗。 |

### 5.3 核心状态机参考图

#### A. 翻卡速记三阶段巩固状态机
```mermaid
stateDiagram-v2
    [*] --> Recall: 抽取今日待复习卡 (看英想中)
    Recall --> Mastered: 评 good / easy (计入已掌握)
    Recall --> Quiz1: 评 again / hard (更新 SRS + 队列末尾追加巩固 1/2)
    Quiz1 --> ZhRecall: 四选一答对 (推进至巩固 2/2)
    Quiz1 --> Quiz2: 第 1 次答错 (重试四选一)
    Quiz2 --> ZhRecall: 完成四选一 (无论对错推进至巩固 2/2)
    ZhRecall --> Mastered: 看中想英评 good / easy (禁用 V 音频防作弊)
    ZhRecall --> ZhRecall: 评 again / hard 且 attempt < 3 (队尾重练)
    ZhRecall --> Deferred: 第 3 次仍 again / hard (达上限放行，记入明日重点复习)
    Mastered --> [*]
    Deferred --> [*]
```

#### B. 今日轻练三阶脚手架与例句反哺闭环
```mermaid
flowchart TD
    PickCard[抽取到期卡片 / priorityReviewCardId 置顶] --> CheckRep{判断 card.repetition}
    CheckRep -->|rep === 0| Cloze[一阶: 选词填空<br/>5 轮匹配挖空 + 同语体干扰项]
    CheckRep -->|rep === 1 或 2| Chunks[二阶: 意群拼句<br/>目标表达锁原子块 · rep>=2 加干扰块]
    CheckRep -->|rep >= 3| Freewrite[三阶: 自由造句<br/>语音/中英混写/灵感话题 + AI 批改]

    Freewrite -->|自动保存| History[写入 card.userSentences + 触发当日打卡]
    History -->|用户点击「存为我的例句」| UserEx[写入 card.examples source='user']
    UserEx -.->|反哺: 之后该卡只用用户例句出题| Cloze
    UserEx -.->|反哺: 之后该卡只用用户例句拼句| Chunks

    Cloze & Chunks & Freewrite --> Grade{SRS 掌握度评分}
    Grade -->|again| Requeue[连击清零 + rep 归零<br/>后方有卡则队尾重练 1 次 / 末卡直接结束]
    Grade -->|hard / good / easy| UpdateSRS[更新间隔与掌握阶段 + 触发当日打卡]
```

---

## 六、全量后端 API 清单（35 个路由）

| 业务域 | 方法与路径 | 核心用途 | 额度 / 缓存说明 |
| :--- | :--- | :--- | :--- |
| **AI 与语音** | `POST /api/analyze-expression` | 单条表达结构化解析 | 无 `contextHint` 时优先命中 `global_expressions`（0 额度） |
| | `POST /api/enrich-expressions-batch` | 批量导入 / 行内重拉 AI 补全与拼写校验 | 逐词查共享池，仅未命中部分计费；`unrecognized` 不写缓存 |
| | `POST /api/evaluate-sentence` | 自由造句 AI 评分、纠错与地道润色 | 实时 AI，扣 1 额度 |
| | `POST /api/generate-scenarios` | 自由造句灵感话题生成 | 实时 AI，扣 1 额度 |
| | `POST /api/analyze-sentence-words` | 句中词汇拆解分析 | 实时 AI，扣 1 额度 |
| | `POST /api/lookup-word` | 划词查词与音标释义 | 命中 `word_lookup_cache`；**永久免费不扣额度** |
| | `POST /api/align-highlight` | 划词收藏后中文例句对应片段对齐 | 后台静默调用 |
| | `POST /api/tts` | Edge TTS 英文朗读音频流（含前端预取） | 免费不扣 AI 额度 |
| | `POST /api/transcribe-audio` | 自由造句语音录音转写（支持中英混说，Gemini 转写） | 免费不扣 AI 评测额度（20 次/分钟 IP 限流） |
| **账号与同步** | `GET /api/auth/me` | 获取当前会话、用户资料与实时额度 | 游客返回 `visitorId` 额度状态 |
| | `POST /api/auth/register` | 邮箱 + 密码 + 邀请码注册 | 校验 `invite_codes` |
| | `POST /api/auth/login` | 邮箱 + 密码登录 | 签发 7 天 HttpOnly Cookie |
| | `POST /api/auth/logout` | 退出云端会话 | 前端切回游客草稿 |
| | `POST /api/auth/checkin` | 同步每日打卡 `streak` | 登录态触发 |
| | `PATCH /api/auth/profile` | 修改用户昵称 | 登录态触发 |
| **云端词库** | `GET /api/cards` | 拉取当前用户全量云端词卡与造句记录 | 登录态触发 |
| | `POST /api/cards/sync` | 游客本地数据与云端智能合并同步 | 登录/注册后自动执行 |
| | `POST /api/cards` | 新增单张云端词卡 | 登录态触发 |
| | `PATCH /api/cards/:cardId` | 更新词卡字段 / SRS / 例句 / 置顶 | 登录态触发 |
| | `DELETE /api/cards/:cardId` | 级联删除词卡及关联造句记录 | 登录态触发 |
| | `PUT /api/cards/:cardId/sentences` | 全量同步某卡的 `userSentences` | 登录态触发 |
| **Excel 进出口** | `POST /api/export/xlsx` | 生成双 Sheet 带样式 `.xlsx` 词库文件 | 纯服务端生成，无 AI 消耗 |
| | `GET /api/import/template.xlsx` | 下载 5 列带下拉校验标准导入模板 | 纯服务端生成 |
| | `POST /api/import/parse` | 解析上传的 `.xlsx` / `.csv`（上限 200 行） | 仅解析预览，暂不调 AI |
| **埋点与管理** | `POST /api/telemetry/event` | 上报前端业务埋点（如 `review_batch_completed`） | 异步非阻塞 |
| | `GET /api/admin/auth/status` | 检查管理员口令是否已初始化 | 管理后台入口校验 |
| | `POST /api/admin/auth/setup` | 首次部署声明管理员口令 | 仅首次可用 |
| | `POST /api/admin/auth/login` | 管理员口令登录 | 返回内存 Bearer Token |
| | `POST /api/admin/auth/logout` | 退出管理后台 | 清除内存 Token |
| | `GET /api/admin/analytics/overview` | 聚合 KPI、模式漏斗、趋势与接口统计 | 需 Admin Token |
| | `GET /api/admin/analytics/logs` | 筛选与分页查询 AI 调用日志 | 需 Admin Token |
| | `GET /api/admin/beta/overview` | 获取邀请码、用户统计、共享缓存概况 | 需 Admin Token |
| | `POST /api/admin/beta/invites` | 创建新内测邀请码 | 需 Admin Token |
| | `PATCH /api/admin/beta/invites/:code` | 启用/停用指定邀请码 | 需 Admin Token |

---

## 七、关键异常与容错兜底策略汇总

1. **导入拼写错误三层兜底**：预览表行内编辑 → AI 识别 `corrected`（自动修正并二次查重）与 `unrecognized`（留原词标琥珀色预警且禁入共享缓存）→ 导入后报告一键跳转详情行内编辑器重拉音标与例句。
2. **例句缺失 / 未命中表达防泄题兜底**：选词填空经过 5 轮词形与容错匹配仍无法挖空时，自动切换无泄题兜底题型，确保不会把答案或空框错误暴露给用户。
3. **跨页面删卡导致的队列空指针防崩溃**：复习中心监听词库数组变化，任何删除操作（词库删除、划词取消收藏、JSON 覆盖）均会自动清理当前队列与已打开详情弹窗。
4. **AI 额度耗尽平滑转化**：游客第 4 次实时 AI 调用自动引导内测注册；且划词查词、TTS 朗读、共享缓存命中、导入导出均不拦截，保证核心阅读与复习不受阻。

---

## 附录：代码库中预留 / 暂未挂载组件清单

以下组件存在于 `src/components/` 目录中，当前主应用 `App.tsx` 未将其挂载到主导航，后续规划迭代时可按需启用或清理：
- **Vlog 跟读探索实验线**：`VlogExplorationView.tsx`、`VlogProsodyLine.tsx`、`VlogShadowingModal.tsx`、`VlogShadowingRecorder.tsx`
- **早期弹窗式练习组件（已由当前轻练/详情页整合替代）**：`ScenarioRecallPractice.tsx`、`SentenceAnalysisModal.tsx`、`SentencePracticeModal.tsx`
