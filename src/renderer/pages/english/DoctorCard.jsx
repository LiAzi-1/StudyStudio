import React, { useCallback, useEffect, useRef, useState } from "react";

const ACTION_LABELS = {
  restoreManifest: "一键补全清单",
  rebuild: "重建数据结构",
  revalidate: "重新校验",
  fixMarkKind: "迁移历史长难句",
  fixWordBankExamples: "修复词表例句",
  fixCardKind: "修正词条类型",
  reclassifyCards: "重新分类全部词条",
  enrichCards: "补全一批",
  enrichAll: "一次性补全全部",
  enrichDeep: "重译例句中文",
};

const SEVERITY_LABELS = {
  blocked: "需处理",
  degraded: "提醒",
  info: "提示",
};

const POLL_INTERVAL_MS = 1500;

function englishApi() {
  return window.openexam?.english;
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
}

/** 剩余时间估算：用已跑完的批次均值外推 */
function estimateLeft(task) {
  const done = Number(task?.done) || 0;
  const total = Number(task?.total) || 0;
  const elapsed = Number(task?.elapsedMs) || 0;
  if (!done || !total || done >= total) return 0;
  return Math.round((elapsed / done) * (total - done));
}

export default function DoctorCard({ onStateChange }) {
  const [check, setCheck] = useState(null);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [open, setOpen] = useState(true);
  const [task, setTask] = useState(null);

  const aliveRef = useRef(true);
  const refreshRef = useRef(null);
  // 已经播报过的结束时间戳，避免轮询重复弹同一条完成消息
  const lastFinishedRef = useRef(0);

  const refresh = useCallback(async () => {
    const api = englishApi();
    try {
      const [nextCheck, nextDetail] = await Promise.all([
        api?.doctor?.check?.() ?? null,
        window.openexam?.plugins?.detail?.("english-learning") ?? null,
      ]);
      if (nextCheck) setCheck(nextCheck);
      if (nextDetail?.plugin) setDetail(nextDetail.plugin);
      if (nextCheck) onStateChange?.(nextCheck);
    } catch (error) {
      setMessage(error?.message || "读取插件自检信息失败");
    }
  }, [onStateChange]);

  refreshRef.current = refresh;

  useEffect(() => {
    refresh();
  }, [refresh]);

  /** 轮询后台补全任务，直到 running 变 false；返回最后一次状态 */
  const pollLoop = async () => {
    for (;;) {
      if (!aliveRef.current) return null;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
      if (!aliveRef.current) return null;
      let next = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        const response = await englishApi()?.doctor?.action?.({ name: "enrichStatus" });
        next = response?.task || null;
      } catch {
        next = null;
      }
      if (!next) return null;
      setTask(next);
      if (!next.running) {
        if (next.finishedAt && next.finishedAt !== lastFinishedRef.current) {
          lastFinishedRef.current = next.finishedAt;
          const verb = next.error ? "中断" : next.stopped ? "已停止" : "完成";
          setMessage(
            `一次性补全${verb}：成功 ${next.repaired} 张，失败 ${next.failed} 张，仍剩 ${next.remaining} 张待补全。`,
          );
          await refreshRef.current?.();
        }
        return next;
      }
    }
  };

  // 页面切走再回来时把进度接上，不用重新点一次
  useEffect(() => {
    aliveRef.current = true;
    (async () => {
      try {
        const response = await englishApi()?.doctor?.action?.({ name: "enrichStatus" });
        if (!aliveRef.current) return;
        const next = response?.task;
        if (!next) return;
        setTask(next);
        if (next.running) pollLoop();
        else if (next.finishedAt) lastFinishedRef.current = next.finishedAt;
      } catch {
        /* 旧版本没有这个动作，忽略 */
      }
    })();
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const startEnrichAll = async (pendingCount = 0, deep = false) => {
    const api = englishApi();
    if (!api?.doctor?.action) return;
    const actionName = deep ? "enrichDeep" : "enrichAll";
    const label = ACTION_LABELS[actionName];
    const tip = deep
      ? `将为 ${pendingCount || "全部"} 张「例句中文对不上」的词条重新翻译例句（只改例句译文，不动英文例句、释义和复习进度）。\n\n耗时较长，期间可以随时点「停止」。继续吗？`
      : pendingCount > 0
        ? `将用内置联网词典一次性补全全部 ${pendingCount} 张待补词条（缺例句 / 缺释义 / 缺音标）。\n\n只改例句、中文释义和音标，不动复习进度；执行前会自动备份一次数据库。\n耗时较长（每批 20 张约 20 秒），期间可以随时点「停止」，进度会一直显示。继续吗？`
        : "将用内置联网词典一次性补全全部待补词条。继续吗？";
    if (!window.confirm?.(tip)) return;

    setBusy(actionName);
    setMessage("");
    try {
      const response = await api.doctor.action({ name: actionName, confirm: true });
      if (!response?.success) {
        setMessage(`${label}失败：${response?.message || "未知原因"}`);
        return;
      }
      if (response.task) setTask(response.task);
      if (!response.started) {
        setMessage(response.message || "没有需要补全的词条");
        await refreshRef.current?.();
        return;
      }
      setMessage(`已开始处理 ${response.total} 张，进度会自动刷新；可以先切去别处，回来还能接着看。`);
      await pollLoop();
    } catch (error) {
      setMessage(error?.message || "操作失败");
    } finally {
      setBusy("");
    }
  };

  const stopEnrich = async () => {
    try {
      const response = await englishApi()?.doctor?.action?.({ name: "enrichStop" });
      if (response?.task) setTask(response.task);
      setMessage(response?.message || "已请求停止");
    } catch (error) {
      setMessage(error?.message || "停止失败");
    }
  };

  const runAction = async (name, item = null) => {
    const api = englishApi();
    if (!api?.doctor?.action) return;
    if (name === "enrichAll" || name === "enrichDeep") {
      await startEnrichAll(Number(item?.count) || 0, name === "enrichDeep");
      return;
    }
    if (name === "restoreManifest" && !window.confirm?.("将从随包模板补全 plugin.json，不会改动 data/ 目录。继续吗？")) return;
    if (name === "rebuild" && !window.confirm?.("将重建插件数据库结构，原文件会先留存副本到 data/backups。继续吗？")) return;
    if (name === "fixMarkKind" && !window.confirm?.("将把历史误标为生词的长句迁入长难句库，并软删对应整句卡片；执行前会自动备份数据库。继续吗？")) return;
    if (name === "fixWordBankExamples" && !window.confirm?.("将把误当例句的选词填空选项表替换为同一试卷正文里的真实原句，并同步卡片例句；执行前会自动备份数据库。继续吗？")) return;
    if (name === "fixCardKind" && !window.confirm?.("将按词条形态回填 card_kind（单词/词组标记），只改这一列，不动复习进度；执行前会自动备份数据库。继续吗？")) return;
    if (name === "reclassifyCards" && !window.confirm?.("将按备注与词条形态重算全部分类：备注写「会拼写/写作」的归写作词汇，标注「熟词僻义」的归僻义，词组/句型归词组。只改分类，不动复习进度；你在词库里手动改过的卡不会被覆盖。继续吗？")) return;
    if (name === "enrichCards" && !window.confirm?.("将用内置联网词典补全缺例句/缺释义的词条（每批 20 张），只改例句、释义和音标，不动复习进度。继续吗？")) return;
    setBusy(name);
    setMessage("");
    try {
      const result = await api.doctor.action({ name, confirm: true });
      if (result?.success) {
        let extra = "";
        if (name === "fixWordBankExamples" && Number.isFinite(result.repaired)) {
          extra = `（已替换 ${result.repaired} 条）`;
        } else if (name === "fixCardKind" && Number.isFinite(result.repaired)) {
          extra = `（已修正 ${result.repaired} 张）`;
        } else if (name === "reclassifyCards" && Number.isFinite(result.repaired)) {
          const s = result.stats || {};
          extra = `（重算 ${result.scanned || 0} 张，改判 ${result.repaired} 张：写作 ${s.writing || 0} · 僻义 ${s.rare || 0} · 词组 ${s.phrase || 0} · 生词 ${s.new || 0}）`;
        } else if (name === "enrichCards" && Number.isFinite(result.repaired)) {
          const rest = Number(result.remaining) || 0;
          extra = `（本次补全 ${result.repaired} 张，剩余 ${rest} 张${rest > 0 ? "，可再次点击继续" : "，已全部补齐"}）`;
        }
        setMessage(`${ACTION_LABELS[name] || name}完成${extra}`);
      } else {
        setMessage(`${ACTION_LABELS[name] || name}失败：${result?.message || "未知原因"}`);
      }
      await refresh();
    } catch (error) {
      setMessage(error?.message || "操作失败");
    } finally {
      setBusy("");
    }
  };

  const state = check?.state || "unknown";
  const items = Array.isArray(check?.items) ? check.items : [];
  const actionable = items.filter((item) => item.severity !== "info");
  const showDetail = state !== "ok" && open && actionable.length > 0;
  const running = Boolean(task?.running);
  const showProgress = Boolean(task) && (running || Boolean(task?.finishedAt));

  const sourceLabel = check?.source?.label || "—";
  const pluginDir = check?.dirs?.pluginDir || detail?.dataDir || "—";
  const version = detail?.version || check?.plugin?.version || "—";
  const dataVersion = detail?.dataSchemaVersion ?? check?.plugin?.dataSchemaVersion ?? "—";
  const left = estimateLeft(task);

  return (
    <section className={`eh-bar eh-state-${state}`} aria-label="英语学习插件状态">
      <div className="eh-bar-main">
        <span className={`eh-dot eh-dot-${state}`} aria-hidden="true" />
        <strong>英语学习插件</strong>
        <span className="eh-chip">数据源：{sourceLabel}</span>
        <span className="eh-chip">版本：{version}</span>
        <span className="eh-chip">数据结构：v{dataVersion}</span>
        <span className="eh-path" title={pluginDir}>{pluginDir}</span>
        <span className="eh-spacer" />
        <button
          type="button"
          className="eh-btn eh-btn-ghost"
          onClick={refresh}
          disabled={Boolean(busy)}
        >
          刷新状态
        </button>
        {actionable.length > 0 ? (
          <button type="button" className="eh-btn eh-btn-ghost" onClick={() => setOpen((prev) => !prev)}>
            {open ? "收起问题" : `查看问题（${actionable.length}）`}
          </button>
        ) : null}
      </div>

      {message ? <div className="eh-message">{message}</div> : null}

      {showProgress ? (
        <div className="eh-progress">
          <div className="eh-progress-head">
            <span>
              {running
                ? "正在补全词条…"
                : task?.error
                  ? "补全中断"
                  : task?.stopped
                    ? "补全已停止"
                    : "补全完成"}
            </span>
            <span className="eh-progress-count">
              {task.done} / {task.total}（成功 {task.repaired} · 失败 {task.failed}）
            </span>
          </div>
          <div className="eh-progress-bar" role="progressbar" aria-valuenow={task.percent} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ width: `${task.percent || 0}%` }} />
          </div>
          <div className="eh-progress-foot">
            <span>
              剩余 {task.remaining} 张 · 已用 {formatDuration(task.elapsedMs)}
              {running && left > 0 ? ` · 预计还需 ${formatDuration(left)}` : ""}
            </span>
            {running ? (
              <button type="button" className="eh-btn eh-btn-ghost" onClick={stopEnrich}>
                停止
              </button>
            ) : null}
          </div>
          {task?.error ? <div className="eh-progress-error">{task.error}</div> : null}
        </div>
      ) : null}

      {!englishApi() ? (
        <div className="eh-note">当前进程尚未加载插件诊断接口，请重启应用后重试。</div>
      ) : null}

      {showDetail ? (
        <ul className="eh-items">
          {actionable.map((item) => (
            <li key={`${item.code}-${item.path || item.title}`} className={`eh-item eh-item-${item.severity}`}>
              <div className="eh-item-head">
                <span className="eh-item-badge">{SEVERITY_LABELS[item.severity] || item.severity}</span>
                <strong>{item.title || item.message}</strong>
                <code>{item.code}</code>
              </div>
              {item.detail ? <div className="eh-item-detail">{item.detail}</div> : null}
              {item.path ? <div className="eh-item-path">{item.path}</div> : null}
              {item.suggestion ? <div className="eh-item-suggestion">{item.suggestion}</div> : null}
              <div className="eh-item-actions">
                {(item.actions || []).map((action) => {
                  const label = ACTION_LABELS[action] || action;
                  const withCount = (action === "enrichAll" || action === "enrichDeep") && Number(item.count) > 0
                    ? `${label}（${item.count} 张）`
                    : label;
                  return (
                    <button
                      key={action}
                      type="button"
                      className="eh-btn"
                      disabled={Boolean(busy) || running}
                      onClick={() => runAction(action, item)}
                    >
                      {busy === action ? "执行中…" : withCount}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
