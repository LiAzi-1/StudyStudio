import React, { useEffect, useMemo, useState } from 'react';
import qrcode from 'qrcode-generator';

/**
 * 设置 → 存储与同步 → 移动端互通。
 * 开启本机局域网 HTTP 网关，手机扫码进入移动学习页；数据仍落在本机数据库。
 */

const BTN = (primary) => ({
  border: primary ? '1px solid var(--accent)' : '1px solid var(--line)',
  background: primary ? 'var(--accent)' : 'var(--surface)',
  color: primary ? '#fff' : 'var(--text)',
  borderRadius: 7,
  padding: '6px 12px',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
});

const CARD = {
  border: '1px solid var(--line)',
  borderRadius: 10,
  background: 'var(--surface)',
  padding: 14,
};

const HINT = { fontSize: 11.5, lineHeight: 1.8, color: 'var(--muted)', margin: '8px 0 0' };

function formatRemaining(ms) {
  if (!ms || ms <= 0) return '已过期';
  const total = Math.ceil(ms / 1000);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

export default function InteropPanel() {
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [now, setNow] = useState(Date.now());

  const api = typeof window !== 'undefined' ? window.openexam?.interop : null;

  useEffect(() => {
    if (!api?.status) return;
    api.status()
      .then((res) => { if (res?.running) setInfo(res); })
      .catch(() => { /* 忽略 */ });
  }, [api]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  async function handleStart() {
    if (!api?.start) {
      setError('当前环境不支持移动端互通');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.start();
      if (res?.success === false) setError(res.error || '启动失败');
      else setInfo(res);
    } catch (err) {
      setError(err?.message || '启动失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleStop() {
    setBusy(true);
    try {
      await api?.stop?.();
    } catch { /* 忽略 */ }
    setInfo(null);
    setError('');
    setBusy(false);
  }

  async function handleRefresh() {
    if (!api?.refreshCode) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.refreshCode();
      if (res?.running) setInfo(res);
      else if (res?.error) setError(res.error);
    } catch (err) {
      setError(err?.message || '刷新失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeDevices() {
    if (!api?.revokeDevices) return;
    if (!window.confirm('撤销后所有已配对手机都需要重新扫码，继续？')) return;
    setBusy(true);
    setError('');
    try {
      await api.revokeDevices();
    } catch (err) {
      setError(err?.message || '撤销失败');
    } finally {
      setBusy(false);
    }
  }

  const urls = info?.urls || [];
  const safeIndex = Math.min(activeIndex, Math.max(urls.length - 1, 0));
  const activeUrl = urls[safeIndex]?.url || '';
  const qrSvg = useMemo(() => {
    if (!activeUrl) return '';
    try {
      const qr = qrcode(0, 'M');
      qr.addData(activeUrl);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch {
      return '';
    }
  }, [activeUrl]);

  const remaining = info?.pairExpiresAt ? new Date(info.pairExpiresAt).getTime() - now : 0;

  return (
    <div style={CARD}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>移动端互通</span>
        <span style={{ fontSize: 10.5, color: 'var(--muted)' }}>同一 Wi-Fi 下，手机扫码学习，数据保存于本机</span>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 6 }}>
          {info?.running ? (
            <>
              <button type="button" style={BTN(false)} disabled={busy} onClick={handleRefresh}>刷新配对码</button>
              <button type="button" style={BTN(false)} disabled={busy} onClick={handleRevokeDevices}>撤销设备</button>
              <button type="button" style={BTN(false)} disabled={busy} onClick={handleStop}>关闭互通</button>
            </>
          ) : (
            <button type="button" style={BTN(true)} disabled={busy} onClick={handleStart}>
              {busy ? '启动中…' : '开启互通'}
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p style={{ ...HINT, color: 'var(--danger, #b91c1c)' }}>{error}</p>
      ) : null}

      {!info?.running ? (
        <p style={HINT}>
          开启后会在本机启动一个仅限局域网访问的服务。让手机和电脑连接同一个 Wi-Fi，用手机浏览器扫描二维码即可背卡、观看和小测；关闭互通或退出应用时服务自动停止。
        </p>
      ) : (
        <div style={{ marginTop: 12, display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ width: 180 }}>
            <div style={{ width: 180, height: 180, background: '#fff', borderRadius: 10, padding: 8, border: '1px solid var(--line)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              {qrSvg ? <div style={{ width: '100%' }} dangerouslySetInnerHTML={{ __html: qrSvg }} /> : <span style={{ fontSize: 11, color: '#94a3b8' }}>无可用地址</span>}
            </div>
          </div>

          <div style={{ flex: 1, minWidth: 220, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div>
              <div style={{ fontSize: 11, color: 'var(--muted)' }}>配对码（{formatRemaining(remaining)}）</div>
              <div style={{ fontSize: 26, fontWeight: 800, letterSpacing: 6, color: 'var(--accent)' }}>{info.pairCode}</div>
            </div>
            <div>
              <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 4 }}>手机访问地址（同一 Wi-Fi）</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                {urls.map((item, index) => (
                  <button
                    key={`${item.address}-${index}`}
                    type="button"
                    onClick={() => setActiveIndex(index)}
                    style={{
                      textAlign: 'left',
                      border: activeIndex === index ? '1px solid var(--accent)' : '1px solid var(--line)',
                      background: activeIndex === index ? 'var(--accent-soft, rgba(56,189,248,0.12))' : 'var(--surface)',
                      borderRadius: 7,
                      padding: '6px 9px',
                      fontSize: 11.5,
                      color: 'var(--text)',
                      cursor: 'pointer',
                      wordBreak: 'break-all',
                    }}
                  >
                    <b style={{ fontWeight: 600 }}>{item.address}</b>
                    <span style={{ color: 'var(--muted)' }}>{item.interfaceName ? ` · ${item.interfaceName}` : ''}</span>
                  </button>
                ))}
              </div>
            </div>
            <p style={HINT}>
              二维码 {formatRemaining(remaining)} 后过期，过期后点「刷新配对码」。手机首次扫码后会保存设备令牌（默认 180 天），之后打开已安装的主屏图标即可直接进入，无需反复扫码；关闭互通或重启应用不会作废设备令牌。需要让所有手机重新配对时点「撤销设备」。
            </p>
          </div>
        </div>
      )}
    </div>
  );
}