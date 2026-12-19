import { useCallback, useEffect, useRef, useState } from 'react';
import { getAISettings, getAIProvider } from '../../../store/aiSettings.js';

let seq = 0;
function newRequestId(prefix = 'ai') {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

/**
 * W7 统一 AI 请求状态机：idle → running（可取消）→ success / error（可重试、可换模型）。
 *
 * perform({ requestId, settings }) 由调用方提供，返回 { ok:true, ... } 或 { ok:false, code, message }。
 * - 首次不传 settings，沿用全局 AI 配置。
 * - 用户在下拉里换模型后重试时，把选中模型作为 settings 覆盖传给主进程。
 */
export function useAiTask(perform) {
  const [state, setState] = useState({ status: 'idle', startedAt: 0, error: '', message: '', code: '' });
  const [, setTick] = useState(0);
  const requestIdRef = useRef('');
  const timerRef = useRef(null);

  const baseSettings = getAISettings();
  const provider = getAIProvider(baseSettings.aiProvider);
  const models = provider?.models?.length ? provider.models : [];
  const currentModel = baseSettings.customModel || baseSettings.model || '';
  const [model, setModel] = useState(currentModel);

  const stopTimer = () => {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
  };
  useEffect(() => () => stopTimer(), []);

  const run = useCallback(async (overrideModel) => {
    const chosen = overrideModel || model;
    const settings = chosen && chosen !== currentModel
      ? { ...getAISettings(), model: chosen, customModel: '' }
      : undefined;
    const requestId = newRequestId('w7');
    requestIdRef.current = requestId;
    setState({ status: 'running', startedAt: Date.now(), error: '', message: '', code: '' });
    stopTimer();
    timerRef.current = setInterval(() => setTick((n) => n + 1), 1000);
    try {
      const result = await perform({ requestId, settings });
      if (result && result.ok === false) {
        setState({ status: 'error', startedAt: 0, error: result.message || 'AI 调用失败', message: result.message || '', code: result.code || '' });
      } else {
        setState({ status: 'success', startedAt: 0, error: '', message: '', code: '' });
      }
      return result;
    } catch (err) {
      setState({ status: 'error', startedAt: 0, error: err?.message || 'AI 调用失败', message: err?.message || '', code: err?.code || '' });
      return { ok: false, code: err?.code || 'E-AI', message: err?.message || 'AI 调用失败' };
    } finally {
      stopTimer();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perform, model, currentModel]);

  const cancel = useCallback(async () => {
    const id = requestIdRef.current;
    stopTimer();
    setState({ status: 'idle', startedAt: 0, error: '', message: '', code: '' });
    if (id) {
      try { await window.openexam?.translationReview?.aiCancel?.(id); } catch { /* 取消失败不打断界面 */ }
    }
  }, []);

  const reset = useCallback(() => {
    stopTimer();
    setState({ status: 'idle', startedAt: 0, error: '', message: '', code: '' });
  }, []);

  const elapsed = state.status === 'running' ? Math.max(0, Math.floor((Date.now() - state.startedAt) / 1000)) : 0;

  return { state, elapsed, run, cancel, reset, models, model, setModel, currentModel };
}
