import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

/**
 * 平板「AI 助教」页：一次性问答（每次新开会话，不落库）。
 * 复用手机端同一接口 POST /api/v1/ai/chat。
 */
export default function TabletAIChat() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const listRef = useRef(null);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, busy]);

  const send = async () => {
    const question = input.trim();
    if (!question || busy) return;
    setInput('');
    setError('');
    const next = [...messages, { role: 'user', content: question }];
    setMessages(next);
    setBusy(true);
    try {
      const data = await api.aiChat(next.map(({ role, content }) => ({ role, content })));
      setMessages((prev) => [...prev, { role: 'assistant', content: data?.content || data?.reply || '（空回复）' }]);
    } catch (err) {
      setError(err?.message || 'AI 请求失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="t-decks t-aichat">
      <div className="t-decks-head">
        <span className="t-decks-title">AI 助教</span>
        <span className="m-hint">每次新开会话 · 不保存记录</span>
      </div>
      {error ? <div className="m-error">{error}</div> : null}
      <div className="t-aichat-list" ref={listRef}>
        {messages.length === 0 ? (
          <div className="m-hint">问点什么吧，例如：帮我讲解一道错题、总结某章知识点。</div>
        ) : messages.map((msg, index) => (
          <div key={index} className={`t-aichat-msg ${msg.role}`}>
            <div className="bubble">{msg.content}</div>
          </div>
        ))}
        {busy ? <div className="m-hint">思考中…</div> : null}
      </div>
      <div className="t-aichat-input">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}
          placeholder="输入问题，Enter 发送"
          disabled={busy}
        />
        <button type="button" className="m-btn primary" disabled={busy || !input.trim()} onClick={send}>
          {busy ? '发送中…' : '发送'}
        </button>
      </div>
    </div>
  );
}