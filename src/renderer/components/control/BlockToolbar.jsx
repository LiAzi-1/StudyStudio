import React from 'react';

export default function BlockToolbar({
  editable,
  canUndo,
  canRedo,
  onAdd,
  onUndo,
  onRedo,
  onApply,
  onReedit,
  onRevert,
  onFit,
  busy,
  dirty,
}) {
  return (
    <div className="control-diagram">
      <div className="ctrl-toolbar" style={{ border: '1px solid var(--line)', borderBottom: 'none', borderRadius: '10px 10px 0 0' }}>
        {editable ? (
          <>
            <span style={{ fontSize: 11 }}>添加：</span>
            <button type="button" className="ctrl-btn" onClick={() => onAdd('block')}>环节</button>
            <button type="button" className="ctrl-btn" onClick={() => onAdd('sum')}>求和点</button>
            <button type="button" className="ctrl-btn" onClick={() => onAdd('takeoff')}>引出点</button>
            <button type="button" className="ctrl-btn" onClick={() => onUndo} disabled={!canUndo}>撤销</button>
            <button type="button" className="ctrl-btn" onClick={() => onRedo} disabled={!canRedo}>重做</button>
            <button type="button" className="ctrl-btn" onClick={onRevert}>回退原图</button>
            <span style={{ marginLeft: 'auto', color: dirty ? 'var(--warning)' : 'var(--muted)' }}>
              {dirty ? '结构已修改，待应用' : '结构已应用'}
            </span>
            <button type="button" className="ctrl-btn active" onClick={onApply} disabled={busy}>
              {busy ? '计算中…' : '应用修改并重算'}
            </button>
          </>
        ) : (
          <>
            <span>结构只读</span>
            <span style={{ marginLeft: 'auto' }} />
            <button type="button" className="ctrl-btn" onClick={onFit}>适应</button>
            <button type="button" className="ctrl-btn" onClick={onReedit}>重新编辑</button>
          </>
        )}
      </div>
    </div>
  );
}