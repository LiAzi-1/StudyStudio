'use strict';

/**
 * 等值电路标注：标幺（第 2 章等值变换）与有名值（第 3 章潮流）两套参数不能混用。
 * 组件是 JSX，这里用 esbuild 就地打成一个 CJS 包，只取纯函数做断言，不渲染。
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

async function loadSymbolModule() {
  const esbuild = require('esbuild');
  const { makeTmpDir } = require('./helpers/tmpDir.js');
  const outDir = makeTmpDir('power-labels-');
  fs.mkdirSync(outDir, { recursive: true });
  const outfile = path.join(outDir, 'electrical-symbol.bundle.cjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/renderer/components/ElectricalSymbol.jsx')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    outfile,
    external: ['react'],
    logLevel: 'silent',
    plugins: [{
      name: 'stub-renderer-utils',
      setup(build) {
        build.onResolve({ filter: /powerLayout|powerTheme/ }, () => ({ path: 'stub', namespace: 'stub' }));
        build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: 'module.exports={EDA_COLOR:{wire:"#000",symbol:"#000",bus:"#000",accent:"#000",label:"#000",warn:"#000",surface:"#fff"},elbowPath:()=>"",elementTerminals:()=>({left:{x:0,y:0},right:{x:0,y:0},center:{x:0,y:0}}),elementRotation:()=>0};',
          loader: 'js',
        }));
      },
    }],
  });
  // eslint-disable-next-line import/no-dynamic-require, global-require
  return require(outfile);
}

test('等值电路标注：标幺值保持原样，有名值带 Ω/S 且不混用', async (t) => {
  let mod;
  try {
    mod = await loadSymbolModule();
  } catch (error) {
    t.skip(`esbuild 不可用：${error.message}`);
    return;
  }
  const { equivalentValue, shuntMagnitude } = mod;

  // 第 2 章等值变换：带 Zpu，变压器的 Zohm 只是数字
  const puTransformer = {
    type: 'transformer2',
    params: { transformed: true, Zohm: 63.525, Rohm: 4.93, Xohm: 63.33, Zpu: { re: 0.0049, im: 0.0635 }, Gpu: 4.96e-6, Bpu: 4.96e-5 },
  };
  assert.equal(equivalentValue(puTransformer), 'Z_T=0.0049+j0.0635，Y_T=0.000005−j0.00005');

  // 第 3 章潮流：带 {re,im} 的 Zohm，不带 Zpu
  const ohmTransformer = {
    type: 'transformer2',
    params: { transformed: true, Rohm: 4.9308, Xohm: 63.525, Zohm: { re: 4.9308, im: 63.525 }, G: 4.9587e-6, B: 4.9587e-5, model: 'gamma' },
  };
  assert.equal(equivalentValue(ohmTransformer), 'Z_T=4.9308+j63.525Ω，Y_T=4.959×10⁻⁶−j4.959×10⁻⁵S');
  assert.ok(shuntMagnitude(ohmTransformer.params) > 1e-9, '励磁支路必须能触发接地符号');

  const ohmLine = {
    type: 'line',
    params: { transformed: true, Zohm: { re: 21.6, im: 32.96 }, Yohm: { re: 0, im: 2.208e-4 }, model: 'pi' },
  };
  assert.equal(equivalentValue(ohmLine), 'Z_L=21.6+j32.96Ω，Y/2=j1.104×10⁻⁴S');
  assert.ok(shuntMagnitude(ohmLine.params) > 1e-9, '线路两端半电纳必须能触发接地符号');

  // 标幺线路（第 2 章）不受影响
  const puLine = {
    type: 'line',
    params: { transformed: true, Zohm: { re: 1.63, im: 2.49 }, Yohm: { re: 0, im: 2.67 }, Zpu: { re: 0.0163, im: 0.0249 }, Ypu: { re: 0, im: 0.0267 } },
  };
  assert.equal(equivalentValue(puLine), 'Z_L=0.0163+j0.0249，Y/2=j0.0134');

  // 原图元件不显示等值参数
  assert.equal(equivalentValue({ type: 'transformer2', params: { S: 20, Uk: 10.5 } }), '');
});
