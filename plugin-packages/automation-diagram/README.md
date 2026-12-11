# 自动控制原理绘图

StudyStudio 的学科分析插件，覆盖：

- 方框图 / 信号流图：节点、求和点、引出点、反馈回路，串联 / 并联 / 反馈化简与梅森增益；
- 伯德图：幅频（dB）与相频，穿越频率、相位裕度、增益裕度；
- 奈奎斯特图：正频率段与镜像段、临界点 (-1, j0)、绕数与 Z = P + N；
- 根轨迹：K 从 0 增大的闭环极点轨迹、分离点、虚轴穿越与临界增益；
- 阶跃响应：状态空间 + RK4，超调量、峰值时间、调节时间与稳态误差；
- 零极点图：复平面零点 ×、极点 ○，重数与零极点对消标记。

## 分发方式

- 随包分发：本目录经 `plugin-packages/` 随应用发布，首次打开插件管理页时由 `autoImportPlugins()` 自动导入到插件根目录；
- 升级：通过 GitHub Release（`checkUpdates` / `installFromRepo`）按 `updateSource` 校验 SHA-256 后更新；
- 本插件**不提供** `plugins/automation-diagram/` 随包模板，也不参与内置播种与 `updateBundled()`；`RETIRED_BUNDLED_IDS` 中的同名 ID 保持原语义；
- 首次导入后注册表 `origin` 记为 `imported`（手动放入插件目录则为 `user`）。

## 目录

```text
automation-diagram/
├─ plugin.json
├─ README.md
└─ data/            # 插件私有数据（运行期只写这里）
```

## 能力

`input:read`、`ai:extract`、`compute:local`、`diagram:render`、`ai:solve`、`ai:explain`。
不读取题库、笔记或其他插件数据；所有数值由本地纯函数计算，AI 只负责读题转写与讲解。