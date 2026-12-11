'use strict';
/**
 * 英语学习插件错误码。
 *
 * 约定：错误码对外稳定（页面直接展示 code），文案与建议可迭代。
 * M0 只登记插件安装、数据结构、目录可写三类；其余错误码随里程碑补齐。
 */

const CODES = {
  'E-PLUGIN-001': {
    message: '缺少插件清单文件（plugin.json）',
    suggestion: '点击「一键补全清单」从随包模板恢复，无需重新安装。',
  },
  'E-PLUGIN-002': {
    message: '插件清单无法解析',
    suggestion: '清单 JSON 格式损坏，请从随包模板重新补全。',
  },
  'E-PLUGIN-003': {
    message: '插件清单的 id 与目录名不一致',
    suggestion: '安装目录名必须为 english-learning。',
  },
  'E-SCHEMA-001': {
    message: '插件数据库为空（无任何数据表）',
    suggestion: '点击「重建数据结构」，原文件会自动留存副本。',
  },
  'E-SCHEMA-002': {
    message: '插件数据库结构不完整',
    suggestion: '重建数据结构，或从 backups/ 恢复最近一次备份。',
  },
  'E-SCHEMA-003': {
    message: '插件数据库无法打开',
    suggestion: '确认文件未被其他进程占用；必要时恢复备份。',
  },
  'E-DIR-001': {
    message: '插件数据目录不可写',
    suggestion: '检查目录权限，或在「设置 → 存储」改到有写权限的插件目录。',
  },
  'E-DOCTOR-001': {
    message: '目标文件已存在，拒绝覆盖',
    suggestion: '如需覆盖，请先手动备份并删除目标文件。',
  },
  'E-CONFIRM-REQUIRED': {
    message: '该操作需要显式确认',
    suggestion: '请确认风险后再执行。',
  },
  'E-PRAC-001': { message: '该卡片没有可跟打的考点词组', suggestion: '请先转换或改用默写。' },
  'E-PRAC-002': { message: '未知练习题型', suggestion: '请刷新页面后重试。' },
  'E-PRAC-003': { message: '练习输入为空', suggestion: '请先输入内容再提交。' },
  'E-PRAC-004': { message: '该卡片今日自测次数已达上限', suggestion: '明天再练，或改用跟打。' },
  'E-PRAC-005': { message: '当前卡片不足以生成自测题', suggestion: '可先补充同词库卡片，或改用跟打。' },
  'E-PRAC-006': { message: '练习会话已结束', suggestion: '重新开始一次练习。' },
  'E-PRAC-007': { message: '存在未完成的复习卡次', suggestion: '请先完成或放弃本次复习。' },
  'E-PRAC-008': { message: '练习记录写入失败', suggestion: '请重试；数据不会影响复习调度。' },
  'E-PRAC-009': { message: '练习会话不存在', suggestion: '重新打开练习。' },
  'E-TPL-001': { message: '模板字段不合法', suggestion: '检查字段名与题型开关。' },
  'E-TPL-002': { message: '模板不存在', suggestion: '刷新模板列表后重试。' },
  'E-TPL-003': { message: '内置模板不可修改', suggestion: '复制一份自定义模板再改。' },
  'E-TPL-004': { message: '模板套用预览已失效', suggestion: '重新预览后再确认。' },
  'E-TPL-005': { message: '模板回滚窗口已过期', suggestion: '超过 7 天不可回滚。' },
  'E-TPL-006': { message: '模板套用失败已回滚', suggestion: '请重试或联系支持。' },
  'E-REV-101': { message: '改判窗口已过期（超过 24 小时）', suggestion: '仅可在复习后 24 小时内改判。' },
  'E-REV-102': { message: '改判次数已达上限（2 次）', suggestion: '如需调整请在下次复习时重新作答。' },
  'E-REV-103': { message: '该记录不可改判', suggestion: '只有带自动档快照的记录可改判。' },
  'E-REV-104': { message: '改判值不合法', suggestion: '改判只能是 1~4 档。' },
  'E-REV-105': { message: '撤回失败：没有可撤回的改判', suggestion: '刷新后重试。' },
  'E-TREE-001': { message: '关系树数据不足', suggestion: '导入更多同词库卡片后再看。' },
  'E-TREE-002': { message: '关系树计算超时', suggestion: '请缩小到单个词库或稍后重试。' },
  'E-BREAK-001': { message: '例句过长，无法拆解', suggestion: '仅拆解 400 字符以内的例句。' },
  'E-BREAK-002': { message: '拆分服务不可用', suggestion: '未配置 AI 时使用规则分块。' },
  'E-BREAK-003': { message: '拆解配额已用完', suggestion: '今日 AI 拆解已达上限，明天再试。' },
  'E-PAPER-101': { message: '试卷导入失败', suggestion: '确认文件未损坏后重试。', retryable: true },
  'E-PAPER-102': { message: '不支持的试卷格式', suggestion: '请选择 PDF、Word(.docx) 或 TXT。' },
  'E-PAPER-103': { message: '试卷无可用文字（可能是扫描版）', suggestion: '请先 OCR 或换一份可复制文字的试卷。' },
  'E-PAPER-104': { message: '试卷文件过大', suggestion: '拆分试卷后分批导入。' },
  'E-PAPER-201': { message: '试卷信息提取失败', suggestion: '可仅保留阅读区，或稍后重试。', retryable: true },
  'E-PAPER-202': { message: '分区置信度较低', suggestion: '请人工确认分区后再开始阅读。' },
  'E-PAPER-203': { message: '试卷提取不完整', suggestion: '到提取报告里查看待确认段落。' },
  'E-PAPER-301': { message: '段落不存在或已被删除', suggestion: '刷新试卷后重试。' },
  'E-PAPER-302': { message: '选区超出段落范围', suggestion: '请重新勾画。' },
  'E-PAPER-303': { message: '无法唯一定位勾画位置', suggestion: '请重新勾画该词句。' },
  'E-PAPER-304': { message: '暂不支持跨段勾画', suggestion: '请分段勾画。' },
  'E-PAPER-305': { message: '该位置已有标记', suggestion: '可直接编辑或删除已有标记。' },
  'E-PAPER-306': { message: '标记写入失败', suggestion: '请重试；已有标记不会丢失。', retryable: true },
  'E-PAPER-307': { message: '中文释义必填', suggestion: '填写中文释义后再加入词库。' },
  'E-PAPER-401': { message: '试卷文件夹创建失败', suggestion: '检查插件目录权限后重试。', retryable: true },
  'E-PAPER-402': { message: '试卷文件夹同名冲突', suggestion: '请修改试卷标题后重试。' },
  'E-PAPER-403': { message: '拆分预览已失效', suggestion: '重新预览后再确认。' },
  'E-PAPER-404': { message: '拆分已超过可回滚窗口', suggestion: '超过 7 天不可回滚，请手动调整。' },
  'E-PAPER-405': { message: '试卷文件夹改名失败', suggestion: '确认新名称不重复后重试。', retryable: true },
  'E-PAPER-501': { message: '长难句解析失败', suggestion: '已回退规则解析，可稍后重试 AI。', retryable: true },
  'E-PAPER-502': { message: 'AI 解析不可用，已用规则兜底', suggestion: '配置 AI 后可获得更细的拆解。' },
  'E-PAPER-503': { message: '长难句过长，无法解析', suggestion: '仅解析 400 字符以内的句子。' },
  'E-PAPER-601': { message: '英译中练习会话不存在', suggestion: '重新打开练习。' },
  'E-PAPER-602': { message: '英译中练习已结束', suggestion: '重新开始一次练习。' },
  'E-PAPER-603': { message: '没有可练习的长难句', suggestion: '先在阅读区勾画并解析长难句。' },
  'E-PAPER-604': { message: '英译中判分失败', suggestion: '可先查看参考译文，稍后重试。', retryable: true },
  'E-PAPER-701': { message: '例句不存在或已删除', suggestion: '刷新词卡后重试。' },
  'E-PAPER-702': { message: '该例句已存在', suggestion: '无需重复添加，可直接查看。' },
  'E-PAPER-801': { message: '推荐表达生成失败', suggestion: '可稍后重试或手动填写。', retryable: true },
  'E-PAPER-802': { message: '推荐表达数量超出上限', suggestion: '保留 2~5 条即可。' },
  'E-PAPER-803': { message: '推荐表达已被人工修改', suggestion: '请基于当前版本继续编辑。' },
  'E-PAPER-018': {
    message: '例句取自选词填空选项表',
    suggestion: '点击「修复词表例句」用正文原句替换；小测会自动跳过这类例句。',
  },
  'E-CARD-001': {
    message: '单词/词组类型标记不准',
    suggestion: '点击「修正词条类型」按词条形态回填；小测筛选已按形态实时判定，不影响抽题。',
  },
  'E-CARD-002': {
    message: '词条缺例句或释义',
    suggestion: '点「一次性补全全部」用内置联网词典补齐例句、释义与音标，进度实时显示、可随时停止；也可以点「补全一批」少量试跑。缺例句的词条在此之前不参与小测抽题。',
  },
  'E-CARD-003': {
    message: '例句中文对不上',
    suggestion: '历史导入把词条释义抄进了例句译文的位置。点「重译例句中文」会逐条翻译现有例句，只改 prompt_zh，不动例句和复习进度。也可以在词库列表里点单张卡片旁的 AI 小图标单独修。',
  },
  'E-CARD-004': {
    message: '词条 id 缺失',
    suggestion: '刷新词库后重试；如果反复出现，可能是列表数据已过期，重新进入词库即可。',
  },
  'E-CARD-005': {
    message: '词条分类不准',
    suggestion: '点「重新分类全部词条」按备注与词条形态重算：备注写了「会拼写/写作」的归写作词汇，标注了「熟词僻义」的归僻义，词组/句型归词组。只改分类，不动复习进度。',
  },
};

function makeError(code, overrides = {}) {
  const base = CODES[code] || { message: String(code || '未知错误'), suggestion: '' };
  const error = new Error(overrides.message || base.message);
  error.code = code;
  error.suggestion = overrides.suggestion ?? base.suggestion;
  if (overrides.path) error.path = overrides.path;
  return error;
}

function describe(code, overrides = {}) {
  const base = CODES[code] || { message: String(code || '未知错误'), suggestion: '' };
  return {
    code,
    message: overrides.message || base.message,
    suggestion: overrides.suggestion ?? base.suggestion,
  };
}

module.exports = {
  CODES,
  makeError,
  describe,
};