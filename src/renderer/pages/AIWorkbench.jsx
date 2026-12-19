import React, { useCallback, useEffect, useRef, useState } from 'react';
import AnalysisWorkbench from './AnalysisWorkbench.jsx';
import { getAISettings } from '../store/aiSettings.js';

/**
 * 统一 AI 工作台外壳。
 *
 * 职责：在进入具体分析工作台之前，由 AI 依据题目（文字 / 图片）自动判定题型、选出插件；
 * 判定确定后再挂载 AnalysisWorkbench，复用其识别 / 求解 / 三道人机 gate / 缓存等全部能力。
 *
 * - 已有明确 pluginId（旧入口直连）时直接透传给 AnalysisWorkbench；
 * - 否则调 plugins:orchestrate（stopAfter=classify）自动判题，低置信时给候选让用户选；
 * - 判定后允许在 AnalysisWorkbench 头部「改判」切换候选，切换即用新插件重跑识别。
 */
const BTN = (primary) => ({
  padding: '7px 14px',
  borderRadius: 9,
  fontSize: 12.5,
  fontFamily: 'inherit',
  cursor: 'pointer',
  border: primary ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: primary ? 'var(--accent)' : 'var(--surface)',
  color: primary ? '#fff' : 'var(--text)',
});

const INPUT = {
  width: '100%',
  padding: '9px 11px',
  borderRadius: 9,
  border: '1px solid var(--line)',
  background: 'var(--surface)',
  color: 'var(--text)',
  fontSize: 13,
  fontFamily: 'inherit',
  lineHeight: 1.7,
  resize: 'vertical',
  boxSizing: 'border-box',
};

function toBase64Images(images) {
  return (Array.isArray(images) ? images : [])
    .filter((image) => image && image.base64)
    .map((image) => ({ base64: image.base64, mimeType: image.mimeType || 'image/png' }));
}

function hasQuestion(seed) {
  return Boolean(String(seed?.text || '').trim() || (Array.isArray(seed?.images) && seed.images.length));
}

export default function AIWorkbench({
  pluginId,
  seed,
  onBack,
  onOpenSettings,
  onAskInChat,
  backLabel = '← 返回',
  chatDefaultOpen = null,
}) {
  const [chosenPluginId, setChosenPluginId] = useState(String(pluginId || ''));
  const [classification, setClassification] = useState(null);
  const [status, setStatus] = useState(pluginId ? 'validating' : 'idle');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [localSeed, setLocalSeed] = useState(seed || null);
  const [draftText, setDraftText] = useState(String(seed?.text || ''));
  const [draftImages, setDraftImages] = useState(() => (Array.isArray(seed?.images) ? seed.images : []));
  const startedRef = useRef(false);
  const fileRef = useRef(null);

  const classify = useCallback(async (seedForRun) => {
    const text = String(seedForRun?.text || '').trim();
    const images = toBase64Images(seedForRun?.images);
    if (!text && !images.length) {
      setStatus('idle');
      return;
    }
    setStatus('classifying');
    setError('');
    setProgress('正在判定题型…');
    const runId = `awb_${Date.now().toString(36)}`;
    let off = null;
    try {
      const bridge = window.openexam?.plugins;
      if (!bridge?.orchestrate) throw new Error('当前版本不支持 AI 工作台编排');
      off = bridge.onOrchestrateEvent?.((data) => {
        if (!data || data.runId !== runId) return;
        const event = data.event || {};
        if (event.type === 'classify:start') setProgress('正在判定题型…');
        else if (event.type === 'classify:done') setProgress('已判定题型');
        else if (event.type === 'error') setProgress(event.error || '判定失败');
      });
      const res = await bridge.orchestrate({
        text,
        images,
        settings: getAISettings(),
        subjectId: seedForRun?.subjectId,
        stopAfter: 'classify',
        runId,
      });
      const cls = res?.classification || null;
      setClassification(cls);
      if (res?.success && cls?.pluginId) {
        setChosenPluginId(cls.pluginId);
        setStatus('ready');
      } else if (res?.needsUserPick && cls?.candidates?.length) {
        setStatus('pick');
      } else {
        setStatus('error');
        setError(res?.error || (cls?.unavailable ? '当前科目没有可用的解题插件' : '未能判定题型，请选择或手动指定'));
      }
    } catch (err) {
      setStatus('error');
      setError(err?.message || String(err));
    } finally {
      if (off) off();
    }
  }, []);

  useEffect(() => {
    if (chosenPluginId) {
      // 校验传入的 pluginId 是否真实存在；失效（旧 id/已删除/未安装）则回退自动判题，避免「插件不存在」死胡同
      let alive = true;
      (async () => {
        let okDetail = false;
        try {
          const detail = await window.openexam?.plugins?.detail?.(chosenPluginId);
          okDetail = !!detail?.success;
        } catch {
          okDetail = false;
        }
        if (!alive) return;
        if (okDetail) { setStatus('ready'); return; }
        setChosenPluginId('');
        setError('该插件已不可用，已切换为自动判题');
        if (!hasQuestion(seed) || startedRef.current) { setStatus('idle'); return; }
        startedRef.current = true;
        setLocalSeed(seed);
        await classify(seed);
      })();
      return () => { alive = false; };
    }
    if (startedRef.current) return;
    if (!hasQuestion(seed)) return;
    startedRef.current = true;
    setLocalSeed(seed);
    // 重开已分析过的题：先读题目级缓存拿到上次的 pluginId，直接复用，零 token 判题。
    (async () => {
      const questionId = String(seed?.questionId || '').trim();
      if (questionId) {
        try {
          const cached = await window.openexam?.analysis?.getCache?.({ questionId });
          if (cached?.success && cached.cache?.pluginId && cached.cache?.result?.ok) {
            setClassification({
              pluginId: cached.cache.pluginId,
              confidence: 1,
              candidates: [],
              source: 'cache',
              needsUserPick: false,
            });
            setChosenPluginId(cached.cache.pluginId);
            setStatus('ready');
            return;
          }
        } catch {
          /* 缓存不可用就按正常判题流程 */
        }
      }
      await classify(seed);
    })();
  }, [seed, chosenPluginId, classify]);

  const handleReclassify = useCallback((nextId) => {
    const id = String(nextId || '').trim();
    if (!id) return;
    setClassification((prev) => (prev ? { ...prev, pluginId: id, source: 'manual', confidence: 1 } : prev));
    setChosenPluginId(id);
    setStatus('ready');
  }, []);

  const submitDraft = useCallback(() => {
    const text = draftText.trim();
    if (!text && !draftImages.length) return;
    const nextSeed = { ...(seed || {}), text, images: draftImages };
    startedRef.current = true;
    setLocalSeed(nextSeed);
    classify(nextSeed);
  }, [draftText, draftImages, seed, classify]);

  const addFiles = useCallback(async (files) => {
    const list = Array.from(files || []);
    const next = [];
    for (const file of list) {
      try {
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
          reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
          reader.readAsDataURL(file);
        });
        if (base64) next.push({ base64, mimeType: file.type || 'image/png', dataUrl: `data:${file.type || 'image/png'};base64,${base64}` });
      } catch {
        /* 单张失败跳过 */
      }
    }
    if (next.length) setDraftImages((prev) => [...prev, ...next]);
  }, []);

  if (status === 'validating') {
    return (
      <section className="main-panel module-page analysis-page">
        <div className="analysis-page-inner" style={{ padding: 'var(--sp-6)', color: 'var(--muted)', fontSize: 13 }}>
          正在校验分析插件…
        </div>
      </section>
    );
  }

  // 判题完成 → 交给 AnalysisWorkbench（复用识别 / 求解 / gate / 缓存）
  if (status === 'ready' && chosenPluginId) {
    return (
      <AnalysisWorkbench
        key={chosenPluginId}
        pluginId={chosenPluginId}
        seed={localSeed || seed}
        classification={classification}
        onReclassify={handleReclassify}
        onBack={onBack}
        onAskInChat={onAskInChat}
        onOpenSettings={onOpenSettings}
        backLabel={backLabel}
        chatDefaultOpen={chatDefaultOpen}
      />
    );
  }

  const candidates = Array.isArray(classification?.candidates) ? classification.candidates : [];

  return (
    <section className="main-panel module-page analysis-page">
      <div className="analysis-page-inner">
        <header className="analysis-header">
          {onBack ? <button type="button" style={{ ...BTN(false), flexShrink: 0 }} onClick={onBack}>{backLabel}</button> : null}
          <div style={{ minWidth: 0, flex: '1 1 320px' }}>
            <div className="analysis-header-title">
              <h2>AI 工作台</h2>
              <span className="analysis-tag">自动判题</span>
            </div>
            <p className="analysis-header-desc">贴入题目（文字或图片），AI 会自动判断题型并调用对应插件完成读图、建模、计算与画图。</p>
          </div>
        </header>

        <div className="analysis-section" style={{ display: 'grid', gap: 10 }}>
          <textarea
            value={draftText}
            onChange={(event) => setDraftText(event.target.value)}
            rows={5}
            placeholder="粘贴题目文字…（含图题可只上传图片）"
            style={INPUT}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <button type="button" style={BTN(false)} onClick={() => fileRef.current?.click()}>添加图片</button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              style={{ display: 'none' }}
              onChange={(event) => { addFiles(event.target.files); event.target.value = ''; }}
            />
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>
              {draftImages.length ? `已添加 ${draftImages.length} 张图` : '（可选）上传题目图片'}
            </span>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              style={BTN(true)}
              disabled={status === 'classifying'}
              onClick={submitDraft}
            >
              {status === 'classifying' ? '判题中…' : 'AI 分析'}
            </button>
          </div>
          {draftImages.length ? (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {draftImages.map((image, index) => (
                <img
                  key={index}
                  src={image.dataUrl || (image.base64 ? `data:${image.mimeType || 'image/png'};base64,${image.base64}` : '')}
                  alt=""
                  style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--line)' }}
                />
              ))}
            </div>
          ) : null}
        </div>

        {status === 'classifying' ? (
          <div className="analysis-section" style={{ fontSize: 12.5, color: 'var(--muted)' }}>{progress || '正在判定题型…'}</div>
        ) : null}

        {status === 'pick' && candidates.length ? (
          <div className="analysis-section">
            <div style={{ fontSize: 12.5, color: 'var(--text)', marginBottom: 8 }}>无法高置信判定题型，请选择最接近的一类：</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {candidates.map((candidate) => (
                <button key={candidate.pluginId} type="button" style={BTN(false)} onClick={() => handleReclassify(candidate.pluginId)}>
                  {candidate.name || candidate.pluginId}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {status === 'error' && error ? (
          <div className="analysis-section" style={{ display: 'grid', gap: 10 }}>
            <div style={{ color: 'var(--danger)', fontSize: 12.5 }}>{error}</div>
            {classification?.unavailable || /没有可用的解题插件/.test(String(error)) ? (
              <div style={{ fontSize: 12.5, color: 'var(--muted)', lineHeight: 1.7 }}>
                这类题型暂时没有启用/可用的解题插件（可能未安装、未启用，或需要更新 App）。你可以先让 AI 用文字把这道题讲清楚，或到「设置 → 插件」里安装/启用解题插件后再回来。
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                style={BTN(true)}
                onClick={() => {
                  const text = String((localSeed || seed)?.text || draftText || '').trim();
                  onAskInChat?.(text ? `请直接解答这道题，给出完整思路与答案：\n${text}` : '请帮我解答这道题，给出完整思路与答案。');
                }}
              >
                用 AI 文字解析这道题
              </button>
              {onOpenSettings ? (
                <button type="button" style={BTN(false)} onClick={() => onOpenSettings('plugins')}>
                  去插件设置启用/安装
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
