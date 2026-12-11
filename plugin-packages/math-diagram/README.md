# 考研数学图示（math-diagram）

把考研数学题干转成结构化 2D 图示，并在本机完成确定性计算。插件包是声明式的：只有清单与提示词，没有可执行代码；引擎与渲染组件随 StudyStudio 主应用发布。

## 覆盖范围（M1）

- `function`：函数图像、定义域、渐近线、间断点、单调性、极值、凹凸、拐点
- `limit`：单侧/双侧极限、无穷小阶比较
- `derivative`：切线、法线、曲率圆、极值/拐点标注
- `integral`：定积分面积、变上限积分、旋转体、弧长、反常积分
- `series`：部分和、收敛区间、幂级数收敛半径
- `ode`：一阶方程方向场、积分曲线

后续阶段：`region2d`（M2）、`region3d` / `space`（M3）、`linear` / `probability`（M4）。这些 mode 在本期会返回 `E_MATH_FEATURE_OUT_OF_SCOPE`。

## 目录结构

```
math-diagram/
├── plugin.json
├── README.md
└── data/            # 插件私有数据，运行期只写这里
```

## 分发

- 随主应用 `plugin-packages/` 分发，首次打开插件管理页自动导入并启用。
- GitHub Release：`updateSource` 指向 `plugin.zip`，下载后按 `checksum.sha256` 校验。

> **发布前必须把 `checksum.value` 替换为 `plugin.zip` 的真实 SHA-256**。当前 64 个 `0` 是开发期占位符，未替换不得发布。

## 能力

`input:read` / `ai:extract` / `compute:local` / `diagram:render` / `ai:solve` / `ai:explain`。不申请文件、网络或执行权限。

## 依赖与许可

- `mathjs`：Apache-2.0，表达式解析、求值、求导、化简
- `mafs`：MIT，2D 交互绘图
- `katex`：MIT，公式渲染