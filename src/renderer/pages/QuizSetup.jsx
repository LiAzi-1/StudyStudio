import React, { useEffect, useState } from 'react';

const CATEGORY_OPTIONS = [
  { key: 'new', label: '生词' },
  { key: 'rare', label: '熟词僻义' },
  { key: 'writing', label: '写作词汇' },
  { key: 'phrase', label: '词组' },
];
const KIND_OPTIONS = [
  { key: 'all', label: '不限' },
  { key: 'phrase', label: '仅词组' },
  { key: 'word', label: '仅单词' },
];

function toggleValue(list, key) {
  return list.includes(key) ? list.filter((item) => item !== key) : [...list, key];
}

export default function QuizSetup({ available = 0, coverage = null, decks = [], busy = false, error = '', onStart, onStartMatch, matchBusy = false }) {
  const [liveCoverage, setLiveCoverage] = useState(null);
  const [matchCount, setMatchCount] = useState(15);
  const effectiveCoverage = liveCoverage || coverage;
  // 题量绝不能超过当前词库、分类与类型下实际可抽的数量。
  const max = effectiveCoverage ? Math.max(1, Number(effectiveCoverage.available) || 0) : Math.max(1, available || 200);
  const [count, setCount] = useState(Math.min(20, max));
  const [deckIds, setDeckIds] = useState([]);
  const [categories, setCategories] = useState([]);
  const [kind, setKind] = useState('all');
  const scope = {
    decks: deckIds,
    categories,
    kinds: kind === 'all' ? [] : [kind],
    sources: ['all'],
  };

  // 词库/分类/类型任一变化，都重新计算实际可抽数量与各分类在当前范围内的数量。
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await window.openexam?.translationReview?.quiz?.coverage?.({ scope });
        const data = res?.data ?? res;
        if (alive && data && typeof data === 'object') setLiveCoverage(data);
      } catch { /* 保留上一次可用统计 */ }
    })();
    return () => { alive = false; };
  }, [deckIds, categories, kind]);

  const availableCount = Math.max(0, Number(effectiveCoverage?.available) || 0);
  const categoryStats = Array.isArray(effectiveCoverage?.categoryStats) ? effectiveCoverage.categoryStats : [];
  const categoryCount = (key) => categoryStats.find((item) => item.category === key)?.count || 0;
  const missingExample = Number(effectiveCoverage?.withoutExample) || 0;
  const coverageTotal = Number(effectiveCoverage?.total) || 0;

  useEffect(() => {
    setCount((prev) => Math.min(Math.max(1, Number(prev) || 1), max));
  }, [max]);

  const start = () => {
    if (!availableCount) return;
    const wanted = Math.max(1, Math.min(Number(count) || 1, availableCount));
    onStart?.(scope, wanted);
  };

  const wanted = availableCount ? Math.min(Number(count) || 1, availableCount) : 0;

  return (
    <div className="tw-pane tw-quiz-setup">
      <div className="tw-quiz-setup-card">
        <header className="tw-qs-head">
          <h2>开始一轮小测</h2>
          <p>默认从所有已学中抽取；当前筛选范围可抽 <b>{availableCount}</b> 张。</p>
        </header>

        {missingExample > 0 ? (
          <p className="tw-quiz-coverage">
            词库共 {coverageTotal} 张，其中 <b>{missingExample}</b> 张还没有例句，暂不参与抽题。
            小测只在句子语境里挖空，缺例句的词条补全后才会进来；可在「英语学习插件」顶部问题条点
            <b>「一次性补全全部」</b>一次补齐。
          </p>
        ) : null}

        <section className="tw-qs-section">
          <div className="tw-qs-label">本轮题量<span>最多 {availableCount} 题</span></div>
          <label className="tw-qs-count">
            <input
              type="number"
              min={1}
              max={max}
              disabled={!availableCount}
              value={count}
              onChange={(event) => setCount(Math.min(max, Math.max(1, Number(event.target.value) || 1)))}
            />
            <span className="tw-qs-count-hint">题</span>
          </label>
        </section>

        <section className="tw-qs-section">
          <div className="tw-qs-label">词库范围<span>可多选，不选即全部</span></div>
          <div className="tw-qs-options">
            {decks.map((deck) => (
              <label key={deck.id} className="tw-qs-option">
                <input
                  type="checkbox"
                  checked={deckIds.includes(deck.id)}
                  onChange={() => setDeckIds((prev) => toggleValue(prev, deck.id))}
                />
                {deck.name}
              </label>
            ))}
            {!decks.length ? <span className="tw-qs-placeholder">全部词库</span> : null}
          </div>
        </section>

        <section className="tw-qs-section">
          <div className="tw-qs-label">分类<span>默认全部，可改选一个或多个分类</span></div>
          <div className="tw-qs-options">
            <label className="tw-qs-option">
              <input
                type="checkbox"
                checked={categories.length === 0}
                onChange={() => setCategories([])}
              />
              全部
            </label>
            {CATEGORY_OPTIONS.map((opt) => (
              <label key={opt.key} className="tw-qs-option">
                <input
                  type="checkbox"
                  checked={categories.includes(opt.key)}
                  onChange={() => setCategories((prev) => toggleValue(prev, opt.key))}
                />
                {opt.label}
                <em>{categoryCount(opt.key)}</em>
              </label>
            ))}
          </div>
        </section>

        <section className="tw-qs-section">
          <div className="tw-qs-label">类型</div>
          <div className="tw-qs-options">
            {KIND_OPTIONS.map((opt) => (
              <label key={opt.key} className="tw-qs-option">
                <input type="radio" name="quiz-kind" checked={kind === opt.key} onChange={() => setKind(opt.key)} />
                {opt.label}
              </label>
            ))}
          </div>
        </section>

        {error ? <p className="tw-error">{error}</p> : null}

        <section className="tw-qs-section">
          <div className="tw-qs-label">生词匹配<span>中英匹配测生词，并入默写练习一起做</span></div>
          <div className="tw-qs-match-row">
            <label className="tw-qs-count">
              <input
                type="number"
                min={4}
                max={50}
                value={matchCount}
                onChange={(event) => setMatchCount(Math.max(4, Math.min(50, Number(event.target.value) || 15)))}
              />
              <span className="tw-qs-count-hint">题</span>
            </label>
            <button type="button" className="tw-btn tw-btn-ghost" disabled={busy || matchBusy} onClick={() => onStartMatch?.(matchCount)}>
              {matchBusy ? '正在生成…' : `生词匹配测生词（${matchCount}）`}
            </button>
          </div>
        </section>

        <div className="tw-qs-actions">
          <button type="button" className="tw-btn tw-btn-primary" disabled={busy || !availableCount} onClick={start}>
            {busy ? '正在组题…' : `开始小测（${wanted} 题）`}
          </button>
          <span className="tw-qs-foot-hint">答错的卡片会自动进入错词本</span>
        </div>
      </div>
    </div>
  );
}
