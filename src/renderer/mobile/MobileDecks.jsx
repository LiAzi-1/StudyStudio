import React, { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { SentenceBreakdown, RelationTree, CardNote, RatingOverride, RecommendPanel, KeymapPanel, DEFAULT_KEYMAP, bindingLabel } from './DeckExtras.jsx';
import TypingInput from './TypingInput.jsx';
import {
  shadowTargetOf, sanitizeShadowText, splitShadowInput, shadowAllGreen, backspaceShadow,
  displayFocus, buildDisplayTokens,
} from './shadowTyping.mjs';
import { playKey, playError, playLevelUp, primeAudio } from '../lib/typingFx.js';

const SOUND_KEY = 'studystudio:mobile:sound';
const HIDE_ZH_KEY = 'studystudio:mobile:hideZh';
const FX_KEY = 'studystudio:mobile:fx';
const POS_KEY = 'studystudio:mobile:viewPosition.v1';

const CATEGORY_META = {
  new: { label: '生词', mark: 'N' },
  rare: { label: '熟词僻义', mark: 'R' },
  writing: { label: '写作词汇', mark: 'W' },
  phrase: { label: '词组', mark: 'P' },
};
const STATE_LABELS = ['新卡', '学习中', '复习中', '重学'];
const DICT_SITES = [
  { label: '有道', url: (word) => `https://dict.youdao.com/result?word=${encodeURIComponent(word)}&lang=en` },
  { label: '剑桥', url: (word) => `https://dictionary.cambridge.org/dictionary/english/${encodeURIComponent(word)}` },
  { label: 'Merriam', url: (word) => `https://www.merriam-webster.com/dictionary/${encodeURIComponent(word)}` },
];

const KEYMAP_STOR = 'openexam:english:keymap';

function loadKeymap() {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEYMAP_STOR) || '{}');
    return {
      next: { ...DEFAULT_KEYMAP.next, ...(parsed.next || {}) },
      prev: { ...DEFAULT_KEYMAP.prev, ...(parsed.prev || {}) },
      clear: { ...DEFAULT_KEYMAP.clear, ...(parsed.clear || {}) },
    };
  } catch {
    return { ...DEFAULT_KEYMAP };
  }
}

function saveKeymap(keymap) {
  try {
    localStorage.setItem(KEYMAP_STOR, JSON.stringify(keymap));
  } catch {
    /* 忽略 */
  }
}


function displayTermOf(card) {
  const display = String(card?.displayEn || '').trim();
  if (display) return display;
  return displayFocus(card?.focusEn || '');
}

function wordSizeOf(text) {
  const length = String(text || '').length;
  if (length > 34) return 28;
  if (length > 22) return 34;
  return 42;
}

function categoryMeta(category) {
  return CATEGORY_META[category] || CATEGORY_META.new;
}

function stateLabel(state) {
  return STATE_LABELS[Number(state) || 0] || '新卡';
}

function kindLabel(card) {
  const blocks = Array.isArray(card?.focusBlocks) ? card.focusBlocks.filter(Boolean) : [];
  if (blocks.length > 1) return '词组';
  if (/[.?!]/.test(String(card?.focusEn || ''))) return '句型';
  return '单词';
}

function condenseHint(text, max = 42) {
  const value = String(text || '').replace(/〔[^〕]*〕/g, '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function highlightFocus(text, focus) {
  const source = String(text || '');
  const needle = String(focus || '').trim();
  if (!source || !needle) return source;
  const lower = source.toLowerCase();
  const key = needle.toLowerCase();
  const parts = [];
  let cursor = 0;
  let index = lower.indexOf(key, cursor);
  let seq = 0;
  while (index >= 0) {
    if (index > cursor) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor, index)}</span>);
    parts.push(<mark key={`m${seq += 1}`}>{source.slice(index, index + needle.length)}</mark>);
    cursor = index + needle.length;
    index = lower.indexOf(key, cursor);
  }
  if (cursor < source.length) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor)}</span>);
  return parts.length ? parts : source;
}

function readPositions() {
  try { return JSON.parse(localStorage.getItem(POS_KEY) || '{}') || {}; } catch { return {}; }
}

function writePosition(deckId, cardId, index) {
  if (!cardId) return;
  try {
    const all = readPositions();
    // 「全部词库」deckId 为空时也要落库，否则浏览位置永远丢失、每次回到第一个词
    all[deckId || 'all'] = { cardId, index };
    localStorage.setItem(POS_KEY, JSON.stringify(all));
  } catch { /* 忽略 */ }
}

function speakText(text, enabled) {
  if (!enabled) return;
  const content = String(text || '').trim();
  if (!content || !window.speechSynthesis) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = 'en-US';
    window.speechSynthesis.speak(utterance);
  } catch { /* 忽略 */ }
}

function highlightAnchors(text, anchors) {
  const source = String(text || '');
  const list = (Array.isArray(anchors) ? anchors : [])
    .filter((anchor) => Number.isFinite(anchor?.start) && Number.isFinite(anchor?.end) && anchor.end > anchor.start)
    .sort((left, right) => left.start - right.start);
  if (!source || !list.length) return null;
  const parts = [];
  let cursor = 0;
  let seq = 0;
  for (const anchor of list) {
    const start = Math.max(0, Math.min(anchor.start, source.length));
    const end = Math.max(start, Math.min(anchor.end, source.length));
    if (start < cursor) continue;
    if (start > cursor) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor, start)}</span>);
    parts.push(<mark key={`m${seq += 1}`}>{source.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < source.length) parts.push(<span key={`t${seq += 1}`}>{source.slice(cursor)}</span>);
  return parts.length ? parts : null;
}

function CategoryBadge({ category }) {
  const meta = categoryMeta(category);
  return <span className={`t-decks-cat is-${category || 'new'}`}><b>{meta.mark}</b>{meta.label}</span>;
}

function CharTrack({ tokens, typed, wordIndex, done, fresh, fxOn, fontSize }) {
  let fixedIdx = 0;
  return (
    <div
      className={`t-sp-track${done && fxOn ? ' is-green-pop' : ''}`}
      style={{ fontSize, lineHeight: 1.35 }}
      aria-hidden="true"
    >
      {tokens.map((token, tokenIndex) => {
        if (token.ph) {
          return (
            <span key={`ph-${tokenIndex}`} className="t-sp-word is-ph">
              <span className="t-sp-char is-ph">{token.text}</span>
            </span>
          );
        }
        const word = String(token.text || '');
        const wordPos = fixedIdx;
        const typedWord = String(typed[wordPos] || '');
        const isCurrent = wordPos === wordIndex && !done;
        fixedIdx += 1;
        const nodes = [];
        Array.from(word).forEach((ch, charPos) => {
          const delay = fxOn
            ? { animationDelay: `${wordPos * 24 + charPos * 16}ms` }
            : undefined;
          if (isCurrent && charPos === typedWord.length && typedWord.length <= word.length) {
            nodes.push(<span key={`caret-${charPos}`} className="t-sp-caret" />);
          }
          if (charPos < typedWord.length) {
            const ok = typedWord[charPos].toLowerCase() === ch.toLowerCase();
            const isFresh = fresh.word === wordPos && fresh.char === charPos;
            const content = ok ? ch : typedWord[charPos];
            nodes.push(
              <span
                key={charPos}
                style={delay}
                className={`t-sp-char ${ok ? 'is-ok' : 'is-bad'}${fxOn ? ' is-emerge' : ''}`}
              >
                {isFresh && fxOn ? <span className="t-sp-char-pop">{content}</span> : content}
              </span>,
            );
          } else {
            nodes.push(
              <span
                key={charPos}
                style={delay}
                className={`t-sp-char is-idle${fxOn ? ' is-emerge' : ''}`}
              >
                {ch}
              </span>,
            );
          }
        });
        return (
          <span key={`w-${tokenIndex}`} className={`t-sp-word${isCurrent ? ' is-current' : ''}`}>
            {nodes}
          </span>
        );
      })}
    </div>
  );
}

/**
 * 移动端英语浏览/跟打页：逐项对齐桌面 BrowsePane。
 * 平板为 左词库 / 中词条+跟打 / 右词条表 三栏；手机为单列。
 */
export default function MobileDecks({ onQuiz }) {
  const [decks, setDecks] = useState([]);
  const [deckId, setDeckId] = useState('');
  const [cards, setCards] = useState([]);
  const [cardIndex, setCardIndex] = useState(0);
  const [card, setCard] = useState(null);
  const [cursor, setCursor] = useState(null);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [stats, setStats] = useState(null);
  const [wordInfo, setWordInfo] = useState(null);
  const [examples, setExamples] = useState({ items: [], total: 0 });
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [examplesBusy, setExamplesBusy] = useState(false);
  const [exampleEditId, setExampleEditId] = useState('');
  const [exampleDraft, setExampleDraft] = useState({ en: '', zh: '' });
  const [exampleBusy, setExampleBusy] = useState(false);
  const [moreBusy, setMoreBusy] = useState(false);

  const [typed, setTyped] = useState([]);
  const [wordIndex, setWordIndex] = useState(0);
  const [done, setDone] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [fresh, setFresh] = useState({ word: -1, char: -1 });
  const [soundOn, setSoundOn] = useState(() => {
    try { return localStorage.getItem(SOUND_KEY) !== '0'; } catch { return true; }
  });
  const [hideZh, setHideZh] = useState(() => {
    try { return localStorage.getItem(HIDE_ZH_KEY) === '1'; } catch { return false; }
  });
  const [fxOn, setFxOn] = useState(() => {
    try { return localStorage.getItem(FX_KEY) !== '0'; } catch { return true; }
  });

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(null);
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveNote, setSaveNote] = useState('');
  const [toast, setToast] = useState('');
  const [keymap, setKeymap] = useState(loadKeymap);
  const [recording, setRecording] = useState('');
  const [genBusy, setGenBusy] = useState(false);
  const [genNote, setGenNote] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [catNote, setCatNote] = useState('');

  const typedRef = useRef([]);
  const indexRef = useRef(0);
  const doneRef = useRef(false);
  const startRef = useRef(0);
  const autoNextRef = useRef(null);
  const mountedRef = useRef(false);
  const listRef = useRef(null);
  const moreBusyRef = useRef(false);
  const prevCardIndexRef = useRef(0);
  const prevFirstCardIdRef = useRef(null);
  const prevLenRef = useRef(0);
  const savedScrollRef = useRef(0);

  const words = shadowTargetOf(card);
  const tokens = buildDisplayTokens(card);
  const term = displayTermOf(card);
  const currentCardId = cards[cardIndex]?.id || '';
  const currentValue = String(typed[wordIndex] || '');
  const hits = words.reduce((count, word, index) => (
    count + (String(typed[index] || '').toLowerCase() === word.toLowerCase() ? 1 : 0)
  ), 0);
  const definition = card?.definitionZh || card?.hintZh || card?.promptZh || '';
  const deckName = decks.find((item) => item.id === deckId)?.name || '全部词库';
  const displayTotal = total || cards.length;

  useEffect(() => {
    let alive = true;
    api.decks()
      .then((res) => {
        if (!alive) return;
        const list = res?.decks || [];
        setDecks(list);
        setDeckId((prev) => prev || list[0]?.id || '');
      })
      .catch((err) => { if (alive) setError(err?.message || '词库加载失败'); })
      .finally(() => { if (alive) setLoading(false); });
    api.stats(7).then((data) => { if (alive) setStats(data); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {

    let alive = true;
    const keyword = query.trim();
    const timer = setTimeout(() => {
      api.cards(deckId, 0, keyword, '')
        .then((res) => {
          if (!alive) return;
          const items = res?.items || [];
          setCards(items);
          setCursor(res?.nextCursor ?? null);
          setTotal(res?.total ?? items.length);
          const saved = keyword ? null : readPositions()[deckId || 'all'];
          const pageTotal = Number(res?.total ?? items.length) || items.length;
          let nextIndex = 0;
          if (saved) {
            const byId = items.findIndex((item) => item.id === saved.cardId);
            // 记忆位置落在首屏之后时保留原始 index，交给滚动自动补页加载；
            // 只按总数收口，避免落到不存在的下标。
            nextIndex = byId >= 0 ? byId : Math.min(Math.max(0, pageTotal - 1), Math.max(0, Number(saved.index) || 0));
          }
          setCardIndex(nextIndex);
        })
        .catch((err) => { if (alive) setError(err?.message || '卡片加载失败'); });
    }, keyword ? 260 : 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [deckId, query]);

  useEffect(() => {
    const current = cards[cardIndex];
    if (!current) { setCard(null); return undefined; }
    setCard(current);
    let alive = true;
    api.card(current.id)
      .then((detail) => {
        if (!alive) return;
        const data = detail?.data ?? detail;
        setCard({ ...current, ...data });
      })
      .catch(() => { if (alive) setCard(current); });
    api.examples(current.id, 20)
      // total 语义=非主例句数（items 已排除 primary，主例句在上方例句区单独展示），
      // 避免「只有主例句的卡」显示「更多例句」按钮点开却为空。
      .then((data) => { if (alive) setExamples({ items: [], total: (data?.items || []).length }); })
      .catch(() => { if (alive) setExamples({ items: [], total: 0 }); });
    setExamplesOpen(false);
    setEditing(false);
    setSaveNote('');
    resetShadow();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCardId]);

  useEffect(() => {
    if (!card?.id) return;
    writePosition(deckId, card.id, cardIndex);
  }, [deckId, card, cardIndex]);

  useEffect(() => {
    if (!card) { setWordInfo(null); return undefined; }
    const target = displayTermOf(card) || card.focusEn;
    let alive = true;
    api.wordInfo(target)
      .then((info) => { if (alive) setWordInfo(info); })
      .catch(() => { if (alive) setWordInfo(null); });
    return () => { alive = false; };
  }, [card]);

  useEffect(() => {
    if (!card) return;
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    speakText(term, soundOn);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.id]);

  useEffect(() => {
    if (!cardIndex || !cards.length) return;
    if (cardIndex >= cards.length - 2 && cursor && !moreBusyRef.current) {
      loadMore();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cardIndex, cards.length, cursor]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    // 仅在“当前单词”变化时列表跟随滚动；
    // 追加更多词条（加载更多）时保持用户当前滚动位置，避免列表跳回第一页、浏览位置丢失。
    const firstId = cards[0]?.id ?? null;
    const appended = cards.length > prevLenRef.current && firstId === prevFirstCardIdRef.current;
    const indexChanged = prevCardIndexRef.current !== cardIndex;
    prevLenRef.current = cards.length;
    prevFirstCardIdRef.current = firstId;
    prevCardIndexRef.current = cardIndex;
    if (appended && !indexChanged) {
      if (savedScrollRef.current) list.scrollTop = savedScrollRef.current;
      return;
    }
    const active = list.querySelector('.t-decks-row.active');
    if (active) {
      const listRect = list.getBoundingClientRect();
      const rowRect = active.getBoundingClientRect();
      const delta = (rowRect.top - listRect.top) - (list.clientHeight - rowRect.height) / 2;
      const max = Math.max(0, list.scrollHeight - list.clientHeight);
      const target = Math.max(0, Math.min(list.scrollTop + delta, max));
      if (Math.abs(target - list.scrollTop) > 1) {
        list.scrollTo({ top: target, behavior: 'smooth' });
      }
    }
  }, [cardIndex, cards, query]);

  useEffect(() => () => {
    if (autoNextRef.current) clearTimeout(autoNextRef.current);
  }, []);

  useEffect(() => {
    if (done || !shadowAllGreen(shadowTargetOf(card), typed)) return;
    doneRef.current = true;
    setDone(true);
    setFresh({ word: -1, char: -1 });
    const target = shadowTargetOf(card);
    const totalTokens = target.reduce((sum, word) => sum + word.length, 0);
    setElapsed(Math.max(0, Math.round((Date.now() - startRef.current) / 1000)));
    setStats((prev) => (prev ? { ...prev, reviewedToday: (Number(prev.reviewedToday) || 0) + 1 } : prev));
    if (soundOn) playLevelUp();
    speakText(displayTermOf(card), soundOn);
    if (card?.id) {
      api.recordTyping({
        cardId: card.id,
        hitRatio: 1,
        targetTokens: totalTokens,
        correctTokens: totalTokens,
        durationMs: Math.max(0, Date.now() - startRef.current),
      }).catch(() => { /* 落库失败不打断跟打 */ });
    }
    if (cardIndex < cards.length - 1) {
      autoNextRef.current = setTimeout(() => {
        autoNextRef.current = null;
        moveCard(1);
      }, 1600);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, done, soundOn, card]);

  function resetShadow() {
    if (autoNextRef.current) { clearTimeout(autoNextRef.current); autoNextRef.current = null; }
    doneRef.current = false;
    typedRef.current = [];
    indexRef.current = 0;
    startRef.current = Date.now();
    setTyped([]);
    setWordIndex(0);
    setDone(false);
    setElapsed(0);
    setFresh({ word: -1, char: -1 });
  }

  function applyChars(value) {
    const index = indexRef.current;
    const target = words[index] || '';
    if (!target) return;
    const nextValue = sanitizeShadowText(value, target);
    const previous = String(typedRef.current[index] || '');
    if (nextValue === previous) return;
    if (nextValue.length === previous.length + 1) {
      const position = nextValue.length - 1;
      const matched = String(target[position] || '').toLowerCase() === nextValue[position].toLowerCase();
      if (soundOn) { if (matched) playKey(); else playError(); }
    }
    const next = typedRef.current.slice();
    next[index] = nextValue;
    typedRef.current = next;
    setTyped(next);
    if (nextValue.length > previous.length) setFresh({ word: index, char: nextValue.length - 1 });
  }

  function handleInput(next) {
    if (doneRef.current) return;
    const { text, commit } = splitShadowInput(next);
    applyChars(text);
    if (commit) commitWord();
  }

  function commitWord() {
    if (doneRef.current) return;
    const index = indexRef.current;
    if (index >= words.length - 1) return;
    indexRef.current = index + 1;
    setWordIndex(index + 1);
  }

  function handleBackspace() {
    if (doneRef.current) return;
    const result = backspaceShadow(typedRef.current, indexRef.current);
    if (result.index === indexRef.current) return;
    typedRef.current = result.typed;
    indexRef.current = result.index;
    setTyped(result.typed);
    setWordIndex(result.index);
  }

  function loadMore() {
    if (!cursor || moreBusyRef.current) return Promise.resolve();
    moreBusyRef.current = true;
    setMoreBusy(true);
    return api.cards(deckId, cursor, query.trim(), '')
      .then((res) => {
        setCards((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...((res?.items || []).filter((item) => !seen.has(item.id)))];
        });
        setCursor(res?.nextCursor ?? null);
        if (typeof res?.total === 'number') setTotal(res.total);
      })
      .catch((err) => setError(err?.message || '加载更多失败'))
      .finally(() => { moreBusyRef.current = false; setMoreBusy(false); });
  }

  function moveCard(delta) {
    if (autoNextRef.current) { clearTimeout(autoNextRef.current); autoNextRef.current = null; }
    const next = Math.min(cards.length - 1, Math.max(0, cardIndex + delta));
    setCardIndex(next);
  }

  function toggleSound() {
    setSoundOn((value) => {
      const next = !value;
      try { localStorage.setItem(SOUND_KEY, next ? '1' : '0'); } catch { /* 忽略 */ }
      if (next) primeAudio();
      return next;
    });
  }

  function toggleHideZh() {
    setHideZh((value) => {
      const next = !value;
      try { localStorage.setItem(HIDE_ZH_KEY, next ? '1' : '0'); } catch { /* 忽略 */ }
      return next;
    });
  }

  function toggleFx() {
    setFxOn((value) => {
      const next = !value;
      try { localStorage.setItem(FX_KEY, next ? '1' : '0'); } catch { /* 忽略 */ }
      return next;
    });
  }

  async function toggleStar() {
    if (!card?.id) return;
    try {
      const res = await api.starCard(card.id, !card.starred);
      const starred = Boolean(res?.starred);
      setCard((prev) => (prev ? { ...prev, starred } : prev));
      setCards((prev) => prev.map((item) => (
        item.id === card.id ? { ...item, starred } : item
      )));
    } catch (err) {
      setToast(err?.message || '收藏失败');
      setTimeout(() => setToast(''), 2200);
    }
  }

  function openEditor() {
    if (!card) return;
    setDraft({
      hintZh: card.hintZh || card.definitionZh || '',
      exampleZh: card.exampleZh || card.promptZh || '',
      exampleEn: card.exampleEn || '',
      sourceRef: card.sourceRef || '',
      category: card.category || 'new',
      note: card.pitfall || '',
    });
    setEditing(true);
    setSaveNote('');
  }

  async function saveEditor() {
    if (!card || !draft) return;
    setSaveBusy(true);
    setSaveNote('');
    try {
      await api.updateCard(card.id, draft);
      const detail = await api.card(card.id);
      setCard((prev) => ({ ...prev, ...detail }));
      setCards((prev) => prev.map((item) => (
        item.id === card.id
          ? {
            ...item,
            focusEn: detail.focusEn || item.focusEn,
            hintZh: detail.hintZh || item.hintZh,
            category: detail.category || item.category,
            tag: detail.tag || item.tag,
          }
          : item
      )));
      setEditing(false);
      setSaveNote('已保存');
      setToast('已保存');
      setTimeout(() => setToast(''), 1600);
    } catch (err) {
      setSaveNote(err?.message || '保存失败');
    } finally {
      setSaveBusy(false);
    }
  }

  async function aiGenerateExample() {
    if (!card?.id || genBusy) return;
    setGenBusy(true);
    setGenNote('');
    try {
      const data = await api.generateExample(card.id, {
        focusEn: card.focusEn || term,
        hintZh: draft?.hintZh || card.hintZh || card.promptZh || '',
      });
      setDraft((prev) => (prev ? {
        ...prev,
        exampleEn: data?.exampleEn || prev.exampleEn,
        exampleZh: data?.exampleZh || prev.exampleZh,
      } : prev));
      setGenNote('已生成，确认后可保存');
    } catch (err) {
      setGenNote(err?.message || 'AI 生成失败');
    } finally {
      setGenBusy(false);
    }
  }

  async function aiClassify() {
    if (!card?.id || catBusy) return;
    setCatBusy(true);
    setCatNote('');
    try {
      const data = await api.classifyCard(card.id, {
        focusEn: card.focusEn || term,
        hintZh: draft?.hintZh || card.hintZh || card.promptZh || '',
      });
      if (data?.category) {
        setDraft((prev) => (prev ? { ...prev, category: data.category } : prev));
      }
      setCatNote(data?.reason ? `AI 建议：${data.reason}` : '已填入建议分类');
    } catch (err) {
      setCatNote(err?.message || 'AI 分类失败');
    } finally {
      setCatBusy(false);
    }
  }

  async function toggleExamples() {
    if (!card?.id) return;
    if (examplesOpen) { setExamplesOpen(false); return; }
    setExamplesOpen(true);
    setExampleEditId('');
    if (examples.items.length) return;
    await reloadExamples();
  }

  async function reloadExamples() {
    if (!card?.id) return;
    setExamplesBusy(true);
    try {
      const data = await api.examples(card.id, 20);
      const items = data?.items || [];
      setExamples({ items, total: items.length });
    } catch (err) {
      setToast(err?.message || '例句加载失败');
      setTimeout(() => setToast(''), 2200);
    } finally {
      setExamplesBusy(false);
    }
  }

  function startExampleEdit(item) {
    setExampleEditId(item.id);
    setExampleDraft({ en: item.text || item.example || '', zh: item.translation || '' });
  }

  async function saveExampleEdit() {
    if (!exampleEditId || !card?.id || exampleBusy) return;
    setExampleBusy(true);
    try {
      await api.updateExample(card.id, exampleEditId, {
        text: exampleDraft.en,
        translation: exampleDraft.zh,
      });
      setExampleEditId('');
      await reloadExamples();
      setToast('例句已更新');
      setTimeout(() => setToast(''), 2200);
    } catch (err) {
      setToast(err?.message || '例句更新失败');
      setTimeout(() => setToast(''), 2200);
    } finally {
      setExampleBusy(false);
    }
  }

  async function removeExample(item) {
    if (!card?.id || exampleBusy) return;
    setExampleBusy(true);
    try {
      await api.removeExample(card.id, item.id);
      await reloadExamples();
      setToast('例句已删除');
      setTimeout(() => setToast(''), 2200);
    } catch (err) {
      setToast(err?.message || '例句删除失败');
      setTimeout(() => setToast(''), 2200);
    } finally {
      setExampleBusy(false);
    }
  }

  function openDict(site) {
    if (!term) return;
    try {
      const url = site.url(term);
      const opened = window.open(url, '_blank', 'noopener,noreferrer');
      if (!opened) window.location.href = url;
    } catch {
      setToast('无法打开词典');
      setTimeout(() => setToast(''), 1800);
    }
  }

  const phoneticParts = String(wordInfo?.phoneticDisplay || card?.pron || '')
    .split(' · ')
    .map((part) => part.trim())
    .filter(Boolean);
  const shownPhonetics = phoneticParts.slice(0, 4);
  const pattern = card?.patternEn || displayFocus(card?.focusEn || '');
  const prevCard = cards[cardIndex - 1];
  const nextCard = cards[cardIndex + 1];
  const wordFontSize = wordSizeOf(term);
  const exampleMatch = card?.exampleMatch;
  const doneToday = Number(stats?.reviewedToday ?? stats?.reviewedQuestions ?? stats?.today?.total ?? 0) || 0;
  const planned = Number(stats?.planned ?? stats?.todayPlan ?? 0) || 0;
  const progress = planned ? Math.min(100, Math.round((doneToday / planned) * 100)) : 0;

  return (
    <div className="t-decks-wrap">
      {error ? <div className="t-decks-error">{error}</div> : null}

      <div className="t-cols t-decks">
        <aside className="t-decks-tree">
          <div className="t-decks-tree-title">词库</div>
          <div className="t-decks-tree-body">
            {decks.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`t-decks-deckrow${deckId === item.id ? ' active' : ''}`}
                onClick={() => setDeckId(item.id)}
              >
                <span className="w">{item.name}</span>
                <span className="n">{item.cardCount || 0}</span>
              </button>
            ))}
            {!loading && !decks.length ? <p className="t-decks-hint">去桌面端添加词库</p> : null}
          </div>
        </aside>

        <section className="t-decks-main">
          <div className="t-decks-topnav">
            <button
              type="button"
              className="t-decks-navbtn"
              disabled={cardIndex <= 0}
              onClick={() => moveCard(-1)}
            >
              ‹ <span>{prevCard ? displayTermOf(prevCard) : '上一张'}</span>
            </button>
            <span className="t-decks-tagcenter">{card?.tag || '未分类'}</span>
            <button
              type="button"
              className="t-decks-navbtn is-next"
              disabled={cardIndex >= cards.length - 1}
              onClick={() => moveCard(1)}
            >
              <span>{nextCard ? displayTermOf(nextCard) : '下一张'}</span> ›
            </button>
          </div>

          <div className="t-decks-paper">
            {card ? (
              <>
                <div className="t-decks-word-head">
                  <button
                    type="button"
                    className={`t-decks-star${card.starred ? ' is-on' : ''}`}
                    onClick={toggleStar}
                    aria-pressed={Boolean(card.starred)}
                    title={card.starred ? '取消收藏（移出积累本）' : '加入积累本'}
                  >
                    {card.starred ? '★' : '☆'}
                  </button>
                  <div className="t-decks-phon">
                    {shownPhonetics.length ? shownPhonetics.map((part, i) => (
                      <span key={`${i}-${part}`} className="t-decks-phitem">{part}</span>
                    )) : (
                      <span className="t-decks-phitem is-empty">{kindLabel(card)}</span>
                    )}
                    {phoneticParts.length > shownPhonetics.length ? (
                      <span className="t-decks-phitem is-empty">+{phoneticParts.length - shownPhonetics.length}</span>
                    ) : null}
                    {wordInfo?.pos ? <span className="t-decks-pos">{wordInfo.pos}</span> : null}
                    <button
                      type="button"
                      className="t-decks-sound"
                      onClick={() => speakText(term, true)}
                      title="朗读目标表达"
                      aria-label="朗读目标表达"
                    >
                      ▷
                    </button>
                  </div>
                  <div className="t-decks-word" onClick={() => { document.querySelector('.t-decks-type')?.focus(); }}>
                    <CharTrack
                      key={card.id}
                      tokens={tokens}
                      typed={typed}
                      wordIndex={wordIndex}
                      done={done}
                      fresh={fresh}
                      fxOn={fxOn}
                      fontSize={wordFontSize}
                    />
                    {!done && words.length ? (
                      <TypingInput
                        className="t-decks-type"
                        autoFocus
                        disabled={!words.length || Boolean(recording)}
                        value={currentValue}
                        onChange={handleInput}
                        onSpace={commitWord}
                        onEnter={() => moveCard(1)}
                        onPrev={() => moveCard(-1)}
                        onBackspaceEmpty={handleBackspace}
                        onEscape={resetShadow}
                        keymap={keymap}
                        placeholder=""
                      />
                    ) : null}
                  </div>
<div className="t-decks-hint">
  直接打字跟背 · <kbd>{bindingLabel(keymap.next)}</kbd> 下一张 · <kbd>{bindingLabel(keymap.prev)}</kbd> 上一张 · <kbd>{bindingLabel(keymap.clear)}</kbd> 清空 · 请用英文输入法
</div>
                  {pattern && pattern !== term ? <div className="t-decks-pattern">句型：{pattern}</div> : null}
                  <div className="t-decks-def">
                    {hideZh ? <span className="is-hidden">中文已隐藏</span> : (definition || '—')}
                  </div>
                  <div className="t-decks-chips">
                    <CategoryBadge category={card.category} />
                    {card.tag ? <span className="t-chip">{card.tag}</span> : null}
                    <span className="t-chip">{stateLabel(card.state)}</span>
                  </div>
                  <div className="t-decks-dict">
                    {DICT_SITES.map((site) => (
                      <button key={site.label} type="button" onClick={() => openDict(site)}>{site.label}</button>
                    ))}
                  </div>
                  <div className="t-decks-tools">
                    <button type="button" className="t-decks-tool" onClick={toggleHideZh} aria-pressed={hideZh}>
                      <span>{hideZh ? '显示中文' : '隐藏中文'}</span>
                    </button>
                    <button type="button" className="t-decks-tool" onClick={toggleSound} aria-pressed={soundOn}>
                      <span>{soundOn ? '音效开' : '音效关'}</span>
                    </button>
                    <button type="button" className="t-decks-tool" onClick={toggleFx} aria-pressed={fxOn}>
                      <span>{fxOn ? '动效开' : '动效关'}</span>
                    </button>
                    {editing ? null : (
                      <button type="button" className="t-decks-tool" onClick={openEditor}>
                        <span>编辑卡片</span>
                      </button>
                    )}
                  </div>

                  {editing && draft ? (
                    <div className="t-decks-editor">
                      <label>释义<input value={draft.hintZh} onChange={(e) => setDraft({ ...draft, hintZh: e.target.value })} /></label>
                      <div className="t-decks-editor-field">
                        <span className="t-decks-editor-label">
                          例句英文
                          <button
                            type="button"
                            className="t-decks-tool"
                            disabled={genBusy}
                            onClick={aiGenerateExample}
                          >
                            {genBusy ? '生成中…' : 'AI 生成'}
                          </button>
                        </span>
                        <textarea value={draft.exampleEn} onChange={(e) => setDraft({ ...draft, exampleEn: e.target.value })} />
                        {genNote ? <span className="t-decks-editor-note">{genNote}</span> : null}
                      </div>
                      <label>例句中文<textarea value={draft.exampleZh} onChange={(e) => setDraft({ ...draft, exampleZh: e.target.value })} /></label>
                      <label>出处<input value={draft.sourceRef} onChange={(e) => setDraft({ ...draft, sourceRef: e.target.value })} /></label>
                      <div className="t-decks-editor-field">
                        <span className="t-decks-editor-label">
                          分类
                          <button
                            type="button"
                            className="t-decks-tool"
                            disabled={catBusy}
                            onClick={aiClassify}
                          >
                            {catBusy ? '分类中…' : 'AI 分类'}
                          </button>
                        </span>
                        <select value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })}>
                          <option value="new">生词</option>
                          <option value="writing">写作词汇</option>
                          <option value="phrase">词组</option>
                        </select>
                        {catNote ? <span className="t-decks-editor-note">{catNote}</span> : null}
                      </div>
                      <label>避坑提醒<textarea value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} /></label>
                      <div className="t-decks-editor-actions">
                        <button type="button" className="t-btn ghost" onClick={() => setEditing(false)}>取消</button>
                        <button type="button" className="t-btn" disabled={saveBusy} onClick={saveEditor}>
                          {saveBusy ? '保存中…' : '保存'}
                        </button>
                      </div>
                      {saveNote ? <div className="t-decks-editor-note">{saveNote}</div> : null}
                    </div>
                  ) : null}
                </div>

                <section className="t-decks-section">
                  <div className="t-decks-section-title">
                    例句
                    {exampleMatch ? (
                      <span className={`t-chip ${exampleMatch.ratio === 1 ? 'is-new' : 'is-warn'}`}>
                        {exampleMatch.ratio === 1 ? '短语已标注' : `命中 ${Math.round(exampleMatch.ratio * 100)}%`}
                      </span>
                    ) : null}
                  </div>
                  {card.exampleEn ? (
                    <div className="t-decks-sentence">
                      <p className="en">
                        {highlightAnchors(card.exampleEn, card.exampleMatch?.anchors)
                          || highlightFocus(card.exampleEn, term)}
                        <button
                          type="button"
                          className="t-decks-sound"
                          onClick={() => speakText(card.exampleEn, true)}
                          title="朗读例句"
                          aria-label="朗读例句"
                        >
                          ▷
                        </button>
                      </p>
                      {card.exampleZh ? <p className="zh">{card.exampleZh}</p> : null}
                    </div>
                  ) : <div className="t-decks-hint">暂无例句</div>}
                  {card.exampleSource || card.exampleSourceStatus ? (
                    <div className="t-decks-prov">
                      出处：{card.exampleSource || (card.exampleSourceStatus === 'deleted' ? '原卷已删除' : '出处未知（历史数据）')}
                    </div>
                  ) : null}
                  {examples.total > 0 ? (
                    <button type="button" className="t-decks-more-btn" onClick={toggleExamples}>
                      {examplesBusy ? '读取中…' : (examplesOpen ? '收起更多例句' : `更多例句（共 ${examples.total} 条）`)}
                    </button>
                  ) : null}
                  {examplesOpen ? (
                    <div className="t-decks-example-list">
                      {examples.items.map((item) => (
                        <div className="t-decks-example" key={item.id}>
                          {exampleEditId === item.id ? (
                            <div className="t-decks-example-edit">
                              <input
                                className="m-extra-input"
                                value={exampleDraft.en}
                                onChange={(event) => setExampleDraft({ ...exampleDraft, en: event.target.value })}
                                placeholder="例句英文"
                              />
                              <input
                                className="m-extra-input"
                                value={exampleDraft.zh}
                                onChange={(event) => setExampleDraft({ ...exampleDraft, zh: event.target.value })}
                                placeholder="例句中文"
                              />
                              <div className="m-extra-actions">
                                <button type="button" className="m-extra-btn" disabled={exampleBusy} onClick={saveExampleEdit}>
                                  {exampleBusy ? '保存中…' : '保存'}
                                </button>
                                <button type="button" className="m-extra-btn" onClick={() => setExampleEditId('')}>取消</button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="en">{item.text || item.example || ''}</div>
                              <div className="zh">{item.translation || ''}</div>
                              <div className="m-extra-actions">
                                <button type="button" className="m-extra-btn" onClick={() => startExampleEdit(item)}>改</button>
                                <button type="button" className="m-extra-btn" disabled={exampleBusy} onClick={() => removeExample(item)}>删</button>
                              </div>
                            </>
                          )}
                        </div>
                      ))}
                      {!examples.items.length && !examplesBusy ? <div className="t-decks-hint">没有更多例句</div> : null}
                    </div>
                  ) : null}
                </section>

                {card.triggerZh || card.patternEn ? (
                  <section className="t-decks-section t-decks-rowinfo">
                    <div className="t-decks-rowlabel">句型与触发</div>
                    <div className="t-decks-rowbody">
                      {card.triggerZh ? <span className="t-chip">{card.triggerZh}</span> : null}
                      {card.patternEn ? <span className="t-decks-pattern">{card.patternEn}</span> : null}
                    </div>
                  </section>
                ) : null}

                <RecommendPanel cardId={card.id} card={card} />

                {Array.isArray(card.acceptedAnswers) && card.acceptedAnswers.length ? (
                  <section className="t-decks-section t-decks-rowinfo">
                    <div className="t-decks-rowlabel">近义表达（参考）</div>
                    <div className="t-decks-rowbody">
                      {card.acceptedAnswers.map((answer, index) => (
                        <span className="t-chip" key={`${answer}-${index}`}>{answer}</span>
                      ))}
                    </div>
                  </section>
                ) : null}

                {card.pitfall ? (
                  <section className="t-decks-section t-decks-rowinfo">
                    <div className="t-decks-rowlabel">避坑提醒</div>
                    <div className="t-decks-pitfall">{card.pitfall}</div>
                  </section>
                ) : null}

                <details className="t-decks-more">
                  <summary>更多 · 长难句 / 记忆树 / 笔记 / 改判</summary>
                  <div className="t-decks-more-body">
                    <SentenceBreakdown cardId={card.id} example={card.exampleEn} />
                    <RelationTree cardId={card.id} />
                    <CardNote cardId={card.id} />
                    <RatingOverride cardId={card.id} />
                    <KeymapPanel
                      keymap={keymap}
                      onChange={(key, binding) => {
                        const next = { ...keymap, [key]: binding };
                        setKeymap(next);
                        saveKeymap(next);
                        setRecording('');
                      }}
                      onReset={() => {
                        setKeymap(DEFAULT_KEYMAP);
                        saveKeymap(DEFAULT_KEYMAP);
                      }}
                      recording={recording}
                      setRecording={setRecording}
                      onClose={() => setRecording('')}
                    />
                  </div>
                </details>

                <div className="t-decks-actions">
                  <button className="t-btn ghost" onClick={resetShadow}>重新开始</button>
                  {onQuiz ? (
                    <button className="t-btn ghost" onClick={() => onQuiz(card)}>小测</button>
                  ) : null}
                  <button
                    className="t-btn"
                    disabled={cardIndex >= cards.length - 1}
                    onClick={() => moveCard(1)}
                  >
                    下一词
                  </button>
                </div>
              </>
            ) : (
              <p className="t-decks-hint">{loading ? '加载中…' : '这个词库还没有卡片'}</p>
            )}
          </div>
        </section>

        <aside className="t-decks-list">
          <div className="t-decks-list-head">
            <span className="l">{deckName}</span>
            <span className="r">{displayTotal}</span>
            <select
              className="t-decks-deck"
              value={deckId}
              onChange={(event) => setDeckId(event.target.value)}
              aria-label="选择词库"
            >
              <option value="">全部词库</option>
              {decks.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </div>
          <input
            className="t-decks-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索单词或释义"
          />
          <div
            className="t-decks-list-body"
            ref={listRef}
            onScroll={(event) => {
              const el = event.currentTarget;
              savedScrollRef.current = el.scrollTop;
              // 滚动到接近底部自动补页，无需每次手动点「加载更多」
              if (cursor && !moreBusyRef.current && el.scrollHeight - el.scrollTop - el.clientHeight <= 160) {
                loadMore();
              }
            }}
          >
            {cards.map((item, index) => (
              <button
                key={item.id}
                type="button"
                className={`t-decks-row${index === cardIndex ? ' active' : ''}`}
                onClick={() => moveCard(index - cardIndex)}
              >
                <span className="t-decks-no">{index + 1}</span>
                <span className="t-decks-row-main">
                  <span className="w">{displayTermOf(item)}</span>
                  <span className="zh">{condenseHint(item.hintZh || item.promptZh) || '—'}</span>
                </span>
                <span className={`t-decks-dot ${item.category || 'new'}`} />
              </button>
            ))}
            {!cards.length ? <p className="t-decks-hint">没有匹配词条</p> : null}
            {cursor ? (
              <button type="button" className="t-decks-loadmore" disabled={moreBusy} onClick={loadMore}>
                {moreBusy ? '加载中…' : `加载更多（已显示 ${cards.length} / ${displayTotal}）`}
              </button>
            ) : null}
          </div>
        </aside>
      </div>

      <footer className="t-decks-status">
        <span className="count">{displayTotal ? `${cardIndex + 1} / ${displayTotal}` : '0 / 0'}</span>
        <div className="dots" aria-hidden="true">
          {Array.from({ length: Math.min(displayTotal || 0, 12) }).map((_v, i) => {
            const mapped = displayTotal > 12 ? Math.round((i / 11) * (displayTotal - 1)) : i;
            return <i key={i} className={mapped < cardIndex ? 'is-done' : (mapped === cardIndex ? 'is-active' : '')} />;
          })}
        </div>
        <span className="mode">观看单词</span>
        <span className="spacer" />
        <span>今日 {doneToday} / {planned}</span>
        <div className="progress"><i style={{ width: `${progress}%` }} /></div>
        <span>到期 {stats?.dueCount ?? 0}</span>
        <span>新卡 {stats?.newCount ?? 0}</span>
        <span>正确率 {stats?.accuracy == null ? '—' : `${stats.accuracy}%`}</span>
      </footer>

      {toast ? <div className="t-decks-toast">{toast}</div> : null}
    </div>
  );
}