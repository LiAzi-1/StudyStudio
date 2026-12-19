import React, { useCallback, useEffect, useState } from 'react';

/**
 * 设置 → 存储与同步：展示学习数据根 / 插件根 / 同步根的真实路径与状态。
 *
 * 所有写操作都先经主进程校验（先校验后落盘）；这里只负责触发与展示错误。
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

const PRE = {
  margin: 0,
  maxHeight: 130,
  overflow: 'auto',
  padding: 6,
  borderRadius: 6,
  background: 'var(--surface-soft)',
  border: '1px solid var(--line)',
  fontSize: 10,
  lineHeight: 1.5,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
};

const STATE_STYLE = {
  ready: { text: '可用', color: '#15803d', background: '#dcfce7' },
  not_initialized: { text: '未初始化', color: '#b45309', background: '#fef3c7' },
  needs_confirm: { text: '待确认', color: '#b45309', background: '#fef3c7' },
  unavailable: { text: '不可用', color: '#b91c1c', background: '#fee2e2' },
  invalid: { text: '不可用', color: '#b91c1c', background: '#fee2e2' },
};

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '—';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MB`;
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function StatusBadge({ state }) {
  const style = STATE_STYLE[state] || STATE_STYLE.unavailable;
  return (
    <span style={{
      fontSize: 10,
      padding: '1px 7px',
      borderRadius: 999,
      fontWeight: 600,
      color: style.color,
      background: style.background,
    }}>{style.text}</span>
  );
}

function PathRow({ title, hint, path: value, state, freeBytes, actions, children }) {
  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{title}</span>
        {state ? <StatusBadge state={state} /> : null}
        {freeBytes ? <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>可用 {formatBytes(freeBytes)}</span> : null}
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>{actions}</div>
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
      }}>{value || '未配置'}</div>
      {hint ? <p style={{ margin: '7px 0 0', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.65 }}>{hint}</p> : null}
      {children}
    </div>
  );
}

export default function StorageSettings() {
  const [config, setConfig] = useState(null);
  const [translation, setTranslation] = useState(null);
  const [migration, setMigration] = useState(null);
  const [migrationPlan, setMigrationPlan] = useState(null);
  const [pluginMigration, setPluginMigration] = useState(null);
  const [syncStatus, setSyncStatus] = useState(null);
  const [syncResult, setSyncResult] = useState(null);
  const [trash, setTrash] = useState(null);
  const [conflicts, setConflicts] = useState([]);
  const [conflictBusy, setConflictBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const api = typeof window !== 'undefined' ? window.openexam?.storage : null;
  const syncApi = typeof window !== 'undefined' ? window.openexam?.sync : null;

  const reload = useCallback(async () => {
    if (!api) {
      setLoading(false);
      setError('当前版本未提供存储设置接口');
      return;
    }
    setLoading(true);
    try {
      const next = await api.getConfig();
      setConfig(next || null);
      if (api.translationStatus) {
        const status = await api.translationStatus().catch(() => null);
        setTranslation(status?.success ? status : null);
      }
      if (api.planMigration) {
        const plan = await api.planMigration().catch(() => null);
        setMigrationPlan(plan || null);
      }
      if (syncApi?.getStatus) {
        const s = await syncApi.getStatus().catch(() => null);
        setSyncStatus(s || null);
      }
      if (syncApi?.listConflicts) {
        const cf = await syncApi.listConflicts().catch(() => null);
        setConflicts(cf?.success ? (cf.items || []) : []);
      }
      if (api.trashList) {
        const list = await api.trashList().catch(() => null);
        setTrash(list?.ok ? list : null);
      }
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => { reload(); }, [reload]);

  const run = async (key, action) => {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      const result = await action();
      if (result?.canceled) return;
      if (!result?.success) throw new Error(result?.message || result?.error || '操作失败');
      setNotice(result.notice || '已保存');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const openRoot = (target) => run('open', () => api.openRoot({ path: target }));

  const chooseAndSetPluginRoot = async () => {
    setBusy('plugin');
    setError('');
    setNotice('');
    try {
      const picked = await api.chooseDirectory({
        title: '选择插件根目录（建议 D:\\StudyStudio\\plugins）',
        defaultPath: config?.pluginRoot || '',
      });
      if (picked?.canceled) return;
      let result = await api.setPluginRoot({ path: picked.path });
      if (!result?.success && result?.code === 'E_CONFIRM_REQUIRED') {
        const ok = window.confirm?.(
          `${result.message}\n\n当前版本的插件迁移在「迁移插件」入口完成；直接切换会让新目录暂时看不到插件。仍要切换吗？`,
        ) ?? false;
        if (!ok) return;
        result = await api.setPluginRoot({ path: picked.path, confirmMigrate: true });
      }
      if (!result?.success) throw new Error(result?.message || '保存失败');
      setNotice('插件目录已更新。若目录尚未初始化，请点击「初始化插件目录」。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const initPluginRoot = async () => {
    const target = config?.pluginRoot;
    if (!target) return;
    const ok = window.confirm?.(`在「${target}」创建插件目录结构（README、状态目录、回收站）？\n已有文件不会被删除或覆盖。`) ?? false;
    if (!ok) return;
    await run('init', async () => {
      const result = await api.initPluginRoot({ path: target, confirm: true });
      return { ...result, notice: result?.success ? '插件目录已初始化' : result?.message };
    });
  };

  const chooseAndSetSyncRoot = async () => {
    setBusy('sync');
    setError('');
    setNotice('');
    try {
      const picked = await api.chooseDirectory({
        title: '选择同步根目录（云盘同步文件夹或局域网共享）',
        defaultPath: config?.syncRoot || '',
      });
      if (picked?.canceled) return;
      let result = await api.setSyncRoot({ path: picked.path });
      if (!result?.success && result?.code === 'E_UNC_RISK_UNACKED') {
        const ok = window.confirm?.(
          `${result.message}\n\n使用网络共享时：同一时间只建议一台设备执行合并；断线或并发写入可能导致批次重试。确认启用吗？`,
        ) ?? false;
        if (!ok) return;
        result = await api.setSyncRoot({ path: picked.path, acknowledgeRisks: true });
      }
      if (!result?.success) throw new Error(result?.message || '保存失败');
      setNotice('同步目录已保存；双端同步功能将在后续版本启用。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const runSync = async () => {
    if (!syncApi) return;
    setBusy('syncRun');
    setError('');
    setNotice('');
    try {
      const res = await syncApi.run({ direction: 'both' });
      if (!res?.success) throw new Error(res?.error || '同步失败');
      setSyncResult(res);
      const exportedCount = Object.values(res.exported?.counts || {}).reduce((sum, value) => sum + Number(value || 0), 0);
      const importedCount = Object.values(res.imported?.imported || {}).reduce((sum, value) => sum + Number(value || 0), 0);
      setNotice(`同步完成：导出 ${exportedCount} 条，导入 ${importedCount} 条，冲突 ${res.imported?.conflicts?.length || 0} 项。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const toggleSessionSync = async (enabled) => {
    if (!syncApi) return;
    setBusy('sessionSync');
    setError('');
    try {
      await syncApi.setSessionSync({ enabled });
      setNotice(`AI 会话同步已${enabled ? '开启' : '关闭'}${enabled ? '（导出前脱敏）' : ''}`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  // W10-5 冲突合并：保留本地 或 用对端覆盖
  const resolveConflict = async (file, action) => {
    if (!syncApi?.resolveConflict) return;
    setConflictBusy(`${file}:${action}`);
    setError('');
    setNotice('');
    try {
      const res = await syncApi.resolveConflict({ file, action });
      if (!res?.success) throw new Error(res?.error || '处理冲突失败');
      setNotice(action === 'remote' ? '已用对端版本覆盖本地并清除该冲突' : '已保留本地版本并清除该冲突');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setConflictBusy('');
    }
  };

  const migratePlugins = async () => {
    const pending = migrationPlan?.items || [];
    const ok = window.confirm?.(
      `迁移 ${pending.length} 个插件到 ${migrationPlan?.targetRoot || '插件目录'}？\n`
      + '流程：备份私有数据 → 复制到插件根 → 校验文件数与字节 → 切换 → 旧位置移入备份。\n'
      + '学习数据目录（题库 / 错题 / 笔记）不受影响。',
    ) ?? false;
    if (!ok) return;
    setBusy('pluginMigrate');
    setError('');
    setNotice('');
    try {
      const result = await api.runMigration({ confirm: true });
      if (!result?.success) throw new Error(result?.error || '迁移未全部成功，请查看明细');
      setPluginMigration(result || null);
      setNotice(`已迁移 ${result.items?.length || 0} 个插件到插件目录。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const migrateTranslation = async () => {
    const ok = window.confirm?.(
      '把主库中的英语学习卡片、复习记录与错题承接进插件数据目录？\n承接阶段只读旧表，不会立即删除；删除旧表需要在门禁通过后再次确认。',
    ) ?? false;
    if (!ok) return;
    setBusy('translate');
    setError('');
    setNotice('');
    try {
      const result = await api.migrateTranslation({ confirmRetire: false });
      if (!result?.success && !result?.tables?.length) throw new Error(result?.error || '承接失败');
      setMigration(result || null);
      setNotice(result?.success
        ? '英语学习数据已承接，门禁通过后可删除旧表。'
        : '承接完成但逐表行数不一致，请先检查明细。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const cleanupEmptyLegacy = async () => {
    const ok = window.confirm?.(
      '四张旧表都是 0 行，没有可承接的数据。\n确定直接删除这四张空表吗？删除后可在「数据回收站」里按原结构重建。',
    ) ?? false;
    if (!ok) return;
    setBusy('cleanup-legacy');
    setError('');
    setNotice('');
    try {
      const result = await api.cleanupEmptyLegacyTables();
      if (!result?.success) throw new Error(result?.error || '清理失败');
      setNotice(`已删除 ${result.tables?.length || 0} 张空旧表，可在下方数据回收站恢复。`);
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const retireLegacy = async () => {
    const ok = window.confirm?.(
      '门禁已通过。确定删除主库中的 translation_decks / translation_cards / translation_reviews / translation_wrong_book 四张旧表？\n删除后旧数据只能通过迁移前备份恢复，直接降级到旧版本将看不到英语学习数据。',
    ) ?? false;
    if (!ok) return;
    setBusy('retire');
    setError('');
    setNotice('');
    try {
      const result = await api.migrateTranslation({ confirmRetire: true });
      if (!result?.retired?.success) throw new Error(result?.retired?.error || result?.error || '删表未执行');
      setMigration(result || null);
      setNotice('旧表已删除，英语学习插件已切换到独立数据目录。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const restoreTrash = async (id) => {
    setBusy(`trash-restore-${id}`);
    setError('');
    setNotice('');
    try {
      const result = await api.trashRestore(id);
      if (!result?.ok) throw new Error(result?.error || '恢复失败');
      setNotice('已恢复。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  const removeTrash = async (id) => {
    const ok = window.confirm?.('彻底删除这条记录？删除后无法恢复。') ?? false;
    if (!ok) return;
    setBusy(`trash-remove-${id}`);
    setError('');
    setNotice('');
    try {
      const result = await api.trashRemove(id);
      if (!result?.ok) throw new Error(result?.error || '删除失败');
      setNotice('已彻底删除。');
      await reload();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy('');
    }
  };

  if (loading) return <div style={{ fontSize: 12, color: 'var(--muted)' }}>读取存储配置…</div>;
  if (!config) return <div style={{ fontSize: 12, color: 'var(--danger)' }}>{error || '无法读取存储配置'}</div>;

  const pluginState = config.pluginRootStatus?.state;
  const syncState = config.syncRootStatus?.state;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div>
        <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>存储与同步</h3>
        <p style={{ fontSize: 12, color: 'var(--muted)', lineHeight: 1.7, maxWidth: 720 }}>
          学习资料与数据库保存在 <code>{config.studyRoot}</code>，插件保存在 <code>{config.pluginRoot}</code>；两者同级、互不包含（推荐统一放在 D:\StudyStudio 下，分 data 与 plugins 两个子目录）。
          两台设备之间只需把「同步根」指向同一个云盘同步文件夹或局域网共享目录即可互通。
        </p>
      </div>

      {notice ? (
        <div style={{ ...CARD, borderColor: 'var(--ai-success, #16a34a)', color: 'var(--ai-success, #15803d)', fontSize: 11.5 }}>
          {notice}
        </div>
      ) : null}
      {error ? (
        <div style={{ ...CARD, borderColor: 'var(--danger)', color: 'var(--danger)', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>
          {error}
        </div>
      ) : null}

      <PathRow
        title="学习数据目录（只读）"
        hint="题库、错题、笔记、教材、学习计划都在这里；插件迁移与同步都不会移动或改写本目录。"
        path={config.studyRoot}
        state={config.studyRootStatus?.state}
        actions={(
          <button type="button" style={BTN(false)} onClick={() => openRoot(config.studyRoot)}>打开目录</button>
        )}
      />

      <PathRow
        title="插件目录"
        hint={config.pluginRootStatus?.message || '插件（含电路图绘制、电机学图示与英语学习插件）都放在这里。'}
        path={config.pluginRoot}
        state={pluginState}
        freeBytes={config.pluginRootStatus?.freeBytes}
        actions={(
          <>
            <button type="button" style={BTN(false)} onClick={() => openRoot(config.pluginRoot)}>打开目录</button>
            <button type="button" style={BTN(false)} onClick={chooseAndSetPluginRoot} disabled={busy === 'plugin'}>
              {busy === 'plugin' ? '选择中…' : '重新指定'}
            </button>
            {pluginState === 'not_initialized' || pluginState === 'needs_confirm' ? (
              <button type="button" style={BTN(true)} onClick={initPluginRoot} disabled={busy === 'init'}>
                {busy === 'init' ? '初始化中…' : '初始化插件目录'}
              </button>
            ) : null}
          </>
        )}
      >
        {config.pluginRootStatus?.suggestion ? (
          <p style={{ margin: '7px 0 0', fontSize: 11.5, color: '#b45309', lineHeight: 1.65 }}>
            {config.pluginRootStatus.suggestion}
          </p>
        ) : null}
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
          目录结构：<code>插件目录/&lt;插件 ID&gt;/plugin.json</code>、<code>data/</code>（插件私有数据）、
          <code>.studystudio/</code>（扫描缓存、迁移记录、回收站与备份）。
        </div>
      </PathRow>

      {migrationPlan?.items?.length ? (
        <div style={CARD}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>旧插件目录迁移</span>
            <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
              {migrationPlan.items.length} 个插件 · {formatBytes(migrationPlan.totalBytes)}
            </span>
            <div style={{ marginLeft: 'auto' }}>
              <button
                type="button"
                style={BTN(true)}
                onClick={migratePlugins}
                disabled={busy === 'pluginMigrate' || !migrationPlan.canRun}
              >{busy === 'pluginMigrate' ? '迁移中…' : '迁移到插件目录'}</button>
            </div>
          </div>
          <p style={{ margin: '7px 0 0', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
            从 <code>{migrationPlan.sourceRoot}</code> 迁移到 <code>{migrationPlan.targetRoot}</code>。
            迁移前会把每个插件的 data/ 备份到学习数据目录下的 backups/plugin-migration，学习数据本身不移动。
          </p>
          {migrationPlan.blockedReasons?.length ? (
            <div style={{ marginTop: 6, fontSize: 11, color: '#b45309', lineHeight: 1.7 }}>
              {migrationPlan.blockedReasons.map((item, index) => <div key={index}>· {item}</div>)}
            </div>
          ) : null}
          {pluginMigration ? (
            <div style={{ marginTop: 7, fontSize: 11, lineHeight: 1.7 }}>
              <div>批次：{pluginMigration.batchId}</div>
              <div>备份：{pluginMigration.backupDir}</div>
              {(pluginMigration.items || []).map((item) => (
                <div key={item.pluginId} style={{ color: item.success ? 'var(--muted)' : '#b91c1c' }}>
                  {item.pluginId}：{item.success ? `已迁移（${item.files} 个文件）` : `失败：${item.error}`}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <PathRow
        title="同步目录（可选）"
        hint={syncState ? (config.syncRootStatus?.message || '') : '未配置同步目录。仅个人双端互通需要；配置后两端指向同一目录即可。'}
        path={config.syncRoot || ''}
        state={syncState}
        freeBytes={config.syncRootStatus?.freeBytes}
        actions={(
          <>
            {config.syncRoot ? (
              <button type="button" style={BTN(false)} onClick={() => openRoot(config.syncRoot)}>打开目录</button>
            ) : null}
            <button type="button" style={BTN(false)} onClick={chooseAndSetSyncRoot} disabled={busy === 'sync'}>
              {busy === 'sync' ? '选择中…' : (config.syncRoot ? '重新指定' : '配置目录')}
            </button>
            {config.syncRoot ? (
              <button
                type="button"
                style={{ ...BTN(false), color: 'var(--danger)' }}
                onClick={() => run('syncClear', async () => api.setSyncRoot({ clear: true }))}
                disabled={busy === 'syncClear'}
              >清除</button>
            ) : null}
          </>
        )}
      >
        {config.syncRootRiskAckAt ? (
          <p style={{ margin: '7px 0 0', fontSize: 11, color: '#b45309' }}>
            已确认网络共享风险（{new Date(config.syncRootRiskAckAt).toLocaleString('zh-CN')}）。
          </p>
        ) : null}
      </PathRow>

      {config.syncRoot && syncApi ? (
        <div style={CARD}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>双端同步</span>
            <StatusBadge state={syncStatus?.rootState || 'not_initialized'} />
            {syncStatus?.lastSyncAt ? (
              <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
                最近同步 {new Date(syncStatus.lastSyncAt).toLocaleString('zh-CN')}
              </span>
            ) : null}
            {syncStatus?.pendingConflicts ? (
              <span style={{
                fontSize: 10,
                padding: '1px 7px',
                borderRadius: 999,
                fontWeight: 600,
                color: '#b91c1c',
                background: '#fee2e2',
              }}>未决冲突 {syncStatus.pendingConflicts}</span>
            ) : null}
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              {syncStatus?.pendingConflicts ? (
                <button type="button" style={BTN(false)} onClick={() => syncApi.openConflicts()}>查看冲突</button>
              ) : null}
              <button type="button" style={BTN(true)} onClick={runSync} disabled={busy === 'syncRun'}>
                {busy === 'syncRun' ? '同步中…' : '立即同步'}
              </button>
            </div>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, fontSize: 11.5, color: 'var(--muted)' }}>
            <input
              type="checkbox"
              checked={syncStatus?.sessionSyncEnabled !== false}
              disabled={busy === 'sessionSync'}
              onChange={(event) => toggleSessionSync(event.target.checked)}
            />
            同步 AI 会话（导出前自动脱敏，可关闭）
          </label>
          <p style={{ margin: '7px 0 0', fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
            同步白名单：题库、试卷、错题、笔记、练习记录、科目、待办、作文、词汇、AI 会话、英语学习卡片。
            硬排除：应用设置（含 API Key）、导入暂存、分析缓存、日志与回收站。
            两端修改同一对象时保留本地内容，并把对端版本写入 conflicts/ 目录供人工选择。
          </p>
          {syncResult?.imported?.conflicts?.length ? (
            <div style={{ marginTop: 7, fontSize: 11, color: '#b45309', lineHeight: 1.7 }}>
              {syncResult.imported.conflicts.slice(0, 5).map((item, index) => (
                <div key={index}>· {item.table} / {item.pk}（来自 {item.deviceId}）</div>
              ))}
            </div>
          ) : null}
          {syncStatus?.lastError ? (
            <div style={{ marginTop: 7, fontSize: 11, color: 'var(--danger)' }}>{syncStatus.lastError}</div>
          ) : null}
        </div>
      ) : null}

      {config.syncRoot && syncApi && syncApi.listConflicts && (conflicts.length > 0 || syncStatus?.pendingConflicts) ? (
        <div style={CARD}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 13, fontWeight: 700 }}>同步冲突合并（{conflicts.length}）</span>
            <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>两端修改同一对象时的对端版本</span>
            <div style={{ marginLeft: 'auto' }}>
              <button type="button" style={BTN(false)} onClick={() => reload()} disabled={Boolean(busy || conflictBusy)}>刷新</button>
            </div>
          </div>
          {conflicts.length === 0 ? (
            <div style={{ marginTop: 7, fontSize: 11, color: 'var(--muted)' }}>
              没有可合并的行级冲突（插件文件级冲突请在「查看冲突」目录中处理）。
            </div>
          ) : conflicts.map((item) => (
            <div key={item.file} style={{ marginTop: 8, padding: '8px 10px', border: '1px solid var(--line)', borderRadius: 8, fontSize: 11.5 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <b>{item.table}</b>
                <span style={{ color: 'var(--muted)' }}>主键 {item.pk}</span>
                <span style={{ color: 'var(--muted)' }}>来自 {item.deviceId || '对端'}</span>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    style={BTN(false)}
                    disabled={Boolean(conflictBusy)}
                    onClick={() => resolveConflict(item.file, 'local')}
                  >{conflictBusy === `${item.file}:local` ? '处理中…' : '保留本地'}</button>
                  <button
                    type="button"
                    style={BTN(true)}
                    disabled={Boolean(conflictBusy)}
                    onClick={() => resolveConflict(item.file, 'remote')}
                  >{conflictBusy === `${item.file}:remote` ? '覆盖中…' : '用对端覆盖'}</button>
                </div>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 6 }}>
                <div>
                  <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 2 }}>本地</div>
                  <pre style={PRE}>{JSON.stringify(item.local, null, 2)}</pre>
                </div>
                <div>
                  <div style={{ fontSize: 10, color: 'var(--muted)', marginBottom: 2 }}>对端</div>
                  <pre style={PRE}>{JSON.stringify(item.remote, null, 2)}</pre>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>英语学习插件数据</span>
          <StatusBadge state={translation?.legacyPresent?.length ? 'needs_confirm' : 'ready'} />
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {translation?.legacyPresent?.length ? (
              <button type="button" style={BTN(true)} onClick={migrateTranslation} disabled={busy === 'translate'}>
                {busy === 'translate' ? '承接中…' : '承接数据到插件目录'}
              </button>
            ) : null}
            {translation?.legacyPresent?.length && (translation.plan || []).length && (translation.plan || []).every((item) => !item.rows) ? (
              <button type="button" style={{ ...BTN(false), color: 'var(--danger)' }} onClick={cleanupEmptyLegacy} disabled={busy === 'cleanup-legacy'}>
                {busy === 'cleanup-legacy' ? '清理中…' : '清理 0 行旧表'}
              </button>
            ) : null}
            {translation?.legacyPresent?.length && migration?.gates?.ok ? (
              <button type="button" style={{ ...BTN(false), color: 'var(--danger)' }} onClick={retireLegacy} disabled={busy === 'retire'}>
                {busy === 'retire' ? '删除中…' : '门禁通过，删除旧表'}
              </button>
            ) : null}
          </div>
        </div>
        <p style={{ margin: '7px 0 0', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
          原「中译英练习」已更名为英语学习插件；卡片、复习与错题会从主库承接进
          <code> 插件目录/english-learning/data/english-learning.db</code>。承接不删除旧表，删表需门禁通过并再次确认。
        </p>
        {translation?.plan?.length ? (
          <div style={{ marginTop: 7, fontSize: 11, color: 'var(--muted)', lineHeight: 1.7 }}>
            待承接：{translation.plan.map((item) => `${item.table}（${item.rows} 行）`).join('、')}
          </div>
        ) : (
          <div style={{ marginTop: 7, fontSize: 11, color: 'var(--muted)' }}>主库已无旧表，英语学习插件正在使用独立数据目录。</div>
        )}
        {migration ? (
          <div style={{ marginTop: 8, fontSize: 11, lineHeight: 1.7 }}>
            <div>门禁：{migration.gates?.ok ? '通过' : `未通过（${(migration.gates?.failures || []).join('；')}）`}</div>
            {(migration.tables || []).map((item) => (
              <div key={item.table} style={{ color: item.sourceRows === item.targetRows ? 'var(--muted)' : '#b45309' }}>
                {item.table}：源 {item.sourceRows} 行 → 目标 {item.targetRows} 行
              </div>
            ))}
            {migration.rejects?.length ? (
              <div style={{ color: '#b45309' }}>{migration.rejects.length} 条记录未能承接，已保留在旧表。</div>
            ) : null}
            {migration.backup ? <div>迁移前备份：{migration.backup.name}</div> : null}
          </div>
        ) : null}
      </div>

      <div style={CARD}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>数据回收站</span>
          <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>
            保留 {trash?.retainDays ?? 30} 天 / 同类最近 {trash?.retainCount ?? 5} 次删除
          </span>
        </div>
        <p style={{ margin: '7px 0 0', fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.7 }}>
          删除的写作模板、清理的 0 行旧表、移除的插件删除记录都会先放到这里，期限内可以恢复。
        </p>
        {trash?.items?.length ? trash.items.map((item) => (
          <div
            key={item.id}
            style={{
              display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
              marginTop: 6, padding: '7px 9px', border: '1px solid var(--line)', borderRadius: 7, fontSize: 11.5,
            }}
          >
            <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 999, background: 'var(--surface-soft)', color: 'var(--muted)' }}>
              {item.kindLabel}
            </span>
            <span title={item.detail || item.label} style={{ fontWeight: 600, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.label}
            </span>
            <span style={{ color: 'var(--muted)' }}>
              {item.deletedAt ? new Date(item.deletedAt).toLocaleString('zh-CN') : '—'}
              {' · '}
              {item.expiresAt ? `${new Date(item.expiresAt).toLocaleDateString('zh-CN')} 到期` : ''}
            </span>
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
              <button
                type="button"
                style={BTN(false)}
                onClick={() => restoreTrash(item.id)}
                disabled={Boolean(busy)}
              >恢复</button>
              <button
                type="button"
                style={{ ...BTN(false), color: 'var(--danger)' }}
                onClick={() => removeTrash(item.id)}
                disabled={Boolean(busy)}
              >彻底删除</button>
            </div>
          </div>
        )) : (
          <div style={{ marginTop: 7, fontSize: 11, color: 'var(--muted)' }}>回收站是空的。</div>
        )}
      </div>

      <div style={{ ...CARD, fontSize: 11.5, color: 'var(--muted)', lineHeight: 1.8 }}>
        <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: 4 }}>最近一次校验</div>
        <div>{config.lastValidatedAt ? new Date(config.lastValidatedAt).toLocaleString('zh-CN') : '尚未校验'}</div>
        <div style={{ marginTop: 6 }}>设备标识：{config.deviceId || '—'}（仅本机使用，不参与同步）</div>
      </div>
    </div>
  );
}