'use strict';

const PLUGIN_CATEGORIES = Object.freeze([
  {
    id: 'circuit-diagram',
    name: '电路图绘制',
    status: 'online',
    engines: Object.freeze(['circuit', 'one-line', 'powerSystem']),
    plannedEngines: Object.freeze([]),
    repository: 'https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram',
    keywords: Object.freeze([
      '电路', '电阻', '串并联', '星三角', '分压', '分流',
      '节点电压', '支路电流', '戴维南', '诺顿', '等效电阻',
      '单线图', '母线', '支路', '线路压降', '变比',
      '电力系统', '接线图', '等值电路', '标幺', '潮流', '稳态',
    ]),
    priority: 10,
    targetDir: 'circuit-diagram',
  },
  {
    id: 'electrical-machines-diagram',
    name: '电机学图示',
    status: 'online',
    engines: Object.freeze(['phasor']),
    plannedEngines: Object.freeze([]),
    repository: 'https://github.com/LiAzi-1/studystudio-plugin-electrical-machines-diagram',
    keywords: Object.freeze([
      '电机', '电机学', '相量', '相量图', '同步发电机', '异步电机',
      '励磁', '功角', '功率因数', '有功', '无功', '电动势', '电枢',
      'E0', '轨迹', '定性分析',
    ]),
    priority: 10,
    targetDir: 'electrical-machines-diagram',
  },
  {
    id: 'digital-electronics-diagram',
    name: '数字电子技术图示',
    status: 'deferred',
    engines: Object.freeze([]),
    plannedEngines: Object.freeze(['digitalLogic']),
    repository: '',
    keywords: Object.freeze(['逻辑门', '组合逻辑', '时序逻辑', '真值表', '卡诺图', '触发器', '波形图']),
    priority: 0,
    targetDir: null,
  },
  {
    id: 'automation-diagram',
    name: '自动控制原理绘图',
    status: 'online',
    engines: Object.freeze(['control']),
    plannedEngines: Object.freeze([]),
    repository: 'https://github.com/LiAzi-1/studystudio-plugin-automation-diagram',
    keywords: Object.freeze([
      '自动控制原理', '传递函数', '方框图', '系统框图', '信号流图', '梅森增益',
      '伯德图', '频域', '奈奎斯特图', '根轨迹', '阶跃响应', '超调量',
      '调节时间', '零极点', '相位裕度', '增益裕度', '稳定性判据', '闭环',
    ]),
    priority: 10,
    targetDir: 'automation-diagram',
  },
  {
    id: 'math-diagram',
    name: '考研数学图示',
    status: 'online',
    engines: Object.freeze(['math']),
    plannedEngines: Object.freeze([]),
    repository: 'https://github.com/LiAzi-1/studystudio-plugin-math-diagram',
    keywords: Object.freeze([
      '考研数学', '高等数学', '函数图像', '极限', '连续', '导数', '切线', '法线',
      '曲率', '单调性', '极值', '拐点', '渐近线', '不定积分', '定积分', '二重积分',
      '旋转体', '弧长', '级数', '收敛半径', '微分方程', '方向场', '线性代数',
      '二次型', '概率分布',
    ]),
    priority: 10,
    targetDir: 'math-diagram',
  },
].map((entry) => Object.freeze(entry)));

const LEGACY_PLUGIN_ID = 'electrical-analysis';

const RETIRED_BUNDLED_IDS = Object.freeze([
  LEGACY_PLUGIN_ID,
  ...PLUGIN_CATEGORIES.map((entry) => entry.id),
]);

const DEFERRED_PLUGIN_IDS = Object.freeze(
  PLUGIN_CATEGORIES.filter((entry) => entry.status === 'deferred').map((entry) => entry.id),
);

const ONLINE_PLUGIN_IDS = Object.freeze(
  PLUGIN_CATEGORIES.filter((entry) => entry.status === 'online').map((entry) => entry.id),
);

function cloneCategory(entry) {
  if (!entry) return null;
  return {
    ...entry,
    engines: entry.engines.slice(),
    plannedEngines: entry.plannedEngines.slice(),
    keywords: entry.keywords.slice(),
  };
}

function normalizeId(id) {
  return String(id === undefined || id === null ? '' : id).trim();
}

function getPluginCategories() {
  return PLUGIN_CATEGORIES.map(cloneCategory);
}

function getPluginDefinition(id) {
  const target = normalizeId(id);
  return cloneCategory(PLUGIN_CATEGORIES.find((entry) => entry.id === target));
}

function getOnlinePlugins() {
  return PLUGIN_CATEGORIES.filter((entry) => entry.status === 'online').map(cloneCategory);
}

function getOnlinePluginIds() {
  return ONLINE_PLUGIN_IDS.slice();
}

function getDeferredPluginIds() {
  return DEFERRED_PLUGIN_IDS.slice();
}

function getInstallTargets() {
  return PLUGIN_CATEGORIES
    .filter((entry) => entry.status === 'online' && entry.targetDir)
    .map((entry) => ({ id: entry.id, targetDir: entry.targetDir }));
}

function isOnlinePluginId(id) {
  return ONLINE_PLUGIN_IDS.includes(normalizeId(id));
}

function isDeferredPluginId(id) {
  return DEFERRED_PLUGIN_IDS.includes(normalizeId(id));
}

function isRetiredBundledId(id) {
  return RETIRED_BUNDLED_IDS.includes(normalizeId(id));
}

function isLegacyPluginId(id) {
  return normalizeId(id) === LEGACY_PLUGIN_ID;
}

function isKnownPluginId(id) {
  const target = normalizeId(id);
  return PLUGIN_CATEGORIES.some((entry) => entry.id === target);
}

module.exports = {
  PLUGIN_CATEGORIES,
  LEGACY_PLUGIN_ID,
  RETIRED_BUNDLED_IDS,
  DEFERRED_PLUGIN_IDS,
  ONLINE_PLUGIN_IDS,
  getPluginCategories,
  getPluginDefinition,
  getOnlinePlugins,
  getOnlinePluginIds,
  getDeferredPluginIds,
  getInstallTargets,
  isOnlinePluginId,
  isDeferredPluginId,
  isRetiredBundledId,
  isLegacyPluginId,
  isKnownPluginId,
};