import React, { useCallback, useEffect, useMemo, useState } from 'react';

/**
 * 设置 → 学科插件：管理插件目录中的插件（外部接入）。
 *
 * 插件统一在插件目录加载；删除会移入回收站（可恢复），停用只改启用状态、不动私有数据。
 */

const BTN = (primary) => ({
  border: primary ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: primary ? 'var(--accent)' : 'var(--surface)',
  color: primary ? '#fff' : 'var(--text)',
  borderRadius: 7,
  padding: '5px 10px',
  fontSize: 11.5,
  fontWeight: 600,
  cursor: 'pointer',
});

const CARD = {
  border: '1px solid var(--line)',
  borderRadius: 10,
  background: 'var(--surface)',
  padding: 12,
};

const SOURCE_LABEL = {
  pluginRoot: '插件目录',
  legacyUserRoot: '旧插件目录',
  bundled: '随包模板',
};

const ROOT_STATE = {
  ready: { text: '可用', color: '#15803d', background: '#dcfce7' },
  not_initialized: { text: '未初始化', color: '#b45309', background: '#fef3c7' },
  needs_confirm: { text: '待确认', color: '#b45309', background: '#fef3c7' },
  unavailable: { text: '不可用', color: '#b91c1c', background: '#fee2e2' },
  invalid: { text: '不可用', color: '#b91c1c', background: '#fee2e2' },
};

function pluginModes(plugin) {
  if (Array.isArray(plugin?.entry?.modes)) return plugin.entry.modes;
  return [plugin?.kind === 'practice' ? 'tab' : 'workbench'];
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function Badge({ text, tone = 'neutral' }) {
  const tones = {
    neutral: { color: 'var(--muted)', background: 'var(--surface-soft)', border: '1px solid var(--line)' },
    accent: { color: 'var(--accent)', background: 'var(--accent-soft-bg)', border: 'none' },
    danger: { color: '#b91c1c', background: '#fee2e2', border: 'none' },
    warn: { color: '#b45309', background: '#fef3c7', border: 'none' },
    success: { color: '#15803d', background: '#dcfce7', border: 'none' },
  };
  const style = tones[tone] || tones.neutral;
  return (
    <span style={{
      fontSize: 10,
      padding: '1px 6px',
      borderRadius: 999,
      fontWeight: 600,
      color: style.color,
      background: style.background,
      border: style.border,
    }}>{text}</span>
  );
}

function Toggle({ checked, disabled, onChange }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      style={{
        width: 38,
        height: 21,
        borderRadius: 999,
        border: 'none',
        padding: 2,
        cursor: disabled ? 'not-allowed' : 'pointer',
        background: checked ? 'var(--accent)' : 'var(--line-strong, #cbd5e1)',
        opacity: disabled ? 0.5 : 1,
        display: 'flex',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        alignItems: 'center',
        transition: 'background 0.2s',
      }}
    >
      <span style={{ width: 17, height: 17, borderRadius: '50%', background: '#fff', boxShadow: '0 1px 2px rgba(0,0,0,0.2)' }} />
    </button>
  );
}

export default function PluginManager({ onOpenAnalysis, onOpenPractice }) {
  const [plugins, setPlugins] = useState([]);
  const [rootInfo, setRootInfo] = useState(null);
  const [bundled, setBundled] = useState([]);
  const [deleted, setDeleted] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState('');
  const [detailId, setDetailId] = useState('');
  const [detail, setDetail] = useState(null);
  const [discipline, setDiscipline] = useState('');
  const [allowThirdParty, setAllowThirdParty] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [migration, setMigration] = useState(null);

  const api = typeof window !== 'undefined' ? window.openexam?.plugins : null;
  const storageApi = typeof window !== 'undefined' ? window.openexam?.storage : null;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const auto = api.autoImport ? await api.autoImport().catch(() => null) : null;
      if (auto?.success && (auto.imported?.length || auto.registered?.length)) {
        const ids = [...(auto.imported || []), ...(auto.registered || [])].map((item) => item.id);
        setNotice(`已自动导入并启用：${ids.join('、')}`);
      }
      const list = await api.list();
      setPlugins(Array.isArray(list) ? list : []);
      const info = api.rootInfo ? await api.rootInfo().catch(() => null) : null;
      setRootInfo(info);
      const tombstones = api.deleted ? await api.deleted().catch(() => []) : [];
      setDeleted(Array.isArray(tombstones) ? tombstones : []);
      const bundledList = api.bundledStatus ? await api.bundledStatus().catch(() => []) : [];
      setBundled(Array.isArray(bundledList) ? bundledList : []);
      const last = api.migrationLast ? await api.migrationLast().catch(() => null) : null;
      const journal = last?.journal;
      if (journal && !['done', 'rolled_back', 'failed'].includes(journal.stage)) {
        setMigration({ stage: journal.stage, journal });
      } else if (api.migrationPlan) {
        const plan = await api.migrationPlan().catch(() => null);
        setMigration(plan?.canRun ? { stage: 'confirm', plan } : null);
      } else {
        setMigration(null);
      }
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    reload();
    api?.devMode?.()
      .then((res) => setAllowThirdParty(Boolean(res?.allowThirdParty)))
      .catch(() => setAllowThirdParty(false));
  }, [reload, api]);

  const disciplines = useMemo(() => {
    const set = new Set();
    plugins.forEach((plugin) => (plugin.disciplines || []).forEach((item) => set.add(item)));
    return [...set];
  }, [plugins]);

  const visible = useMemo(
    () => plugins.filter((plugin) => (!discipline || (plugin.disciplines || []).includes(discipline))),
    [plugins, discipline],
  );

  const pluginRoot = rootInfo?.roots?.pluginRoot || '';
  const pluginRootState = rootInfo?.pluginRootState?.state || 'ready';

  const openRoot = async (target) => {
    if (!target || !storageApi) return;
    setError('');
    try {
      const res = await storageApi.openRoot({ path: target });
      if (!res?.success) throw new Error(res?.error || '无法打开目录');
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const runMigration = async () => {
    if (!api?.migrate) return;
    const ok = typeof window !== 'undefined' && window.confirm
      ? window.confirm('将旧「电气类分析」拆分为「电路图绘制」与「电机学图示」，旧目录会移入回收站。继续迁移？')
      : true;
    if (!ok) return;
    setBusyId('__migrate__');
    setError('');
    try {
      const res = await api.migrate({ confirm: true });
      if (!res?.success) throw new Error(res?.error || '迁移失败');
      setNotice('迁移完成，已生成「电路图绘制」与「电机学图示」两个插件。');
      setMigration(null);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
      await reload();
    } finally {
      setBusyId('');
    }
  };

  const rollbackMigration = async () => {
    if (!api?.migrationRollback) return;
    const ok = typeof window !== 'undefined' && window.confirm
      ? window.confirm('回滚会删除两个新插件并恢复旧插件，继续？')
      : true;
    if (!ok) return;
    setBusyId('__rollback__');
    try {
      const res = await api.migrationRollback({ confirm: true });
      if (!res?.success) throw new Error(res?.error || '回滚失败');
      setNotice('已回滚到迁移前。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const installOnline = async () => {
    if (!api?.repoList || !api?.installFromRepo) return;
    setBusyId('__install__');
    setError('');
    try {
      const list = await api.repoList();
      const target = (list?.repositories || []).find((item) => item.available && !item.installedVersion);
      if (!target) {
        setNotice('两个上线插件都已安装。');
        return;
      }
      if (typeof window !== 'undefined' && window.confirm && !window.confirm(`从 GitHub 安装「${target.name}」？`)) return;
      const res = await api.installFromRepo({ id: target.id, confirm: true });
      if (!res?.success) throw new Error(res?.error || '安装失败');
      setNotice(`已安装「${target.name}」v${res.installedVersion}；普通插件默认停用，请确认后启用。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const checkUpdates = async () => {
    if (!api?.checkUpdates) return;
    setBusyId('__check__');
    setError('');
    try {
      const res = await api.checkUpdates({ force: true });
      const changed = (res?.results || []).filter((item) => item.state === 'update_available');
      setNotice(res?.offline
        ? '当前离线，已使用本地版本。'
        : changed.length
          ? `发现 ${changed.length} 个可用更新。`
          : '插件均为最新版本。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const seedBuiltin = async () => {
    if (!api?.seedBundled) return;
    if (typeof window !== 'undefined' && window.confirm && !window.confirm('把随包内置插件安装到插件目录？已存在的插件会被跳过。')) return;
    setBusyId('__seed__');
    setError('');
    setNotice('');
    try {
      const res = await api.seedBundled({ confirm: true });
      if (!res?.success) throw new Error(res?.message || res?.error || '安装失败');
      const seeded = Array.isArray(res.seeded) ? res.seeded : [];
      setNotice(seeded.length ? `已安装 ${seeded.length} 个内置插件，普通插件默认停用，请确认后启用。` : '没有需要安装的内置插件。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const upgradeBuiltin = async (item) => {
    if (!api?.updateBundled) return;
    setBusyId(item.id);
    setError('');
    setNotice('');
    try {
      const res = await api.updateBundled({ id: item.id, confirm: true });
      if (!res?.success) throw new Error(res?.error || '升级失败');
      setNotice(`已升级「${item.name}」到 v${res.version || item.version}；数据目录保持不变。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const toggle = async (plugin) => {
    setBusyId(plugin.id);
    setError('');
    try {
      const res = await api.setEnabled(plugin.id, !plugin.enabled);
      if (!res?.success) throw new Error(res?.error || '操作失败');
      setPlugins((prev) => prev.map((item) => (item.id === plugin.id ? { ...item, enabled: res.plugin.enabled } : item)));
      // 立即广播启停变更：侧栏 tab 与当前页面即时同步（停用即消失 / 并跳回主控制台）
      try { window.dispatchEvent(new Event('studystudio:plugins-changed')); } catch { /* 忽略 */ }
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const showDetail = async (plugin) => {
    if (detailId === plugin.id) {
      setDetailId('');
      setDetail(null);
      return;
    }
    setDetailId(plugin.id);
    setDetail(null);
    try {
      const res = await api.detail(plugin.id);
      if (res?.success) setDetail(res.plugin);
      else setError(res?.error || '读取详情失败');
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const importFile = async () => {
    setError('');
    setNotice('');
    try {
      const res = await api.importFile();
      if (res?.canceled) return;
      if (!res?.success) throw new Error(res?.error || '导入失败');
      setNotice(`已导入「${res.plugin?.name || '插件'}」${res.replaced ? '（覆盖了同名插件）' : ''}；第三方插件默认禁用，请确认后手动启用。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    }
  };

  const remove = async (plugin) => {
    setBusyId(plugin.id);
    setError('');
    setNotice('');
    let inspection = null;
    try {
      const res = await api.inspect?.(plugin.id);
      inspection = res?.inspection || null;
    } catch { /* 统计失败不阻断删除确认 */ }
    const lines = [
      `删除插件「${plugin.name}」？`,
      '插件目录会先移入回收站（保留 30 天或最近 5 次删除），期间可以从本页恢复。',
      inspection ? `私有数据：${inspection.dataItems || 0} 个文件，${formatBytes(inspection.dataBytes)}` : '私有数据体积未知。',
      '题库、错题、笔记等学习数据不受影响。',
    ];
    const ok = window.confirm?.(lines.join('\n')) ?? false;
    if (!ok) { setBusyId(''); return; }
    try {
      const res = await api.remove(plugin.id, { confirm: true });
      if (!res?.success) throw new Error(res?.error || '删除失败');
      setNotice(`已删除「${plugin.name}」，可在下方「已删除的插件」中恢复。`);
      if (detailId === plugin.id) { setDetailId(''); setDetail(null); }
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const restore = async (item, source) => {
    const label = source === 'bundled' ? '从随包模板重新安装（不恢复历史数据）' : '从回收站恢复（含原始数据）';
    const ok = window.confirm?.(`${label}：${item.name || item.pluginId}？`) ?? false;
    if (!ok) return;
    setBusyId(item.pluginId);
    setError('');
    setNotice('');
    try {
      const res = await api.restore({ id: item.pluginId, source });
      if (!res?.success) throw new Error(res?.error || '恢复失败');
      setNotice(`已恢复「${item.name || item.pluginId}」`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };



  const purgeDeleted = async (item) => {
    const ok = window.confirm?.(
      `彻底移除「${item.name || item.pluginId}」的删除记录？\n备份已清理、无法从备份恢复；记录会先进设置里的「数据回收站」，期限内仍可找回。`,
    ) ?? false;
    if (!ok) return;
    setBusyId(item.pluginId);
    setError('');
    setNotice('');
    try {
      const res = await api.purgeDeleted(item.pluginId);
      if (!res?.success) throw new Error(res?.error || '移除失败');
      setNotice(`已移除「${item.name || item.pluginId}」的删除记录，可在「设置 → 存储与同步 → 数据回收站」恢复。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusyId('');
    }
  };

  const pendingBundled = bundled.filter((item) => item.notInstalled);
  const upgradable = bundled.filter((item) => item.updateAvailable);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>学科插件</h3>
          <p style={{ fontSize: 12, color: 'var(--muted)', maxWidth: 640, lineHeight: 1.7 }}>
            插件按学科归类，负责把特定学科的题目转成结构化结果并由代码完成确定性计算。
            插件由插件目录提供（外部接入）：把插件放入插件目录即可{allowThirdParty ? '，也可从本地文件导入或从 GitHub 安装。' : '；当前版本不开放第三方插件导入。'}
          </p>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          {allowThirdParty ? <button type="button" style={BTN(true)} onClick={importFile}>从本地文件导入</button> : null}
          <button type="button" style={BTN(false)} onClick={checkUpdates} disabled={busyId === '__check__'}>检查更新</button>

          <button type="button" style={BTN(false)} onClick={installOnline} disabled={busyId === '__install__' || pluginRootState !== 'ready'}>从 GitHub 安装</button>
          <button type="button" style={BTN(false)} onClick={reload} disabled={loading}>{loading ? '刷新中…' : '刷新'}</button>
          {onOpenAnalysis ? <button type="button" style={BTN(true)} onClick={() => onOpenAnalysis('')}>打开 AI 工作台</button> : null}
        </div>
      </div>

      {migration ? (
        <div style={{ ...CARD, borderColor: 'var(--accent)' }}>
          <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 4 }}>
            {migration.stage === 'confirm' ? '发现旧版电气类分析插件，可迁移为两个新插件' : '检测到未完成的插件迁移'}
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
            旧插件会拆分为「电路图绘制」与「电机学图示」，旧目录移入回收站，学习数据不参与迁移。
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button type="button" style={BTN(true)} onClick={runMigration} disabled={busyId === '__migrate__'}>
              {busyId === '__migrate__' ? '迁移中…' : '立即迁移'}
            </button>
            <button type="button" style={BTN(false)} onClick={rollbackMigration} disabled={busyId === '__rollback__'}>回滚到迁移前</button>
          </div>
        </div>
      ) : null}

      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12.5, fontWeight: 600 }}>插件目录</span>
          <Badge text={(ROOT_STATE[pluginRootState] || ROOT_STATE.unavailable).text} tone={pluginRootState === 'ready' ? 'success' : 'warn'} />
          {rootInfo?.counts ? (
            <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
              共 {rootInfo.counts.plugins} 个（不可用 {rootInfo.counts.invalid} 个）
            </span>
          ) : null}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {pluginRootState === 'ready' && pendingBundled.length ? (
              <button type="button" style={BTN(true)} onClick={seedBuiltin} disabled={busyId === '__seed__'}>
                {busyId === '__seed__' ? '安装中…' : `安装内置插件（${pendingBundled.length}）`}
              </button>
            ) : null}
            {upgradable.map((item) => (
              <button key={item.id} type="button" style={BTN(false)} onClick={() => upgradeBuiltin(item)} disabled={busyId === item.id}>
                升级 {item.name} → v{item.version}
              </button>
            ))}
            <button type="button" style={BTN(false)} onClick={() => openRoot(pluginRoot)} disabled={!pluginRoot}>打开目录</button>
          </div>
        </div>
        <div style={{
          marginTop: 8,
          padding: '7px 9px',
          borderRadius: 7,
          background: 'var(--surface-soft)',
          border: '1px solid var(--line)',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: 11.5,
          wordBreak: 'break-all',
        }}>{pluginRoot || '未配置'}</div>
        {pluginRootState !== 'ready' ? (
          <p style={{ margin: '7px 0 0', fontSize: 11.5, color: '#b45309', lineHeight: 1.65 }}>
            {rootInfo?.pluginRootState?.message || '插件目录不可用'}
            {rootInfo?.pluginRootState?.suggestion ? `：${rootInfo.pluginRootState.suggestion}` : '。请在「设置 → 存储与同步」初始化或重新指定插件目录。'}
            {pluginRootState === 'not_initialized' ? ' 插件功能会在初始化插件目录后可用。' : ''}
          </p>
        ) : null}
      </div>

      {notice ? (
        <div style={{ ...CARD, borderColor: 'var(--ai-success, #16a34a)', color: 'var(--ai-success, #15803d)', fontSize: 11.5 }}>{notice}</div>
      ) : null}
      {error ? (
        <div style={{ ...CARD, borderColor: 'var(--danger)', color: 'var(--danger)', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>{error}</div>
      ) : null}

      {disciplines.length ? (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {['', ...disciplines].map((item) => (
            <button
              key={item || 'all'}
              type="button"
              onClick={() => setDiscipline(item)}
              style={{
                ...BTN(false),
                padding: '4px 10px',
                ...(discipline === item ? { background: 'var(--accent)', color: '#fff', borderColor: 'var(--accent)' } : {}),
              }}
            >{item || '全部学科'}</button>
          ))}
        </div>
      ) : null}

      {!visible.length && !loading ? (
        <div style={{ ...CARD, fontSize: 12, color: 'var(--muted)' }}>
          <div>尚未发现可用插件。打开本页时会自动扫描插件目录并导入合法插件。</div>
          {pluginRootState === 'ready' ? (
            <div style={{ marginTop: 8 }}>
              <button type="button" style={BTN(false)} onClick={reload} disabled={loading}>{loading ? '扫描中…' : '重新扫描并导入'}</button>
              <button type="button" style={BTN(false)} onClick={installOnline} disabled={busyId === '__install__'}>从 GitHub 安装插件</button>
            </div>
          ) : (
            <div style={{ marginTop: 8 }}>请先在「设置 → 存储与同步」初始化插件目录。</div>
          )}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {visible.map((plugin) => (
          <div key={`${plugin.source}:${plugin.id}`} style={{ ...CARD, opacity: plugin.invalid ? 0.85 : 1 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 700 }}>{plugin.name}</span>
              <Badge text={plugin.originLabel || (plugin.builtin ? '内置' : '普通插件')} tone={plugin.builtin ? 'accent' : 'neutral'} />
              {plugin.kind === 'practice' ? <Badge text="学习练习" tone="success" /> : null}
              {plugin.invalid ? <Badge text="不可用" tone="danger" /> : null}
              {plugin.availability === 'needs_app_update' ? <Badge text="需更新应用" tone="warn" /> : null}
              {plugin.availability === 'not_launched' ? <Badge text="未上线类别" tone="neutral" /> : null}
              {plugin.availability === 'retired' ? <Badge text="历史遗留" tone="warn" /> : null}
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>v{plugin.version || '—'}</span>
              <Badge text={SOURCE_LABEL[plugin.source] || plugin.source || '未知来源'} tone="neutral" />
              {(plugin.disciplines || []).map((item) => (
                <span key={item} style={{ fontSize: 10, color: 'var(--muted)', border: '1px solid var(--line)', borderRadius: 999, padding: '1px 7px' }}>{item}</span>
              ))}
              <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" style={BTN(false)} onClick={() => showDetail(plugin)}>
                  {detailId === plugin.id ? '收起详情' : '说明与权限'}
                </button>
                {!plugin.invalid && pluginModes(plugin).includes('tab') ? (
                  <button
                    type="button"
                    style={BTN(false)}
                    onClick={async () => {
                      if (!plugin.enabled && api?.setEnabled) {
                        try { await api.setEnabled(plugin.id, true); await reload(); try { window.dispatchEvent(new Event('studystudio:plugins-changed')); } catch { /* 忽略 */ } } catch { /* 进入后再处理 */ }
                      }
                      onOpenPractice?.(plugin.id);
                    }}
                  >
                    打开学习
                  </button>
                ) : null}
                {plugin.source !== 'bundled' ? (
                  <button type="button" style={{ ...BTN(false), color: 'var(--danger)' }} onClick={() => remove(plugin)} disabled={busyId === plugin.id}>删除</button>
                ) : null}
                <Toggle
                  checked={Boolean(plugin.enabled)}
                  disabled={plugin.invalid || busyId === plugin.id}
                  onChange={() => toggle(plugin)}
                />
              </div>
            </div>

            <p style={{ margin: '6px 0 0', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.65 }}>{plugin.description}</p>

            {plugin.dataDir ? (
              <div style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 11, color: 'var(--muted)' }}>
                <span>私有数据：<code style={{ fontFamily: 'ui-monospace, Menlo, Consolas, monospace' }}>{plugin.dataDir}</code></span>
                <button type="button" style={{ ...BTN(false), padding: '3px 8px', fontSize: 10.5 }} onClick={() => openRoot(plugin.dataDir)}>打开数据目录</button>
              </div>
            ) : null}

            {plugin.shadowedSources?.length ? (
              <div style={{ marginTop: 6, fontSize: 11, color: '#b45309' }}>
                已覆盖更旧的同名来源：{plugin.shadowedSources.map((item) => SOURCE_LABEL[item.source] || item.source).join('、')}
              </div>
            ) : null}

            {plugin.invalid && plugin.errors?.length ? (
              <div style={{ marginTop: 6, fontSize: 11, color: 'var(--danger)', lineHeight: 1.6 }}>
                {plugin.errors.map((item, index) => <div key={index}>· {item}</div>)}
              </div>
            ) : null}

            {plugin.warnings?.length ? (
              <div style={{ marginTop: 6, fontSize: 11, color: '#b45309', lineHeight: 1.6 }}>
                {plugin.warnings.map((item, index) => <div key={index}>· {item}</div>)}
              </div>
            ) : null}

            {detailId === plugin.id ? (
              <div style={{ marginTop: 10, borderTop: '1px solid var(--line)', paddingTop: 10, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
                {!detail ? (
                  <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>读取中…</div>
                ) : (
                  <>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>适用学科 / 课程</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {(detail.disciplines || []).join('、') || '未声明'}
                        {detail.match?.keywords?.length ? <div>关键词：{detail.match.keywords.join('、')}</div> : null}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>接受的输入</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {(detail.inputLabels || []).map((item) => <div key={item}>· {item}</div>)}
                        {!(detail.inputLabels || []).length ? <div>· 未声明</div> : null}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>输出</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {(detail.outputLabels || []).map((item) => <div key={item}>· {item}</div>)}
                        {!(detail.outputLabels || []).length ? <div>· 由插件页面自行呈现</div> : null}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>权限与能力</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {(detail.capabilityLabels || []).map((item) => <div key={item}>· {item}</div>)}
                        <div style={{ marginTop: 3 }}>不读取题库 / 笔记 / 其它科目数据，不发起额外网络请求。</div>
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>分析引擎</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {(detail.engines || []).map((engine) => <div key={engine.id}>· {engine.label}：{engine.description}</div>)}
                        {!(detail.engines || []).length ? <div>· 无（练习类插件不使用计算引擎）</div> : null}
                      </div>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, fontWeight: 600, marginBottom: 3 }}>来源</div>
                      <div style={{ fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
                        {SOURCE_LABEL[detail.source] || detail.source}
                        <div>{detail.dir || '—'}</div>
                        {detail.dataDir ? <div>数据：{detail.dataDir}</div> : null}
                        {detail.installedAt ? <div>导入时间：{new Date(detail.installedAt).toLocaleString('zh-CN')}</div> : null}
                      </div>
                    </div>
                  </>
                )}
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {deleted.length ? (
        <div style={{ ...CARD, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>已删除的插件</span>
            <Badge text={`${deleted.length} 个`} tone="neutral" />
          </div>
          <p style={{ margin: 0, fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.65 }}>
            删除的插件在回收站中保留 30 天或最近 5 次删除，恢复时可以保留原数据。
          </p>
          {deleted.map((item) => (
            <div key={item.pluginId} style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
              padding: '7px 9px',
              borderRadius: 7,
              border: '1px solid var(--line)',
              background: 'var(--surface-soft)',
            }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>{item.name || item.pluginId}</span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>v{item.deletedVersion || '—'}</span>
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>{item.deletedAt ? new Date(item.deletedAt).toLocaleString('zh-CN') : ''}</span>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                {item.restorable ? (
                  <button type="button" style={BTN(true)} onClick={() => restore(item, 'backup')} disabled={busyId === item.pluginId}>从回收站恢复</button>
                ) : (
                  <>
                    <span style={{ fontSize: 10.5, color: '#b45309' }}>回收站备份已清理，请重新放入插件</span>
                    <button type="button" style={BTN(false)} onClick={() => purgeDeleted(item)} disabled={busyId === item.pluginId}>彻底移除记录</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}