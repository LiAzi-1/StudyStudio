'use strict';
/**
 * 验证「自动判题」：用真实的 ruleClassify（orchestrator 内部同款）把图片题面
 * 在全部插件清单里打分，看是否会自动选中「自动控制原理绘图」(automation-diagram)。
 */
const fs = require('fs');
const path = require('path');
const { ruleClassify } = require('../../src/main/plugins/orchestrator.js');

const root = path.join(__dirname, '..', '..', 'plugin-packages');
const manifests = fs.readdirSync(root)
  .map((dir) => {
    const file = path.join(root, dir, 'plugin.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
  })
  .filter(Boolean);

const question = '6-8 画出下列开环传递函数的对数幅频特性和对数相频特性，并判别闭环系统的稳定性。'
  + ' (1) G(s)H(s)=2/[(2s+1)(8s+1)]； (2) G(s)H(s)=50/[s^2(s^2+s+1)(6s+1)]；'
  + ' (3) G(s)H(s)=8(s+0.1)/[s^2(s^2+s+1)(s^2+4s+25)]。';

const r = ruleClassify({ text: question, plugins: manifests });
console.log('confidence:', r.confidence, '(>=0.6 即规则层直接选定，无需模型复判)');
r.candidates.forEach((c, i) => {
  console.log(`${i + 1}. ${c.pluginId} | ${c.name} | hits=${c.hits} | 命中：${c.matchedKeywords.join('、') || '—'}`);
});
if (r.candidates[0]) console.log('\n=> 自动选中插件:', r.candidates[0].pluginId);
