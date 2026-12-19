import React, { useEffect, useState } from 'react';
import { api } from './api.js';
import MobileLearn from './MobileLearn.jsx';
import MobileDecks from './MobileDecks.jsx';

// 与 MobileLearn 共用同一批设置键，保证「学习页默认值」与「hub 设置面板」一致
const BATCH_KEY = 'studystudio:mobile:learnBatch';

/** 读取正整数设置，缺失或非法时回退 */
function readPositiveInt(key, fallback) {
  try {
    const n = Math.floor(Number(localStorage.getItem(key)));
    return Number.isFinite(n) && n > 0 ? String(n) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 移动端「英语学习复习」统一入口：
 * 顶部为 hub 头部（学习/复习 分段 + 学习/复习 两条进度条 + 设置入口），
 * 下方按分段渲染现有学习页（MobileLearn）或复习页（MobileDecks）。
 */
export default function MobileEnglishHub({ onQuiz }) {
  const [seg, setSeg] = useState('learn');
  const [stats, setStats] = useState(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [batchSize, setBatchSize] = useState(() => readPositiveInt(BATCH_KEY, '10'));

  // 挂载时拉取一次英文学习/复习统计；失败静默，字段缺失一律按 0 兜底
  // 说明：英语进度来自桌面英语数据域 getStats（经互通 desktopInvoke 透传，字段含
  // total/learnedCount/dueCount/reviewedToday）；/api/v1/stats 是刷题统计、不含这些字段，故不用它。
  useEffect(() => {
    let alive = true;
    api.desktopInvoke('getStats', {})
      .then((data) => { if (alive) setStats(data || {}); })
      .catch(() => { /* 静默失败，进度条显示 0 */ });
    return () => { alive = false; };
  }, []);

  const total = Number(stats?.total) || 0;
  const learned = Number(stats?.learnedCount) || 0;
  const dueCount = Number(stats?.dueCount) || 0;
  const reviewedToday = Number(stats?.reviewedToday) || 0;

  const learnPct = total > 0 ? Math.min(100, Math.round((learned / total) * 100)) : 0;
  const reviewDenom = dueCount + reviewedToday;
  const reviewPct = reviewDenom > 0 ? Math.min(100, Math.round((reviewedToday / reviewDenom) * 100)) : 0;

  function openSheet() {
    // 打开时用已保存值回填，便于确认当前默认
    setBatchSize(readPositiveInt(BATCH_KEY, '10'));
    setSheetOpen(true);
  }

  function saveSettings() {
    const size = Math.floor(Number(batchSize));
    const safeSize = Number.isFinite(size) && size > 0 ? size : 10;
    try {
      localStorage.setItem(BATCH_KEY, String(safeSize));
    } catch { /* 忽略存储失败 */ }
    setBatchSize(String(safeSize));
    setSheetOpen(false);
  }

  return (
    <div className="mhub">
      <div className="mhub-head">
        <div className="mhub-top">
          <div className="mhub-seg" role="tablist" aria-label="学习 / 复习">
            <button
              type="button"
              role="tab"
              aria-selected={seg === 'learn'}
              className={`mhub-seg-btn${seg === 'learn' ? ' is-active' : ''}`}
              onClick={() => setSeg('learn')}
            >
              学习
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={seg === 'review'}
              className={`mhub-seg-btn${seg === 'review' ? ' is-active' : ''}`}
              onClick={() => setSeg('review')}
            >
              复习
            </button>
          </div>
          <button type="button" className="mhub-settings-btn" onClick={openSheet}>⚙ 设置</button>
        </div>

        <div className="mhub-progress">
          <div className="mhub-prog">
            <span className="mhub-prog-label">学习进度</span>
            <span className="mhub-prog-track"><i style={{ width: `${learnPct}%` }} /></span>
            <span className="mhub-prog-pct">{learnPct}%</span>
            <span className="mhub-prog-num">{learned}/{total}</span>
          </div>
          <div className="mhub-prog is-review">
            <span className="mhub-prog-label">复习进度</span>
            <span className="mhub-prog-track"><i style={{ width: `${reviewPct}%` }} /></span>
            <span className="mhub-prog-pct">{reviewPct}%</span>
            <span className="mhub-prog-num">{reviewedToday}/{reviewDenom}</span>
          </div>
        </div>
      </div>

      <div className="mhub-body">
        {seg === 'learn' ? <MobileLearn /> : <MobileDecks onQuiz={onQuiz} />}
      </div>

      {sheetOpen ? (
        <div className="mhub-sheet-mask" onClick={() => setSheetOpen(false)}>
          <div className="mhub-sheet" onClick={(event) => event.stopPropagation()}>
            <h3 className="mhub-sheet-title">学习设置</h3>
            <div className="mhub-sheet-field">
              <label htmlFor="mhub-batch">学习数量默认</label>
              <input
                id="mhub-batch"
                type="number"
                min="1"
                max="50"
                value={batchSize}
                onChange={(event) => setBatchSize(event.target.value)}
              />
            </div>
            <p className="mhub-sheet-note">保存后作为「学习」页的默认学习数量，已开启的学习不受影响。</p>
            <div className="mhub-sheet-actions">
              <button type="button" className="m-btn block" onClick={() => setSheetOpen(false)}>取消</button>
              <button type="button" className="m-btn primary block" onClick={saveSettings}>保存</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
