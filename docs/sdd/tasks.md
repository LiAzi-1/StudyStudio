# StudyStudio 代码审查与体验优化 · 编码任务规划

> 文档版本：v1.0
> 生成日期：2026-11-23
> 输入基线：`docs/sdd/spec.md`（v1.0，DEF-001～DEF-027、REQ-DATA/PRAC/CALC/AI/NOTE/CIRC、REQ-UX-001～012、REQ-DFX-001～029）、`docs/sdd/design.md`（v1.0）
> 代码基线：`package.json` 0.7.6、`main.js`、`preload.js`、`src/main/**`、`src/shared/**`、`src/renderer/**`、`test/**`
> 现有测试基线：`npm test` 运行 3 个文件共 33 项（`powerTransforms` 10 / `irSchema` 7 / `circuitModel` 16）
> 本阶段只产出任务规划，不修改任何业务代码。

---

## 0. 执行约定

### 0.1 已采纳的设计决策（D1～D7）

用户未单独回复决策点，全部按 `design.md` 第 2.9 节**推荐项（选项 A）**执行，任务拆分以此为准：

| 编号 | 决策点 | 采纳方案（A） | 落地任务 |
|---|---|---|---|
| D1 | 备份默认是否含 API Key | 默认脱敏；用户显式勾选「包含密钥」才导出，且二次确认 | T2-04、T2-16 |
| D2 | 纯图片题落库形态 | `content = ''`，正文只存 `content_html`；展示层统一 `content \|\| content_html` | T2-05 |
| D3 | 待办自动累计归属 | 显式 `todoInstanceId` > 模板匹配（kind + subjectId/subCategory） > 同 kind 中 `sort` 最小 | T3-05 |
| D4 | 撤销删除实现 | 新增 `deleted_at` 软删除列 + 5 秒撤销 toast | T4-14 |
| D5 | 渲染层测试策略 | 抽纯函数状态机 + `node:test`，组件靠手工走查；不新增 React 测试依赖 | T3-01、T3-07、T3-13、T4-17 |
| D6 | AI 流式取消穿透深度 | 沿用已有 `aiChat:chatStreamCancel`，只补状态机与落库 | T3-08 |
| D7 | 计算缓存失效策略 | 新增 `analysis_version`，旧结果标 `stale` 并提示重算，不清空缓存 | T1-13、T2-13、T4-09 |

### 0.2 任务字段与编号约定

- 编号：`T{批次}-{序号}`，批次 1～4 对应设计文档四大批次。
- 每个任务包含：需求/缺陷编号、涉及文件（新建或修改的具体路径）、实现要点、验收标准、验证命令、依赖/风险/回滚。
- 只使用 `spec.md` 已有编号（DEF-001～DEF-027、REQ-*），不新增需求编号；设计内部编号（DSG-*）仅作为要点提示出现，不作为验收依据。
- 一个任务 = 一个可独立完成并验证的最小单元；同一文件被多个任务修改时，任务列表已串行排序。

### 0.3 验证命令约定

| 命令 | 用途 | 说明 |
|---|---|---|
| `npm test` | 全量回归 | 批次 1 起脚本改为 `node --test "test/*.test.js"`；此前为 3 文件 33 项 |
| `node --test test/xxx.test.js` | 单文件验证 | 任务级快速验证 |
| `npm run build` | 渲染层编译校验 | Vite 构建，验证 JSX/import 无语法与引用错误 |
| `npm run dev` | 手工走查 | 仅批次 3/4 的 UI 与交互任务使用 |
| `node -e "..."` | 纯函数临时断言 | 仅作开发期自检，不作为验收依据（验收以 `test/*.test.js` 为准） |

- `test/helpers/` 下的支撑文件不参与 `node --test "test/*.test.js"` 的匹配，避免被当作测试执行。
- 测试不得依赖 Electron、真实用户目录与真实 API Key；统一使用 `test/helpers/tmpDb.js` 生成的临时目录。

### 0.4 批次回归门槛（每批结束必须满足）

| 批次 | 回归门槛 |
|---|---|
| 批次 1 计算正确性 | 现有 33 项全绿 + `test/circuitSolver.test.js`、`test/phasorSolver.test.js`、`test/powerTransformsEdge.test.js` 全绿 + `npm run build` 通过 |
| 批次 2 数据与备份 | 批次 1 门槛 + 33 项全绿 + `test/databaseBackup.test.js`、`test/practiceRecords.test.js`、`test/migrations.test.js` 全绿 + `npm run build` 通过 |
| 批次 3 主流程可靠性 | 批次 2 门槛 + 33 项全绿 + `test/notes.test.js`、`test/chatSendMachine.test.js` 全绿 + `npm run build` 通过 + AI/笔记 5 场景手工走查通过 |
| 批次 4 体验与 DFX | 批次 3 门槛 + 全量 `npm test` 全绿 + 手工走查清单（8 组）全通过 + 性能指标达标或登记偏差原因 |

> **33 项基线不可减少**：`test/powerTransforms.test.js`(10)、`test/irSchema.test.js`(7)、`test/circuitModel.test.js`(16)。任何一批出现基线用例失败即视为该批未完成。

### 0.5 风险等级与回滚方式定义

| 等级 | 判定 | 回滚方式 |
|---|---|---|
| 低 | 单文件纯函数、新增文件、文案 | `git revert` 该任务提交，无数据影响 |
| 中 | 涉及 IPC 契约、渲染交互、测试脚本 | `git revert` 提交；IPC 只增字段/通道，旧调用方无需改动即可回退到降级路径 |
| 高 | 涉及备份格式、数据结构、删除语义、跨模块写路径 | `git revert` + 保留新增可空列/新增字段（不删数据）+ 关闭功能开关（`app_settings`）回到旧行为 |

---

## 1. 批次 1：计算正确性（阻塞发布）

**批次目标**：修正求解器可复现的计算错误，并为每类缺陷建立回归测试。
**批次依赖**：无（与批次 2 可并行）。
**批次内并行**：`circuitSolver`（T1-02～T1-06）、`phasorSolver`（T1-07～T1-08）、`powerTransforms`（T1-09～T1-12）三条线可并行；汇合后执行 T1-13、T1-14。

### 1.1 测试基座与直流求解

- [ ] **T1-01 建立求解器测试基座**（REQ-DFX-028）
  - 需求：REQ-DFX-028；承载 DEF-001/008/009/017/018/019/026 的回归载体
  - 文件：新建 `test/circuitSolver.test.js`、`test/phasorSolver.test.js`、`test/powerTransformsEdge.test.js`；新建 `test/helpers/circuitFixtures.js`
  - 要点：封装 `buildCircuit({nodes, elements, port})` 夹具与 `assertClose(actual, expected, tol)`；使用 `node:test` + `node:assert/strict`；每个文件先放 1 条冒烟用例
  - 验收：3 个文件可被 `node --test` 单独执行且冒烟用例通过；夹具不引入 Electron / better-sqlite3 依赖
  - 验证：`node --test test/circuitSolver.test.js test/phasorSolver.test.js test/powerTransformsEdge.test.js`
  - 依赖：无｜风险：低｜回滚：删除新增文件

- [ ] **T1-02 修正直流电压源 MNA 方程符号**（DEF-001 / REQ-CALC-001）
  - 需求：DEF-001、REQ-CALC-001
  - 文件：`src/shared/plugins/circuitSolver.js`（`solveNetwork` 的电压源 stamp）；`test/circuitSolver.test.js`
  - 要点：`to` 侧系数恒为 `-1`、右端项恒为 `+value`，使方程为 `V_from - V_to = value`；保留 `solveLinear` 返回 `null` 的奇异矩阵分支；补齐 6 类用例（两端非地、单端接地、电压源串联、电压源并联冲突、多电压源、两电阻分压）
  - 验收：DEF-001 样例 V_A=5、V_B=-5（容差 1e-6）；6 类样例节点电压满足 KVL、支路电流满足 KCL（残差 ≤ 1e-6）
  - 验证：`node --test test/circuitSolver.test.js`
  - 依赖：T1-01｜风险：高（改变历史计算结论）｜回滚：revert `circuitSolver.js`；配合 T1-13 的 `ANALYSIS_VERSION` 让旧缓存重新命中

- [ ] **T1-03 新增网络自校验 `verifyNetwork`**（REQ-CALC-002）
  - 需求：REQ-CALC-002
  - 文件：`src/shared/plugins/circuitSolver.js`（`solveCircuit` 组装 `elementResults` 之后）；`test/circuitSolver.test.js`
  - 要点：KCL 逐非地节点求电流代数和；KVL 用生成树 + 每条非树边构成基本回路；输出 `result.verification = {kclResidual, kvlResidual, ok}`；未通过时**不改** `ok:false`，只向 `warnings` 追加「结果未通过自校验，请核对拓扑」；既有 `nodeVoltages/elements` 字段语义不变
  - 验收：10 组随机拓扑 `kclResidual ≤ 1e-6`；人为构造残差用例时 `ok:false` 且 `warnings` 含自校验提示；`result` 其余字段与改动前一致
  - 验证：`node --test test/circuitSolver.test.js`
  - 依赖：T1-02｜风险：中｜回滚：删除 `verification` 字段与 `verifyNetwork` 调用

- [ ] **T1-04 串并联识别顺序与 `mergeSeries` 排除条件**（DEF-009 / REQ-CALC-003）
  - 需求：DEF-009、REQ-CALC-003
  - 文件：`src/shared/plugins/circuitSolver.js`（`passiveReduction`）；`test/circuitSolver.test.js`
  - 要点：主循环顺序改为 `mergeParallel → mergeSeries → convertDelta`；`mergeSeries` 新增排除：两端点集合不得相同、共用节点上不得存在第三个元件（含 `context.baseElements` 中的电源与导线，不只用于画图）；每步 `step` 增加 `stepKind: 'parallel' | 'series' | 'delta'`
  - 验收：两并联 100Ω 输出 50Ω 且步骤标题为「并联」；两串联 100Ω 输出 200Ω；步骤值与最终等效电阻一致；`stepKind` 可直接断言
  - 验证：`node --test test/circuitSolver.test.js`
  - 依赖：T1-02｜风险：中｜回滚：revert `passiveReduction`；保留 `stepKind` 不影响旧渲染

- [ ] **T1-05 收紧分压/分流步骤生成条件**（DEF-017 / REQ-CALC-004）
  - 需求：DEF-017、REQ-CALC-004
  - 文件：`src/shared/plugins/circuitSolver.js`（`dividerSteps`）；`test/circuitSolver.test.js`
  - 要点：条件改为「两电阻真正串联 + 共用节点度数为 2（只计二者）+ 串上 `|U1|`、`|U2|` 均 > 1e-9」；新增可选参数 `options.allowApprox`，开启时生成并标注「近似」
  - 验收：电源节点旁电阻不再生成分压步骤；真实串联分压仍生成且数值正确；`allowApprox` 开启时 `detail` 含「近似」
  - 验证：`node --test test/circuitSolver.test.js`
  - 依赖：T1-04｜风险：中｜回滚：revert `dividerSteps`

- [ ] **T1-06 端口等效三法交叉校验 `portEquivalent`**（REQ-CALC-005）
  - 需求：REQ-CALC-005
  - 文件：`src/shared/plugins/circuitSolver.js`（新增 `portEquivalent`，并在 `solveCircuit` 的 `port` 分支挂接）；`test/circuitSolver.test.js`
  - 要点：开路电压法（`V(plus)-V(minus)`）、短路电流法（端口串 `1e-9 Ω` 读数）、独立源置零 + 1 A 测试源读端口电压；`rEq = voc/isc` 与 `reqFromVi` 相对偏差 > 0.1% 时写 `conflicts`（含两组数值与原因）；仅新增路径在 `solveLinear` 前按行最大值做尺度归一，不改既有 `solveCircuit` 数值
  - 验收：标准算例三法结果一致；构造受控源/理想源环路时返回 `conflicts` 且 `ok` 保持原语义；既有求解结果逐字段不变
  - 验证：`node --test test/circuitSolver.test.js`
  - 依赖：T1-02、T1-03｜风险：中｜回滚：不调用 `portEquivalent`，保留函数但 UI 不消费

### 1.2 相量求解

- [ ] **T1-07 相量角度与幅值解析（禁止静默归零）**（DEF-008 / REQ-CALC-006、007）
  - 需求：DEF-008、REQ-CALC-006、REQ-CALC-007
  - 文件：`src/shared/plugins/phasorSolver.js`（新增 `parseAngle`、`parseMagnitude`，替换现有 `toNumber(item?.angle, 0)` 与 `reference.angle` 处理）；`test/phasorSolver.test.js`
  - 要点：支持 `30`、`"30"`、`"30°"`、`"30deg"`、`"30 度"`、`"0.523rad"`；全角转半角、去空格；无法识别时写 `errors`（`CALC_UNRECOGNIZED_ANGLE`）而非归零；`reference` 解析失败置 `null` 并报错；负幅值进 `errors`；0 幅值进 `warnings`（「零相量」）且可渲染；新增字段为可选，`emptyResult` 字段集合不变
  - 验收：`"0.523rad"` → 29.96（±1e-3）；`"30°"` → 30；非法字符串 `ok:false` 且 `errors` 含相量标识；负幅值 `errors`；0 幅值 `ok:true` + `warnings`
  - 验证：`node --test test/phasorSolver.test.js`
  - 依赖：T1-01｜风险：中（旧缓存角度可能变化）｜回滚：revert `phasorSolver.js` + `ANALYSIS_VERSION` 回 1

- [ ] **T1-08 定性分析结论表一致性回归**（REQ-CALC-008）
  - 需求：REQ-CALC-008
  - 文件：`src/shared/plugins/phasorSolver.js`（仅校验，不改结论表）；`test/phasorSolver.test.js`
  - 要点：覆盖「改变有功 / 改变无功 / 改变励磁」三组合法组合，断言结论方向与轨迹一致；不支持组合给出提示而非空白；滑块状态与结论方向一致
  - 验收：3 组合法组合结论与教材一致；非法组合 `ok:false` 且有可读提示
  - 验证：`node --test test/phasorSolver.test.js`
  - 依赖：T1-07｜风险：低｜回滚：仅测试文件，删除用例即可

### 1.3 电力系统等值变换

- [ ] **T1-09 变压器变比方向校验 `validateRatio`**（DEF-018 / REQ-CALC-010）
  - 需求：DEF-018、REQ-CALC-010（并回归 REQ-CALC-009）
  - 文件：`src/shared/plugins/powerTransforms.js`（`parseRatio` 返回值扩展 + 新增 `validateRatio`）；`test/powerTransformsEdge.test.js`
  - 要点：`parseRatio` 返回 `{high, low, descending, raw}`；结合元件 `uKV` 与相邻节点电压等级判定 `direction: 'normal' | 'reversed'`；方向不一致时写入 `warnings` 并按实际高压侧修正基准，或在界面提示确认
  - 验收：`"110/220"` 升压变按 220 kV 高压侧计算（或明确 warning）；现有 `test/powerTransforms.test.js` 10 项全绿；新增反向变比样例通过
  - 验证：`node --test test/powerTransformsEdge.test.js test/powerTransforms.test.js`
  - 依赖：T1-01｜风险：中（改变阻抗基准）｜回滚：revert `parseRatio`/`validateRatio`，`ANALYSIS_VERSION` 回 1

- [ ] **T1-10 三绕组星形等值负阻抗告警**（DEF-019 / REQ-CALC-011）
  - 需求：DEF-019、REQ-CALC-011
  - 文件：`src/shared/plugins/powerTransforms.js`（`transformer3Pi`）；`test/powerTransformsEdge.test.js`
  - 要点：任一星形支路 `z[i] <= 0` 时写 `warnings`（「短路电压组合不满足三角不等式」）并附三组 `zPair` 供核对；结论仍展示但标注「参数异常」；正常参数不产生 warning、数值不变
  - 验收：构造负支路样例 `warnings` 命中且 `zPair` 可读；正常样例与改动前数值一致
  - 验证：`node --test test/powerTransformsEdge.test.js`
  - 依赖：T1-09｜风险：低（只加告警）｜回滚：删除告警分支

- [ ] **T1-11 分步参数快照深拷贝 + `paramDigest`**（DEF-026 / REQ-CIRC-007）
  - 需求：DEF-026、REQ-CIRC-007
  - 文件：`src/shared/plugins/powerTransforms.js`（`snapshot`）；`test/powerTransformsEdge.test.js`
  - 要点：`params` 深拷贝，优先 `structuredClone`，异常/不可用回退递归拷贝；每步附 `paramDigest`（稳定序列化摘要）；不得原地修改 `Zpu`/`Zohm` 嵌套对象
  - 验收：最终步完成后第 2 步的 `params` 与生成时 `deepStrictEqual`；`paramDigest` 存在且相同参数摘要稳定；现有「分步冻结」用例仍通过
  - 验证：`node --test test/powerTransformsEdge.test.js test/powerTransforms.test.js`
  - 依赖：T1-09｜风险：低｜回滚：恢复浅拷贝（不删 `paramDigest`）

- [ ] **T1-12 线路长度边界与修正系数校验**（REQ-CALC-012）
  - 需求：REQ-CALC-012
  - 文件：`src/shared/plugins/powerTransforms.js`（`lineModel` 分支）；`test/powerTransformsEdge.test.js`
  - 要点：79/80/300/301 km 四类边界按规则取 `short / medium / long`；长线路修正系数必须 `isFinite` 且 `>= 0`；非法长度（≤0、非数值）进 `errors`
  - 验收：4 类边界 `kind` 与公式说明正确；修正系数有限非负；非法长度有可读错误
  - 验证：`node --test test/powerTransformsEdge.test.js`
  - 依赖：T1-09｜风险：低｜回滚：revert 分支条件

### 1.4 缓存版本与批次回归

- [ ] **T1-13 新增计算算法版本常量 `ANALYSIS_VERSION`**（D7 / REQ-DFX-022）
  - 需求：D7 决策、REQ-DFX-022
  - 文件：`src/main/plugins/index.js`（导出 `ANALYSIS_VERSION = 2`；如实现更贴近计算层可放 `src/shared/plugins/manifest.js`）；`test/irSchema.test.js` 或新建断言
  - 要点：常量集中一处定义并被主进程/缓存读取侧引用；本任务只加常量与导出，不改数据库与读取逻辑（列与 stale 判定见 T2-13、界面提示见 T4-09）
  - 验收：常量可被引用；`npm test` 33 项无变化
  - 验证：`npm test`
  - 依赖：T1-02、T1-07、T1-09｜风险：低｜回滚：删除常量

- [ ] **T1-14 扩展 `npm test` 脚本并执行批次 1 回归**（REQ-DFX-028）
  - 需求：REQ-DFX-028
  - 文件：`package.json`（`scripts.test`）
  - 要点：`test` 改为 `node --test "test/*.test.js"`（引号由 Node 解析 glob，Windows 下同样生效，且不会把 `test/helpers/*.js` 当测试执行）；确认新增 3 个测试文件自动纳入
  - 验收：`npm test` 输出项数 ≥ 33 + 新增项，全部通过；`test/helpers/` 文件未被单独执行；`npm run build` 通过
  - 验证：`npm test`；`npm run build`
  - 依赖：T1-01～T1-13｜风险：中（脚本变更影响 CI）｜回滚：恢复原三文件显式列表

---

## 2. 批次 2：数据与备份（阻塞发布）

**批次目标**：让「导出 → 导入」真正等价，补齐完整备份范围、密钥脱敏、WAL 安全恢复、练习记录容错与幂等迁移。
**批次依赖**：无（与批次 1 可并行）。
**批次内并行**：`T2-01→(T2-02→T2-03)→(T2-04、T2-05)`、`T2-08`、`T2-09`、`T2-10`、`T2-11`、`T2-12` 可并行；`T2-13` 依赖 T2-02；`T2-14` 依赖 T2-03～T2-13；`T2-15` 依赖 T2-09/T2-14；`T2-16` 依赖 T2-03/04/06/12；测试任务依赖对应实现。

### 2.1 测试支撑与备份清单

- [ ] **T2-01 数据库测试支撑与 `initDatabaseForTest`**（REQ-DFX-028、REQ-DFX-024）
  - 需求：REQ-DFX-028、REQ-DFX-024
  - 文件：新建 `test/helpers/mockElectron.js`、`test/helpers/tmpDb.js`；修改 `src/main/database.js`（新增导出 `initDatabaseForTest(dbPath)`）
  - 要点：`mockElectron` 复用 `test/irSchema.test.js` 的 `Module._load` 打桩写法；`tmpDb` 用 `better-sqlite3` + `os.tmpdir()` 随机目录 + `path.join`，测试结束关闭并清理；`initDatabaseForTest` 显式传路径、跳过 `app.getPath`，生产路径不变（本次唯一为测试新增的接口）
  - 验收：临时库可建表并读写；不触碰真实 userData；关闭后目录可清理；Windows 中文/空格临时目录可用
  - 验证：`node --test test/databaseBackup.test.js`（先放 1 条 init 冒烟用例）
  - 依赖：无｜风险：低（新增导出）｜回滚：删除测试入口与 helpers

- [ ] **T2-02 新增备份表清单 `backupSchema.js`**（REQ-DATA-001、REQ-DATA-016 前置）
  - 需求：REQ-DATA-001、REQ-DATA-002、REQ-DATA-003、REQ-DFX-016
  - 文件：新建 `src/main/backupSchema.js`
  - 要点：`BACKUP_VERSION = 3`；`BACKUP_TABLES` 覆盖 18 张表（papers、subjects、questions、todo_templates、todo_instances、practice_records、wrong_questions、notes、essay_prompts、essay_attempts、vocab、vocab_reviews、question_analysis_cache、daily_practice、app_settings、ai_chat_sessions、ai_chat_messages、import_staging）；每表声明 `columns` 白名单（禁止 `SELECT *`）、`required`、可选 `serialize/deserialize`；导出 `collectStats(data)`
  - 验收：清单表名与 `database.js` 实际 schema 逐表核对一致（用 `PRAGMA table_info` 断言）；`collectStats` 输出每表记录数；无 `SELECT *`
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-01｜风险：中｜回滚：保留文件但不引用，导出/导入走旧实现

- [ ] **T2-03 重写 `exportAllData`：全量、序列化、统计派生**（DEF-002 / DEF-003 / REQ-DATA-001、002）
  - 需求：DEF-002、DEF-003、REQ-DATA-001、REQ-DATA-002、REQ-DFX-016
  - 文件：`src/main/database.js`（`exportAllData`）
  - 要点：按 `BACKUP_TABLES` 逐表读取；`questions.options/tags/answer_images`、`wrong_questions.q_options/images`、`practice_records.answers/meta`、`notes.tags/meta`、`todo_instances.target/config/meta` 反序列化；`stats` 由清单派生，删除手写 `stats` 字面量；`version: 3`；输出 `containsSecrets` 标记
  - 验收：导出结果包含 DEF-003 缺失的 10 类数据；错题 `q_options/images` 为数组；`stats` 每表记录数与库内 `COUNT(*)` 相等；`version === 3`
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-02｜风险：高（备份格式）｜回滚：恢复旧 `exportAllData`；v3 文件为字段超集，新版本仍可读

### 2.2 密钥与导入

- [ ] **T2-04 新增密钥脱敏 `settingsSecrets.js` 并默认脱敏导出**（DEF-006 / REQ-DATA-005、REQ-DFX-017）
  - 需求：DEF-006、REQ-DATA-005、REQ-DFX-017
  - 文件：新建 `src/main/settingsSecrets.js`；`src/main/database.js`（`exportAllData(options)` 接入）；`test/databaseBackup.test.js`
  - 要点：声明 `SECRET_PATHS`（AI 设置 JSON 内 `apiKey` 等）；提供 `maskValue`、`isMasked`、`sanitizeForExport(rows, includeSecrets)`；默认 `includeSecrets: false` 替换为 `***`；`***` 视为「未配置」而非真实 Key
  - 验收：默认导出的 JSON 文本中搜索 Key 前缀结果为 0；`includeSecrets: true` 时 `containsSecrets === true`；日志接口（T4-12）不打印 Key
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-03｜风险：中（用户可能依赖完整 Key 迁移）｜回滚：默认改为包含 + 保留 `sanitizeForExport` 供显式调用

- [ ] **T2-05 重写 `importAllData` 顺序、字段补齐与纯图片题**（DEF-002 / DEF-003 / DEF-004 / REQ-DATA-002、003）
  - 需求：DEF-002、DEF-003、DEF-004、REQ-DATA-002、REQ-DATA-003、REQ-PRAC-008
  - 文件：`src/main/database.js`（`importAllData`）；`test/databaseBackup.test.js`
  - 要点：固定 12 步导入顺序（papers → subjects → questions → todo_templates → todo_instances → practice_records → wrong_questions → notes → essay/vocab → analysis_cache/daily_practice → app_settings → ai_chat/import_staging → 收尾重算）；题目准入改为 `content` 或 `content_html` 非空，`content` 写空串（D2），补 `material_html/material_group_id/quality_flag/chapter`；papers 补 `subject_id`；`q_options/images/answers/tags/options/target/config/meta` 统一经 `toJsonArray`/`toJsonObject`（兼容字符串、空串、单值）；全量核查 `content` 使用点，展示层统一 `content || content_html`
  - 验收：材料正文、纯图片题干、自建科目 `subject_id` 在 round-trip 后一致；纯图片题可在题库列表与答题页打开；七张必需表仍在单事务内整体替换
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-03｜风险：高（写路径）｜回滚：恢复旧 `importAllData`；已导入数据不删，纯图片题以空串存在不影响旧查询

- [ ] **T2-06 导入报告 `ImportReport` 与统计自洽**（DEF-004 / REQ-DATA-004）
  - 需求：DEF-004、REQ-DATA-004
  - 文件：`src/main/database.js`（新增 `createImportReport`，替换所有静默 `return`）；`test/databaseBackup.test.js`
  - 要点：`{skipped: [{table, recordId, reason, sample}], warnings, counters}`；所有跳过点改 `report.skip()`；返回值增 `skipped`、`warnings`；保证 `stats.x === payload.stats.x - skippedOf(x)`
  - 验收：缺 `paper_id` 题目、平台错题引用缺失等样例均产生 skipped 明细；`stats` 自洽断言通过；`imported < backup` 时必有说明
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-05｜风险：中｜回滚：渲染层忽略新字段即可降级（IPC 只增不减）

- [ ] **T2-07 旧备份兼容 `legacyNormalize`（version 1/2）**（REQ-DATA-011、REQ-DFX-021）
  - 需求：REQ-DATA-011、REQ-DFX-021
  - 文件：`src/main/database.js`（读取前归一化层）；`test/databaseBackup.test.js`
  - 要点：字段别名双读（`answerImages/answer_images`、`contentHtml/content_html`、`analysisHtml/analysis_html`）；缺失表补空数组并写 `warnings`；字符串化 JSON 走 `toJsonArray/toJsonObject`；引用缺失时：题目缺 `paper_id` 跳过并报告，平台错题缺试卷/题目降级为「快照孤儿」（`question_id/paper_id` 置 `NULL`、保留 `source_type: platform`），练习记录缺试卷保留并 `paper_id` 置 `NULL`；导入完成写 `app_settings[backup_meta]`
  - 验收：version 1/2 样例导入成功且统计正确；缺失表有「旧版本未包含 N 类数据」提示；孤儿错题仍可在错题本打开
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-06｜风险：中｜回滚：未知版本直接拒绝（回到旧校验）

### 2.3 恢复、查询与写路径

- [ ] **T2-08 WAL 分阶段安全恢复**（DEF-007 / REQ-DATA-006）
  - 需求：DEF-007、REQ-DATA-006、REQ-DFX-009
  - 文件：`src/main/database.js`（`openDatabaseWithRecovery`）；`src/main/databaseBackup.js`（如需复用路径常量）；`test/databaseBackup.test.js`
  - 要点：正常打开 → 只读探测 + `PRAGMA wal_checkpoint(TRUNCATE)` → 重命名 `-wal`/`-shm` 为 `.bak.<时间戳>` → 仅当重命名后仍失败且确认不可回放才删除；全过程写 `wal_recovery_report`（保留最近 5 次）与日志；删除前必须保留备份文件
  - 验收：模拟 WAL 被占用后恢复，数据完整（已提交事务不丢）；恢复动作与结果可从报告/日志还原；删除分支仅在最后一步出现且保留 `.bak`
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-01｜风险：高（数据丢失面）｜回滚：恢复无条件 `rmSync` 旧逻辑（仅在确认新逻辑异常时）

- [ ] **T2-09 练习记录分页查询与脏数据容错**（DEF-010 / DEF-027 / REQ-DATA-007）
  - 需求：DEF-010、DEF-027、REQ-DATA-007、REQ-DFX-003
  - 文件：`src/main/database.js`（新增 `getPracticeRecordsPage`、`safeJsonParse`，改造 `getPracticeRecords`）；`test/practiceRecords.test.js`
  - 要点：`COUNT(*)` + `ORDER BY start_time DESC, id DESC LIMIT ? OFFSET ?`（稳定排序）；`answers` 解析失败降级 `{}` 并计入 `badRecords: [{id, reason}]`；返回 `{items, total, hasMore, badRecords}`；无参调用 `getPracticeRecords()` 仍返回数组（内部取 `items`）以兼容 4 处现有调用点；补索引 `idx_practice_records_start_time`（存在则跳过）
  - 验收：1 条脏 `answers` 时其余记录正常返回且 `badRecords` 命中该 id；`total/hasMore` 正确；无参调用返回数组不变
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T2-01｜风险：中｜回滚：保留旧 `getPracticeRecords` 分支（`app_settings[records_page]=0`）

- [ ] **T2-10 `savePracticeRecord` 改 UPSERT 并保留 `created_at`**（DEF-015 / REQ-PRAC-001）
  - 需求：DEF-015、REQ-PRAC-001
  - 文件：`src/main/database.js`（`savePracticeRecord`）；`test/practiceRecords.test.js`
  - 要点：`INSERT ... ON CONFLICT(id) DO UPDATE` 替换 `INSERT OR REPLACE`；更新分支不触碰 `created_at`、未传 `meta` 不写成 `NULL`；首次插入才生成 `created_at`；上线前用真实库副本演练重复 id 场景
  - 验收：同一记录连续保存 3 次 `created_at` 不变；自动保存不改变历史排序；重复 id 历史数据不触发约束异常
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T2-09｜风险：高（旧库重复 id）｜回滚：保留旧函数分支 + `app_settings[practice_upsert]=0`

- [ ] **T2-11 `updateQuestionAnswer` 支持显式清空解析**（DEF-014 / REQ-DATA-008）
  - 需求：DEF-014、REQ-DATA-008
  - 文件：`src/main/database.js`（`updateQuestionAnswer`）；`test/databaseBackup.test.js` 或新增用例
  - 要点：用字段存在性区分「未传」与「传空」：`input.analysis === undefined` 保留旧值，否则纯文本与富文本解析同时覆盖（含 `null`/空串）；不使用 `COALESCE(?, analysis_html)`
  - 验收：显式清空后重新打开，纯文本与富文本解析均为空；未传字段时旧值保留
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T2-09｜风险：低｜回滚：恢复 `COALESCE` 写法

- [ ] **T2-12 `resetUserData` 范围开关与 `scope` 描述**（REQ-DATA-012）
  - 需求：REQ-DATA-012、REQ-DFX-020
  - 文件：`src/main/database.js`（`resetUserData`）
  - 要点：新增 `clearNotes`、`clearStudyPlan`、`clearSubjects`（默认 `false`，保持现状语义）；返回 `{cleared, preserved, scope}`，`scope` 含「将清除/将保留」清单供弹层渲染
  - 验收：默认调用行为与现状一致；开启开关后对应数据被清除且 `scope` 描述与实际一致
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T2-09｜风险：中（删除语义）｜回滚：开关默认关闭即回到旧行为

### 2.4 迁移与 IPC

- [ ] **T2-13 新增幂等迁移执行器 `migrations.js`（M001～M005）**（REQ-DATA-010、REQ-DFX-023、D7）
  - 需求：REQ-DATA-010、REQ-DFX-023、D7
  - 文件：新建 `src/main/migrations.js`；`src/main/database.js`（启动时在结构收敛后挂接、`initDatabaseForTest` 可运行）；`main.js`（`migration:progress` 推送与 `migrationPromise`）；`test/migrations.test.js`
  - 要点：`schema_migrations(id, applied_at, meta)` + `PRAGMA user_version` 双保险；每条迁移 `UPDATE ... WHERE <未迁移条件> LIMIT 500` 循环到 `changes === 0`，单批一个事务；`BATCH_SIZE = 500`；迁移在首屏后异步执行，数据页通过 `migration:waitReady` 门禁；清单 M001（q_options/images 字符串→数组）、M002（answers 非法→`{}` + `meta.parseWarning`）、M003（notes pinned/meta 归一）、M004（papers.subject_id 按科目名回填）、M005（`question_analysis_cache` 增 `analysis_version`，读取侧版本不一致标 `stale`）
  - 验收：迁移中途抛错后重跑，最终全部迁移且无重复处理；重复运行返回 `applied: []`；`stale` 标记不删除缓存
  - 验证：`node --test test/migrations.test.js`
  - 依赖：T2-02、T2-10、T2-11｜风险：高（批量改数据）｜回滚：停用后台迁移改回同步；迁移只做规范化，不删数据

- [ ] **T2-14 扩展 IPC 通道与 preload 暴露**（REQ-DFX-008、REQ-DFX-025）
  - 需求：REQ-DATA-001/004/005/007/012、REQ-DFX-008、REQ-DFX-025
  - 文件：`main.js`、`preload.js`
  - 要点：`db:exportAllData(options)`、`db:exportBackupFile(clientState, options)`、`db:importBackupFile` 透传 `stats/skipped/warnings/clientState`、`db:getPracticeRecords(options)`、新增 `db:getPracticeRecordsPage`、`db:resetUserData(options)`、新增 `db:repairPracticeRecords`、新增 `migration:waitReady`、新增事件 `migration:progress`；preload 暴露并补事件订阅；通道入参只增可选键、出参只增字段
  - 验收：无参调用旧通道行为不变；新增通道可用；`npm run build` 通过；`preload` 无语法错误
  - 验证：`npm run build`；`npm test`
  - 依赖：T2-03～T2-13｜风险：中｜回滚：revert 两个文件，渲染层忽略新字段即降级

- [ ] **T2-15 练习记录修复接口与历史页最小错误态**（DEF-010 / REQ-DATA-007）
  - 需求：DEF-010、REQ-DATA-007、REQ-DFX-011
  - 文件：`src/main/database.js`（`repairPracticeRecords`）；`src/renderer/pages/PracticeHistory.jsx`
  - 要点：`repairPracticeRecords({ids})` 将非法 `answers` 写为 `{}` 并清 `parseWarning`，返回 `{repaired, failed}`；历史页展示「N 条记录数据异常，可修复」并提供修复入口；查询失败显示错误态而非空白（完整分页交互见 T4-10）
  - 验收：修复后 `badRecords` 为空且只影响异常行；查询失败时不出现空白页
  - 验证：`node --test test/practiceRecords.test.js`；`npm run build`
  - 依赖：T2-09、T2-14｜风险：中｜回滚：隐藏修复入口，保留只读降级

- [ ] **T2-16 设置页数据管理体验（统计、密钥、导入结果、重置范围）**（REQ-DATA-005 / 012、REQ-UX-011）
  - 需求：REQ-DATA-005、REQ-DATA-012、REQ-UX-011、REQ-DFX-020
  - 文件：`src/renderer/pages/Settings.jsx`
  - 要点：导出前展示各表记录数（来自 `stats`）；「包含 API Key」默认不勾选，勾选后二次确认并提示保管风险；导入结果面板展示 `imported/skipped/warnings` 并可展开跳过明细；重置弹层列出「将清除/将保留」范围（消费 `scope`）；文案与 DEF-003 承诺对齐
  - 验收：默认导出不含完整 Key；取消二次确认不写文件；导入后有跳过明细；重置弹层文案与实际清除范围一致
  - 验证：`npm run build`；`npm run dev` 手工走查导出/导入/重置三流程
  - 依赖：T2-03、T2-04、T2-06、T2-12｜风险：中｜回滚：revert `Settings.jsx`（后端已向后兼容）

### 2.5 批次 2 测试

- [ ] **T2-17 新增备份 round-trip 测试**（DEF-002 / 003 / 004 / 006 / REQ-DATA-001～005、011、016）
  - 需求：REQ-DATA-001～005、REQ-DATA-011、REQ-DATA-016、REQ-DFX-016
  - 文件：`test/databaseBackup.test.js`
  - 要点：8 类用例：全表 round-trip 记录数一致；错题 `q_options` 字符串/数组双格式；材料题 `material_html`；纯图片题；试卷 `subject_id`；跳过报告与 `stats` 自洽；默认导出无 Key；version 1/2 样例导入
  - 验收：8 类用例全绿；测试名称含 DEF 编号便于追溯
  - 验证：`node --test test/databaseBackup.test.js`
  - 依赖：T2-03～T2-07｜风险：低｜回滚：仅测试文件

- [ ] **T2-18 新增练习记录与迁移测试**（DEF-010 / 013 / 015 / REQ-PRAC-001～003、006、REQ-DATA-010）
  - 需求：REQ-PRAC-001、REQ-PRAC-002、REQ-PRAC-003、REQ-PRAC-006、REQ-DATA-007、REQ-DATA-010
  - 文件：`test/practiceRecords.test.js`、`test/migrations.test.js`
  - 要点：脏 `answers` 不阻断查询；多次保存 `created_at` 不变；同 kind 两条待办只更新一条（本批先记录存量行为，T3-05 完成后转绿）；分页 `total/hasMore`；迁移中断重跑、重复运行 `applied: []`
  - 验收：`practiceRecords` 与 `migrations` 两个文件全绿；DEF-013 相关用例在批次 3 结束后必须转绿（不删除、只允许先标记 `todo`）
  - 验证：`node --test test/practiceRecords.test.js test/migrations.test.js`
  - 依赖：T2-09～T2-13｜风险：低｜回滚：仅测试文件

---

## 3. 批次 3：主流程可靠性

**批次目标**：让「保存/发送/待办」等主流程在失败时可见、可重试、不产生重复数据。
**批次依赖**：批次 2（`backupSchema`、日志基础、IPC 扩展）。
**批次内并行**：`T3-01` 先行；`T3-02→(T3-03、T3-04)`；`T3-05→T3-06`；`T3-07→T3-08→T3-10`；`T3-11→T3-12`；`T3-13` 依赖 T3-01/T3-02；`T3-09` 依赖 T3-01；`T3-14` 依赖 T3-02/T3-04。

### 3.1 反馈基础设施

- [ ] **T3-01 新增统一反馈组件 `Feedback.jsx` 与 `useAsyncAction`**（REQ-UX-001 / 002、D5）
  - 需求：REQ-UX-001、REQ-UX-002、REQ-DFX-011、D5
  - 文件：新建 `src/renderer/components/Feedback.jsx`
  - 要点：`LoadingState`（`loadingDelay` 默认 500 ms，避免闪烁）、`ErrorState({error, onRetry})` 三段式（发生了什么/影响什么/下一步）、`EmptyState({icon, title, reason, cta})`、`useAsyncAction(fn, {loadingDelay})` 返回 `{run, status, error, retry, data}` 四态；错误文案来自 `AppError`/`errorCodes`（T4-12 建立后接入，本任务先支持普通 `Error`）
  - 验收：`useAsyncAction` 在 `fn` 抛错时 `status === 'error'` 且保留 `retry`；`LoadingState` 延迟生效；不新增依赖
  - 验证：`npm run build`（组件语法）；`npm run dev` 临时页面走查
  - 依赖：无（批次 3 首个任务）｜风险：低｜回滚：删除新增文件

### 3.2 笔记字段协议与知识清单保留

- [ ] **T3-02 `saveNote` 字段存在性协议（动态 SET）**（DEF-005 / REQ-NOTE-001）
  - 需求：DEF-005、REQ-NOTE-001
  - 文件：`src/main/studyPlan.js`（`saveNote` 更新分支）；`test/notes.test.js`
  - 要点：按 `key in input` 判断是否写入；`pinned` 用 `input.pinned === undefined ? row.pinned : Number(!!input.pinned)`；`tags` 传 `null`/`[]` 才清空，否则去重去空白后覆盖；`sourceType/sourceId/sourceLabel/subjectId/meta` 未传保留、显式 `null` 清空；`title` 保持不变（空标题不允许）；用参数化动态 SET 子句一次 `UPDATE` 完成
  - 验收：只改正文后 `pinned/sourceType/sourceId/sourceLabel/tags/subjectId/meta` 与更新前一致；显式 `null`/`[]` 正确清空；4 条调用链（Obsidian 回流、知识清单、AI 动作、编辑页）行为兼容
  - 验证：`node --test test/notes.test.js`
  - 依赖：T2-01｜风险：高（全应用唯一笔记写入口）｜回滚：revert `saveNote`，恢复覆盖写

- [ ] **T3-03 笔记同步摘要失败回传 `syncWarning`**（REQ-DFX-014）
  - 需求：REQ-DFX-014、REQ-UX-002
  - 文件：`src/main/studyPlan.js`（`afterNoteWrite`）；`main.js`（`note:save` 透传）；`src/renderer/pages/Notes.jsx`（轻提示）
  - 要点：`afterNoteWrite` 捕获 `syncKnowledgeSummaryFromNote` 失败并返回 `{syncWarning}`；`note:save` 返回值增可选 `syncWarning`；界面只轻提示，不回滚笔记
  - 验收：注入摘要写失败时笔记保存成功且返回 `syncWarning`；界面提示可见且不阻断保存
  - 验证：`node --test test/notes.test.js`；`npm run build`
  - 依赖：T3-02、T2-14｜风险：低｜回滚：忽略新增字段

- [ ] **T3-04 知识清单生成保留置顶与用户标签**（REQ-NOTE-005 / DEF-005）
  - 需求：DEF-005、REQ-NOTE-005
  - 文件：`src/main/knowledgeInventory.js`（保存清单笔记处，约 1170-1210 行）
  - 要点：保存时显式传 `pinned: existingNote?.pinned`、`tags: 原标签 ∪ {'知识清单'}`、保留 `sourceType/sourceId`；只更新正文与清单元数据（`meta.chapters`）
  - 验收：生成/更新知识清单后用户置顶状态不变、自定义标签保留；清单正文更新生效
  - 验证：`node --test test/notes.test.js`
  - 依赖：T3-02｜风险：中｜回滚：revert 该调用参数（回到仅传正文）

### 3.3 待办与练习完成

- [ ] **T3-05 待办进度只累加目标一条（`resolveTodoTarget`）**（DEF-013 / REQ-PRAC-003、D3）
  - 需求：DEF-013、REQ-PRAC-003、REQ-PRAC-002、D3
  - 文件：`src/main/studyPlan.js`（`bumpTodoProgress`、新增 `resolveTodoTarget`）；`test/practiceRecords.test.js`
  - 要点：三级优先级：① `hint.todoInstanceId`（须属当天且 `todo|doing`）→ ② 模板匹配（kind + `subjectId`/`subCategory`）→ ③ 同 kind 中 `sort` 最小且未完成；只更新 1 条，返回 `{updated: 0|1, instanceId, date}`；达目标置 `done` 并补齐进度
  - 验收：同 kind 两条待办时只有 1 条变化（T2-18 中标记的用例转绿）；显式 `hint` 命中指定条；`updated` 永不为 2
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T2-18｜风险：高（用户自建待办可能不再自动累计）｜回滚：`app_settings[todo_bump_scope]=all` 恢复全部累加

- [ ] **T3-06 练习完成三写同事务（记录 + 每日一练 + 待办）**（REQ-PRAC-002、REQ-DFX-013）
  - 需求：REQ-PRAC-002、REQ-DFX-013、REQ-DFX-008
  - 文件：`src/main/database.js`（`savePracticeRecord` 完成分支，新增 `completePractice`）；`test/practiceRecords.test.js`
  - 要点：写记录 + `syncDailyPracticeFromRecord` 同主事务；待办回写用 `SAVEPOINT` 包裹，失败回滚 savepoint、记录保留并返回 `{todoWarning: true}`；保留「仅 `completed` 且上次非 `completed` 才回写」规则；`subCategory === 'xuanci'` 记 `vocab`，其余 `drill`；把 `hint`（`meta.todoInstanceId` 等）透传给 T3-05
  - 验收：完成 10 题待办 +10 且只加一次；回退后每日一练状态回落；注入待办写失败时记录仍保存且有 `todoWarning`
  - 验证：`node --test test/practiceRecords.test.js`
  - 依赖：T3-05、T2-10｜风险：高｜回滚：恢复非事务调用（待办失败仅 `console.error`）

### 3.4 AI 发送与加载

- [ ] **T3-07 新增 AI 发送状态机 `chatSendMachine.js` + 测试**（DEF-012 / REQ-AI-001～003、D5、D6）
  - 需求：DEF-012、REQ-AI-001、REQ-AI-002、REQ-AI-003、REQ-DFX-006、D5、D6
  - 文件：新建 `src/renderer/utils/chatSendMachine.js`；新建 `test/chatSendMachine.test.js`
  - 要点：纯函数 `reduce(state, event) → {state, effects[]}`；阶段 `validating / creating_session / saving_images / saving_message / writing_context / streaming` + `failed / cancelled / done`；`applyStreamEvent(state, event)` 处理 `delta | error | cancelled | done`；图片失败 `warn` 继续；上下文失败 `warn` 继续并记 `contextWriteFailed`；`done` 且 `partialText.trim()` 为空 → `failed('empty_reply')`；`cancelled` 保留 `partialText`；`SLOW` 事件进入 `streaming_slow`
  - 验收：6 个阶段各注入一次失败，终态均为 `idle`（或 `failed` 后可重试）且 `draft`/图片保留；空回答转 `failed('empty_reply')`；`cancelled` 保留中断文本
  - 验证：`node --test test/chatSendMachine.test.js`
  - 依赖：T3-01｜风险：中｜回滚：`app_settings[chat_send_v2]=0` 走旧 `send()` 逻辑

- [ ] **T3-08 `AIConversation` 接入状态机、30 秒等待提示与取消**（DEF-012 / REQ-AI-002、REQ-DFX-006、D6）
  - 需求：DEF-012、REQ-AI-002、REQ-DFX-006、REQ-UX-007、D6
  - 文件：`src/renderer/components/AIConversation.jsx`（`send`、`startGeneration`、`ensureSession`、`setSessionContext`）
  - 要点：组件只做事件转发与渲染，状态来自 `chatSendMachine`；每步独立 `try/catch` 落到 `failed`；`>1 s` 内必现加载态；30 s 无增量显示「仍在等待，可停止」并保留停止按钮；取消调用已有 `aiChat:chatStreamCancel(requestId)`，`cancelled` 后把已生成文本以「中断版」落库
  - 验收：4 个失败点（模型未配置/会话创建/消息保存/IPC）均恢复可输入且显示原因 + 重试；取消后保留已生成内容；不出现永久「生成中」
  - 验证：`npm run build`；`npm run dev` 走查发送/慢响应/取消
  - 依赖：T3-07｜风险：高（主流程交互）｜回滚：开关切回旧发送逻辑

- [ ] **T3-09 AI 会话/消息加载错误态与重试**（DEF-020 / REQ-AI-005）
  - 需求：DEF-020、REQ-AI-005、REQ-DFX-011
  - 文件：`src/renderer/components/AIConversation.jsx`（`loadSubjects`、`loadSessions`、`loadMessages`、搜索）
  - 要点：用 `loadState`（idle/loading/success/error）+ `retry()`；失败保留上一次成功列表与已选会话；不得用空数组掩盖错误
  - 验收：注入 IPC 失败时出现错误态与重试，旧列表仍在；重试成功后恢复；搜索失败不显示「无结果」
  - 验证：`npm run build`；`npm run dev` 注入失败走查
  - 依赖：T3-01｜风险：中｜回滚：revert 加载分支

- [ ] **T3-10 图片落盘失败可见化**（DEF-021 / REQ-AI-004）
  - 需求：DEF-021、REQ-AI-004
  - 文件：`src/main/aiChat.js`（`saveMessageImages` 出参增 `failed: [{index, reason}]`）；`src/renderer/components/AIConversation.jsx`
  - 要点：失败不吞异常；界面提示「图片未保存，本轮仅发送文字」并提供「重试/移除图片」；保留图片缩略图；消息 `meta` 记录失败图片索引
  - 验收：删除图片目录权限后发送可见提示；不选择重试时纯文本发送成功；刷新后缩略图状态与落盘结果一致
  - 验证：`npm run build`；`npm run dev` 手工走查
  - 依赖：T3-08｜风险：中｜回滚：恢复静默 `catch`（仅隐藏提示，不改主流程）

### 3.5 批量写笔记与动作执行

- [ ] **T3-11 新增 `note:saveBatch`（单事务 + 去重 + 明细）**（DEF-022 / REQ-AI-006、REQ-DFX-008）
  - 需求：DEF-022、REQ-AI-006、REQ-DFX-008、REQ-DFX-012
  - 文件：`src/main/studyPlan.js`（新增 `saveBatchNotes`，自建事务，不复用会嵌套的封装）；`main.js`、`preload.js`（通道 `note:saveBatch`）
  - 要点：入参 `{notes, subjectId?, dedupeKey}`；事务内逐篇写入，失败整体回滚并返回 `NOTE_BATCH_FAILED`；`dedupeKey` 命中（标题 + 内容摘要）计入 `deduped` 不视为失败；返回 `{saved, failed, deduped}`，满足 `saved + failed + deduped === notes.length`
  - 验收：第 N 篇注入失败时整体回滚（`saved` 为空、`failed` 全量）；重复 `dedupeKey` 返回 `deduped > 0`；单条笔记语义与 `note:save` 一致（字段协议）
  - 验证：`node --test test/notes.test.js`；`npm run build`
  - 依赖：T2-14、T3-02｜风险：高（写路径）｜回滚：渲染层改回逐篇 `note:save`

- [ ] **T3-12 `aiActions.writeNotes` 改批量执行 + 预览计数 + 执行锁**（DEF-022 / REQ-AI-006、007）
  - 需求：DEF-022、REQ-AI-006、REQ-AI-007
  - 文件：`src/renderer/utils/aiActions.js`（`writeNotes`）；`src/renderer/components/AIActionPlan.jsx`（确认与执行中状态）
  - 要点：执行前 dry-run 展示将写入篇数；改用 `note.saveBatch`（`dedupeKey` 由动作 ID 生成）；执行中按 `actionId` 锁按钮；失败展示「已成功 N 篇、失败 M 篇」；重复点击提示「已执行过，是否再次执行」
  - 验收：双击确认只执行一次；失败有明细；重复执行不产生重复笔记（`deduped > 0`）
  - 验证：`npm run build`；`npm run dev` 走查动作卡片
  - 依赖：T3-11｜风险：中｜回滚：revert `writeNotes` 到逐篇写入

### 3.6 笔记编辑体验与测试

- [ ] **T3-13 `Notes.jsx` 编辑体验（dirty、保存失败、离开确认）**（DEF-011 / DEF-023 / REQ-NOTE-002～004、REQ-UX-008）
  - 需求：DEF-011、DEF-023、REQ-NOTE-002、REQ-NOTE-003、REQ-NOTE-004、REQ-UX-008
  - 文件：`src/renderer/pages/Notes.jsx`（`load`、`save`、`dirty`、`Escape`、切换笔记）
  - 要点：`dirty` 纳入 `titleOverride`（标题/标签/正文/元数据任一变化）；`save` 的 `catch` 改为错误态 + 保留编辑器与草稿 + 重试；未保存时 `Esc`/切换笔记/关闭弹层弹「保存/放弃/取消」；保存中/已保存/失败三态轻提示；保存失败不关闭编辑器
  - 验收：只改标题后按 Esc 出现确认；注入写库失败内容仍在且有可读提示；选「取消」留在原笔记；保存成功有轻提示
  - 验证：`npm run build`；`npm run dev` 走查 5 场景
  - 依赖：T3-01、T3-02｜风险：中｜回滚：revert 保存/关闭分支

- [ ] **T3-14 新增笔记字段协议测试**（DEF-005 / REQ-NOTE-001、005）
  - 需求：DEF-005、REQ-NOTE-001、REQ-NOTE-005、REQ-DFX-014
  - 文件：`test/notes.test.js`
  - 要点：只改正文后元数据不变；显式 `null`/`[]` 清空；清单生成保留置顶与标签；`syncWarning` 注入用例
  - 验收：用例全绿，测试名含 DEF-005；`npm test` 纳入
  - 验证：`node --test test/notes.test.js`
  - 依赖：T3-02、T3-04｜风险：低｜回滚：仅测试文件

---

## 4. 批次 4：体验与 DFX

**批次目标**：补齐知识清单截断/取消、电路编辑器定位与新增元件、分析工作台视图保持、列表分页与导出进度、日志/错误码/外链安全、撤销与快捷键、可访问性与性能验收。
**批次依赖**：批次 2（备份、IPC、迁移）、批次 3（反馈组件、笔记/待办）。
**批次内并行**：知识清单（T4-01→T4-02）、搜索（T4-03）、电路编辑器（T4-04→T4-05/06/07）、分析工作台（T4-08→T4-09）、列表与导出（T4-10、T4-11）、安全与观测（T4-12、T4-13）、撤销/快捷键/可访问性（T4-14、T4-15、T4-16）可并行；T4-17 最后执行。

### 4.1 知识清单与搜索

- [ ] **T4-01 知识清单截断 JSON 抢救与批次明细**（DEF-016 / REQ-NOTE-006、007）
  - 需求：DEF-016、REQ-NOTE-006、REQ-NOTE-007
  - 文件：`src/main/knowledgeInventory.js`（`extractJsonObjects` 拆分为 `scanObjects(text)` + `salvageJsonObjects(tail)`）；`test/notes.test.js`
  - 要点：`salvage` 依序：补引号 → 补 `}`/`]` → 按逗号回退截掉不完整字段 → 仍失败返回 `{unrecoverable: true, preview: 前120字}`；批次结果 `{batchNo, total, recoveredLast, unrecoverable, preview}` 随生成结果返回；失败章节保留旧内容并回传章节名到界面（REQ-NOTE-006）
  - 验收：截断样例至少保留前 N-1 条，最后一条有明确标记与批次号；失败章节正文与生成前一致；结果摘要含失败章节名
  - 验证：`node --test test/notes.test.js`
  - 依赖：T3-04｜风险：中｜回滚：revert 到原 `extractJsonObjects`（生成逻辑不变）

- [ ] **T4-02 知识清单生成可取消（取消后停止写库）**（REQ-DFX-007 / REQ-UX-006）
  - 需求：REQ-DFX-007、REQ-UX-006
  - 文件：`src/main/knowledgeInventory.js`；`main.js`、`preload.js`（`subject:cancelInventory`）；`src/renderer/components/ImportTaskDock.jsx` 或工作台进度区
  - 要点：主进程维护 `activeInventoryTasks: Map<requestId, {cancelled}>`；每批发批前检查标记；取消后停止新增写库/写缓存/网络请求，缓存置 `partial`，事件 `phase: 'cancelled'`；界面显示取消按钮、分阶段进度与当前批次
  - 验收：取消后 2 s 内无新增记录、缓存 `partial`、有结果摘要；关闭弹层后任务继续（后台化）；重复取消返回 `cancelled: false`
  - 验证：`node --test test/notes.test.js`；`npm run dev` 走查取消
  - 依赖：T4-01、T2-14｜风险：中｜回滚：隐藏取消按钮，任务回到不可取消

- [ ] **T4-03 笔记搜索降级 `degraded`**（REQ-NOTE-008）
  - 需求：REQ-NOTE-008
  - 文件：`src/main/studyPlan.js`（`searchNotes`）；`main.js`（`note:search` 出参）；`src/renderer/pages/Notes.jsx`（提示）
  - 要点：FTS 不可用时自动降级 LIKE，返回 `{items, degraded, degradedReason}`；降级不算失败，只轻提示「搜索能力受限」
  - 验收：禁用 FTS 后搜索仍返回结果且 `degraded === true`；正常路径 `degraded === false`
  - 验证：`npm run build`；手工走查禁用 FTS 场景
  - 依赖：T2-14｜风险：低｜回滚：忽略 `degraded` 字段

### 4.2 电路编辑器

- [ ] **T4-04 `model.cjs` 导出元件模板 `COMPONENT_PALETTE` 与 `centerOn`**（REQ-CIRC-002、003、REQ-DFX-022）
  - 需求：REQ-CIRC-002、REQ-CIRC-003、REQ-DFX-022
  - 文件：`src/shared/circuit/model.cjs`；`test/circuitModel.test.js`（仅新增断言）
  - 要点：导出 `COMPONENT_PALETTE`（resistor/capacitor/inductor/voltage_source/current_source/ground/wire 等模板：`kind/label/params/ports`，不生成实例 ID）；导出 `centerOn(bbox, viewport)` 纯函数；不改 `normalizeCircuit` 既有行为
  - 验收：现有 `circuitModel` 16 项全绿；模板结构与 `normalizeCircuit` 兼容；`centerOn` 边界用例正确
  - 验证：`node --test test/circuitModel.test.js`
  - 依赖：无｜风险：中（共享模型文件）｜回滚：移除新增导出，保留既有 API

- [ ] **T4-05 电路编辑器新增元件面板**（DEF-024 / REQ-CIRC-002、REQ-UX-009）
  - 需求：DEF-024、REQ-CIRC-002、REQ-UX-009、REQ-CIRC-001
  - 文件：`src/renderer/components/CircuitEditor.jsx`
  - 要点：「+ 元件」下拉消费 `COMPONENT_PALETTE`，选中后走已有 `applyAction` 的 add 路径（与粘贴同路径，入历史栈、可撤销）；新增后自动选中并提示可连线
  - 验收：新增元件后可立即连线；撤销回到新增前；20 步撤销回初始状态的既有能力不受影响
  - 验证：`npm run build`；`npm run dev` 走查新增/连线/撤销
  - 依赖：T4-04｜风险：中｜回滚：隐藏「+ 元件」入口

- [ ] **T4-06 电路问题清单与点击定位**（DEF-024 / REQ-CIRC-003）
  - 需求：DEF-024、REQ-CIRC-003、REQ-UX-009
  - 文件：`src/renderer/components/CircuitEditor.jsx`
  - 要点：新增纯函数 `buildIssueList(validation)` → `{kind: 'dangling'|'illegalWire'|'paramError', targetId, label, message}`；列表项点击后 `centerOn` 目标包围盒、`setSelection`、临时 `highlightIds` 高亮 1.2 s（不写入 circuit）；问题修复后列表实时更新
  - 验收：点击「3 处未接线」跳转并高亮对应元件/端口；非法连线同样可定位；高亮不污染 undo 历史
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T4-04、T4-05｜风险：中｜回滚：保留原有数量提示，移除定位入口

- [ ] **T4-07 参数校验、导入预览确认与只读变换图**（REQ-CIRC-002、004、006）
  - 需求：REQ-CIRC-002、REQ-CIRC-004、REQ-CIRC-006、REQ-UX-012
  - 文件：`src/renderer/components/CircuitEditor.jsx`；新建 `src/renderer/utils/validation.js`（`parseParams`、变比/目标量/页码校验）
  - 要点：`parseParams(text)` 返回 `{ok, value, errorAt}`，非法时不写入、不覆盖原参数并显示错误位置；导入前预览并确认覆盖，非法 JSON 不改当前图；导出文件名含题目名/时间，失败 toast；`readonly`（变换图）隐藏新增/删除/导入/导出/粘贴，保留缩放与适应
  - 验收：非法 JSON 原参数不变且有提示；导入非法 JSON 当前图不变；变换图无编辑入口，原图仍可编辑；导出文件可再次导入
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T4-05｜风险：中｜回滚：隐藏预览弹层，恢复直接导入（校验函数保留）

### 4.3 分析工作台

- [ ] **T4-08 相量图视图签名保持**（DEF-025 / REQ-CIRC-005）
  - 需求：DEF-025、REQ-CIRC-005、REQ-UX-010
  - 文件：`src/renderer/components/AnalysisDiagram.jsx`（`PhasorCanvas` 的 fit 触发）；`src/renderer/pages/AnalysisWorkbench.jsx`（传入签名字段）
  - 要点：`signature = [questionId, stepIndex, transformVersion, phasors.length, reference?.angle ?? ''].join('|')`；`lastSignatureRef` 仅签名变化才 `fit()`；缩放/平移状态留在组件内，父组件重渲染不重置；`onExpand` 弹层复用同一签名
  - 验收：缩放 → 切换指标/刷新状态 → 缩放比例与平移不变；切换题目/步骤 → 重新适应；连续切换 10 次无重置
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T3-01｜风险：中｜回滚：恢复 `[fit, ir, result]` 依赖

- [ ] **T4-09 分析结果冲突/自校验/stale 展示与长公式滚动**（REQ-CALC-005、REQ-UX-010、D7）
  - 需求：REQ-CALC-005、REQ-UX-010、REQ-DFX-025、D7
  - 文件：`src/renderer/components/AnalysisDiagram.jsx`；`src/renderer/pages/AnalysisWorkbench.jsx`
  - 要点：并列展示 `voc/isc` 与 `reqFromVi` 两组结果及冲突原因（不替用户选择）；`verification.ok === false` 显示「结果未通过自校验」警告；缓存 `analysis_version` 不一致时提示「结果由旧版本生成，建议重新计算」；长公式容器横向滚动；步骤切换不闪烁
  - 验收：冲突算例界面并列显示两种结果 + 原因；`verification` 警告可见；stale 提示出现且不删除缓存；切换 10 次步骤无闪烁
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T4-08、T1-06、T2-13｜风险：中｜回滚：隐藏新增展示区块（字段只增不减）

### 4.4 列表、导出与可观测

- [ ] **T4-10 练习历史分页加载**（DEF-027 / REQ-DFX-003）
  - 需求：DEF-027、REQ-DFX-003、REQ-UX-002
  - 文件：`src/renderer/pages/PracticeHistory.jsx`；`src/renderer/pages/PaperList.jsx`、`src/renderer/pages/ExamResult.jsx`（适配可选分页）
  - 要点：首屏 `limit = 50`，滚动加载下一页（≤300 ms）；用 `total/hasMore/badRecords`；分页失败显示错误态 + 重试；保持旧无参调用兼容
  - 验收：1000 条记录首屏 ≤800 ms（T4-17 复测）；翻页无重复/漏项；脏数据提示可见
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T2-09、T2-15｜风险：中｜回滚：`app_settings[records_page]=0` 回到全量渲染

- [ ] **T4-11 备份流式分批导出与进度事件**（DEF-027 / REQ-UX-006）
  - 需求：DEF-027、REQ-UX-006、REQ-DFX-003
  - 文件：`src/main/database.js`（新增 `exportAllDataToFile(filePath, options)`）；`main.js`（`db:exportProgress` 事件）；`preload.js`；`src/renderer/pages/Settings.jsx`（进度展示）
  - 要点：按表每批 500 行序列化并写入 `fs.createWriteStream`；每表完成推 `db:exportProgress {table, written, total}`；导出失败/取消有明确提示并清理半成品文件；保留 `exportAllData()` 供测试与旧 IPC
  - 验收：导出大库内存占用不随行数线性增长；进度事件每表至少一次；取消/失败后无残留临时文件
  - 验证：`node --test test/databaseBackup.test.js`；`npm run build`
  - 依赖：T2-03、T2-14｜风险：中｜回滚：恢复为一次 `exportAllData` 后整文件写入

- [ ] **T4-12 结构化日志、统一错误码与资产路径安全收敛**（REQ-DFX-017 / 018 / 025 / 026 / 027）
  - 需求：REQ-DFX-017、REQ-DFX-018、REQ-DFX-025、REQ-DFX-026、REQ-DFX-027
  - 文件：新建 `src/main/logger.js`、`src/shared/errorCodes.js`；`src/main/noteAssets.js`、`src/main/wrongAssets.js`（复用 `questionAssets.assetToBase64` 的拒绝规则）；`main.js`（关键路径埋点）
  - 要点：`logEvent({module, action, duration, result, code, meta})`，`meta` 经 `redact()`（Key/token/题干/答案脱敏），按天文件 + 7 天轮转 + 单文件 20 MB；`AppError{code, message, hint}` 与常用码（`DATA_IMPORT_SKIPPED`、`CALC_VOLTAGE_SOURCE_CONFLICT`、`CALC_UNRECOGNIZED_ANGLE`、`NOTE_SAVE_FAILED`、`AI_SEND_FAILED`、`BACKUP_RESTORE_INVALID`）；导入、求解、AI 请求、备份恢复四类路径写开始/结束/失败日志；附件读取扩展到笔记/错题资产，拒绝 `../`、非图片扩展、外部 host
  - 验收：日志含 `module/action/duration/result`；日志扫描无完整 Key、无题干全文、无用户答案；4 类关键路径可还原链路；笔记/错题附件四类非法输入被拒绝
  - 验证：`npm test`（`irSchema` 资产用例仍通过）；`node -e` 抽样扫描日志目录
  - 依赖：T2-04、T2-14｜风险：低（新增模块）｜回滚：关闭文件日志仅控制台，保留错误码

- [ ] **T4-13 外链白名单 `links.js` 与 `openExternal` 收敛**（REQ-DFX-019）
  - 需求：REQ-DFX-019、REQ-DFX-018
  - 文件：新建 `src/main/links.js`；`main.js`（`app:openExternal` 及其他直接 `shell.openExternal` 调用点）
  - 要点：`openExternalSafe(url)` 只允许 `https:`；`ALLOWED_HOSTS` 非空时要求主机命中；`file:`、`javascript:`、`data:` 一律拒绝并回传错误码；所有 `shell.openExternal` 调用改走该函数
  - 验收：非法协议/主机不触发系统打开且有提示；更新、分享、Obsidian 下载链接正常打开
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T2-14｜风险：低｜回滚：revert `main.js` 调用点，保留模块

### 4.5 撤销、快捷键与可访问性

- [ ] **T4-14 撤销队列与软删除（D4）**（REQ-UX-004 / DEF-027 附带）
  - 需求：REQ-UX-004、REQ-DFX-020、D4
  - 文件：新建 `src/renderer/utils/undoQueue.js`；`src/main/database.js`（删除类接口改 `deleted_at` + 查询过滤）；`src/main/studyPlan.js`（笔记删除）、`src/main/database.js`（错题/试卷删除）；`src/main/migrations.js`（新增 M006 加 `deleted_at` 可空列）；相关页面 toast
  - 要点：迁移 M006 为 `notes/wrong_questions/papers` 增可空 `deleted_at`；所有列表/统计查询加 `deleted_at IS NULL`（M004 同类查询同步核查）；删除先写 `deleted_at`，5 s 内 `undoQueue.push({label, undo})` 可恢复，超时视为完成；`app_settings[undo_delete]` 开关默认 1，关闭则硬删除
  - 验收：删除后 5 s 内撤销恢复，超时后不可见；旧数据（`deleted_at` 为空）正常可见；统计口径不包含已删除记录；关闭开关后行为回到硬删除
  - 验证：`node --test test/practiceRecords.test.js test/migrations.test.js`；`npm run build`
  - 依赖：T2-13、T3-01｜风险：高（触及所有查询）｜回滚：`undo_delete=0` 回到硬删除；`deleted_at` 列保留可空不影响旧代码

- [ ] **T4-15 快捷键注册 `useHotkeys`**（REQ-UX-005 / REQ-DFX-029）
  - 需求：REQ-UX-005、REQ-DFX-029
  - 文件：新建 `src/renderer/utils/useHotkeys.js`；`src/renderer/pages/Notes.jsx`、`src/renderer/components/AIConversation.jsx`、`src/renderer/components/CircuitEditor.jsx`（接入点）；帮助面板（`OnboardingTour.jsx` 或设置页）
  - 要点：`Ctrl+S` 保存、`Ctrl+Z/Y` 撤销重做（电路图内优先由编辑器处理）、`Ctrl+K` 搜索、`Esc` 关闭/停止；`ignoreInInput` 默认 true；判断 `event.isComposing` 与 `keyCode === 229`；快捷键清单可在帮助中查看
  - 验收：输入框内普通键不拦截；输入法组词不误触发；5 个快捷键走查通过
  - 验证：`npm run build`；`npm run dev` 走查
  - 依赖：T3-13｜风险：中｜回滚：移除注册，保留原有按钮操作

- [ ] **T4-16 空状态 CTA 接入与可访问性**（REQ-UX-003 / REQ-DFX-029）
  - 需求：REQ-UX-003、REQ-DFX-029
  - 文件：`src/renderer/components/Feedback.jsx`（`EmptyState`）；`src/renderer/pages/Library.jsx`、`WrongBook.jsx`、`Notes.jsx`、`AIHub.jsx`/`AIConversation.jsx`、`Today.jsx`；`src/renderer/styles.css`；`src/renderer/components/DialogProvider.jsx`
  - 要点：6 处空状态补原因 + 主 CTA（导入试卷/新建笔记/清除筛选/生成知识清单）；全局 `:focus-visible` 轮廓；图标按钮补 `aria-label`；弹层 `role="dialog"` + `aria-modal` + 初始焦点 + `Esc`；禁用态用 `disabled`；实测 `--muted` 小字号对比度 ≥ 4.5:1
  - 验收：6 个空状态均有 CTA 且点击到达对应流程；键盘可完成切换/发送/保存/撤销/关闭；对比度实测达标
  - 验证：`npm run build`；`npm run dev` 键盘走查 + 对比度实测记录
  - 依赖：T3-01｜风险：低｜回滚：revert 页面改动，组件保留

### 4.6 批次 4 验收

- [ ] **T4-17 性能验收与手工走查清单**（REQ-DFX-001～005、REQ-DFX-028）
  - 需求：REQ-DFX-001、REQ-DFX-002、REQ-DFX-003、REQ-DFX-004、REQ-DFX-005、REQ-DFX-028
  - 文件：`test/circuitSolver.test.js`（或新建 `test/performance.test.js`）；新建 `docs/sdd/acceptance-checklist.md`
  - 要点：内置基准：100 节点/150 元件求解循环 10 次取 P95 ≤ 300 ms；50 相量首帧 ≤ 200 ms（DevTools Performance 记录）；1000 条记录 `getPracticeRecordsPage({limit:50})` ≤ 800 ms；页面切换 10 次 P95 ≤ 300 ms；冷启动 ≤ 3 s（不含 MinerU/AI）；走查清单 8 组（空状态 CTA、错误态、破坏性操作、快捷键、视图保持、电路编辑器定位、长任务取消、性能）
  - 验收：性能指标达标或记录偏差原因与后续计划；走查清单逐项打勾并保留截图/记录；`npm test` 全绿
  - 验证：`npm test`；`npm run build`；`npm run dev` 手工走查
  - 依赖：批次 1～4 全部任务｜风险：低｜回滚：无（仅验收产物）

---

## 5. 依赖关系与并行执行建议

### 5.1 批次间依赖

| 批次 | 依赖 | 说明 |
|---|---|---|
| 批次 1 计算正确性 | 无 | 与批次 2 可完全并行；仅 T1-14 修改 `package.json` |
| 批次 2 数据与备份 | 无（与批次 1 并行） | `backupSchema` / `settingsSecrets` / `migrations` 是批次 3、4 的前置 |
| 批次 3 主流程可靠性 | 批次 2（T2-14 IPC、T2-13 迁移、T2-10 记录写） | `note:saveBatch`、`syncWarning`、取消/加载错误态均依赖 IPC 扩展 |
| 批次 4 体验与 DFX | 批次 2 + 批次 3（T3-01 反馈组件、T3-04 清单保存） | 分析工作台消费 T1-06/T2-13 的新字段 |

### 5.2 批次内并行分组

| 并行组 | 任务 | 说明 |
|---|---|---|
| A1 直流求解 | T1-02 → T1-03 → T1-04 → T1-05 → T1-06 | 同一文件 `circuitSolver.js`，必须串行 |
| A2 相量求解 | T1-07 → T1-08 | 同一文件 `phasorSolver.js`，与 A1/A3 并行 |
| A3 电力系统 | T1-09 → T1-10 → T1-11 → T1-12 | 同一文件 `powerTransforms.js`，与 A1/A2 并行 |
| A0 汇合 | T1-01 → (A1/A2/A3) → T1-13 → T1-14 | 测试基座先行，版本常量与脚本收尾 |
| B1 备份主链 | T2-01 → T2-02 → T2-03 → T2-05 → T2-06 → T2-07 | `database.js` 串行；T2-04 可与 T2-05 并行（不同文件为主） |
| B2 独立写路径 | T2-08、T2-09 → T2-10、T2-11、T2-12 | 均改 `database.js`，需与 B1 串行排队，但可与批次 1 并行 |
| B3 迁移与 IPC | T2-13 → T2-14 → T2-15 | 依赖 B1/B2 的表结构稳定 |
| B4 界面与测试 | T2-16（依赖 B1/B2/T2-12）、T2-17、T2-18 | 可与实现并行编写，最后统一跑绿 |
| C1 笔记线 | T3-02 → (T3-03、T3-04) → T3-11 → T3-12 | `studyPlan.js` 串行；T3-11 依赖 T3-02 |
| C2 待办线 | T3-05 → T3-06 | `studyPlan.js` + `database.js`，与 C1 的 `studyPlan` 改动需排队 |
| C3 AI 线 | T3-07 → T3-08 → T3-10；T3-09 可并行 | `AIConversation.jsx` 串行，T3-09 复用 T3-01 |
| C4 页面与测试 | T3-13（依赖 T3-01/02）、T3-14 | 与 C1/C3 并行 |
| D1 清单与搜索 | T4-01 → T4-02；T4-03 并行 | 均改 `knowledgeInventory.js`/`studyPlan.js`，注意排队 |
| D2 电路编辑器 | T4-04 → (T4-05 → T4-06、T4-07) | 共享 `CircuitEditor.jsx`，串行 |
| D3 分析工作台 | T4-08 → T4-09 | 同一组件文件，串行 |
| D4 列表与导出 | T4-10、T4-11 并行 | 不同文件 |
| D5 观测与安全 | T4-12、T4-13 并行 | 新增模块为主 |
| D6 交互与可访问 | T4-14 → T4-15 → T4-16 | T4-14 触及全局查询，需先完成 |
| D7 收尾 | T4-17 | 依赖全部 |

### 5.3 同文件冲突提示（排期时必须串行）

| 文件 | 涉及任务 |
|---|---|
| `src/shared/plugins/circuitSolver.js` | T1-02、T1-03、T1-04、T1-05、T1-06 |
| `src/shared/plugins/phasorSolver.js` | T1-07、T1-08 |
| `src/shared/plugins/powerTransforms.js` | T1-09、T1-10、T1-11、T1-12 |
| `src/main/database.js` | T2-01、T2-03、T2-05、T2-06、T2-07、T2-08、T2-09、T2-10、T2-11、T2-12、T2-15、T3-06、T4-11、T4-14 |
| `src/main/studyPlan.js` | T2-07 相关读取、T3-02、T3-03、T3-05、T3-11、T4-03、T4-14 |
| `main.js` / `preload.js` | T2-13、T2-14、T3-03、T3-10、T3-11、T4-02、T4-11、T4-12、T4-13 |
| `src/renderer/components/AIConversation.jsx` | T3-08、T3-09、T3-10、T4-16 |
| `src/renderer/pages/Notes.jsx` | T3-03、T3-13、T4-03、T4-15、T4-16 |
| `src/renderer/components/CircuitEditor.jsx` | T4-05、T4-06、T4-07、T4-15 |
| `src/main/knowledgeInventory.js` | T3-04、T4-01、T4-02 |

---

## 6. 需求与缺陷覆盖对照

### 6.1 缺陷覆盖

| 缺陷 | 任务 | 缺陷 | 任务 |
|---|---|---|---|
| DEF-001 | T1-02 | DEF-015 | T2-10 |
| DEF-002 | T2-03、T2-05 | DEF-016 | T4-01 |
| DEF-003 | T2-03、T2-05 | DEF-017 | T1-05 |
| DEF-004 | T2-05、T2-06 | DEF-018 | T1-09 |
| DEF-005 | T3-02、T3-04 | DEF-019 | T1-10 |
| DEF-006 | T2-04、T2-16 | DEF-020 | T3-09 |
| DEF-007 | T2-08 | DEF-021 | T3-10 |
| DEF-008 | T1-07 | DEF-022 | T3-11、T3-12 |
| DEF-009 | T1-04 | DEF-023 | T3-13 |
| DEF-010 | T2-09、T2-15 | DEF-024 | T4-05、T4-06、T4-07 |
| DEF-011 | T3-13 | DEF-025 | T4-08 |
| DEF-012 | T3-07、T3-08 | DEF-026 | T1-11 |
| DEF-013 | T3-05 | DEF-027 | T2-09、T4-10、T4-11 |
| DEF-014 | T2-11 | — | — |

### 6.2 需求覆盖

| 需求组 | 任务 |
|---|---|
| REQ-DATA-001～012 | 001/002 T2-03、T2-17；003 T2-05；004 T2-06；005 T2-04、T2-16；006 T2-08；007 T2-09、T2-15；008 T2-11；009 T2-08、T2-16；010 T2-13、T2-18；011 T2-07、T2-17；012 T2-12、T2-16 |
| REQ-PRAC-001～008 | 001 T2-10；002 T3-06；003 T3-05；004 存量 + T2-07 孤儿快照；005 存量（T2-18 回归）；006 T2-09、T2-18；007 存量（T2-17 回归）；008 T2-05、T3-06、T3-11 |
| REQ-CALC-001～012 | 001 T1-02；002 T1-03；003 T1-04；004 T1-05；005 T1-06、T4-09；006/007 T1-07；008 T1-08；009 T1-09（回归）；010 T1-09；011 T1-10；012 T1-12 |
| REQ-AI-001～008 | 001/002/003 T3-07、T3-08；004 T3-10；005 T3-09；006 T3-11、T3-12；007 T3-12；008 存量（T4-17 走查回归） |
| REQ-NOTE-001～008 | 001 T3-02；002/003/004 T3-13；005 T3-04；006/007 T4-01；008 T4-03 |
| REQ-CIRC-001～008 | 001 存量（T4-05 回归）；002 T4-04、T4-07；003 T4-06；004 T4-07；005 T4-08；006 T4-07；007 T1-11、T4-09；008 T4-09、T4-17 |
| REQ-UX-001～012 | 001 T3-01、T4-16；002 T3-01、T2-15、T3-09；003 T4-16；004 T4-14；005 T4-15；006 T4-02、T4-11；007 T3-08；008 T3-13；009 T4-05、T4-06、T4-07；010 T4-08、T4-09；011 T2-16、T4-11；012 T4-07、T4-15 |
| REQ-DFX-001～029 | 001/002/004/005 T4-17；003 T2-09、T4-10、T4-11；006 T3-08；007 T4-02；008 T2-05、T3-06、T3-11；009 T2-08、T2-13；010 T2-08；011 T3-01、T3-09、T2-15；012 T3-11、T3-12、T4-14；013 T3-06；014 T3-03；015 T2-07；016 T2-03、T2-05、T2-06；017 T2-04、T4-12；018 T4-12；019 T4-13；020 T2-16、T3-13、T4-14；021 T2-07；022 T1-11、T4-04；023 T2-13；024 T2-01、T4-17；025 T4-12、T4-09；026 T4-12；027 T4-12、T4-11；028 全部测试任务（T1-01/14、T2-01/17/18、T3-14、T4-17）；029 T4-15、T4-16 |

---

## 7. 批次回归门槛汇总

| 批次 | 结束时必须满足 |
|---|---|
| 批次 1 | 现有 33 项全绿；新增 `circuitSolver` / `phasorSolver` / `powerTransformsEdge` 测试全绿；`npm test` 改为目录 glob 后项数 ≥ 33 + 新增；`npm run build` 通过 |
| 批次 2 | 批次 1 门槛 + 现有 33 项全绿；`databaseBackup` / `practiceRecords` / `migrations` 测试全绿；round-trip 8 类用例全绿；WAL 恢复注入用例通过；`npm run build` 通过 |
| 批次 3 | 批次 2 门槛 + 现有 33 项全绿；`notes` / `chatSendMachine` 测试全绿；DEF-013 相关用例转绿；AI 发送/取消/图片失败/加载失败/笔记保存失败 5 场景手工走查通过；`npm run build` 通过 |
| 批次 4 | 批次 3 门槛 + 全量 `npm test` 全绿；`docs/sdd/acceptance-checklist.md` 8 组走查全通过；性能指标（求解 P95 ≤300 ms、相量首帧 ≤200 ms、1000 条首屏 ≤800 ms、切换 P95 ≤300 ms、冷启动 ≤3 s）达标或登记偏差原因 |