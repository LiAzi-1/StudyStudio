import React from 'react';

/** 把主进程的错误文案压成一句可读原因（额度/限流/未配置/取消/网络）。 */
function reasonOf(message, code) {
  const text = String(message || '');
  if (/402|额度|余额|欠费/.test(text)) return 'AI 额度不足';
  if (/429|限流/.test(text)) return 'AI 限流';
  if (/未配置|not configured/i.test(text)) return '未配置 AI';
  if (/取消|abort|cancel/i.test(text) || /-9$/.test(String(code || ''))) return '已取消';
  if (/网络|离线|offline|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(text)) return '网络不可用';
  return text || 'AI 调用失败';
}

/** W9-d 离线说明：把「为什么失败 + 下一步能做什么」讲清楚，而不是只给一句通用报错。 */
function hintOf(message, code) {
  const text = String(message || '');
  if (/未配置|not configured/i.test(text)) return '尚未配置 AI：请到「设置 → AI 服务」填写服务商、模型与密钥后再试。';
  if (/网络|离线|offline|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN/i.test(text)) return '网络不可用或已离线：请检查网络连接后重试；离线时 AI 功能暂不可用，本地复习与词库仍可正常使用。';
  if (/402|额度|余额|欠费/.test(text)) return 'AI 额度不足：请充值或切换到一个仍有额度的密钥 / 模型。';
  if (/429|限流/.test(text)) return '请求过于频繁：稍等片刻再重试，或换一个模型。';
  if (/取消|abort|cancel/i.test(text) || /-9$/.test(String(code || ''))) return '已取消本次请求，可重新发起。';
  return '';
}

const S = {
  wrap: {
    display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
    padding: '6px 10px', borderRadius: 8, background: 'var(--surface-soft, #f6f7f9)',
    border: '1px solid var(--line, #e5e7eb)', fontSize: 12, marginTop: 6,
  },
  compact: { padding: '3px 8px', marginTop: 4 },
  error: { background: 'var(--danger-soft, rgba(220,38,38,.08))', borderColor: 'var(--danger, #dc2626)' },
  spinner: {
    width: 12, height: 12, borderRadius: '50%',
    border: '2px solid rgba(99,102,241,.25)', borderTopColor: '#6366f1',
    display: 'inline-block', animation: 'w7spin .8s linear infinite',
  },
  text: { color: 'var(--muted, #6b7280)' },
  errText: { color: 'var(--danger, #dc2626)', fontWeight: 600 },
  select: {
    fontSize: 12, padding: '2px 6px', borderRadius: 6,
    border: '1px solid var(--line, #e5e7eb)', background: '#fff', color: 'var(--text, #111827)', maxWidth: 180,
  },
  btn: {
    fontSize: 12, padding: '2px 10px', borderRadius: 6, cursor: 'pointer',
    border: '1px solid var(--line, #d1d5db)', background: '#fff', color: 'var(--text, #111827)',
  },
  code: {
    fontSize: 11, padding: '1px 6px', borderRadius: 5, fontFamily: 'monospace',
    background: 'rgba(220,38,38,.10)', color: 'var(--danger, #dc2626)', border: '1px solid rgba(220,38,38,.25)',
  },
  hint: { fontSize: 12, color: 'var(--muted, #6b7280)', lineHeight: 1.5 },
};

/**
 * W7 共享 AI 请求条：运行中显示 spinner + 已用秒数 + 取消；失败显示原因 + 换模型下拉 + 重试。
 * task 来自 useAiTask()。onRetry 可选，默认调用 task.run()（会带上当前选中模型）。
 */
export default function AiTaskStatus({ task, label = 'AI', compact = false, retryLabel = '重试', onRetry }) {
  const { state, elapsed, cancel, models, model, setModel, run } = task;
  if (!state || state.status === 'idle' || state.status === 'success') return null;

  if (state.status === 'running') {
    return (
      <div style={{ ...S.wrap, ...(compact ? S.compact : null) }}>
        <style>{'@keyframes w7spin{to{transform:rotate(360deg)}}'}</style>
        <span style={S.spinner} />
        <span style={S.text}>{label}中… {elapsed}s</span>
        <button type="button" style={S.btn} onClick={cancel}>取消</button>
      </div>
    );
  }

  const reason = reasonOf(state.message, state.code);
  const hint = hintOf(state.message, state.code);
  const copyDiag = () => {
    const text = `【${label}失败】\n错误码：${state.code || 'N/A'}\n原因：${reason}\n原始信息：${state.message || 'N/A'}\n时间：${new Date().toLocaleString()}`;
    try { if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text); } catch { /* 忽略 */ }
  };
  return (
    <div style={{ ...S.wrap, ...S.error, ...(compact ? S.compact : null), flexDirection: 'column', alignItems: 'flex-start' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={S.errText} title={state.message}>{reason}</span>
        {state.code ? <code style={S.code}>{state.code}</code> : null}
        {models.length > 1 ? (
          <select
            style={S.select}
            value={model}
            onChange={(event) => setModel(event.target.value)}
            title="换一个模型后重试"
          >
            {models.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        ) : null}
        <button type="button" style={S.btn} onClick={() => (onRetry ? onRetry() : run())}>{retryLabel}</button>
        <button type="button" style={S.btn} onClick={copyDiag}>复制诊断</button>
      </div>
      {hint ? <span style={S.hint}>{hint}</span> : null}
    </div>
  );
}
