# 移动端与桌面端互通方案

> 版本：v0.1（方案稿，待评审后进入实现）
> 结论：首版采用 **A 路线「局域网直连 PWA」**，数据单源在桌面端 SQLite，移动端复用前端子集；后续按 M2 离线、M3 跨网络演进。

---

## 1. 目标与范围

### 1.1 目标
- 手机/平板可在同一局域网内访问桌面端的学习数据，完成背卡、观看、跟打、小测等核心学习动作。
- 移动端产生的练习记录、复习结果能回到桌面端同一份数据库，桌面端新增的卡片/试卷能在移动端看到。
- 不引入多副本，避免同步冲突；为后续离线与跨网络同步保留演进空间。

### 1.2 本期范围（M1）
- 英语学习：卡片列表、观看页、跟打、小测、练习记录写入。
- 只读为主 + 轻量写入（练习记录、复习结果）。
- 通过扫码配对打开移动端页面。

### 1.3 明确不做（M1）
- 不做公网访问、不做账号体系、不做 OCR/导入管理。
- 不做移动端独立数据库、不做离线队列（放 M2）。
- 不改动桌面端既有的试卷/笔记/AI 主流程。

---

## 2. 现状盘点（仓库实测）

| 维度 | 事实 | 依据 |
|---|---|---|
| 架构 | Electron 30 + React 18 + Vite 5，纯 JS/JSX，纯 CSS（无 TS/Tailwind） | `package.json:56-60`、`vite.config.js` |
| 进程 | `main.js` 平铺 314 个 `ipcMain.handle`；`preload.js` 暴露 `window.openexam.*` | `main.js`、`preload.js` |
| 数据 | better-sqlite3 + WAL；主库 `<userData>/openexam.db`（默认 `D:\StudyStudio\data`）；插件库 `<pluginRoot>/<id>/data/*.db` | `src/main/database.js:418-515`、`src/main/storage/layout.js` |
| 迁移 | `schema_migrations` + `user_version`，M001–M006；M006 已建 `sync_cursors / migration_batches / migration_items` | `src/main/migrations.js:168-203` |
| 既有同步 | `storage/sync.js`：白名单表 → 每设备 JSON 快照 + sha256，按主键合并，冲突写 `conflicts/`，硬排除 `app_settings/import_staging/analysis_cache`，AI 会话脱敏 | `src/main/storage/sync.js:21-301` |
| 既有局域网能力 | `phoneUpload.js`：`http.createServer` 监听 `0.0.0.0:39876`、私网校验、一次性 token 轮换、二维码、10 分钟 TTL | `src/main/phoneUpload.js:18-130,398-460` |
| 设备标识 | `device_id`（UUID）已持久化 | `src/main/storage/config.js:196-204` |
| 响应式 | 20+ 处 `@media`（1280→560px），桌面优先，非 mobile-first | `src/renderer/styles.css` |

**可复用地基**：`phoneUpload` 的「HTTP + 私网校验 + token 轮换 + 二维码 + TTL」模式可直接套用；`sync.js` 的白名单/脱敏/冲突副本机制为 M3 预留。

---

## 3. 参考项目与取舍

| 参考 | 协议/思路 | 是否采用 | 取舍理由 |
|---|---|---|---|
| **Anki** (AGPL-3.0) | 复习事件 append-only，服务端权威合并 | 借思路，不用代码 | 协议重、AGPL 传染；仅借“复习记录 append + 合并不回退进度” |
| **Obsidian / remotely-save** (MIT) | 文件级同步根（WebDAV/S3/OneDrive），冲突靠副本 | 采用（M3） | 与现有 `sync.js` 同思路，改动最小、可离线 |
| **TypeWords** (GPL-3.0) | Web 学习工具、极简交互 | 借形态 | 仅借 PWA/移动端交互观感，不引协议 |
| **Capacitor** (MIT) | Web→iOS/Android 壳，复用 React | 备选（长期） | 复用前端但有 Node/better-sqlite3 不可用问题，成本中高 |
| **cr-sqlite** (Apache-2.0) | SQLite CRDT 扩展，多端自动合并 | 暂缓（M3 评估） | 理想但需引入 C 扩展、改数据层大 |
| **PouchDB/CouchDB replication** (Apache-2.0) | 成熟双向复制+冲突 | 不采用 | 要换存储引擎，不兼容 better-sqlite3 |
| **WebDAV（坚果云/Nextcloud）** | 同步根载体 | 采用（M3） | 移动端可写、跨网络，载体成熟 |

> 结构判断来自仓库文件实测；互通方案参考上述开源实现的设计思想，不引入其代码。

---

## 4. 路线选型

| 路线 | 架构 | 优点 | 缺点 | 适用场景 |
|---|---|---|---|---|
| **A. 局域网直连（PWA）** ✅ | 桌面起 HTTP 网关，手机扫码打开前端子集，数据单源在桌面 SQLite | 零冲突、复用 `phoneUpload` 地基、改动最小、最快见效 | 需同 WiFi 且桌面开机 | 在家/宿舍学习，主要背卡/跟打/小测 |
| B. 云服务端同步 | 自建/Serverless 后端做权威库，双端拉推 | 随时随地、多端实时 | 需服务器/账号体系/冲突解决，成本最高 | 长期产品化 |
| C. 同步根文件同步 | 沿用 `sync.js` 快照 + WebDAV/云盘 | 离线可用、复用现有同步、跨网络 | 最终一致、冲突人工、移动端需读写 SQLite/文件 | 轻度更新、能接受非实时 |
| D. Capacitor 原生壳 | 前端打包 App，内嵌 SQLite，独立同步 | 体验最好、可上架 | 需替换 Node/better-sqlite3 依赖，改动最大 | 长期 |

**选型：A（M1）→ A+离线（M2）→ 增量同步（M3）**。理由是当前代码已具备 LAN+QR+token 与设备标识两块地基，学习场景碎片化、写入量小，单源即可满足；后续再按需升级为离线/跨网络。

---

## 5. M1 局域网直连详细设计

### 5.1 总体架构

```
手机浏览器 ── HTTP(私网) ──► 桌面主进程 interop/server.js（HTTP 网关）
                                  │  鉴权(配对码+token)、私网校验、静态托管
                                  ▼
                          共享数据访问层（抽自现有 DAL）
                                  ▼
                          better-sqlite3 主库 openexam.db
                                  ▲
桌面渲染进程 ◄── IPC(interop:*) ───┘  （开启/关闭/状态/二维码）
```

- **数据单源**：移动端所有读写经网关落到桌面同一份 SQLite，无副本、无冲突。
- **前端复用**：移动端页面为渲染层同一 Vite 产物的子集（hash 路由 `#mobile`），共享组件与样式。
- **与 `phoneUpload` 并行独立**：复用其模式但独立端口/生命周期，避免互相影响。

### 5.2 新增 / 改动模块清单

| 模块 | 类型 | 说明 |
|---|---|---|
| `src/main/interop/server.js` | 新增 | HTTP 网关：路由、鉴权、静态托管、请求日志 |
| `src/main/interop/pairing.js` | 新增 | 6 位配对码生成/校验、token 签发与轮换、TTL |
| `src/main/interop/router.js` | 新增 | `/api/v1` 路由与统一错误码 |
| `src/main/interop/handlers/*.js` | 新增 | 按域拆分：english / practice / cards / health |
| `src/main/interop/static.js` | 新增 | 托管 `dist/` 前端产物（只读、CSP） |
| `src/main/english/*`（DAL 抽层） | 改动 | 抽出不依赖 BrowserWindow 的内部函数供网关复用 |
| `main.js` | 改动 | 注册 `interop:start/stop/status/qrcode` IPC；`whenReady` 初始化 |
| `preload.js` | 改动 | 暴露 `window.openexam.interop.*` |
| `src/renderer/mobile/*` | 新增 | 移动端入口与页面（观看/跟打/小测/卡片列表） |
| `src/renderer/main.jsx` | 改动 | 识别 `#mobile` 渲染移动端根 |
| `src/renderer/pages/Settings.jsx` | 改动 | “存储与同步”下加“移动端互通”开关 + 二维码 |
| `src/renderer/styles.css` 或新 `mobile.css` | 改动 | 移动端 mobile-first 样式 |

### 5.3 HTTP API 契约（`/api/v1`）

| 方法 | 路径 | 请求 | 响应 | 说明 |
|---|---|---|---|---|
| GET | `/ping` | — | `{app, version, schemaVersion, deviceId}` | 连通性与版本探测（无需 token） |
| GET | `/health` | — | `{ok, uptime}` | 健康检查 |
| POST | `/pair` | `{code}` | `{token, expiresAt}` | 配对码换 token |
| GET | `/decks` | — | `{decks:[...]}` | 词库/分类列表 |
| GET | `/cards` | `?deckId=&cursor=&limit=100` | `{items:[...], nextCursor, hasMore}` | 卡片分页 |
| GET | `/cards/:id` | — | `{card, examples, phonetics}` | 单卡详情 |
| POST | `/practice/records` | `{records:[...]}` | `{applied, rejected:[...]}` | 练习记录批量写入（幂等） |
| POST | `/reviews` | `{reviews:[...]}` | `{applied, rejected:[...]}` | 复习结果写入（FSRS） |
| GET | `/paper/:id` | — | `{paper}` | 试卷只读（可选） |

- 统一错误体：`{ok:false, code, message, retryable}`，沿用 `E_` 前缀风格。
- 所有写接口按客户端生成的 `uuid` 幂等去重（重复提交不重复入库）。

### 5.4 鉴权与配对

1. 桌面端点“开始互通”：生成 6 位配对码（TTL 2 分钟）+ 随机 token（TTL 24h），起 HTTP 服务，二维码编码 `http://<lan-ip>:<port>/#mobile?pair=<code>`。
2. 手机打开页面后 `POST /pair` 用码换 token，token 存移动端 `sessionStorage`。
3. 后续请求带 `Authorization: Bearer <token>`。
4. 只接受私有网段请求（复用 `phoneUpload.isPrivateAddress`）；越界返回 403。
5. 桌面端“关闭互通”立即销毁 session，token 作废。

### 5.5 数据模型（M1 只读 + 写入不改表；M2/M3 才补列）

- M1 复用现有表，不新增结构：读 `translation_cards / translation_decks / paper_*`，写 `practice_records / translation_reviews`。
- 幂等键：写接口以客户端 `uuid` 作为记录主键或去重键。
- 预留（M2/M3 需要，M1 不做迁移）：双向写表补 `updated_at TEXT`、`deleted_at TEXT`、`rev INTEGER`；`sync_cursors` 扩展为每表游标（`object_type` 已支持）。

### 5.6 冲突与合并策略（M1 单源无冲突；以下为 M2/M3 预案）

- 事件型（`practice_records`、`translation_reviews`、`paper_practice_records`）：**append-only，uuid 主键，union 合并**。
- 学习状态型（卡片 FSRS `due/interval/stability/difficulty`、错题复习字段）：**取复习时间更晚者，禁止进度回退**。
- 内容型（卡片释义/例句、`notes`、`papers`）：**LWW（按 `updated_at`）+ `conflicts/` 副本**（沿用 `sync.js`）。
- 删除：软删 `deleted_at` 墓碑同步，物理清理延后（如 30 天）。

### 5.7 边界情况处理

| 场景 | 处理 |
|---|---|
| 二维码/配对码过期 | 页面提示“已失效”，桌面端重新生成；移动端可手输 6 位码 |
| IP 不通 / 跨网段 | 提示“请与电脑连同一 WiFi、关闭 VPN、放行防火墙” |
| 端口占用 | 首选 39877，占用则回退随机端口（沿用 `phoneUpload.listen` 逻辑） |
| 断网 / 手机休眠 | M1 直接报错并提示重试；写入失败前端保留待重试（M2 做持久队列） |
| 数据量过大 | 列表分页 `limit≤100`；不一次性全量下发 |
| schema 版本不匹配 | `/ping` 返回 `schemaVersion`，移动端不支持则只读并提示升级 |
| 半写失败 | 批量写接口单事务，失败整批回滚，返回 `retryable` |
| 重复提交 | 客户端 uuid 幂等去重 |
| 时区 / 时钟 | M1 写入用桌面端 `Date.now()` 记录，不信任手机时钟 |

### 5.8 安全红线

- 网关**硬排除** `app_settings`（含 `ai_settings` 明文 Key）、`import_staging`、`question_analysis_cache`，沿用 `sync.js` 的 `SECRET_PATTERNS/HARD_EXCLUDED`。
- 仅私网可达；token 短期有效、关闭即失效；静态资源设 CSP，禁止内联脚本。
- 日志不打印 token、路径中的敏感串。

### 5.9 移动端前端形态

- 复用观看页/跟打/小测组件，剥离桌面侧栏与多窗口逻辑。
- mobile-first 布局：单列、底部操作区吸底、字号放大、触控热区 ≥44px。
- 顶部显示当前词库与进度；跟随已有 `data-theme` 主题变量。

---

## 6. M2 PWA 离线

- Service Worker 缓存前端壳与静态资源，支持“添加到主屏”。
- IndexedDB 缓存卡片只读快照；断网可浏览/自测。
- 写操作进本地队列（IndexedDB），联网后指数退避回放；依赖 uuid 幂等 + `seq` 校验。
- 明确“离线副本”与桌面单源的关系：恢复后以桌面为主合并，冲突按 5.6 处理。

---

## 7. M3 跨网络同步

- 抽象 `Transport`（LAN / WebDAV / 自建服务端），移动端与桌面端共用同步逻辑。
- 把 `sync.js` 整包快照升级为**增量**（扩展现有 `sync_cursors`，基于 `updated_at/seq` 拉取变更）。
- 引入混合逻辑时钟（HLC）或服务端 seq，解决时钟漂移与回环。
- 冲突并发增大时，评估 cr-sqlite 或自建权威服务端（B 路线）。

---

## 8. 分期任务清单（供评审/排期）

**M1**
- T-M1-01 抽英语学习/练习记录 DAL 为不依赖 BrowserWindow 的内部函数（含单测）。
- T-M1-02 实现 `interop/pairing.js`：配对码、token、TTL、轮换。
- T-M1-03 实现 `interop/server.js` + `router.js`：`/ping /health /pair`、私网校验、统一错误码。
- T-M1-04 实现 `/decks /cards /cards/:id` 只读接口。
- T-M1-05 实现 `/practice/records /reviews` 写入接口（单事务 + uuid 幂等）。
- T-M1-06 `main.js`/`preload.js` 接入 `interop:start/stop/status/qrcode`。
- T-M1-07 设置页“移动端互通”开关 + 二维码（复用 `qrcode-generator`）。
- T-M1-08 新增 `#mobile` 入口与观看/跟打/小测/列表页，mobile-first 样式。
- T-M1-09 网关静态托管 `dist/` + CSP。
- T-M1-10 冒烟：真机扫码 → 学习 → 记录回桌面可见。

**M2**
- T-M2-01 Service Worker + manifest；T-M2-02 IndexedDB 卡片快照；T-M2-03 离线写队列与回放；T-M2-04 断网 UI。

**M3**
- T-M3-01 `Transport` 抽象；T-M3-02 增量同步（`sync_cursors`）；T-M3-03 HLC/seq；T-M3-04 WebDAV 载体；T-M3-05 冲突策略落地与冲突查看 UI。

---

## 9. 验收标准

- 手机与桌面同一 WiFi，扫码即可进入移动端学习页。
- 观看/跟打/小测可正常使用，练习记录与复习结果在桌面端可见且不重复。
- 关闭互通后 token 立即失效，非私网请求被 403 拒绝。
- 网关不暴露 `ai_settings` 等敏感数据。
- `npm run build` 通过、`npm run test:unit` 全绿。

---

## 10. 风险与开放问题

| 风险/问题 | 说明 | 建议 |
|---|---|---|
| 需桌面常开同网段 | A 路线不是“随时随地” | 明确为 M1 定位；跨网络放 M3 |
| `main.js` 314 handler 抽 DAL | 易误伤既有流程 | 只抽英语学习/练习记录相关，加单测护栏 |
| 前端桌面优先 CSS | 移动端需重排 | 新增 mobile.css，避免大改 styles.css |
| better-sqlite3 原生模块 | 无法进 Capacitor 壳 | D 路线需换 op-sqlite/sql.js，暂不做 |
| 安全（明文 Key） | 现 Key 明文存 `app_settings` | 网关硬排除；长期考虑系统钥匙串 |
| 二维码有效期 | 2 分钟可能不够 | 可配 2–10 分钟，或支持手输码 |

---

> 下一步：评审本稿后，按 M1 任务清单 T-M1-01～10 分批实现；每批交付前跑 `npm run build` 与 `npm run test:unit`。