'use strict';
/**
 * 双端实时事件中枢：SSE（Server-Sent Events）广播。
 *
 * 移动端通过 /api/v1/events 建立长连接；任何一端写入数据后调用 emit(scope)，
 * 服务端把变更事件推给所有已连接设备，触发对端页面刷新。
 * 心跳帧避免代理/系统休眠断链，客户端负责断线重连。
 */

const HEARTBEAT_MS = 25000;

function createEventHub({ heartbeatMs = HEARTBEAT_MS } = {}) {
  const clients = new Set();
  let seq = 0;

  const timer = setInterval(() => {
    const frame = `: ping ${Date.now()}\n\n`;
    for (const res of clients) {
      try {
        res.write(frame);
      } catch {
        clients.delete(res);
      }
    }
  }, heartbeatMs);
  if (typeof timer.unref === 'function') timer.unref();

  function attach(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    clients.add(res);

    const cleanup = () => {
      clients.delete(res);
      try { res.end(); } catch { /* 忽略 */ }
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    return cleanup;
  }

  function emit(scope, detail) {
    seq += 1;
    const payload = {
      seq,
      scope: String(scope || 'data'),
      at: new Date().toISOString(),
      ...(detail && typeof detail === 'object' ? detail : {}),
    };
    const frame = `event: change\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      try {
        res.write(frame);
      } catch {
        clients.delete(res);
      }
    }
    return payload;
  }

  function size() {
    return clients.size;
  }

  function closeAll() {
    clearInterval(timer);
    for (const res of clients) {
      try { res.end(); } catch { /* 忽略 */ }
    }
    clients.clear();
  }

  return { attach, emit, size, closeAll };
}

module.exports = { createEventHub, HEARTBEAT_MS };
