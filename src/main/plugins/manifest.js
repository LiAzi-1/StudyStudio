'use strict';
/**
 * 学科分析插件的清单（manifest）校验。
 *
 * 第三方插件是「声明式」的：只有 JSON 清单 + 提示词，没有可执行代码。
 * 这里做字段级校验，任何一步不通过都返回具体原因，方便管理页直接展示。
 */

const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_PROMPT_CHARS = 20000;
const MAX_TEXT_CHARS = 2000;

// 计算算法版本：求解规则变化（电压源符号、角度单位、变比方向、分步快照等）时递增。
// 旧的 question_analysis_cache / 等值结果据此标记 stale，提示用户重算。
// 3：相量定性题改为 6 张逐步叠加图，且主图加入「调节前(虚)/调节后(实)」对比相量——输出结构变化，需重算旧缓存。
const ANALYSIS_VERSION = 3;

const ENGINE_IDS = ['circuit', 'one-line', 'phasor', 'powerSystem', 'control', 'math'];
const INPUT_IDS = ['questionText', 'questionImage', 'handwritingPhoto'];
const OUTPUT_IDS = ['diagram', 'ir', 'steps', 'result', 'assumptions', 'ambiguities', 'explanation'];
const CAPABILITY_IDS = ['input:read', 'ai:extract', 'compute:local', 'diagram:render', 'ai:solve', 'ai:explain', 'cards:read', 'cards:write', 'review:schedule', 'ai:generate'];

// 插件类型：analysis = 学科分析（有计算引擎）；practice = 学习练习（如英语学习插件）
const PLUGIN_KINDS = ['analysis', 'practice'];
// UI 入口：tab = 侧边栏学习页；workbench = 分析工作台；none = 不占用户入口
const ENTRY_MODES = ['tab', 'workbench', 'none'];
// 练习类插件只允许声明与卡片数据相关的权限，不能索取网络 / 执行 / 任意文件权限
const PRACTICE_CAPABILITY_IDS = ['input:read', 'cards:read', 'cards:write', 'review:schedule', 'ai:generate'];
const DEFAULT_ANALYSIS_CAPABILITIES = ['input:read', 'ai:extract', 'compute:local', 'diagram:render', 'ai:explain'];

const INPUT_LABELS = {
  questionText: '题干文字',
  questionImage: '题目图片',
  handwritingPhoto: '手写图照片',
};
const OUTPUT_LABELS = {
  diagram: '简图（可核对/修改）',
  ir: '结构化中间结果',
  steps: '化简与计算过程',
  result: '计算结论',
  assumptions: '计算假设',
  ambiguities: '读图歧义 / 待确认问题',
  explanation: 'AI 讲解',
};
const CAPABILITY_LABELS = {
  'input:read': '读取本次输入的题干与图片',
  'ai:extract': '调用当前 AI 配置做结构化识别',
  'compute:local': '在本机做确定性计算',
  'diagram:render': '生成可编辑简图',
  'ai:solve': '在用户确认后调用当前 AI 配置按题目要求解题',
  'ai:explain': '调用当前 AI 配置生成讲解',
  'cards:read': '读取本插件自己的学习卡片与复习进度',
  'cards:write': '写入本插件自己的学习卡片与练习记录',
  'review:schedule': '按 FSRS 规则安排复习时间',
  'ai:generate': '在用户确认后调用当前 AI 配置补全/纠错词组卡',
};

const DISTRIBUTION_PROVIDERS = ['github'];
const DISTRIBUTION_CHANNELS = ['release', 'prerelease'];
const CHECKSUM_ALGORITHMS = ['sha256'];
const FIXED_ASSET_NAME = 'plugin.zip';
const DEFAULT_MANIFEST_ASSET = 'plugin.json';
const DEFAULT_TAG_PREFIX = 'v';
const GITHUB_REPOSITORY_PATTERN = /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]+$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const KNOWN_MANIFEST_KEYS = new Set([
  'schemaVersion', 'kind', 'dataSchemaVersion', 'id', 'name', 'version', 'description', 'author',
  'disciplines', 'match', 'inputs', 'outputs', 'engines', 'engine', 'entry', 'capabilities', 'permissions',
  'prompts', 'repository', 'updateSource', 'checksum', 'minAppVersion', 'releaseChannel',
  'publishedAt', 'signature', 'extras',
]);

function isManifestOversize(bytes) {
  const size = Number(bytes);
  return Number.isFinite(size) && size > MAX_MANIFEST_BYTES;
}

function present(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function repositoryOwner(repository) {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\//.exec(String(repository || ''));
  return match ? match[1] : '';
}

function validateDistribution(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['清单不是合法的 JSON 对象'], distribution: null };
  }

  const errors = [];
  const distribution = {
    repository: '',
    updateSource: null,
    checksum: null,
    minAppVersion: '',
    releaseChannel: 'stable',
    publishedAt: '',
    signature: '',
    installable: false,
    installBlockedReason: '',
    extras: {},
  };

  if (present(raw.repository)) {
    const value = String(raw.repository).trim();
    if (value.length > 300) {
      errors.push('repository 长度不能超过 300 字符');
    } else if (!GITHUB_REPOSITORY_PATTERN.test(value)) {
      errors.push('repository 必须是 https://github.com/<owner>/<repo> 形式，且不能包含端口、查询参数或结尾斜杠');
    } else {
      distribution.repository = value;
    }
  }

  let providerProvided = false;
  if (present(raw.updateSource)) {
    if (typeof raw.updateSource !== 'object' || Array.isArray(raw.updateSource)) {
      errors.push('updateSource 必须是对象');
    } else {
      const source = raw.updateSource;
      providerProvided = present(source.provider);
      const provider = providerProvided ? text(source.provider, 20) : '';
      if (provider && !DISTRIBUTION_PROVIDERS.includes(provider)) {
        errors.push('updateSource.provider 目前只支持 github');
      }
      const channel = present(source.channel) ? text(source.channel, 20) : 'release';
      if (!DISTRIBUTION_CHANNELS.includes(channel)) {
        errors.push('updateSource.channel 必须是 release 或 prerelease');
      }
      const tagPrefix = present(source.tagPrefix) ? text(source.tagPrefix, 8) : DEFAULT_TAG_PREFIX;
      if (!/^[A-Za-z0-9]*$/.test(tagPrefix)) {
        errors.push('updateSource.tagPrefix 只能包含字母和数字');
      }
      const assetName = present(source.assetName) ? text(source.assetName, 80) : '';
      if (assetName && assetName !== FIXED_ASSET_NAME) {
        errors.push(`updateSource.assetName 必须固定为 ${FIXED_ASSET_NAME}`);
      }
      const manifestAssetName = present(source.manifestAssetName)
        ? text(source.manifestAssetName, 80)
        : DEFAULT_MANIFEST_ASSET;
      if (!/^[A-Za-z0-9._-]+\.json$/i.test(manifestAssetName)) {
        errors.push('updateSource.manifestAssetName 必须是 .json 文件名，不能包含路径');
      }
      const publisher = present(source.publisher) ? text(source.publisher, 80) : '';
      const owner = repositoryOwner(distribution.repository);
      if (publisher && owner && publisher !== owner) {
        errors.push('updateSource.publisher 必须与 repository 的 owner 一致');
      }
      distribution.updateSource = {
        provider: provider || 'github',
        channel,
        tagPrefix,
        assetName,
        manifestAssetName,
        publisher,
      };
    }
  }

  if (present(raw.checksum)) {
    if (typeof raw.checksum !== 'object' || Array.isArray(raw.checksum)) {
      errors.push('checksum 必须是对象');
    } else {
      const checksum = raw.checksum;
      const algorithm = present(checksum.algorithm) ? text(checksum.algorithm, 20) : '';
      if (algorithm && !CHECKSUM_ALGORITHMS.includes(algorithm)) {
        errors.push('checksum.algorithm 目前只支持 sha256');
      }
      const value = present(checksum.value) ? text(checksum.value, 128) : '';
      if (value && !SHA256_PATTERN.test(value)) {
        errors.push('checksum.value 必须是 64 位小写十六进制 SHA-256');
      }
      const target = present(checksum.target) ? text(checksum.target, 80) : '';
      const assetName = distribution.updateSource ? distribution.updateSource.assetName : '';
      if (target && assetName && target !== assetName) {
        errors.push('checksum.target 必须与 updateSource.assetName 一致');
      }
      distribution.checksum = { algorithm: algorithm || 'sha256', value, target };
    }
  }

  if (present(raw.minAppVersion)) {
    const value = String(raw.minAppVersion).trim();
    if (value.length > 24) {
      errors.push('minAppVersion 长度不能超过 24 字符');
    } else if (!SEMVER_PATTERN.test(value)) {
      errors.push('minAppVersion 必须是语义化版本（例如 0.8.0）');
    } else {
      distribution.minAppVersion = value;
    }
  }

  if (present(raw.releaseChannel)) distribution.releaseChannel = text(raw.releaseChannel, 30);
  if (present(raw.publishedAt)) {
    const value = text(raw.publishedAt, 40);
    if (Number.isNaN(Date.parse(value))) {
      errors.push('publishedAt 必须是 ISO 时间');
    } else {
      distribution.publishedAt = value;
    }
  }
  if (present(raw.signature)) {
    const value = text(raw.signature, MAX_TEXT_CHARS);
    if (/private\s*key/i.test(value)) {
      errors.push('signature 不能包含私钥内容');
    } else {
      distribution.signature = value;
    }
  }

  Object.keys(raw).forEach((key) => {
    if (!KNOWN_MANIFEST_KEYS.has(key)) distribution.extras[key] = raw[key];
  });

  const hasAnyDistribution = present(raw.repository) || present(raw.updateSource) || present(raw.checksum);
  if (!hasAnyDistribution) {
    distribution.installBlockedReason = '未配置更新源';
  } else if (errors.length) {
    distribution.installBlockedReason = '分发字段格式不正确';
  } else if (
    !distribution.repository
    || !distribution.updateSource
    || !providerProvided
    || !distribution.updateSource.assetName
    || !distribution.updateSource.publisher
    || !distribution.checksum
    || !distribution.checksum.value
    || !distribution.checksum.target
  ) {
    distribution.installBlockedReason = '未配置更新源';
  } else {
    distribution.installable = true;
  }

  return { ok: errors.length === 0, errors, distribution };
}

function text(value, max = MAX_TEXT_CHARS) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function stringList(value, max = 40, itemMax = 40) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const list = [];
  for (const item of value) {
    const normalized = text(item, itemMax);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    list.push(normalized);
    if (list.length >= max) break;
  }
  return list;
}

function normalizeEntry(raw, kind, errors) {
  const entry = {
    modes: (kind === 'practice' ? ['tab'] : ['workbench']),
    label: '',
    order: 0,
  };
  if (raw === undefined || raw === null) return entry;

  let modesRaw;
  let labelRaw;
  let orderRaw;
  if (typeof raw === 'string') {
    modesRaw = raw;
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    modesRaw = raw.modes !== undefined ? raw.modes : raw.mode;
    labelRaw = raw.label;
    orderRaw = raw.order;
  } else {
    errors.push('entry 必须是字符串或对象');
    return entry;
  }

  if (modesRaw !== undefined && modesRaw !== null) {
    const list = Array.isArray(modesRaw) ? modesRaw : [modesRaw];
    const seen = new Set();
    const modes = [];
    for (const item of list) {
      const mode = text(item, 20);
      if (!mode || seen.has(mode)) continue;
      if (!ENTRY_MODES.includes(mode)) {
        errors.push(`不支持的入口类型：${mode}（可用：${ENTRY_MODES.join(' / ')}）`);
        continue;
      }
      seen.add(mode);
      modes.push(mode);
    }
    if (modes.includes('none') && modes.length > 1) {
      errors.push('entry.modes 为 none 时不能与其他入口组合');
    }
    if (modes.length > 2) errors.push('entry.modes 最多声明两个入口');
    if (modes.length) entry.modes = modes;
  }

  if (labelRaw !== undefined && labelRaw !== null) {
    const label = text(labelRaw, 40);
    if (/<script|javascript:/i.test(label)) errors.push('entry.label 包含不允许的脚本片段');
    entry.label = label;
  }

  if (orderRaw !== undefined && orderRaw !== null) {
    if (!Number.isInteger(orderRaw) || orderRaw < -100 || orderRaw > 100) {
      errors.push('entry.order 必须是 -100 到 100 之间的整数');
    } else {
      entry.order = orderRaw;
    }
  }

  return entry;
}

function validateManifest(raw, { source = 'user', dirName = '' } = {}) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: ['清单不是合法的 JSON 对象'], plugin: null };
  }

  const schemaVersion = Number(raw.schemaVersion);
  if (schemaVersion !== 1 && schemaVersion !== 2) {
    if (schemaVersion > 2) {
      return {
        ok: false,
        errors: [`该插件需要更新应用版本（清单 schemaVersion=${raw.schemaVersion}，当前最高支持 2）`],
        plugin: null,
      };
    }
    return { ok: false, errors: [`schemaVersion 必须是 1 或 2（当前：${raw.schemaVersion ?? '空'}）`], plugin: null };
  }
  const isV2 = schemaVersion === 2;

  const id = text(raw.id, 64);
  const idPattern = isV2 ? /^[a-z0-9][a-z0-9-]{1,63}$/ : /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/;
  if (!idPattern.test(id)) {
    errors.push(isV2
      ? 'id 只能由小写字母、数字、短横线组成，长度 2–64'
      : 'id 只能由字母、数字、点、下划线、短横线组成，长度 2–64');
  }
  if (isV2 && dirName && dirName !== id) {
    errors.push(`目录名「${dirName}」必须与插件 id「${id}」一致`);
  }

  const kind = isV2 ? String(raw.kind || '').trim() : 'analysis';
  if (isV2 && !PLUGIN_KINDS.includes(kind)) {
    errors.push(`kind 必须是 ${PLUGIN_KINDS.join(' / ')} 之一`);
  }
  const dataSchemaVersion = Number(raw.dataSchemaVersion ?? 1);
  if (isV2 && (!Number.isInteger(dataSchemaVersion) || dataSchemaVersion < 1)) {
    errors.push('dataSchemaVersion 必须是正整数');
  }

  const name = text(raw.name, 40);
  if (!name) errors.push('缺少插件名称 name');
  if (/<script|javascript:/i.test(name)) errors.push('名称包含不允许的脚本片段');

  const version = text(raw.version, 24) || '0.0.0';
  const description = text(raw.description, MAX_TEXT_CHARS);
  if (!description) errors.push('缺少插件说明 description');
  if (/<script|javascript:/i.test(description)) errors.push('说明包含不允许的脚本片段');

  const author = text(raw.author, 80);
  const disciplines = stringList(raw.disciplines, 10, 30);

  const matchRaw = raw.match && typeof raw.match === 'object' ? raw.match : {};
  const categoryKeys = stringList(matchRaw.categoryKeys, 10, 30);
  const keywords = stringList(matchRaw.keywords, 40, 30);
  const priorityRaw = matchRaw.priority;
  let priority = 0;
  if (priorityRaw !== undefined && priorityRaw !== null) {
    if (!Number.isInteger(priorityRaw) || priorityRaw < -100 || priorityRaw > 100) {
      errors.push('match.priority 必须是 -100 到 100 之间的整数');
    } else {
      priority = priorityRaw;
    }
  }

  const engines = stringList(
    Array.isArray(raw.engines) ? raw.engines : (raw.engine ? [raw.engine] : []),
    4,
    30,
  );
  const practicePlugin = isV2 && kind === 'practice';
  if (!engines.length && !practicePlugin) errors.push('至少声明一个 engine');
  engines.forEach((engine) => {
    if (!ENGINE_IDS.includes(engine)) {
      errors.push(`引擎 ${engine} 不在应用白名单内（可用：${ENGINE_IDS.join(' / ')}）`);
    }
  });

  const entry = normalizeEntry(raw.entry, kind, errors);
  if (entry.modes.includes('workbench') && !engines.length) {
    errors.push('entry.modes 含 workbench 时需要至少声明一个 engine');
  }

  const inputs = stringList(raw.inputs, INPUT_IDS.length, 30);
  inputs.forEach((input) => {
    if (!INPUT_IDS.includes(input)) errors.push(`不支持的输入类型：${input}`);
  });
  const outputs = stringList(raw.outputs, OUTPUT_IDS.length, 30);
  outputs.forEach((output) => {
    if (!OUTPUT_IDS.includes(output)) errors.push(`不支持的输出类型：${output}`);
  });

  const allowedCapabilities = practicePlugin ? PRACTICE_CAPABILITY_IDS : CAPABILITY_IDS;
  const capabilities = stringList(raw.capabilities || raw.permissions, CAPABILITY_IDS.length, 40);
  capabilities.forEach((capability) => {
    if (!allowedCapabilities.includes(capability)) {
      errors.push(`不支持的权限声明：${capability}（第三方插件不能申请文件 / 网络 / 执行权限）`);
    }
  });

  const promptsRaw = raw.prompts && typeof raw.prompts === 'object' ? raw.prompts : {};
  const prompts = {
    extract: text(promptsRaw.extract, MAX_PROMPT_CHARS),
    explain: text(promptsRaw.explain, MAX_PROMPT_CHARS),
  };
  if (!practicePlugin) {
    if (!prompts.extract) errors.push('缺少 prompts.extract（读题 / 读图提示词）');
    if (!prompts.explain) errors.push('缺少 prompts.explain（讲解提示词）');
  }

  const distributionResult = validateDistribution(raw);
  if (distributionResult.errors.length) errors.push(...distributionResult.errors);
  const distribution = distributionResult.distribution || {
    repository: '',
    updateSource: null,
    checksum: null,
    minAppVersion: '',
    releaseChannel: 'stable',
    publishedAt: '',
    signature: '',
    installable: false,
    installBlockedReason: '未配置更新源',
    extras: {},
  };

  if (errors.length) return { ok: false, errors, plugin: null };

  return {
    ok: true,
    errors: [],
    plugin: {
      schemaVersion,
      kind,
      entry,
      dataSchemaVersion: Number.isInteger(dataSchemaVersion) && dataSchemaVersion >= 1 ? dataSchemaVersion : 1,
      id,
      name,
      version,
      description,
      author,
      disciplines,
      match: { categoryKeys, keywords, priority },
      inputs: inputs.length ? inputs : (practicePlugin ? [] : INPUT_IDS.slice()),
      outputs: outputs.length ? outputs : (practicePlugin ? [] : OUTPUT_IDS.slice()),
      engines,
      capabilities: capabilities.length ? capabilities : (practicePlugin ? [] : DEFAULT_ANALYSIS_CAPABILITIES),
      prompts,
      source,
      repository: distribution.repository,
      updateSource: distribution.updateSource,
      checksum: distribution.checksum,
      minAppVersion: distribution.minAppVersion,
      releaseChannel: distribution.releaseChannel,
      publishedAt: distribution.publishedAt,
      signature: distribution.signature,
      installable: distribution.installable,
      installBlockedReason: distribution.installBlockedReason,
      availabilityReason: '',
      extras: distribution.extras,
    },
  };
}

function describeInputs(inputs = []) {
  return inputs.map((input) => INPUT_LABELS[input] || input);
}

function describeOutputs(outputs = []) {
  return outputs.map((output) => OUTPUT_LABELS[output] || output);
}

function describeCapabilities(capabilities = []) {
  return capabilities.map((capability) => CAPABILITY_LABELS[capability] || capability);
}

module.exports = {
  ANALYSIS_VERSION,
  MAX_MANIFEST_BYTES,
  ENGINE_IDS,
  DISTRIBUTION_PROVIDERS,
  DISTRIBUTION_CHANNELS,
  CHECKSUM_ALGORITHMS,
  FIXED_ASSET_NAME,
  DEFAULT_MANIFEST_ASSET,
  DEFAULT_TAG_PREFIX,
  INPUT_IDS,
  OUTPUT_IDS,
  CAPABILITY_IDS,
  PLUGIN_KINDS,
  ENTRY_MODES,
  PRACTICE_CAPABILITY_IDS,
  DEFAULT_ANALYSIS_CAPABILITIES,
  INPUT_LABELS,
  OUTPUT_LABELS,
  CAPABILITY_LABELS,
  validateManifest,
  normalizeEntry,
  validateDistribution,
  isManifestOversize,
  describeInputs,
  describeOutputs,
  describeCapabilities,
};
