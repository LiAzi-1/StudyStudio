import React, { useCallback, useEffect, useState } from "react";

const VERDICT_LABELS = {
  correct: "正确",
  partial: "部分正确",
  wrong: "错误",
  skipped: "已跳过",
};

function unwrap(response) {
  if (!response) throw new Error("试卷接口无响应");
  if (response.ok === false) {
    const error = new Error(response.message || response.code || "操作失败");
    error.code = response.code;
    throw error;
  }
  return response.data ?? response;
}

function paperApi() {
  return window.openexam?.translationReview?.paper;
}

function hintFor(parse, level) {
  if (!parse) return "";
  if (level === 1) {
    const focus = parse.main?.[0];
    return focus ? `先抓主干：${focus.r}` : "先找谓语动词";
  }
  if (level === 2) {
    return `分块角色：${(parse.main || []).map((piece) => piece.r).join(" / ") || "主干"}`;
  }
  if (level === 3) {
    return parse.main?.[0]?.t ? `从「${parse.main[0].t.slice(0, 24)}」开始` : "先写主语，再补谓语";
  }
  return "";
}

export default function ZhPractice({ paperId, initialSentence = null, onClose }) {
  const [sessionId, setSessionId] = useState("");
  const [item, setItem] = useState(initialSentence ? {
    sentenceId: initialSentence.id,
    text: initialSentence.text,
    index: 1,
    planned: 1,
  } : null);
  const [answer, setAnswer] = useState("");
  const [result, setResult] = useState(null);
  const [parse, setParse] = useState(null);
  const [counts, setCounts] = useState(null);
  const [hintLevel, setHintLevel] = useState(0);
  const [hint, setHint] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const open = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const data = unwrap(await paperApi().practiceOpen({ paperId }));
      setSessionId(data.session.id);
      setCounts({ planned: data.session.planned, actions: data.session.done, completed: 0, skipped: 0 });
      if (!initialSentence) {
        const nextData = unwrap(await paperApi().practiceNext({ sessionId: data.session.id }));
        if (nextData.done) {
          setDone(true);
        } else {
          setItem(nextData.item);
          setCounts(nextData.counts);
        }
      }
    } catch (err) {
      setError(err?.message || "打开练习失败");
    } finally {
      setBusy(false);
    }
  }, [paperId, initialSentence]);

  useEffect(() => { open(); }, [open]);

  const loadNext = async (id) => {
    const nextData = unwrap(await paperApi().practiceNext({ sessionId: id }));
    setAnswer("");
    setResult(null);
    setParse(null);
    setHintLevel(0);
    setHint("");
    setNotice("");
    if (nextData.done) {
      setDone(true);
      setItem(null);
    } else {
      setItem(nextData.item);
    }
    setCounts(nextData.counts);
  };

  const submit = async () => {
    if (!item || !sessionId) return;
    if (!answer.trim()) {
      setError("请先写下中文译文");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = unwrap(await paperApi().practiceSubmit({
        sessionId, sentenceId: item.sentenceId, answer, hintLevel,
      }));
      setResult(data);
      setCounts(data.counts);
      try {
        const parsed = unwrap(await paperApi().sentenceParse({ sentenceId: item.sentenceId, force: false }));
        setParse(parsed.parse);
      } catch { /* 解析失败不影响判分展示 */ }
    } catch (err) {
      setError(err?.message || "提交失败");
    } finally {
      setBusy(false);
    }
  };

  const skipOne = async () => {
    if (!item || !sessionId) return;
    setBusy(true);
    setError("");
    try {
      const data = unwrap(await paperApi().practiceSkip({ sessionId, sentenceId: item.sentenceId, hintLevel }));
      setCounts(data.counts);
      setNotice("已跳过这句，跳过不计入完成。");
      await loadNext(sessionId);
    } catch (err) {
      setError(err?.message || "跳过失败");
    } finally {
      setBusy(false);
    }
  };

  const nextOne = async () => {
    if (!sessionId) return;
    setBusy(true);
    try {
      await loadNext(sessionId);
    } catch (err) {
      setError(err?.message || "取下一句失败");
    } finally {
      setBusy(false);
    }
  };

  const tierHint = () => {
    const next = Math.min(3, hintLevel + 1);
    setHintLevel(next);
    setHint(hintFor(parse, next));
  };

  const claimCorrect = () => {
    setNotice("判分仅供参考，本次结果不改分。");
  };

  const finish = async () => {
    if (sessionId) {
      try { unwrap(await paperApi().practiceClose({ sessionId })); } catch { /* 忽略关闭失败 */ }
    }
    onClose?.();
  };

  const onKeyDown = (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <aside className="tr-drawer" role="dialog" aria-label="英译中练习">
      <div className="tr-drawer-head">
        <strong>英译中练习</strong>
        <span className="tw-muted">
          {counts ? `第 ${counts.actions + (done ? 0 : 1)} / ${counts.planned}` : ""}
        </span>
        <span className="tw-spacer" />
        <button type="button" className="tw-btn" onClick={finish}>结束</button>
      </div>
      <div className="tr-drawer-body">
        {error ? <p className="paper-hint" role="alert">{error}</p> : null}
        {notice ? <p className="paper-hint" role="status">{notice}</p> : null}

        {done ? (
          <div className="paper-side-empty">本次练习已完成。{counts ? `完成 ${counts.completed} · 动作 ${counts.actions} · 跳过 ${counts.skipped}` : ""}</div>
        ) : item ? (
          <>
            <p className="paper-sentence-source">{item.text}</p>
            <textarea
              className="tw-input"
              rows={4}
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder="写出整句中文（Ctrl+Enter 提交）"
              aria-label="我的中文译文"
              disabled={Boolean(result)}
            />
            {!result ? (
              <div className="paper-detail-actions" style={{ marginTop: 8 }}>
                <button type="button" className="tw-btn tw-btn-primary" disabled={busy} onClick={submit}>提交</button>
                <button type="button" className="tw-btn tw-btn-ghost" disabled={busy} onClick={skipOne}>跳过</button>
                <button type="button" className="tw-btn tw-btn-ghost" disabled={hintLevel >= 3} onClick={tierHint}>
                  {hintLevel ? `已用 ${hintLevel} 级提示` : "提示"}
                </button>
                <button type="button" className="tw-btn tw-btn-ghost" onClick={claimCorrect}>我认为正确</button>
              </div>
            ) : (
              <>
                <div className="paper-practice-result">
                  <span className={`tw-chip ${result.verdict === "correct" ? "is-new" : "is-warn"}`}>
                    {VERDICT_LABELS[result.verdict] || result.verdict}
                  </span>
                  <span className="tw-muted">相似度 {Number(result.score).toFixed(4)}</span>
                </div>
                {result.referenceAvailable ? (
                  <p className="paper-sentence-zh">参考译文（{result.reference.source === "manual" ? "我的译文" : "AI"}）：{result.reference.zh}</p>
                ) : (
                  <p className="paper-hint">暂无参考译文，本次判分仅供参考。</p>
                )}
                {parse ? (
                  <div className="paper-block-list">
                    {(parse.main || []).map((piece, index) => (
                      <div key={`m-${index}`} className="paper-block-row-item">
                        <span className="tw-chip">{piece.r}</span>
                        <span>{piece.t}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="paper-detail-actions" style={{ marginTop: 8 }}>
                  <button type="button" className="tw-btn" onClick={nextOne} disabled={busy}>下一句</button>
                </div>
              </>
            )}
            {hint ? <p className="paper-hint" role="status">{hint}</p> : null}
          </>
        ) : (
          <div className="paper-loading">准备练习…</div>
        )}

        {counts ? (
          <div className="paper-practice-counts">
            <span>完成 {counts.completed}</span>
            <span>动作 {counts.actions}</span>
            <span>跳过 {counts.skipped}</span>
          </div>
        ) : null}
      </div>
    </aside>
  );
}