# 电机学图示（electrical-machines-diagram）

- 插件类别：电机学图示类
- 上线状态：本期上线
- 引擎：`phasor`（given + qualitative）
- 承接原「电气类分析插件」的 F6、F7：给定数值相量图、电机定性相量轨迹
- 不负责：电路网络、单线图、电力系统稳态（电路图绘制类）、数字电子、自控框图

## 发布

1. 独立仓库：`LiAzi-1/studystudio-plugin-electrical-machines-diagram`
2. 发布包固定为 `plugin.zip`，包根包含 `plugin.json` 与 `data/`
3. 发布流水线必须把 `checksum.value` 替换为 `plugin.zip` 的真实 SHA-256（64 位小写十六进制）
4. 最低应用版本：`0.8.0`

## 安装

应用内通过「插件管理 → 安装插件」从白名单仓库安装；安装后落在 `D:\StudyStudio\plugins\electrical-machines-diagram`。