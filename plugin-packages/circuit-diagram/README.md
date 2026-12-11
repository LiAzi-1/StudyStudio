# 电路图绘制（circuit-diagram）

- 插件类别：电路图绘制类
- 上线状态：本期上线
- 引擎：`circuit`、`one-line`、`powerSystem`
- 承接原「电气类分析插件」的 F1–F5：电路网络、单线图、电力系统接线与等值变换
- 不负责：相量图/电机定性轨迹（电机学图示）、数字电子、自控框图

## 发布

1. 独立仓库：`LiAzi-1/studystudio-plugin-circuit-diagram`
2. 发布包固定为 `plugin.zip`，包根包含 `plugin.json` 与 `data/`
3. 发布流水线必须把 `checksum.value` 替换为 `plugin.zip` 的真实 SHA-256（64 位小写十六进制）
4. 最低应用版本：`0.8.0`

## 安装

应用内通过「插件管理 → 安装插件」从白名单仓库安装；安装后落在 `D:\StudyStudio\plugins\circuit-diagram`。