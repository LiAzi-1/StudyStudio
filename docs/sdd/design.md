# StudyStudio 代码审查与体验优化 · 技术设计

> 文档版本：v1.0
> 设计基线：`docs/sdd/spec.md`（DEF-001～DEF-027、REQ-DATA/PRAC/CALC/AI/NOTE/CIRC、REQ-UX-001～012、REQ-DFX-001～029）
> 代码基线：`package.json` 0.7.6、`main.js`、`preload.js`、`src/main/**`、`src/shared/**`、`src/renderer/**`、`test/**`
> 现有测试：`npm test` 运行 3 个文件共 33 项（`powerTransforms` 10 / `irSchema` 7 / `circuitModel` 16）
> 本文档只描述「怎么做」，不含业务代码实现；所有需求编号均来自 `spec.md`，未新增需求编号。

---

# 一、需求与存量功能关系分析

本章只回答一个问题：spec 里的每一条需求，现有代码已经做到了什么程度，还差什么。所有结论均来自对源码路径的实际阅读。

## 1.1 需求功能与存量功能对比

### 1.1.1 已实现功能

| 需求功能 | 存量功能 | 代码位置 | 匹配度 |
|---|---|---|---|
| REQ-DATA-009 本地整库备份与恢复前校验 | `createBackup` 用 better-sqlite3 在线备份 API（含 WAL 已提交数据）；`validateBackup` 做 `integrity_check` + 表存在性校验；`replaceDatabaseWithBackup` 用 `.restore-tmp` / `.restore-old` 原子替换并可回滚 | `src/main/databaseBackup.js` 全部；IPC `db:createLocalBackup` / `db:restoreLocalBackup`（`main.js`） | 100% |
| REQ-DATA-010 结构迁移幂等（列补齐部分） | `ensureImportStagingSchema` / `ensurePracticeRecordsSchema` / `ensureWrongQuestionsSchema` / `ensureQuestionsSchema` / `ensureAiChatSchema` 均以 `PRAGMA table_info` 判存在后再 `ALTER TABLE`，天然幂等 | `src/main/database.js` 116-385 | 75% |
| REQ-CALC-009 标幺值换算（精确/近似双基准） | `buildBases` + `baseFor` 区分 `mode: exact / approximate`；发电机与变压器按各自基准折算；现有 10 项测试覆盖 | `src/shared/plugins/powerTransforms.js` 60-198；`test/powerTransforms.test.js` | 100% |
| REQ-CIRC-001 电路编辑撤销/重做 | `createHistory` / `applyAction` / `undoHistory` / `redoHistory`，每步快照、锁定元件不参与变更；测试覆盖「20 步撤销回到初始状态」 | `src/renderer/components/CircuitEditor.jsx` 121-535；`src/shared/circuit/model.cjs`；`test/circuitModel.test.js` | 100% |
| REQ-CIRC-004 电路导入/导出 JSON | `exportJson` / `importJson`；`normalizeCircuit` 保证导入后 id、坐标、折点、`manual/locked` 一致 | `CircuitEditor.jsx` 634-636 与同名处理函数；`test/circuitModel.test.js` 导出再导入用例 | 75%（缺导入前预览确认与失败提示） |
| REQ-DFX-008 关键批量写库事务 | `db:importPaper` / `appendImportedQuestions` / `importAllData` 主体均包在 `db.transaction` 中；`carryOverTodos` 亦为事务 | `src/main/database.js` 3804-4022；`studyPlan.js` 622-642 | 75%（存在未纳入事务的旁路写入，见 1.1.2） |
| REQ-PRAC-002 每日一练状态同步 | `syncDailyPracticeFromRecord` 按 `daily_<date>` 回写状态、正确数、完成时间 | `src/main/database.js` 700-718 | 100% |
| REQ-PRAC-007 导入暂存崩溃恢复 | `import_staging` 表 + `stageImportedQuestions` / `getPendingStagedQuestions` / `recoverStagedImports`；导入备份时 committed 但试卷缺失会退回 pending | `database.js` 116-134、3975-4003、2440-2470 | 100% |
| REQ-NOTE-006 清单失败章节保留旧内容 | 生成器仅在成功分支整体写笔记；失败章节进入 `failedChapters` 且不清空旧正文；章节缓存在中途失败时保持 `partial` | `src/main/knowledgeInventory.js` 1150-1210 | 75%（失败章节明细未回传给界面） |
| REQ-DFX-014 笔记落库同步科目摘要且失败不阻断 | `afterNoteWrite` 用 try/catch 包住 `syncKnowledgeSummaryFromNote`，失败只 `console.warn` | `src/main/studyPlan.js` 779-818 | 100% |
| REQ-DFX-018 附件读取路径安全 | `assetToBase64` 拒绝路径穿越、错误 host、非图片扩展；已有 2 项测试 | `src/main/questionAssets.js`；`test/irSchema.test.js` 28-43 | 100%（题目资产），笔记/错题资产未复用同规则 |
| REQ-DFX-022 旧 `powerSystem` IR 兼容 | `normalizeCircuit` + `powerSystem` 引擎的旧 IR 投影，测试验证「旧 IR 无损转为权威电路再转回」 | `src/shared/circuit/model.cjs` 106-；`test/circuitModel.test.js` 181-199 | 100% |
| REQ-CALC-002 求解结果含节点电压与支路电流 | `solveCircuit` 输出 `nodeVoltages` / `elements`（含每支路电压、电流） | `circuitSolver.js` 632-680 | 50%（缺 KCL/KVL 自校验字段） |
| REQ-DFX-006 AI 等待反馈 | 已有 `loading` / `streamMode` / 停止按钮骨架 | `AIConversation.jsx` 540-567 | 50%（无 30 s 等待提示，链路无异常兜底） |

### 1.1.2 需要扩展的功能

| 需求功能 | 存量功能 | 差异说明 | 扩展方向 |
|---|---|---|---|
| REQ-DATA-001 完整备份 | `exportAllData` 只导 8 张表（papers / questions / practice_records / wrong_questions / app_settings / ai_chat_sessions / ai_chat_messages / import_staging） | 输入输出差异：缺 `subjects`、`notes`、`todo_templates`、`todo_instances`、`essay_prompts`、`essay_attempts`、`vocab`、`vocab_reviews`、`question_analysis_cache`、`daily_practice`；`stats` 手工维护易漏 | 引入单一「备份表清单」声明（新增 `src/main/backupSchema.js`），导出、导入、统计、脱敏全部从该清单派生，删除手工 `stats` 字面量 |
| REQ-DATA-002 错题 round-trip | `wrong_questions` 直接导出原始行（`q_options`、`images` 是 JSON 字符串）；导入只接受数组（字符串被写成 `[]`） | 业务逻辑差异：导出侧未反序列化，导入侧未兼容字符串 | 导出时把 `q_options` / `images` 反序列化为数组；导入时新增 `toJsonArray(value)` 同时接受数组、JSON 字符串、单值；`review_stage` / `next_review_at` 缺失时按 `added_at` 兜底 |
| REQ-DATA-003 材料/纯图片题/科目绑定 | 题目插入语句无 `material_html`、`material_group_id`、`quality_flag`；试卷插入语句无 `subject_id`；题目写入条件为 `content` 非空 | 边界差异：纯图片题（`content` 空、`content_html` 有图）被 `return` 跳过 | `importAllData` 的题目准入条件改为「`content` 或 `content_html` 至少一个有内容」；补齐上述 4 个字段；试卷补 `subject_id` 并校验 `subjects` 是否随后恢复 |
| REQ-DATA-004 跳过报告 | 导入过程用裸 `return` 静默跳过（缺 id、试卷不存在、内容为空、平台错题引用缺失） | 缺可观测输出 | 引入 `importReport` 收集器：`{table, id, reason, sample}`，随返回值与 IPC 透传；`stats` 中 `imported < backup` 时必有说明 |
| REQ-DATA-005 密钥脱敏 | `app_settings` 全表导出；`dataBackup.saveBackupFile` 明文写盘 | 缺一层「敏感键」定义 | 新增 `src/main/settingsSecrets.js`：声明敏感键路径（如 AI 设置 JSON 内的 `apiKey`）与 `sanitizeForExport`；默认脱敏，用户显式勾选才包含并二次确认 |
| REQ-DATA-006 WAL 安全恢复 | `openDatabaseWithRecovery` 打开失败后无条件 `fs.rmSync('-wal' / '-shm')` 再重试 | 业务逻辑差异：未区分「WAL 损坏」与「文件被占用/权限不足」 | 改为分阶段恢复：正常打开 → 只读探测 + `wal_checkpoint(TRUNCATE)` → 重命名 WAL/SHM 为 `.bak.<时间戳>`（保留可回放证据）→ 仅当重命名后仍失败才删除；全过程写恢复报告 |
| REQ-DATA-007 练习 answers 容错 | `getPracticeRecords` 直接 `JSON.parse(row.answers)` | 边界差异：单条脏数据抛错使整表查询失败 | 统一 `safeJsonParse(value, fallback, ctx)`，脏数据降级 `{}` 并收集 `badRecords`（含 id、错误摘要）；返回值从数组改为 `{items,total,badRecords,...}` 并保留兼容包装 |
| REQ-DATA-008 解析清空 | `updateQuestionAnswer` 用 `COALESCE(?, analysis_html)` 写富文本解析 | 业务逻辑差异：`analysis` 显式为空串时 `analysisHtml` 为 `null`，被 `COALESCE` 保住旧值 | 用显式标志区分「未传」与「传空」：`input.analysis === undefined` 保留旧值，否则两者同时覆盖（含 `null`） |
| REQ-DATA-012 重置范围说明 | `resetUserData` 固定清除 6 类数据、保留内置试卷；返回 `cleared` / `preserved` 计数 | 缺笔记/科目/待办的显式口径与界面文案对齐 | 增加 `clearNotes`、`clearStudyPlan`、`clearSubjects` 三个显式开关（默认 `false`，保持现状语义），返回值增加 `scope` 描述供弹层渲染 |
| REQ-PRAC-001 练习记录保留创建时间 | `savePracticeRecord` 用 `INSERT OR REPLACE` | 业务逻辑差异：未提供 `created_at` 时按默认值重建 | 改 `INSERT ... ON CONFLICT(id) DO UPDATE`，更新分支不触碰 `created_at` |
| REQ-PRAC-003 待办只累加一条 | `bumpTodoProgress` 查询当天同 `kind` 全部未完成待办并逐条累加 | 业务逻辑差异：无目标待办识别 | 引入「目标待办解析顺序」：① `record.meta.todoInstanceId` 显式指定 → ② 模板与本次练习 `kind + subjectId/subCategory` 匹配 → ③ 同 kind 中 `sort` 最小的一条；只更新 1 条，返回 `{updated:1, instanceId}` |
| REQ-NOTE-001 更新笔记保留未传字段 | `saveNote` 更新分支把 `source_type/source_id/source_label` 直接写传入值，`pinned = input.pinned ? 1 : 0`，`tags` 直接覆盖 | 业务逻辑差异：`undefined` 与「显式清空」未区分 | 统一「字段存在性协议」：`key in input` 才写、值为 `null` 或空数组表示清空、缺省保留原值；`pinned` 用 `input.pinned === undefined ? row.pinned : Number(!!input.pinned)` |
| REQ-CALC-001 电压源方程 | `solveNetwork` 电压源 stamp：`toSign = b >= 0 ? 1 : -1`，`rhs = value * fromSign` | 业务逻辑差异：两端均非地时方程变成 `V_from + V_to = value` | 统一为 `V_from − V_to = value`（见 2.1.3 推导），并补充 6 类样例测试 |
| REQ-CALC-003 串并联识别顺序 | `passiveReduction` 主循环先 `mergeSeries` 再 `mergeParallel`；`mergeSeries` 只判断节点上恰有 2 个电阻 | 边界差异：两个电阻接同一对节点时「另一端相同」，被误判串联 | ① 顺序改为 `mergeParallel → mergeSeries → convertDelta`；② `mergeSeries` 增加两个排除条件：两端点不得相同、共用节点上不得有其他元件（含电源、已合并电阻以外的支路） |
| REQ-CALC-004 分压条件 | `dividerSteps` 只按电阻度数 `degree === 2` 判断 | 边界差异：节点上还有电源或第三条支路时仍生成「分压」 | 条件改为「两电阻串联 + 共用节点无第三元件 + 串联串上有非零电流」；否则不生成或标注「近似」 |
| REQ-CALC-005 戴维南/诺顿交叉校验 | `solveCircuit` 只做单次 MNA 求解；`port` 仅用于选参考地 | 缺第二、第三种求值路径与冲突呈现 | 新增 `portEquivalent`：开路电压、短路电流、独立源置零 + 外加测试源三法；两者偏差超过容差（1e-6 相对 0.1%）时输出 `conflicts`，界面并列展示 |
| REQ-CALC-006 相量角度单位 | `toNumber(item?.angle, 0)`；`ANGLE_UNITS` 仅接受 `angleUnit` 字段 | 边界差异：`"30°"`、`"0.523rad"` 直接 `Number()` 得 `NaN` → 回退 0，且无警告 | 新增 `parseAngle(raw, unitHint)`：识别 `deg/° /度/rad`、后缀 `°`、`rad`，返回 `{value, unit, ok}`；失败进入 `errors`，禁止静默归零 |
| REQ-CALC-010 变比方向 | `parseRatio` 把斜杠前数值当高压侧 | 业务逻辑差异：`"110/220"` 被当作高压 110 kV | `parseRatio` 返回 `{high, low, descending, raw}`；结合元件 `uKV` 与相邻节点电压等级判定方向，不一致时 `warnings` 提示或按实际高压侧修正并明示 |
| REQ-CALC-011 三绕组负阻抗 | `transformer3Pi` 直接输出三个星形支路阻抗 | 缺校验 | 任一 `z[i] <= 0` 时产出 `warnings`（短路电压不满足三角不等式）与可核对的三组 `zPair`；结论仍展示但明确标注「参数异常」 |
| REQ-CIRC-005 相量图视图保持 | `PhasorCanvas` 在 `[fit, ir, result]` 变化时 `fit()` | 边界差异：父组件新建对象引用即重置视图 | 用「语义签名」触发 fit：`${questionId}|${stepIndex}|${transformVersion}|${phasorCount}`；引用变化不重置 |
| REQ-CIRC-007 分步参数快照 | `snapshot` 对 `params` 浅拷贝，嵌套 `Zpu` / `Zohm` 仍共享引用 | 边界差异：后续原地改嵌套字段会污染历史步骤 | 深拷贝（`structuredClone` 失败回退递归拷贝）并在每步附 `paramDigest`，测试断言「最终步完成后第 2 步快照不变」 |
| REQ-AI-001 发送链路兜底 | `send()` 直接 `await ensureSession`；`startGeneration` 直接 `await chatStreamStart`；`setSessionContext` 未保护 | 缺失败分支 | 抽「发送状态机」：每步独立 try/catch，任一步失败回到可输入态、保留草稿与图片、给出「原因 + 重试」 |
| REQ-AI-005 会话加载错误态 | `loadSubjects` / `loadSessions` / `loadMessages` / 搜索失败均置空 | 缺错误态 | 引入 `loadState` 四态（idle/loading/success/error）与 `retry()`，失败保留上次成功数据 |
| REQ-AI-006 动作执行确认与幂等 | `aiActions.writeNotes` 逐篇 `window.openexam.note.save`，无事务、无锁、无预览 | 缺原子性与幂等 | 新增 IPC `note:saveBatch`（单事务、去重、明细返回）；渲染层执行前 dry-run 计数、执行中锁按钮、重复点击提示「已执行」 |

### 1.1.3 需要新增的功能或接口

按业务模块分组，每项给出输入、输出与核心逻辑要点。新增编号用于设计追踪（DSG-*），不是需求编号。

**数据与备份**
- DSG-DATA-A 备份表清单模块（`src/main/backupSchema.js`）：输入无；输出 `BACKUP_TABLES`（表名 → `{columns: string[]|'*', serialize?: (row)=>row, deserialize?: (row)=>row, required: boolean}`）与 `collectStats(data)`；核心逻辑：单一事实来源，导出/导入/统计/脱敏共用。
- DSG-DATA-B 导入报告（`createImportReport()`）：输入表名与记录；输出 `{skipped: Item[], warnings: string[], counters}`；核心逻辑：所有 `return` 跳过点改为 `report.skip()`，避免静默。
- DSG-DATA-C 密钥脱敏（`src/main/settingsSecrets.js`）：输入 `app_settings` 行数组与 `includeSecrets`；输出脱敏后的行数组与 `containsSecrets` 标记；核心逻辑：按 key 前缀与 JSON 路径识别，替换为 `***`，保留「是否已配置」的布尔语义。
- DSG-DATA-D 数据迁移执行器（`src/main/migrations.js`）：输入 `Database`；输出 `runMigrations({onProgress})`；核心逻辑：`PRAGMA user_version` + `schema_migrations` 表双保险，逐条 `UP` 分批事务，断点续跑。
- DSG-DATA-E 日志与错误码（`src/main/logger.js`、`src/shared/errorCodes.js`）：输入模块/动作/耗时/结果/错误；输出结构化日志行与 `AppError{code,message,hint}`；核心逻辑：统一脱敏与三段式文案。

**练习/错题/待办**
- DSG-PRAC-A 分页查询（`getPracticeRecordsPage({limit, offset, status, keyword})`）：输出 `{items,total,hasMore,badRecords}`；核心逻辑：`COUNT(*)` + `LIMIT/OFFSET`，排序键 `start_time DESC, id DESC` 保证稳定分页。
- DSG-PRAC-B 目标待办解析（`resolveTodoTarget({kind, subjectId, subCategory, hint})`）：输出 `{instance?, source}`；核心逻辑：按 1.1.2 的三级优先级选一条。
- DSG-PRAC-C 练习完成事务（`completePractice(record)`）：输入完整记录；输出 `{record, daily, todo}`；核心逻辑：写记录 + 每日一练 + 待办三写同一事务，待办只加一次。

**学科插件计算**
- DSG-CALC-A 自校验（`verifyNetwork(elements, result)`）：输出 `{kclResidual, kvlResidual, ok}`；核心逻辑：逐节点电流代数和、逐回路电压和，容差 1e-6。
- DSG-CALC-B 端口等效（`portEquivalent(prepared, ground)`）：输出 `{voc, isc, reqFromVi, reqFromZeroing, conflicts}`。
- DSG-CALC-C 角度解析（`parseAngle`）、幅值解析（`parseMagnitude`）：输出 `{value, unit, ok, reason}`。
- DSG-CALC-D 变比校验（`validateRatio(element, bases)`）：输出 `{ratio, direction, warnings}`。

**AI 助教**
- DSG-AI-A 发送状态机（`src/renderer/utils/chatSendMachine.js` 纯函数）：输入 `event`，输出 `nextState + effects`；把 `send` 链路的 6 个阶段显式化，便于单测。
- DSG-AI-B 流式事件收敛（`applyStreamEvent(state, event)`）：`delta | error | cancelled | done`。
- DSG-AI-C 批量写笔记 IPC（`note:saveBatch`）：输入 `{notes: NoteDraft[], dedupeKey}`；输出 `{saved: Note[], failed: {title,reason}[], deduped: number}`。

**笔记/知识清单**
- DSG-NOTE-A 字段合并协议（`NUMBER`）：在 `studyPlan.saveNote` 内部由「动态 SET 子句」实现，对外仍是同一 IPC `note:save`。
- DSG-NOTE-B 截断 JSON 抢救（`salvageJsonObjects`）：输出 `{objects, truncated, unrecoverable}`。
- DSG-NOTE-C 搜索降级（`note:search` 返回 `{items, degraded}`）。

**电路与分析工作台**
- DSG-CIRC-A 元件面板（`COMPONENT_PALETTE` 由 `src/shared/circuit/model.cjs` 导出）：输出常用元件模板（类型、默认属性、端口）。
- DSG-CIRC-B 问题清单（`buildIssueList(validation)`）：输出 `{kind, targetId, label, message}` 列表，支持点击定位。
- DSG-CIRC-C 视图签名（`signatureOf({questionId, stepIndex, transformVersion, ir})`）。

**UX / DFX**
- DSG-UX-A 异步状态 hook（`useAsyncAction`）：输出 `{run, loading, error, retry}`，配合「>500 ms 才显示加载」。
- DSG-UX-B 空状态组件（`EmptyState`）：`{title, reason, cta}`。
- DSG-UX-C 撤销队列（`src/renderer/utils/undoQueue.js`）：5 秒内可撤销的删除。
- DSG-UX-D 快捷键注册（`useHotkeys`）：输入框内不拦截普通键。
- DSG-DFX-A 外链白名单（`src/main/links.js`）：只放行 `https` + 白名单域。

## 1.2 存量功能详细分析

本节只分析被本次需求直接依赖或修改的存量能力，给出接口契约、业务规则、扩展点与约束。

### 1.2.1 备份导出/导入契约（`exportAllData` / `importAllData`）

**接口契约**
- `exportAllData(): BackupPayload`，返回 `{version:1|2, exported_at, stats, data}`；`data` 中每个键必须是数组。
- `importAllData(payload): {success, imported_at, stats}`；前置条件：`data` 必须含 `papers / questions / practice_records / wrong_questions / app_settings / ai_chat_sessions / ai_chat_messages` 七个数组，否则抛错。
- IPC：`db:exportBackupFile` 在 `exportAllData()` 结果上再加 `kind / version:2 / app / client_state`；`db:importBackupFile` 透传 `stats` 与 `clientState`。

**业务规则**
1. 导入是「整库替换」：事务内先 `DELETE` 七张表再逐条插入，因此任何一条插入失败都意味着整体回滚（这是优点，必须保留）。
2. 题目「是否有效」的判定当前绑定了 `content` 非空，这是纯图片题丢失的根因。
3. 错题平台来源要求 `question_id` 与 `paper_id` 同时存在于本次导入集合；`manual / upload` 走虚拟 ID，不要求存在。
4. `questions.tags` 用逗号分隔字符串存储、`options` 用 JSON 字符串存储；备份是二者的分界点，必须显式反序列化/序列化。

**扩展点**
- 已有 `formatRestoredQuestion`（旧备份教材格式补齐）、`normalizePaperRecords`、`normalizeQuestionOptions`、`normalizeQuestionTags`、`normalizePaperProvince` 可复用；新增字段只需扩展插入语句与值映射。
- `parseAnswerImages(question.answer_images ?? question.answerImages)` 已兼容蛇形/驼峰双写法，可作为其他字段的兼容范例。

**约束**
- `questions.content` 是 `NOT NULL`：纯图片题若要落库，只能存空串或占位文本，不能存 `NULL`。
- `import_staging.payload` 是字符串，导入时必须保持原样，不能二次 `JSON.stringify`。
- 导入事务中不能调用会重新触发 `db.transaction` 的封装（better-sqlite3 不支持嵌套事务），因此「批量写笔记」等新接口必须自建事务而不是复用已有事务函数。

### 1.2.2 练习记录写入与统计（`savePracticeRecord` / `getPracticeRecords`）

**接口契约**
- `savePracticeRecord(record)`：`record` 含 `id / paperId / startTime / status / answers / correctCount / totalCount / accuracy / score / meta`；无返回值（写库成功即返回）。
- `getPracticeRecords(): PracticeRecord[]`：`answers` 已解析为对象，`meta` 经 `normalizePracticeMeta` 归一。

**业务规则**
1. 仅当本次状态为 `completed` 且上一次不是 `completed` 时回写待办，避免自动保存重复计数——这条规则正确，必须保留。
2. 回写待办时 `subCategory === 'xuanci'` 记 `vocab`，其余记 `drill`。
3. `daily_<date>` 前缀的 `paper_id` 触发每日一练同步。
4. `INSERT OR REPLACE` 的副作用是删除+重建，`created_at` 默认值被重置，`meta` 未传时被写成 `NULL`。

**扩展点**
- `normalizePracticeMeta` 可承载新增的 `todoInstanceId`（目标待办），无需改表。
- 待办回写目前由 `database.js` 直接调 `studyPlan.bumpTodoProgress`，属于跨模块调用，改签名时要同步两处。

**约束**
- 调用方（`ExamRoom.jsx` / `PracticeModule.jsx`）在答题过程中高频自动保存，任何新增校验必须是纯本地计算，不能引入 IPC 往返。
- 待办回写发生在 `savePracticeRecord` 内部且不在事务中，若失败只 `console.error`；本次要把它纳入事务，需注意 `studyPlan` 与 `database` 共用同一 `db` 实例（`studyPlan.init` 注入）。

### 1.2.3 笔记保存（`studyPlan.saveNote`）

**接口契约**
- 输入 `{id?, title?, content, tags?, sourceType?, sourceId?, sourceLabel?, subjectId?, pinned?, meta?}`。
- 输出 `Note`（`mapNote` 结构：`id/title/content/tags/sourceType/sourceId/sourceLabel/subjectId/pinned/meta/createdAt/updatedAt/snippet`）。
- 副作用：`afterNoteWrite` 触发 `syncKnowledgeSummaryFromNote`；新建分支额外 `bumpTodoProgress('note', 1)`（更新分支不累加，这是正确规则）。

**业务规则**
1. 标题优先级：显式 > 原值 > 正文首行推导；已有笔记只改正文不改标题。
2. `meta` 未传保留原值，显式 `null` 表示清空。
3. `subject_id` 用 `COALESCE(@subjectId, subject_id)`，即「不传保留」——这条已经正确，可作为其他字段的参考实现。

**扩展点**
- `syncKnowledgeSummaryFromNote` 只在 `isInventoryNote`（`meta.chapters` 非空或正文以 `## 模块N` 开头）时同步，判据稳定，不需要改。
- `afterNoteWrite` 的 try/catch 恰好满足 REQ-DFX-014，后续只需把「同步失败」以 `note.syncWarning` 形式回传给界面。

**约束**
- `notes` 表由 `studyPlan.initNotesSchema` 创建，`subject_id` 列由 `subjectManager.ensureSubjectColumns` 后期 `ALTER` 补齐：迁移顺序必须是「先建 notes，再补 subject_id」，否则 `getNote` 查询会因缺列失败。
- `saveNote` 是全应用笔记唯一写入口（含 Obsidian 回流、知识清单生成、AI 动作），任何语义变更都会波及 4 条调用链，必须保证向后兼容。

### 1.2.4 待办进度（`bumpTodoProgress`）

**接口契约**
- `bumpTodoProgress(kind, amount = 1, dateStr = todayStr()): {updated, date}`。
- 内部先 `ensureDailyTodos(dateStr)` 生成当天实例，再选 `status in ('todo','doing')` 的行。

**业务规则**
1. `kind` 必须是 `TODO_KINDS` 之一，否则静默返回 `{updated:0}`。
2. 进度达目标自动置 `done` 并把进度补齐到目标；回退时按 `progress > 0` 退回 `doing`。

**约束**
- 现有多条同 kind 待办是合法状态（用户可自建多个 `drill`），所以「只更新一条」必须给出确定的选择规则，否则会把用户的其它待办永久饿死。设计中保留 `hint` 参数用于显式指定，缺省规则见 2.2。

### 1.2.5 直流求解器（`solveNetwork` / `passiveReduction` / `dividerSteps`）

**接口契约**
- `solveCircuit(ir, options): SolveResult`，`SolveResult` 含 `ok / errors / warnings / assumptions / steps / nodeVoltages / elements / port / summary / needsClarification / ambiguities`。
- `solveNetwork(elements, activeNodes, ground): {ok, voltages: Map, sourceCurrents: Map, error}`。

**业务规则**
1. 节点电压法 + 理想电压源附加行（MNA）；参考地由 `pickGround` 选择（优先端口负极，其次度数最高节点）。
2. 连通性检查在前：多连通分量直接返回可读错误，避免奇异矩阵。
3. 电流源约定：元件内部 `from → to`，注入 `from` 为负、`to` 为正。
4. 电压源当前实现等价于 `V_from + V_to = value`（当两端都非地），这与「`from` 端比 `to` 端高 `value`」的物理约定矛盾。

**扩展点**
- `prepared`（`prepareTopology`）已经做了节点规范化、悬空端点剔除、告警收集，是新增自校验的最佳挂载点。
- `steps` 已是结构化数组（`title/detail/formula/value/diagram`），新增步骤只需 push。

**约束**
- `solveLinear` 无主元选取（按列顺序消元），对病态矩阵会返回 `null`；新增的等效电阻「独立源置零 + 外加测试源」会引入 `1e-9` 级电导，必须在求解前对矩阵做尺度归一，否则数值不稳定。
- 渲染层依赖 `nodeVoltages[].label` 排序展示，新增字段不得改变既有字段语义。

### 1.2.6 相量求解器（`solvePhasor`）

**接口契约**
- 输入 `ir`：`{mode?: 'given'|'qualitative', phasors: Phasor[], reference?: {label, angle, angleUnit}}`。
- 输出：`{ok, errors, warnings, assumptions, steps, phasors, reference, verified, unverified, notice, summary, needsClarification}`。

**业务规则**
1. `given` 模式只做校验、单位归一、直角坐标换算，不做交流潮流计算（`verified: false` 是刻意的，不能改成 `true`）。
2. 定性模式由内置分析表给出结论与轨迹，`inferQualitative` 在模型漏标模式下自动兜底。
3. 幅值缺失/负数进入 `errors`；标记 `source: 'computed'` 的相量会给「未验算」警告。

**约束**
- `emptyResult` 的字段集合被渲染层直接消费，新增字段必须可选并有默认值，否则 `AnalysisDiagram` 的空态分支会崩。
- 角度输出统一为度（`-180..180`），`reference.angle` 与 `phasors[].angle` 必须同一单位。

### 1.2.7 电力系统等值变换（`powerTransforms`）

**接口契约**
- `transform(ir, options): {ok, steps, result, errors, warnings}`（经 `src/main/plugins/index.js` 的 `powerSystem` 引擎调用）。
- `snapshot(ir, highlight, label)` 产出的每一步 `diagram` 必须可独立渲染。

**业务规则**
1. 原题图只读：变换只产出副本（测试已覆盖）。
2. 近似计算全部使用平均额定电压，精确计算使用额定电压；同一电压等级不得重复放大（测试已覆盖）。
3. 线路模型按长度分 `short / medium / long`，长线路修正系数必须有限且非负。

**约束**
- `elements[].params` 是渲染层与计算层的共享结构，`Zpu` 是 `{re, im}` 对象；深拷贝成本低（元素量级 < 100），但必须避免 `structuredClone` 在旧 Electron（30.x）上的兼容风险，需提供回退。

### 1.2.8 渲染层异步路径（`AIConversation` / `Notes`）

**接口契约**
- AI：`window.openexam.aiChat.chatStreamStart(...)` 返回 `{success, error?}`；增量通过订阅回调进入组件。
- 笔记：`window.openexam.note.save(input)` 返回 `Note` 或抛错。
- 现有组件内部以 `loading` / `saving` 布尔量表达状态，失败分支多为 `console.error` 或置空。

**约束**
- `AIConversation.jsx` 已达 1638 行，直接内联改造风险高；必须把「发送流程」抽成可单测的纯状态机，组件只做渲染与事件转发。
- `Notes.jsx` 的 `dirty` 目前比较 `content / tagInput / meta`，`titleOverride` 未纳入；`Escape` 在 `!dirty` 时直接关闭。改动必须同时覆盖 `Ctrl+S`、`Esc`、切换笔记三条路径。
---

# 二、增量设计方案

## 2.0 方案总纲

不新增依赖、不重构目录结构、不更换技术栈。所有改动遵循三条总原则：

1. **单点事实来源**：备份表清单、错误码、日志、密钥规则、待办目标解析都只在一处定义，其他位置引用，避免 spec 中反复出现的「导出漏表」「静默置空」类问题。
2. **纯函数优先**：能抽成纯函数的一律抽离主进程/组件（求解器、备份映射、笔记字段合并、AI 发送状态机），使 `npm test` 能在无 Electron、无数据库的条件下覆盖 P0/P1 行为。
3. **失败可观测**：所有 `return` / `catch` 都必须落到「用户可见文案 + 日志 + 结构化结果」三者之一，禁止 `catch {}` 空吞。

整体分层不变：

| 层 | 目录 | 本次职责 |
|---|---|---|
| 渲染层 | `src/renderer/**` | 状态机、错误态、空状态、视图保持、快捷键、撤销 |
| IPC 边界 | `main.js` / `preload.js` | 通道签名扩展（向后兼容）、事件推送、白名单 |
| 主进程业务 | `src/main/**` | 备份域、迁移、待办、笔记、日志、密钥、恢复 |
| 计算层 | `src/shared/**` | 求解器修正、IR 校验、纯函数工具 |

## 2.1 实现模型

### 2.1.1 上下文视图

```plantuml
@startuml
skinparam componentStyle rectangle
left to right direction

actor "考研学生" as User
actor "手机浏览器\n（局域网传图）" as Phone

node "Electron 渲染进程\n（React）" as Renderer {
  [页面/组件] as UI
  [发送状态机\nchatSendMachine] as Machine
  [反馈组件\nuseAsyncAction / EmptyState] as Feedback
}

node "Electron 主进程" as Main {
  [IPC 路由\nmain.js / preload.js] as IPC
  [备份域\nbackupSchema] as Backup
  [迁移执行器\nmigrations] as Migrate
  [业务模块\ndatabase / studyPlan /\nknowledgeInventory / aiChat] as Biz
  [日志与错误码\nlogger / errorCodes] as Log
}

node "计算层（纯函数）" as Calc {
  [circuitSolver / phasorSolver /\npowerTransforms] as Solvers
  [circuit model / layout] as Model
}

database "SQLite\nopenexam.db" as DB
folder "userData\n附件 / backups / logs" as FS
cloud "AI 模型服务" as LLM

User --> UI : 操作
Phone --> UI : 扫码上传
UI --> IPC : invoke / 事件订阅
IPC --> Biz : 调用
IPC --> Backup : 导出 / 导入
IPC --> Migrate : 启动迁移
Biz --> DB : 事务读写
Backup <--> FS : JSON / SQLite 快照
Backup --> Log : 审计
Biz --> Log : module/action/duration
Biz --> LLM : 流式请求
Solvers --> Biz : IR 求解
UI --> Machine : 发送事件
UI --> Feedback : 加载 / 错误 / 空态
UI --> Solvers : 需经 IPC 或共享模块
@enduml
```

关键交互协议：

| 交互 | 协议 | 频率 |
|---|---|---|
| 渲染层 → 主进程 | `ipcRenderer.invoke`（请求-响应） | 页面级操作，每秒 < 5 次 |
| 主进程 → 渲染层 | `webContents.send`（`aiChat:event`、`subject:inventory:progress`、新增 `migration:progress`） | 流式/长任务期间每增量一次 |
| 主进程 → SQLite | better-sqlite3 同步 API + `db.transaction` | 每次业务动作 |
| 主进程 → AI | OpenAI 兼容流式 HTTP | 按用户提问 |

### 2.1.2 服务/组件总体架构

```plantuml
@startuml
skinparam componentStyle rectangle

package "src/shared（纯函数，可被 node --test 直接加载）" {
  [circuitSolver.js] as CS
  [phasorSolver.js] as PS
  [powerTransforms.js] as PT
  [circuit/model.cjs] as CM
  [errorCodes.js（新增）] as EC
}

package "src/main（主进程业务）" {
  [database.js] as DBJ
  [backupSchema.js（新增）] as BS
  [settingsSecrets.js（新增）] as Secret
  [migrations.js（新增）] as MG
  [logger.js（新增）] as LG
  [links.js（新增）] as LK
  [studyPlan.js] as SP
  [knowledgeInventory.js] as KI
  [databaseBackup.js] as DBK
  [aiChat.js / ai/] as AIC
}

package "src/renderer（渲染层）" {
  [App.jsx / DialogProvider] as APP
  [pages/Notes.jsx] as NOTES
  [pages/PracticeHistory.jsx] as PH
  [components/AIConversation.jsx] as CONV
  [utils/chatSendMachine.js（新增）] as SM
  [components/CircuitEditor.jsx] as CE
  [components/AnalysisDiagram.jsx] as AD
  [components/Feedback.jsx（新增）] as FB
}

package "IPC 边界" {
  [main.js handlers] as MH
  [preload.js bridge] as PB
}

CS --> EC
PS --> EC
PT --> CM
BS --> DBJ
BS --> Secret
MG --> DBJ
DBJ --> LG
SP --> LG
KI --> SP
DBK --> LG
AIC --> LG
DBJ --> BS : export/import
MH --> DBJ
MH --> BS
MH --> MG
MH --> LK
PB --> MH
CONV --> SM
CONV --> FB
NOTES --> FB
PH --> FB
CE --> CM
AD --> CM
@enduml
```

模块职责与新增配置项：

| 组件 | 职责 | 配置项 |
|---|---|---|
| `backupSchema.js` | 备份表清单、序列化映射、统计 | `BACKUP_VERSION = 3` |
| `settingsSecrets.js` | 敏感键声明与脱敏 | `SECRET_PATHS` |
| `migrations.js` | 幂等迁移、断点续跑、进度事件 | `BATCH_SIZE = 500` |
| `logger.js` | 结构化日志、脱敏、轮转 | `LOG_RETENTION_DAYS = 7` |
| `links.js` | 外链白名单 | `ALLOWED_HOSTS`（空数组表示只放行 https 且非本地协议） |
| `chatSendMachine.js` | 发送链路状态机（纯函数） | 无 |
| `Feedback.jsx` / `useAsyncAction` | 加载/错误/重试三态 | `LOADING_DELAY = 500ms` |

### 2.1.3 实现设计

#### (1) 直流求解器：电压源方程修正（DEF-001）

物理约定：`voltage_source` 的 `value` 表示 `from` 端电位比 `to` 端高 `value`，即 `V_from − V_to = value`。

MNA 附加行应为：系数 `+1`（`from` 节点列）与 `−1`（`to` 节点列），右端项 `+value`；同时为保持矩阵对称，`from` 行对应附加列也取 `+1`，`to` 行取 `−1`。

当前实现用 `fromSign = a >= 0 ? 1 : -1`、`toSign = b >= 0 ? 1 : -1`，当 `a`、`b` 都有效时两者同为 `+1`，方程变成 `V_from + V_to = value`。修正后 `to` 侧恒为 `−1`（无论 `b` 是否存在），右端项恒为 `+value`。

边界情形（测试必须覆盖）：单端接地（`to` 为地 → 退化为 `V_from = value`）、单端悬空（`prepareTopology` 已剔除或不参与）、电压源串联、电压源并联冲突（矩阵奇异 → 现有 `solveLinear` 返回 `null` 的路径必须保留）、多电压源。

#### (2) 直流求解器：自校验（REQ-CALC-002）

在 `solveCircuit` 组装 `elementResults` 之后调用 `verifyNetwork(elements, voltages, sourceCurrents)`：

- KCL：对每个非地节点计算 `Σ I_流出`（电阻 `(V_a − V_b)/R`、电流源给定值、电压源支路电流取自 `sourceCurrents`），取绝对值最大残差。
- KVL：对每个闭合回路（用生成树 + 每条非树边构成基本回路）计算电压代数和。
- 输出写入新增字段 `result.verification = { kclResidual, kvlResidual, ok }`，`ok` 为两项均 ≤ 1e-6。
- 不通过时不改成 `ok:false`（避免误伤可解题），而是给 `warnings` 追加一条并标注「结果未通过自校验，请核对拓扑」。这样 REQ-DFX-011 与 REQ-CALC-002 同时满足：用户看到结论也可看到可信度。

#### (3) 串并联化简与分压（DEF-009、DEF-017）

`passiveReduction` 三处改动：

1. 主循环顺序改为 `mergeParallel → mergeSeries → convertDelta`。并联判定「两端点集合相同」是强条件，必须先做。
2. `mergeSeries` 增加排除条件：`first` 与 `second` 的另一端点不得相同（否则就是并联，交给上一步）；共用节点上 `list` 内除这两个电阻外不得存在任何其它元件（含已合并电阻）；`context.baseElements` 中的电源/导线也算「第三支路」，需一起统计（当前 `withDiagram` 只把 `baseElements` 用于画图，未用于判定）。
3. `dividerSteps` 判定改为：两电阻串联、共用节点度数为 2（只计这二者）、该串联串上 `|U1|` 与 `|U2|` 均 > 1e-9 才生成；否则跳过；若用户开启了「近似解释」开关（新增可选参数 `options.allowApprox`），则生成并标注「近似」。

每步 `step` 增加 `stepKind: 'parallel' | 'series' | 'delta'`，便于渲染层分组与测试断言。

#### (4) 端口等效三法（REQ-CALC-005）

新增 `portEquivalent(prepared, port, ground)`，三路独立求值：

| 方法 | 做法 | 输出 |
|---|---|---|
| 开路电压法 | 去掉端口间的外部支路，正常求解，读数 `V(plus) − V(minus)` | `voc` |
| 短路电流法 | 端口间加 0 Ω 支路（用一个极小电阻 `1e-9 Ω` 实现），求解该支路电流 | `isc` |
| 独立源置零 + 测试源 | 电压源短路、电流源开路，端口注入 1 A 测试电流，读端口电压 | `reqFromVi` |

`rEq = voc / isc` 与 `reqFromVi` 交叉校验；相对偏差 > 0.1% 时 `conflicts` 记录两者数值与原因（「可能存在受控源/理想源环路」）。界面并列显示，不替用户选择（REQ-DFX-025 三段式文案）。

数值约束：极小电阻会让矩阵条件数变差，`solveLinear` 前对矩阵按行最大值做尺度归一（仅限本次新增的等效计算路径，不影响既有 `solveCircuit` 结果）。

#### (5) 相量角度与幅值解析（DEF-008、REQ-CALC-007）

```plantuml
@startuml
start
:读取 item.angle / item.angleUnit / item.angleText;
if (angle 是 number?) then (是)
  :直接采用;
else
  :文本归一（去空格、全角转半角）;
  if (匹配 ^数值[°度]$ ?) then (是)
    :单位 = deg;
  elseif (匹配 ^数值(deg|rad)$ ?) then (是)
    :单位 = 对应单位;
  elseif (能 Number()) then (是)
    :单位 = angleUnit 缺省 deg;
  else (否)
    :errors.push("相量 X 的角度无法识别");
    stop
  endif
endif
:按单位折算为度;
:归一化到 (-180, 180];
if (幅值无法识别 或 幅值 < 0) then (是)
  :errors.push("幅值非法");
  stop
endif
if (幅值 == 0) then (是)
  :warnings.push("零相量");
endif
:写入 phasors[]（angle / real / imag）;
stop
@enduml
```

`reference.angle` 走同一解析函数；失败时不再回退 0，而是把 `reference` 置 `null` 并给 `errors`（渲染层已支持 `reference === null` 的缺省分支，需回归确认）。

`parseMagnitude` 额外支持 `"220V"` / `"10A"` 这类带单位文本（提取数值 + 记录 `unitHint`），与 REQ-CALC-007 的「拒绝负幅值」保持一致的错误码。

#### (6) 备份导出/导入（DEF-002～DEF-004、REQ-DATA-001～005）

```plantuml
@startuml
start
:渲染层选择「导出」;
:db:exportBackupFile(clientState, options);
:backupSchema.collect({includeSecrets}) 逐表读取;
if (表有 serialize?) then (是)
  :反序列化 JSON 字段\n（q_options / images / tags / answers）;
endif
:settingsSecrets.sanitize(app_settings);
:生成 stats（按表遍历，不手写）;
:dataBackup.saveBackupFile 写盘;
:返回 {stats, containsSecrets};

note right
导入方向：
1. 校验七个必需数组
2. 事务内 DELETE + 逐条 INSERT
3. 每条跳过 → report.skip(table,id,reason)
4. 返回 {stats, skipped[], warnings[]}
end note
stop
@enduml
```

导入顺序（必须固定，否则外键与引用校验失败）：

1. `papers`（补 `subject_id`，不要求 `subjects` 已存在，留待第 2 步后回填校验）；
2. `subjects`；
3. `questions`（准入条件：`content` 或 `content_html` 至少一项非空；补 `material_html / material_group_id / quality_flag / chapter`）；
4. `todo_templates` → `todo_instances`（`template_id` 指向不存在的模板时置 `NULL` 并 `report.skip` 该字段而非整条）；
5. `practice_records`（`answers` 用 `toJsonObject`，`created_at` 保留）；
6. `wrong_questions`（`q_options` / `images` 用 `toJsonArray`，兼容字符串；平台来源要求引用存在，缺失进 `skipped`）；
7. `notes`（`meta` 用 `toJsonObject`，`pinned` 用 `Number(!!)`）；
8. `essay_prompts` → `essay_attempts`、`vocab` → `vocab_reviews`；
9. `question_analysis_cache`、`daily_practice`；
10. `app_settings`（恢复时若默认脱敏导出的 `***` 被写回，`settingsSecrets` 负责识别并保留「未配置」语义，避免把占位符当真实 Key）；
11. `ai_chat_sessions` → `ai_chat_messages` → `import_staging`；
12. 收尾重算 `papers.question_count`、`ai_chat_sessions.message_count`（已有逻辑保留）。

**纯图片题落库策略**：`questions.content` 保持 `NOT NULL`，写入空串 `''`，正文只存 `content_html`；同时在 `report.warnings` 记录「N 道纯图片题仅以富文本正文呈现」。渲染层 `getQuestions` 已经优先使用 `content_html`（`mapQuestionRow`），需补一条回归确认纯图片题在题库列表/答题页可正常打开。

**版本兼容**：`BACKUP_VERSION = 3`；读取时 `version <= 2` 走 `legacyNormalize`（字段别名、缺失表补空数组），`version` 未知则 `warnings` 提示但继续尝试导入（REQ-DATA-011、REQ-DFX-021）。

#### (7) 数据迁移执行器（REQ-DATA-010、REQ-DFX-023）

```plantuml
@startuml
state "已打开主库" as Open
state "结构收敛（同步、快速）" as Struct
state "读取 user_version" as Ver
state "逐条迁移（分批事务）" as Run
state "写 schema_migrations" as Record
state "全部完成 → 广播 migration:progress(done)" as Done
state "失败 → 记录断点，下次续跑" as Fail

Open --> Struct : initDatabase
Struct --> Ver
Ver --> Run : version < TARGET
Ver --> Done : version >= TARGET
Run --> Record : 单批成功
Record --> Run : 还有待迁移
Run --> Fail : 单批异常（回滚该批）
Fail --> Run : 下次启动从断点重试
Record --> Done
@enduml
```

- `schema_migrations(id TEXT PRIMARY KEY, applied_at TEXT, meta TEXT)`；`user_version` 作为快速判断，`schema_migrations` 作为逐条事实记录（双保险，避免手工改库导致错乱）。
- 结构收敛（`ensure*Schema`）保持同步执行，因为页面查询立即需要列存在；**数据级迁移**（勾选字段规范化、旧 `q_options` 字符串转数组、`answers` 脏数据标记）放后台，首屏后执行（REQ-DFX-001）。
- 数据页查询前通过 `migration:waitReady` 等待（`main.js` 维护 `migrationPromise`）；未完成时页面显示加载态而非空态。
- 每条迁移必须满足：`UPDATE ... WHERE <未迁移条件> LIMIT BATCH`，循环直到 `changes === 0`，天然幂等；不允许 `UPDATE` 全表后无条件写版本号。

迁移清单（首批）：

| ID | 内容 | 幂等条件 |
|---|---|---|
| M001 | `wrong_questions.q_options/images` 字符串 → 规范 JSON 数组 | `q_options NOT LIKE '[%'` 或 `json_valid(q_options) = 0` |
| M002 | `practice_records.answers` 非法 JSON → `{}`，并写入 `meta.parseWarning = 1` | `json_valid(answers) = 0` |
| M003 | `notes.pinned/meta` 空值归一 | `pinned IS NULL` 或 `meta = ''` |
| M004 | `papers.subject_id` 回填（按 `subject` 名匹配 `subjects.name`） | `subject_id IS NULL` 且存在同名科目 |
| M005 | `question_analysis_cache` 增加 `analysis_version` 并标记待重算 | `analysis_version IS NULL` |

#### (8) AI 发送状态机（DEF-012、REQ-AI-001～003）

```plantuml
@startuml
state "idle" as Idle
state "validating" as V
state "creating_session" as S
state "saving_images" as I
state "saving_message" as M
state "writing_context" as C
state "streaming" as St
state "failed" as F
state "cancelled" as Canc
state "done" as D

Idle --> V : SEND
V --> Idle : 未配置模型（提示）
V --> S : 已配置
S --> I : sessionId
I --> M : images(可能为空)
I --> M : 图片失败（warn，继续）
M --> C : messageId
M --> F : 保存失败
C --> St : 上下文写入成功
C --> St : 上下文失败（warn，继续）
St --> D : done
St --> F : error
St --> Canc : cancel
F --> Idle : 恢复输入 + 保留草稿 + 可重试
Canc --> Idle : 保留已生成文本（中断版）
D --> Idle
@enduml
```

设计要点：

- 状态机以纯函数 `reduce(state, event) → {state, effects[]}` 实现，放在 `src/renderer/utils/chatSendMachine.js`，组件只消费 `state`（`stage / loading / error / draft / images / partialText`）。
- 图片落盘失败不终止（DEF-021）：`effects` 返回 `notifyImageFailed`，界面提示「图片未保存，本轮仅发送文字」并保留图片缩略图供重试。
- 上下文写入失败不终止（`pinnedContext` 丢失仅影响插件注入），但必须在消息 `meta` 记录 `contextWriteFailed: true`。
- 空回答（REQ-AI-003）：`done` 事件后若 `partialText.trim()` 为空且无动作块，转 `failed('empty_reply')`，保留消息但显示「未返回有效回答，可重试」。
- 30 s 无增量（REQ-DFX-006）：状态机记录 `lastDeltaAt`，由组件定时器触发 `SLOW` 事件进入 `streaming_slow`（提示 + 保留停止按钮），不改变流。
- 取消（REQ-AI-002）：调用已有 `aiChat:chatStreamCancel(requestId)`，事件 `cancelled` 后把已生成文本作为「中断版」落库。

#### (9) 笔记字段合并（DEF-005、REQ-NOTE-001/004/005）

统一语义表（`saveNote` 更新分支）：

| 字段 | 未传（`key in input === false`） | 传 `null` | 传空数组 `[]` | 传值 |
|---|---|---|---|---|
| `title` | 保留原值 | 保留原值（标题不允许为空） | — | 写入 |
| `tags` | 保留原值 | 清空 | 清空 | 覆盖（去重去空白） |
| `sourceType/sourceId/sourceLabel` | 保留原值 | 清空 | — | 写入 |
| `subjectId` | 保留原值（保持现有 `COALESCE`） | 清空 | — | 写入 |
| `pinned` | 保留原值 | 视为 `false` | — | `Number(!!value)` |
| `meta` | 保留原值 | 清空 | — | 序列化写入 |
| `content` | 必填（沿用现有归一化） | 视为空串 | — | 归一化后写入 |

实现方式：根据「存在性集合」动态拼 SET 子句（参数化，不拼接用户值），一次 `UPDATE` 完成，避免多次写库。

知识清单生成（`knowledgeInventory.js` 保存处）必须显式传入 `pinned: existingNote?.pinned`（否则按上表「未传保留」也可以，但显式传入更防回归）与 `tags: 原标签 ∪ {知识清单}`（REQ-NOTE-005 要求保留用户补充标签）。

`afterNoteWrite` 增加返回值 `syncWarning`（同步失败时），`note:save` 透传给渲染层做轻提示（REQ-DFX-014 的可观测性）。

#### (10) 知识清单截断抢救（DEF-016）

`extractJsonObjects` 拆成两层：`scanObjects(text)` 返回已完成的完整对象与 `tail`（未闭合片段）；`salvage(tail)` 依次尝试：

1. 补齐未闭合字符串引号；
2. 补齐 `}` / `]`；
3. 截掉最后一个不完整字段（按逗号回退）；
4. 仍失败则返回 `{unrecoverable: true, preview: 前 120 字}`。

批次结果记录 `{batchNo, total, recoveredLast, unrecoverable, preview}`，随生成结果返回并在「批次详情」展示（REQ-NOTE-006/007 的定位能力）。

#### (11) 电路编辑器问题定位与新增元件（DEF-024、REQ-CIRC-002/003）

- `src/shared/circuit/model.cjs` 新增导出 `COMPONENT_PALETTE`：`[{kind:'resistor', label:'电阻', params:{...}, ports:[...]}, ...]`，只描述模板，不产生实例 ID。
- `CircuitEditor` 增加「+ 元件」下拉，选中后调用已有 `applyAction` 的 add 动作（与粘贴同一路径），保证入历史栈、可撤销。
- `buildIssueList(validation)` 统一三类问题：`dangling`（未接线端口）、`illegalWireIds`（非法连线）、`paramError`（参数 JSON 非法）。列表项含 `targetIds`，点击后：
  - 计算目标包围盒 → `setView(centerOn(...))`；
  - `setSelection({components:[id]})`；
  - 高亮持续 1.2 s（临时 `highlightIds` state，不写入 circuit）。
- 参数编辑面板：`parseParams(text)` 返回 `{ok, value, errorAt}`，非法时不写入、不覆盖原参数，显示行号与错误字段（REQ-CIRC-002）。
- `readonly`（变换图）模式：隐藏新增/删除/导入导出/粘贴，保留缩放与适应（REQ-CIRC-006）。

#### (12) 分析工作台视图保持（DEF-025、REQ-CIRC-005/010）

`PhasorCanvas` 的 fit 触发条件由对象引用改为语义签名：

- `signature = [questionId, stepIndex, transformVersion, phasors.length, reference?.angle ?? ''].join('|')`
- 组件内保存 `lastSignatureRef`，仅当签名变化时 `fit()`；父组件重渲染（切换指标、刷新状态）不再重置。
- 缩放/平移状态留在组件内，不随 `ir/result` 重建；`onExpand` 弹层复用同一签名逻辑。
- `AnalysisWorkbench` 的 `displayIr / displayResult` 已是 `useMemo`，额外把 `questionId`、`phase`、`activeStep` 传入 `PhasorDiagramViewer` 以构造签名。

#### (13) 统一反馈与长任务（REQ-UX-001/002/003/006）

- `useAsyncAction(fn, {loadingDelay: 500})` 返回 `{run, status, error, retry, data}`；`status` 四态；加载指示只在超时后显示，避免闪烁。
- `EmptyState({icon, title, reason, cta})`：题库/错题/笔记/会话/待办/搜索各页面补 CTA（导入试卷 / 新建笔记 / 清除筛选 / 生成知识清单）。
- 长任务取消：知识清单新增 `subject:cancelInventory(requestId)`，主进程维护 `activeInventoryTasks: Map<requestId, {cancelled:boolean}>`，生成循环每次发批次前检查标记，取消后停止写库并把缓存置 `partial`（REQ-DFX-007）；教材解析已有 `materials:cancelPrimary`，沿用。
- 后台化：渲染层 `ImportTaskDock` 已存在，长任务弹层关闭后进度继续由主进程推送（已有事件通道）。

#### (14) 日志、错误码、外链与密钥（REQ-DFX-017/019/025/026/027）

- `logger.js`：`logEvent({module, action, duration, result, code, meta})`；`meta` 经 `redact()`（Key/token/题干/答案脱敏）；按天文件 + 7 天轮转；同时 `console` 输出便于开发。
- `errorCodes.js`：`AppError(code, message, hint)`，常用码 `DATA_IMPORT_SKIPPED`、`CALC_VOLTAGE_SOURCE_CONFLICT`、`CALC_ANGLE_UNRECOGNIZED`、`NOTE_SAVE_FAILED`、`AI_SEND_FAILED`、`BACKUP_RESTORE_INVALID`；渲染层统一映射为「发生了什么 / 影响 / 下一步」。
- `links.js`：`openExternalSafe(url)` 只允许 `https:`；若 `ALLOWED_HOSTS` 非空则要求主机命中白名单；`file:`、`javascript:`、`data:` 一律拒绝并 toast。
- `settingsSecrets.js`：`maskValue / isMasked / sanitizeForExport(appSettings)`；导出默认 `includeSecrets: false`。

#### (15) 快捷操作与撤销（REQ-UX-004/005）

- `useHotkeys(map, {ignoreInInput: true})`：`Ctrl+S` 保存、`Ctrl+Z/Y` 撤销重做（电路图内优先由编辑器处理）、`Ctrl+K` 搜索、`Esc` 关闭/停止；判断 `e.isComposing` 与 `target.isContentEditable`，输入法组词不触发。
- 撤销投递：`undoQueue.push({label, undo: async () => ...})`，5 秒 toast；可撤销对象优先「错题删除」「笔记删除」「试卷删除（用户生成）」。实现方式见 2.9 决策点 D4。

#### (16) 列表分页与导出进度（DEF-027、REQ-DFX-003）

- 练习历史：新增 `getPracticeRecordsPage`，SQL 使用 `COUNT(*)` + `ORDER BY start_time DESC, id DESC LIMIT ? OFFSET ?`；稳定排序键防止翻页重复/漏项；补索引 `idx_practice_records_start_time(start_time DESC)`（若已存在则跳过）。
- 错题列表：`getWrongQuestions` 默认 `limit = 100`，新增 `total` 返回；界面滚动加载，`hasMore` 控制。
- 导出：`exportAllData()` 保留（返回对象，供测试与旧 IPC 使用），新增 `exportAllDataToFile(filePath, options)`，按表分批（每批 500 行）序列化并写入 `fs.createWriteStream`，每表完成推 `db:exportProgress {table, written, total}`。这样内存占用与库大小解耦，界面可显示进度（REQ-UX-006）。
- 导入侧保持单事务（原因见 1.2.1 约束：整库替换必须原子），但把「解析 + 校验」放到事务之前，事务内只做插入，缩短锁库时间。

#### (17) 可访问性与键盘（REQ-DFX-029）

- 焦点可见：全局 `:focus-visible` 轮廓（`outline: 2px solid var(--accent); outline-offset: 2px`），不覆盖既有 hover 样式。
- 语义：图标按钮补 `aria-label`；弹层 `role="dialog"` + `aria-modal="true"` + 初始焦点 + `Esc` 关闭；`DialogProvider` 已有焦点管理，只需补齐属性。
- 键盘顺序：页面主操作（发送、保存、取消、重试）必须在 Tab 序列内且顺序符合阅读顺序；禁用态用 `disabled` 而非仅改颜色。
- 输入法保护：`useHotkeys` 判断 `event.isComposing` 与 `event.keyCode === 229`，组词期间不触发快捷键。
- 对比度：`--muted` 在小字号（10.5px）下对背景的对比度需实测达 WCAG AA（4.5:1），不达标则在 `styles.css` 调深一档；不改整体配色。
## 2.2 接口设计

### 2.2.1 总体设计

接口分类与稳定性策略：

| 分类 | 判定 | 稳定性 | 变更策略 |
|---|---|---|---|
| 领域接口（纯函数） | 求解器、备份映射、状态机 | 稳定 | 只增字段，不改既有字段语义 |
| IPC 命令 | 渲染层主动调用 | 稳定 | 入参只增可选键，出参只增字段 |
| IPC 事件 | 主进程推送 | 实验 | 以 `requestId` 关联，允许新增事件类型 |
| 内部模块接口 | 主进程模块互调 | 实验 | 可随时调整，需同步测试 |

命名约定：IPC 通道保持既有前缀（`db:` / `note:` / `subject:` / `aiChat:` / `circuit:` / `analysis:`），新增通道沿用同一动词风格（`camelCase` 动作名）。

### 2.2.2 接口清单

#### A. 数据与备份

| 通道 | 变更 | 入参 | 出参 | 稳定性 |
|---|---|---|---|---|
| `db:exportAllData` | 扩展 | `options?: {includeSecrets?: boolean}` | `BackupPayload`（`version: 3`） | 稳定 |
| `db:exportBackupFile` | 扩展 | `clientState, options?` | `{canceled?, filePath?, stats, containsSecrets}` | 稳定 |
| `db:importBackupFile` | 扩展 | 无 | `{canceled?, filePath?, stats, skipped[], warnings[], clientState}` | 稳定 |
| `db:getPracticeRecords` | 扩展 | `options?: {limit?, offset?, status?, keyword?}`；无参回退全量（`limit` 默认 200） | `{items[], total, hasMore, badRecords[]}`（旧无参调用返回数组的兼容见下） | 稳定 |
| `db:getPracticeRecordsPage` | 新增 | 同 `getPracticeRecords` 的 options | 同上 | 实验 |
| `db:resetUserData` | 扩展 | `options?: {clearNotes?, clearStudyPlan?, clearSubjects?}` | `{cleared, preserved, scope}` | 稳定 |
| `db:repairPracticeRecords` | 新增 | `{ids?: string[]}` | `{repaired, failed}` | 实验 |
| `migration:waitReady` | 新增 | 无 | `{ready, version, pending[]}` | 实验 |
| `migration:progress`（事件） | 新增 | — | `{migrationId, status: 'start'\|'batch'\|'done'\|'failed', processed, total?, error?}` | 实验 |

接口签名（主进程领域函数）：

```
exportAllData(options?: { includeSecrets?: boolean }): BackupPayload
importAllData(payload: unknown): { success, imported_at, stats, skipped: SkipItem[], warnings: string[] }
getPracticeRecordsPage(options?: { limit?, offset?, status?, keyword? }): PageResult<PracticeRecord>
resetUserData(options?: { clearNotes?, clearStudyPlan?, clearSubjects? }): ResetScopeResult
runMigrations(db: Database, hooks?: { onProgress? }): Promise<{ version, applied: string[] }>
sanitizeForExport(rows: AppSettingRow[], includeSecrets: boolean): { rows, containsSecrets }
```

- **前置条件**：`importAllData` 要求 `data` 含 7 个必需数组；`runMigrations` 要求已执行结构收敛（列已存在）。
- **后置条件**：导入成功后七张必需表被整体替换，其他表按清单替换；`skipped` 与 `stats` 必须自洽（`stats.x === payload.stats.x - skippedOf(x)`）。
- **异常映射**：备份缺表 → `DATA_BACKUP_MISSING`；JSON 解析失败 → `DATA_BACKUP_INVALID`；迁移单批失败 → `DATA_MIGRATION_FAILED`（携带 migrationId，可续跑）。
- **无参兼容**：`getPracticeRecords()` 在没有 `options` 时仍返回数组（内部调用 `getPracticeRecordsPage` 后取 `items`），避免一次性改 4 个页面的调用点；新页面直接用分页形态。

#### B. 练习 / 错题 / 待办

```
savePracticeRecord(record): void        // 行为变更：UPSERT + 事务内三写
bumpTodoProgress(kind, amount, dateStr?, hint?: { todoInstanceId?, subjectId?, subCategory? }): { updated, instanceId?, date }
resolveTodoTarget(hint): { instance?, source: 'explicit'|'template'|'fallback' }
```

- **前置条件**：`record.id` 非空、`record.startTime` 合法；`hint.todoInstanceId` 必须属于当天且状态为 `todo|doing`，否则回退到下一级。
- **后置条件**：`bumpTodoProgress` 的 `updated` ∈ {0, 1}，绝不再出现 >1；返回 `instanceId` 便于界面高亮。
- **异常映射**：待办回写失败不回滚练习记录（避免用户丢答题结果），但返回 `{todoWarning: true}` 由界面提示；练习记录写入失败 → `DATA_PRACTICE_SAVE_FAILED` 并保留本地草稿。

#### C. 学科插件计算（纯函数）

```
solveCircuit(ir, options?): SolveResult & {
  verification?: { kclResidual, kvlResidual, ok },
  portEquivalent?: { voc, isc, reqFromVi, reqFromZeroing, conflicts: ConflictItem[] }
}
solvePhasor(ir, options?): PhasorResult      // errors/warnings 语义强化
transform(ir, options?): PowerTransformResult & { warnings: string[] }
parseAngle(raw, unitHint?): { value, unit, ok, reason? }
parseMagnitude(raw): { value, unit, ok, reason? }
validateRatio(element, bases): { ratio, direction: 'normal'|'reversed', warnings }
```

- **前置条件**：`ir` 必须通过 `normalizeCircuit` / `prepareTopology` 的基本校验；角度字符串必须可解析。
- **后置条件**：所有新增字段为可选，缺省不影响既有渲染；`errors` 非空时 `ok === false`。
- **异常映射**：不可解 → `errors`（既有行为）；新增 `errorCodes`：`CALC_VOLTAGE_SOURCE_CONFLICT`、`CALC_UNRECOGNIZED_ANGLE`、`CALC_RATIO_DIRECTION_REVERSED`、`CALC_NEGATIVE_STAR_IMPEDANCE`。

#### D. AI 助教

| 通道 | 变更 | 说明 |
|---|---|---|
| `aiChat:chatStreamStart` | 语义不变 | 超时/等待提示由状态机负责，主进程不改协议 |
| `aiChat:chatStreamCancel` | 语义不变 | 取消后事件 `cancelled`；已生成文本由渲染层落库 |
| `aiChat:saveMessageImages` | 出参扩展 | 增加 `failed: [{index, reason}]`，供界面区分「部分失败」 |
| `note:saveBatch` | 新增 | 动作卡片批量写笔记（见下） |
| `api:openExternal` | 新增或收敛 | 统一走 `links.openExternalSafe` |

```
saveBatchNotes(input: { notes: NoteDraft[], subjectId?, dedupeKey? }): {
  saved: Note[], failed: [{ title, reason }], deduped: number
}
```

- **前置条件**：每篇笔记必须有非空 `title` 或 `content`；`dedupeKey` 由渲染层根据动作 ID 生成（同一动作重复执行返回 `deduped > 0`）。
- **后置条件**：全部成功或部分成功均返回明细；`saved.length + failed.length + deduped === notes.length`。
- **异常映射**：事务内失败整体回滚并返回 `NOTE_BATCH_FAILED`（此时 `failed` 为全量，`saved` 为空）；去重命中不视为失败。

#### E. 笔记与知识清单

| 通道 | 变更 | 说明 |
|---|---|---|
| `note:save` | 语义强化（入参不变） | 字段存在性协议；返回 `Note & {syncWarning?}` |
| `note:search` | 出参扩展 | `{items, degraded: boolean, degradedReason?}` |
| `subject:cancelInventory` | 新增 | `{requestId}` → `{success, cancelled}` |

```
saveNote(input: Partial<NoteInput> & { id?: string; content: string }): Note & { syncWarning?: string }
searchNotes(keyword: string, options?: {limit?}): { items: Note[], degraded: boolean }
cancelInventory(requestId: string): { success: boolean, cancelled: boolean }
```

- **前置条件**：`note:save` 的 `id` 存在时必须命中现有笔记，否则按新建处理（现有逻辑）；`cancelInventory` 的 `requestId` 必须对应在跑任务，否则返回 `cancelled: false`。
- **后置条件**：`note:save` 失败时不得修改任何既有字段（单条 UPDATE 天然满足）；取消后 2 秒内不再产生新的 `import_staging` / 笔记写入。
- **异常映射**：`NOTE_SAVE_FAILED`、`NOTE_SEARCH_DEGRADED`（降级不算失败，不弹错误，只提示）。

#### F. 电路与分析工作台

电路编辑为纯前端状态机，不新增 IPC；仅两处通道语义增强：

| 通道 | 变更 | 说明 |
|---|---|---|
| `circuit:exportJson`（如已存在）/ 编辑器内导出 | 行为增强 | 文件名含题目名/时间；失败 toast |
| `analysis:saveResult`（如已存在） | 出参扩展 | 结果携带 `verification` 与 `portEquivalent`，供缓存与展示 |

> 说明：电路编辑器的导入/导出当前是渲染层本地文件流（`fileRef` + `exportJson`），无需主进程配合；本次不改通道，只补「导入前预览确认」与「非法 JSON 不改原图」的交互。

#### G. 反馈与长任务事件

| 事件 | 方向 | 载荷 |
|---|---|---|
| `migration:progress` | 主 → 渲染 | `{migrationId, status, processed, total?, error?}` |
| `subject:inventory:progress` | 主 → 渲染（已有） | `{requestId, phase, ...}`；新增 `phase: 'cancelled'` |
| `aiChat:event` | 主 → 渲染（已有） | `{requestId, type: 'delta'\|'done'\|'error'\|'cancelled'}`；新增可选 `errorCode` |

## 2.3 数据模型

### 2.3.1 设计目标

1. 备份必须能表达「应用的全部业务状态」，且导入后与导出前逐字段等价（REQ-DFX-016）。
2. 计算层与渲染层之间的 IR 只增字段、不改语义，保证旧缓存可渲染（REQ-DFX-022）。
3. 新增的迁移/日志/报告类数据不进入备份主体（属于运行态，不随用户数据迁移）。
4. 大库（5000 题 / 1000 练习记录）下的列表与导出必须有明确容量边界（REQ-DFX-003、REQ-DFX-027）。

### 2.3.2 模型实现

```plantuml
@startuml
skinparam classAttributeIconSize 0

class BackupPayload {
  version : number
  exported_at : string
  app : AppInfo
  stats : Record<string, number>
  data : BackupDataSet
  containsSecrets : boolean
}

class BackupTableSpec {
  table : string
  columns : string[]
  required : boolean
  serialize(row) : object
  deserialize(row) : object
}

class BackupDataSet {
  papers : Paper[]
  subjects : Subject[]
  questions : Question[]
  practice_records : PracticeRecord[]
  wrong_questions : WrongQuestion[]
  notes : Note[]
  todo_templates : TodoTemplate[]
  todo_instances : TodoInstance[]
  essay_prompts : EssayPrompt[]
  essay_attempts : EssayAttempt[]
  vocab : Vocab[]
  vocab_reviews : VocabReview[]
  question_analysis_cache : AnalysisCacheEntry[]
  daily_practice : DailyPractice[]
  app_settings : AppSetting[]
  ai_chat_sessions : ChatSession[]
  ai_chat_messages : ChatMessage[]
  import_staging : StagingEntry[]
}

class ImportReport {
  skipped : SkipItem[]
  warnings : string[]
  counters : Record<string, {in: number, out: number}>
}

class SkipItem {
  table : string
  recordId : string
  reason : string
  sample : string
}

class MigrationRecord {
  migrationId : string
  status : 'pending'|'applied'|'failed'
  processed : number
  appliedAt : string
}

BackupPayload "1" o-- "1" BackupDataSet
BackupPayload "1" o-- "*" BackupTableSpec : 由清单生成
ImportReport "1" o-- "*" SkipItem
ImportReport "*" --> BackupPayload : 消费同一份清单
MigrationRecord "*" --> BackupPayload : 不参与导出
@enduml
```

说明：`BackupTableSpec.columns` 使用白名单而非 `SELECT *`，目的是把「新增列是否进备份」变成显式决策，避免将来再次出现 DEF-003 类遗漏；`serialize/deserialize` 一一对应，保证 round-trip 对称。

**存储策略（按表，不写技术字段进类图）**

| 表 | 序列化差异 | 备注 |
|---|---|---|
| `questions` | `options`、`tags`、`answer_images` 反序列化 | 准入条件改为 `content` 或 `content_html` 非空 |
| `wrong_questions` | `q_options`、`images` 反序列化 | 同时兼容字符串与数组（DEF-002 根因） |
| `practice_records` | `answers` 反序列化、`meta` 归一 | `created_at` 更新时保留 |
| `notes` | `tags` 数组、`meta` 对象、`pinned` 布尔 | `subject_id` 列由 `subjectManager` 补齐 |
| `todo_instances` | `target`、`config`、`meta` 对象 | `template_id` 失效时降级为 `NULL` 而非丢行 |
| `app_settings` | 值保持字符串 | 导出时按敏感键脱敏 |
| `import_staging` | `payload` 保持字符串 | 不二次序列化 |

**运行态新增表（不参与备份主体）**

| 表/文件 | 用途 | 生命周期 |
|---|---|---|
| `schema_migrations` | 迁移断点记录 | 永久，随库备份 |
| `userData/logs/app-YYYYMMDD.log` | 结构化日志 | 保留 7 天 |
| `app_settings[migration_state]` | 迁移进度快照 | 覆盖写 |
| `app_settings[wal_recovery_report]` | WAL 恢复审计 | 覆盖写（保留最近 5 次） |

**领域约束落地位置**（对应 spec 第 9 章）

| 约束 | 落点 | 失败行为 |
|---|---|---|
| 练习状态枚举 | `normalizePracticeMeta` + `savePracticeRecord` | 未知值按 `ongoing`，不抛错 |
| 错题快照完整性 | `addWrongQuestion` / `saveCustomWrongQuestion` | 题干与图片均空 → `WRONG_EMPTY_SNAPSHOT` |
| 错题选项 key 唯一 | `normalizeQuestionOptions` | 空 key 丢弃 + warning |
| 笔记字段合并 | `saveNote` 存在性协议 | 非法 `id` 走新建 |
| 待办目标量 ≥ 1 | `updateTodoInstance` | 自动钳制为 1 |
| IR 端口方向 | `normalizeCircuit` | 非法连线进 `illegalWireIds` |
| 相量幅值 ≥ 0 | `parseMagnitude` | 负值进 `errors` |
| 备份必需数组 | `importAllData` 首段校验 | 抛 `DATA_BACKUP_MISSING` |
## 2.4 数据迁移与兼容策略

### 2.4.1 三层兼容模型

| 层 | 对象 | 策略 |
|---|---|---|
| L1 备份版本 | `version: 1 / 2 / 3` | 读取时统一升格为内存中的 `BackupPayload@3`；未知版本先尝试按 3 解析，失败则给出「该备份来自更新版本」提示并拒绝写入 |
| L2 数据库结构 | 既有库（缺列/缺表） | `ensure*Schema` 同步收敛（列、索引），保持现有 `PRAGMA table_info + ALTER TABLE` 模式 |
| L3 数据库数据 | 旧格式数据（JSON 字符串、脏 JSON、空值） | `migrations.js` 后台分批迁移，幂等可重跑 |

### 2.4.2 旧备份兼容细则（REQ-DFX-021、REQ-DATA-011）

1. **字段别名**：`answerImages` / `answer_images`、`contentHtml` / `content_html`、`analysisHtml` / `analysis_html` 双读（现有 `formatRestoredQuestion` 已做一部分，扩展到新字段）。
2. **缺失表**：`subjects / notes / todo_* / essay_* / vocab* / question_analysis_cache / daily_practice` 缺失时补空数组，并在 `warnings` 记录「备份为旧版本，N 类数据未包含」；不阻断导入。
3. **字符串化 JSON**：`q_options`、`images`、`answers`、`tags`、`options`、`target`、`config`、`meta` 一律经 `toJsonArray` / `toJsonObject`，同时接受「数组/对象」「JSON 字符串」「空串」「单值」。
4. **引用完整性**：试卷 → 题目 → 错题 → 练习三层。子记录引用缺失时：
   - 题目缺 `paper_id` → 跳过并报告（不可恢复）；
   - 错题平台来源缺试卷/题目 → 可降级为「快照孤儿」（`question_id`/`paper_id` 置空、`source_type` 保持 `platform`），并报告降级条数——这比直接丢弃更符合 REQ-DFX-015 的「错题快照独立」；
   - 练习记录缺试卷 → 保留（`paper_id` 置 `NULL`），统计口径不受影响。
5. **版本升级回写**：导入完成后把库内 `app_settings[backup_meta]` 写为 `{importedVersion, importedAt, skipped}`，供问题定位。

### 2.4.3 schema 幂等迁移

- 版本源：`PRAGMA user_version` 作为快判断；`schema_migrations` 作为逐条事实。
- 每条迁移的执行契约：
  1. `SELECT COUNT(*)` 统计待处理行（带 `WHERE` 条件）；
  2. 循环 `UPDATE ... WHERE <未处理条件> LIMIT 500`，每批一个事务；
  3. 每批后写 `migration:progress`；
  4. 全部完成后写 `schema_migrations` 与 `user_version`。
- 中断安全：因为每批事务独立提交，且 `WHERE` 条件只命中「未迁移行」，重启后从剩余行继续，不会重复格式化（REQ-DFX-023）。
- 结构收敛顺序（`initDatabase`）：`papers/questions/practice_records/wrong_questions` → `studyPlan` 各表（notes 等）→ `subjectManager.initSubjects`（补 `subject_id`/`category_key`）→ `ensureDailyPracticeSchema`。当前顺序已基本如此，本次只补注释与失败告警，不改顺序。

### 2.4.4 计算缓存失效（新增约束）

计算修正会改变结果，旧缓存不能再直接展示：

- `question_analysis_cache` 增加 `analysis_version INTEGER`（M005）；当前算法版本常量 `ANALYSIS_VERSION = 2`（新增，落在 `src/shared/plugins/manifest` 或 `src/main/plugins/index.js`）。
- 读取时 `analysis_version !== ANALYSIS_VERSION` → 标记 `stale`，界面显示「结果由旧版本生成，建议重新计算」，不删除缓存（保留对比）。
- 回滚方案（若算法修正需要回退）：只回退求解器代码并把 `ANALYSIS_VERSION` 改回 1，缓存自然重新命中，无需数据修复。

### 2.4.5 跨平台路径（REQ-DFX-024）

- 新增文件一律 `path.join(app.getPath('userData'), ...)`，不使用字符串拼接分隔符。
- 日志/备份目录名保持 ASCII（`logs` / `backups`），中文目录只出现在用户选择的导出路径（`dialog` 返回值），不做编码转换。
- 现有 `resolveBackupPath` 的 `path.basename` 校验保留，扩展到导入 JSON 的路径校验。

## 2.5 错误处理与降级策略

### 2.5.1 统一错误模型

```
AppError { code, message, hint, detail? }
```

- `message`：发生了什么（用户可读，不含堆栈）；
- `hint`：下一步怎么做；
- `detail`：仅写日志，不回传渲染层（避免泄露 SQL/路径）。

渲染层展示组件 `ErrorState({error, onRetry})` 固定三段式：标题（发生了什么）/ 说明（影响什么）/ 操作（重试 / 降级 / 跳过）。

### 2.5.2 各模块降级矩阵

| 故障 | 感知层 | 降级行为 | 用户可见结果 | 需求 |
|---|---|---|---|---|
| 单条 `answers` 非法 | `getPracticeRecordsPage` | 降级 `{}`，记 `badRecords` | 历史页正常打开 + 「N 条记录数据异常，可修复」 | REQ-DATA-007 |
| 错题 `q_options` 为字符串 | 导入映射 | `toJsonArray` 解析 | 选项完整 | REQ-DATA-002 |
| 纯图片题 `content` 空 | 导入准入 | 空串 + `content_html` | 题目可打开 | REQ-DATA-003 |
| 错题引用试卷缺失 | 导入 | 降级为快照孤儿 + 报告 | 错题可用，报告提示 | REQ-DFX-015 |
| WAL 打开失败 | `openDatabaseWithRecovery` | 分阶段恢复 + 报告 | 正常启动，日志有恢复记录 | REQ-DATA-006 |
| 备份完整性失败 | `validateBackup` | 拒绝恢复，保留旧库 | 明确错误 + 可选其它备份 | REQ-DATA-009/010 |
| 备份含脱敏占位 Key | `settingsSecrets` | 识别 `***` 视为未配置 | 不把占位符当 Key 使用 | REQ-DATA-005 |
| 迁移单批失败 | `migrations` | 回滚该批，保留断点 | 页面提示「数据整理未完成，重试」 | REQ-DFX-023 |
| 知识清单截断 | `salvage` | 抢救 + 标记 | 保留 N-1 条 + 第 N 条提示 | REQ-NOTE-007 |
| 清单部分章节失败 | `knowledgeInventory` | 保留旧章节内容 | 结果摘要列出失败章节 | REQ-NOTE-006 |
| 笔记保存失败 | `Notes.jsx` | 保持编辑器与内容 | 错误 + 重试 | REQ-NOTE-002 |
| 笔记同步摘要失败 | `afterNoteWrite` | 只返回 `syncWarning` | 轻提示，不回滚笔记 | REQ-DFX-014 |
| AI 会话/消息加载失败 | `AIConversation` | 保留上次成功列表 | 错误态 + 重试 | REQ-AI-005 |
| AI 图片落盘失败 | `send` 状态机 | 继续纯文本发送 | 「图片未保存，仅发送文字」+ 重试/移除 | REQ-AI-004 |
| AI 空回答 | 状态机 `done` 分支 | 转 `failed('empty_reply')` | 「未返回有效回答，可重试」 | REQ-AI-003 |
| AI 30 s 无增量 | 状态机 `SLOW` | 提示 + 保留停止 | 「仍在等待，可停止」 | REQ-DFX-006 |
| 电压源/拓扑冲突 | 求解器 | `ok:false` + 原因 | 明确不可解原因 | REQ-CALC-001 |
| KCL/KVL 未通过 | `verifyNetwork` | 保留结果 + 警告 | 「结果未通过自校验」 | REQ-CALC-002 |
| 角度无法识别 | `parseAngle` | 进 `errors` | 「相量 X 的角度无法识别」 | REQ-CALC-006 |
| 变比方向相反 | `validateRatio` | 修正 + warnings | 「已按高压侧 XX kV 计算」 | REQ-CALC-010 |
| 三绕组负阻抗 | `transformer3Pi` | 保留计算 + warnings | 「参数组合异常，请核对短路电压」 | REQ-CALC-011 |
| 搜索结果 FTS 不可用 | `note:search` | LIKE 降级 + `degraded` | 「搜索能力受限」 | REQ-NOTE-008 |
| 外链非法协议 | `links.js` | 拒绝打开 | 「不支持该链接」 | REQ-DFX-019 |
| 附件非法路径 | `assetToBase64` 复用 | 拒绝读取 | 图片占位 | REQ-DFX-018 |

### 2.5.3 幂等与并发

- 写操作幂等键：笔记（`dedupeKey`）、导入（`task_id + batch_id`）、错题（`question_id + source_type` 软唯一）、待办（目标 `instanceId`）。
- 前端按钮锁：`useAsyncAction` 在 `running` 期间禁用；AI 动作卡片 `executing` 状态与 `actionId` 绑定。
- 主进程并发：备份 `backupInFlight`（已有）；新增 `importInFlight`、`migrationRunning`、`inventoryTasks`，重复请求返回 `{success:false, code:'BUSY'}`。

## 2.6 测试与验收方案

### 2.6.1 现状与目标

- 现状：`npm test` = `node --test test/powerTransforms.test.js test/irSchema.test.js test/circuitModel.test.js`，33 项通过，全部是纯函数与 schema 校验。
- 目标：保持 33 项全绿，新增 5～7 个测试文件、约 45～60 项用例；`npm test` 改为 `node --test test/`（Node 24 原生目录递归），并保持「无 Electron、无真实用户目录」。
- 测试支撑：新增 `test/helpers/mockElectron.js`（复用 `test/irSchema.test.js` 已有的 `Module._load` 打桩写法）与 `test/helpers/tmpDb.js`（`better-sqlite3` + 临时目录，直接调用 `database.initDatabaseForTest(path)`）。

> 为了让数据库层可测，`database.js` 需新增测试入口 `initDatabaseForTest(dbPath)`（显式传路径、跳过 `app.getPath`），生产路径不变。这是本次唯一为测试而加的接口。

### 2.6.2 新增测试文件与用例

| 测试文件 | 覆盖需求 | 关键用例 |
|---|---|---|
| `test/circuitSolver.test.js` | DEF-001、DEF-009、DEF-017；REQ-CALC-001～005 | ① 电压源两端非地（10 V，期望 `V_A=5`、`V_B=−5`）；② 单端接地；③ 电压源串联/并联冲突；④ 10 组随机拓扑 KCL 残差 ≤ 1e-6；⑤ 两并联 100Ω → 50Ω 且步骤标题为「并联」；⑥ 两串联 100Ω → 200Ω；⑦ 电源节点旁电阻不生成分压；⑧ 戴维南 `voc/isc` 与 `reqFromVi` 一致 |
| `test/phasorSolver.test.js` | DEF-008；REQ-CALC-006/007/008 | ① `"30°"` → 30；② `"0.523rad"` → 29.96（±1e-3）；③ `"30deg"`；④ 非法字符串 → `ok:false` + 明确错误；⑤ 负幅值 → `errors`；⑥ 0 幅值 → `warnings` 且可渲染；⑦ 定性三组合结论方向 |
| `test/powerTransformsEdge.test.js` | DEF-018/019/026；REQ-CALC-010/011/012 | ① `"110/220"` 方向校验；② 三绕组负支路 warnings；③ 分步快照深拷贝（最终步后第 2 步 params 不变）；④ 线路 79/80/300/301 km 边界 |
| `test/databaseBackup.test.js` | DEF-002/003/004/006；REQ-DATA-001～005/011/016 | ① 全表 round-trip 记录数一致；② 错题 `q_options` 字符串/数组双格式恢复；③ 材料题 `material_html` 保留；④ 纯图片题可恢复；⑤ 试卷 `subject_id` 保留；⑥ 跳过报告条数与 `stats` 自洽；⑦ 默认导出不含 Key；⑧ version 1/2 样例可导入 |
| `test/practiceRecords.test.js` | DEF-010/013/015；REQ-PRAC-001/002/003/006 | ① 脏 `answers` 不阻断查询并进入 `badRecords`；② 多次保存 `created_at` 不变；③ 同 kind 两条待办只更新一条；④ 完成→待办 +10 且只加一次；⑤ 分页 `total/hasMore` 正确 |
| `test/notes.test.js` | DEF-005/014/016/023 的纯逻辑部分；REQ-NOTE-001/005/007 | ① 只改正文后 `pinned/source/tags/meta` 不变；② 显式 `null` 清空；③ 清单生成保留置顶；④ `salvageJsonObjects` 抢救截断 JSON；⑤ `parseAngle`/字段协议边界（与 solver 测试互补） |
| `test/chatSendMachine.test.js` | DEF-012/020/021；REQ-AI-001～005 | ① 6 个阶段各注入一次失败，终态均为 `idle` 且 `draft` 保留；② 图片失败仍进入 streaming 且带 `imageFailed` 提示；③ `done` + 空文本 → `failed('empty_reply')`；④ `cancelled` → 保留 `partialText` |
| `test/migrations.test.js` | REQ-DATA-010；REQ-DFX-023 | ① 迁移中途抛错后重跑，最终全部迁移且无重复处理；② 重复运行 `runMigrations` 返回 `applied: []` |

### 2.6.3 回归清单（现有 33 项必须保持）

| 文件 | 保护点 | 风险来源 |
|---|---|---|
| `test/powerTransforms.test.js`（10） | 基准值、标幺、发电机、双绕组、线路、三绕组、完整变换、分步冻结、非法输入、插件注册 | 本次改 `parseRatio` / `snapshot` / `transformer3Pi`，必须逐项通过 |
| `test/irSchema.test.js`（7） | `assetToBase64` 四类非法输入、IR schema、powerSolution、题 2-19 坐标、教材基准、prompt | 本次扩展资产安全范围，不能放宽既有拒绝规则 |
| `test/circuitModel.test.js`（16） | 归一化、正交、吸附、非法连线、撤销重做、AI 合并、round-trip、旧 IR 兼容、JSON 修复、排版、折点、悬空端口 | 本次改 `COMPONENT_PALETTE` 导出，不得改变 `normalizeCircuit` 行为 |

### 2.6.4 组件与手工验收

- 组件层：不引入 React 测试库（见决策点 D5）。凡是「状态」逻辑一律下沉为纯函数（`chatSendMachine`、`saveNote` 字段协议、`buildIssueList`、`signatureOf`），组件改动只做「渲染 + 转发」，用人工走查补足。
- 手工走查清单（建议落在 `docs/sdd/acceptance-checklist.md`，由实现阶段产出）：
  1. 空状态 CTA：题库/错题/笔记/会话/待办/搜索各 1 条；
  2. 错误态：断网提问、改坏数据库名、删除附件、只读目录保存笔记；
  3. 破坏性操作：删除试卷/笔记/错题、重置数据、导入覆盖，各验证「取消不变」「确认有结果摘要」「可撤销」；
  4. 快捷键：`Ctrl+S`、`Ctrl+Z/Y`、`Ctrl+K`、`Esc`、输入法组词；
  5. 视图保持：相量图缩放 → 切换指标 → 缩放不变；
  6. 电路编辑器：新增元件 → 连线 → 未接线列表点击定位；
  7. 长任务：知识清单生成中取消 → 2 s 内停止写库、缓存 `partial`；
  8. 性能：100 节点/150 元件求解 P95 ≤ 300 ms；50 相量首帧 ≤ 200 ms；1000 条记录首屏 ≤ 800 ms。

### 2.6.5 性能验收方法

| 指标 | 方法 | 判定 |
|---|---|---|
| REQ-DFX-004 | 测试内置基准电路，`performance.now()` 循环 10 次取 P95 | ≤ 300 ms |
| REQ-DFX-003 | 临时库注入 1000 条练习记录，测 `getPracticeRecordsPage({limit:50})` | ≤ 800 ms |
| REQ-DFX-005 | DevTools Performance 录制相量图首帧 | ≤ 200 ms |
| REQ-DFX-001 | 从 `app.whenReady` 到渲染层 `ready` 事件 + 首屏可点击 | ≤ 3 s（不含 MinerU/AI） |
| REQ-DFX-002 | 页面切换 10 次取 P95 | ≤ 300 ms |

## 2.7 实施顺序与依赖关系

```plantuml
@startuml
left to right direction
rectangle "批次 1\n计算正确性" as B1
rectangle "批次 2\n数据与备份" as B2
rectangle "批次 3\n主流程可靠性" as B3
rectangle "批次 4\n体验与 DFX" as B4

B1 --> B2 : 依赖：无（可并行）
B2 --> B3
B3 --> B4
note bottom of B2
  backupSchema / settingsSecrets / migrations
  是 B3（笔记批量写）与 B4（数据管理体验）的前置
end note
@enduml
```

| 批次 | 内容 | 关键文件 | 依赖 | 完成判据 |
|---|---|---|---|---|
| 1. 计算正确性（阻塞发布） | DEF-001/008/009/017/018/019/026；REQ-CALC-001～012 | `circuitSolver.js`、`phasorSolver.js`、`powerTransforms.js`；新增 3 个测试文件 | 无 | 新增测试全绿 + 现有 33 项全绿 |
| 2. 数据与备份（阻塞发布） | DEF-002/003/004/006/007/010/014/015；REQ-DATA-001～012 | `backupSchema.js`、`settingsSecrets.js`、`migrations.js`、`database.js`（export/import/savePractice/updateAnswer）、`databaseBackup.js` | 无（与批次 1 可并行） | round-trip 测试全绿；WAL 恢复注入测试通过 |
| 3. 主流程可靠性 | DEF-005/011/012/013/020/021/022/023；REQ-NOTE-001～005、REQ-AI-001～007、REQ-PRAC-003 | `studyPlan.js`、`aiActions.js`、`AIConversation.jsx`、`Notes.jsx`、`chatSendMachine.js`、新增 `note:saveBatch` | 批次 2（备份域与日志） | 状态机测试 + 笔记字段测试全绿 |
| 4. 体验与 DFX | DEF-016/024/025/027；REQ-NOTE-006～008、REQ-CIRC-002～008、REQ-UX-001～012、REQ-DFX-017～029 | `knowledgeInventory.js`、`CircuitEditor.jsx`、`AnalysisDiagram.jsx`、`PracticeHistory.jsx`、`Feedback.jsx`、`logger.js`、`errorCodes.js`、`links.js` | 批次 2、3 | 手工走查清单 + 性能验收 |

批次内建议顺序（同一文件多次修改时避免冲突）：

1. 计算层先修「纯函数」，再改「渲染层消费面」；
2. 数据层先加「只读映射 + 报告」，再改「写路径」；
3. 渲染层先加「反馈组件 + 错误态」，再改「具体页面」。

## 2.8 风险点与回滚方式

| 风险 | 影响 | 缓解 | 回滚 |
|---|---|---|---|
| 备份版本 3 与旧版互导 | 用户在旧版本打开新备份会失败 | 导入侧只会更宽松；新版本保留 `version: 2` 兼容路径；导出文案标注版本 | 回退到 `exportAllData` 旧实现，已导出的 v3 文件仍可被新版本读取（字段是超集） |
| 导入报告改动导致界面字段错位 | 设置页显示 undefined | `skipped/warnings` 均有默认值 `[]`；IPC 返回结构只增不减 | 渲染层忽略新字段即可降级 |
| 纯图片题以空串落库 | 依赖 `content` 非空的查询/导出可能异常 | 检索所有 `content` 使用点，展示层统一「content \|\| content_html」；文案与统计改用 `content_html` 兜底 | 迁移只加数据不改结构；如需回退，删除这批题目并恢复备份 |
| 电压源修正改变历史结论 | 用户已记录的答案/解析与新结果不一致 | `ANALYSIS_VERSION` 标记缓存过期，界面提示「旧版本结果」 | 回退求解器 + 版本号回 1，缓存立即重新命中 |
| 待办「只更新一条」导致用户其它待办不再自动累加 | 用户预期差异 | 默认规则选 `sort` 最小；界面在待办卡片标注「自动累计归属」；显式 `hint` 可覆盖 | 提供设置项回退为「全部累加」（默认关闭） |
| `INSERT ... ON CONFLICT` 替换 `INSERT OR REPLACE` | 旧库若有重复 id 历史数据，可能触发约束冲突 | 迁移前置去重（保留最新 `start_time`）；上线前用真实库副本演练 | 保留旧函数分支，按开关回退 |
| 迁移后台化与首屏并发 | 页面读到半迁移数据 | `migration:waitReady` 门禁；迁移只做「规范化」不做「语义删改」 | 停用后台迁移，改回同步（启动变慢但一致） |
| AI 状态机替换 | 发送流程回归风险高 | 先以「影子模式」双跑：新状态机只打日志不接管，对比 1 个版本后切换 | 开关 `app_settings[chat_send_v2] = 0` 回旧逻辑 |
| 撤销删除需新增列 | 迁移失败影响删除功能 | 见决策点 D4；若采用软删除，先加列（可空），旧代码不感知 | 关闭撤销入口，删除回到硬删 |
| 引入日志文件增长 | 磁盘占用 | 7 天轮转 + 单文件上限 20 MB | 关闭文件日志，仅控制台 |

## 2.9 待确认决策点

以下 7 项会显著影响实现范围或数据结构，需确认后进入任务拆解：

| 编号 | 决策点 | 选项 A（推荐） | 选项 B | 影响 |
|---|---|---|---|---|
| D1 | 备份默认是否包含 API Key | 默认脱敏，用户显式勾选「包含密钥」才导出，并二次确认 | 默认包含，导出前提示风险 | 安全（REQ-DATA-005）；影响设置页交互与 `exportAllData` 签名 |
| D2 | 纯图片题的落库形态 | `content = ''`，正文只存 `content_html` | `content` 写占位文本（如「（图片题）」） | 影响题库检索、统计、导出与既有列表展示；A 更干净但需全量核查 `content` 使用点 |
| D3 | 待办自动累计的归属规则 | 显式 `todoInstanceId` > 模板匹配 > `sort` 最小 | 只按模板匹配，匹配不到则不累加 | 影响用户自建待办的自动进度；B 更保守但会出现「练习完待办没动」 |
| D4 | 撤销删除的实现 | 新增 `deleted_at` 软删除列 + 5 s 撤销 | 前端延迟提交（5 s 后才真正删） | 软删除需迁移与所有查询加过滤；延迟提交无迁移但关闭窗口会丢待删任务 |
| D5 | 渲染层测试策略 | 抽取纯函数状态机 + `node:test`，组件靠手工走查 | 引入 `vitest + jsdom + @testing-library/react` | A 零新依赖、CI 快；B 覆盖更全但新增 3 个依赖与构建配置 |
| D6 | AI 流式取消的穿透深度 | 沿用 `aiChat:chatStreamCancel`（已有），仅补状态机与落库 | 重构 AI 层为 `AbortController` 全链路（含重试与超时） | A 风险低、改动小；B 更彻底但触及 `src/main/ai/**`，回归面大 |
| D7 | 计算缓存失效策略 | 新增 `analysis_version`，旧结果标 `stale` 并提示重算 | 直接清空 `question_analysis_cache` | A 可对比、可回滚；B 简单但用户丢失历史解析 |

---

# 附录 A. 模块改动点总览（按文件分组）

| 文件 | 改动类型 | 关键改动 | 关联需求 |
|---|---|---|---|
| `src/shared/plugins/circuitSolver.js` | 修改 | 电压源 stamp 符号；串并联顺序与判定；分压条件；`verifyNetwork`；`portEquivalent`；`stepKind` | DEF-001/009/017；CALC-001～005 |
| `src/shared/plugins/phasorSolver.js` | 修改 | `parseAngle` / `parseMagnitude`；角度归一；错误不归零；零相量警告 | DEF-008；CALC-006/007 |
| `src/shared/plugins/powerTransforms.js` | 修改 | `parseRatio` 方向；`transformer3Pi` 负阻抗告警；`snapshot` 深拷贝 + `paramDigest`；线路边界 | DEF-018/019/026；CALC-010/011/012 |
| `src/shared/circuit/model.cjs` | 修改 | 导出 `COMPONENT_PALETTE`、`centerOn` 辅助 | CIRC-002/003 |
| `src/shared/errorCodes.js` | 新增 | 错误码与 `AppError` | DFX-025 |
| `src/main/backupSchema.js` | 新增 | 备份表清单、序列化映射、统计 | DATA-001～004/016 |
| `src/main/settingsSecrets.js` | 新增 | 敏感键识别与脱敏 | DATA-005；DFX-017 |
| `src/main/migrations.js` | 新增 | 幂等分批迁移、进度事件 | DATA-010；DFX-023 |
| `src/main/logger.js` | 新增 | 结构化日志、脱敏、轮转 | DFX-026/027 |
| `src/main/links.js` | 新增 | 外链白名单 | DFX-019 |
| `src/main/database.js` | 修改 | `exportAllData` / `importAllData` 重写；`savePracticeRecord` UPSERT + 事务；`getPracticeRecordsPage`；`updateQuestionAnswer` 解析清空；`resetUserData` 范围；`initDatabaseForTest` | DEF-002/003/004/010/014/015/027；DATA-001～012；PRAC-001/006 |
| `src/main/databaseBackup.js` | 修改 | `openDatabaseWithRecovery` 分阶段恢复；恢复报告 | DEF-007；DATA-006 |
| `src/main/studyPlan.js` | 修改 | `saveNote` 字段存在性协议；`bumpTodoProgress` 单条 + `hint`；`afterNoteWrite` 返回 `syncWarning` | DEF-005/013；NOTE-001/005 |
| `src/main/knowledgeInventory.js` | 修改 | `extractJsonObjects` 拆分 + `salvageJsonObjects`；批次截断明细；保存时保留置顶/标签；取消检查 | DEF-016；NOTE-005/006/007；DFX-007 |
| `src/main/noteEditor.js` / `obsidian/**` | 检查 | 确认走 `saveNote`，不绕过字段协议 | NOTE-001 |
| `main.js` | 修改 | `db:exportAllData` / `db:exportBackupFile` / `db:importBackupFile` / `db:resetUserData` 签名扩展；新增 `note:saveBatch`、`subject:cancelInventory`、`migration:waitReady`、`api:openExternal`；`migration:progress` 推送 | 全部 IPC 相关 |
| `preload.js` | 修改 | 暴露新增通道与事件订阅 | 同上 |
| `src/renderer/utils/chatSendMachine.js` | 新增 | 发送状态机（纯函数） | AI-001～003；UX-007 |
| `src/renderer/utils/undoQueue.js` | 新增 | 撤销队列 | UX-004 |
| `src/renderer/utils/useHotkeys.js` | 新增 | 快捷键注册 | UX-005；DFX-029 |
| `src/renderer/utils/validation.js` | 新增 | 表单校验（变比、目标量、页码、JSON） | UX-012 |
| `src/renderer/components/Feedback.jsx` | 新增 | `LoadingState` / `ErrorState` / `EmptyState` / `useAsyncAction` | UX-001/002/003 |
| `src/renderer/components/AIConversation.jsx` | 修改 | 接入状态机；加载错误态 + 重试；图片失败提示；30 s 等待提示；切换会话保留草稿 | DEF-012/020/021；AI-001～005 |
| `src/renderer/utils/aiActions.js` | 修改 | `writeNotes` 改批量事务 + 去重 + 预览计数；执行锁 | DEF-022；AI-006/007 |
| `src/renderer/pages/Notes.jsx` | 修改 | `dirty` 含标题；保存失败 toast + 保留；未保存离开确认；保存状态提示 | DEF-011/023；NOTE-002/003/004；UX-008 |
| `src/renderer/pages/PracticeHistory.jsx` | 修改 | 分页加载；错误态；`badRecords` 提示 | DEF-010/027；DATA-007；UX-002 |
| `src/renderer/pages/PaperList.jsx` / `ExamResult.jsx` | 修改 | 适配 `getPracticeRecords` 返回形态（保持兼容后仅改分页用法） | DFX-003 |
| `src/renderer/components/CircuitEditor.jsx` | 修改 | 新增元件面板；问题清单定位；参数校验；导入预览；只读模式 | DEF-024；CIRC-002/003/004/006；UX-009 |
| `src/renderer/components/AnalysisDiagram.jsx` | 修改 | `PhasorCanvas` 语义签名触发 fit；结果/校验信息展示；长公式横向滚动 | DEF-025；CIRC-005/007/008；UX-010 |
| `src/renderer/pages/AnalysisWorkbench.jsx` | 修改 | 传递签名要素；三法冲突展示；步骤切换不闪烁 | CIRC-005/007；CALC-005 |
| `src/renderer/pages/Settings.jsx` | 修改 | 备份统计明细、密钥选项与二次确认、重置范围文案、恢复结果与跳过明细 | DATA-005/012；UX-011 |
| `src/renderer/pages/WrongBook.jsx` | 修改 | 空状态 CTA、错误态、分页 | UX-002/003 |
| `test/helpers/*` | 新增 | `mockElectron.js`、`tmpDb.js` | DFX-028 |
| `test/*.test.js` | 新增 7 个文件 | 见 2.6.2 | DFX-028 |
| `package.json` | 修改 | `test` 脚本改为目录递归 | DFX-028 |

# 附录 B. 需求覆盖对照

| 需求组 | 覆盖章节 | 覆盖程度 |
|---|---|---|
| DEF-001～004（P0） | 2.1.3(1)(3)(6) | 设计完整，含边界与测试 |
| DEF-005～012（P1） | 2.1.3(5)(6)(8)(9)、2.2 | 设计完整 |
| DEF-013～027（P2） | 2.1.3(3)(4)(9)(10)(11)(12)(14)(15) | 除 D4 相关项（撤销）待决策外均覆盖 |
| REQ-DATA-001～012 | 1.1.2、2.1.3(6)、2.4、2.5.2 | 完整 |
| REQ-PRAC-001～008 | 1.1.2、2.2.2-B、2.5.3 | PRAC-004/005/007 为存量能力，仅补回归与提示 |
| REQ-CALC-001～012 | 2.1.3(1)～(4)、1.2.5/1.2.7 | 完整 |
| REQ-AI-001～008 | 2.1.3(8)、2.2.2-D | AI-008（外部导入预览）沿用现有 `AIChatImportDialog` 流程，补「取消不写入」回归 |
| REQ-NOTE-001～008 | 2.1.3(9)(10)、2.5.2 | NOTE-008 搜索降级为「返回 `degraded` 标记」的最小改动 |
| REQ-CIRC-001～008 | 2.1.3(11)(12)、附录 A | CIRC-008 大图性能采用「memo 化 + 标签避让」，不做虚拟化 |
| REQ-UX-001～012 | 2.1.3(13)(15) | UX-010/011 依赖批次 4 |
| REQ-DFX-001～029 | 2.1.3(7)(14)、2.4、2.6.5 | 性能与安全项均有明确验收方法 |