import React, { useEffect, useRef, useState } from 'react';
import {
  api, getToken, setToken, clearToken,
  getBase, setBase, normalizeBase, isNativeShell,
} from './api.js';
import RichQuestionContent from '../components/RichQuestionContent.jsx';
import PluginResult from './PluginResult.jsx';
import TypingInput from './TypingInput.jsx';
import GraphNode from './GraphNode.jsx';
import MarkdownLite from './MarkdownLite.jsx';
import WritingStudio from './writing/WritingStudio.jsx';
import PaperReaderMobile from './paper/PaperReaderMobile.jsx';
import TabletQuiz from './tablet/TabletQuiz.jsx';
import TabletSentence from './tablet/TabletSentence.jsx';
import TabletImport from './tablet/TabletImport.jsx';
import MobileDecks from './MobileDecks.jsx';
import MobileLearn from './MobileLearn.jsx';
import MobileEnglishHub from './MobileEnglishHub.jsx';
import ThemeToggle from './ThemeToggle.jsx';
import { playKey, playError, playLevelUp, primeAudio } from '../lib/typingFx.js';
import {
  shadowTargetOf, sanitizeShadowText, splitShadowInput, shadowAllGreen, backspaceShadow,
} from './shadowTyping.mjs';

function isAuthError(error) {
  return Boolean(error) && (error.code === 'E_UNAUTHORIZED' || error.code === 401);
}

const VERDICT_LABEL = { correct: '正确', partial: '部分正确', wrong: '错误' };

const TYPE_LABEL = {
  single: '单选',
  multiple: '多选',
  fill: '填空',
  judge: '判断',
  short: '简答',
  essay: '解答',
};

function questionTypeLabel(type) {
  return TYPE_LABEL[String(type || '').toLowerCase()] || '题目';
}

/** 浏览器原生 TTS 朗读英文（移动端无需回传桌面）；不支持时静默。 */
function speakText(text) {
  try {
    const synth = window.speechSynthesis;
    if (!synth || !text) return;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 300));
    utterance.lang = 'en-US';
    utterance.rate = 0.95;
    synth.speak(utterance);
  } catch { /* 朗读不可用时忽略 */ }
}

function formatBuild(value) {
  if (!value) return '未知';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString('zh-CN', { hour12: false });
}

function trimText(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

function answerLetterSet(answer) {
  return new Set(String(answer || '').toUpperCase().replace(/[^A-Z]/g, '').split(''));
}

function isGradedType(type) {
  return type === 'single' || type === 'multiple';
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function buildQuestionContext(question) {
  const parts = [];
  if (question.hasMaterial && question.material) parts.push(stripHtml(question.material));
  parts.push(stripHtml(question.content));
  if (Array.isArray(question.options) && question.options.length) {
    parts.push(question.options.map((option) => `${option.key}. ${stripHtml(option.text)}`).join('\n'));
  }
  if (question.answer) parts.push(`答案：${stripHtml(question.answer)}`);
  if (question.analysis) parts.push(`解析：${stripHtml(question.analysis)}`);
  return parts.filter(Boolean).join('\n\n');
}

// 把项目真实科目转成移动端出题可选项：预设科目用 categoryKey（math/english/...），
// 自定义科目用科目 id 作为 key，并携带 subjectId/name，保存时用于把试卷归到该科目。
// 科目接口不可用（返回空）时回落到内置四科。
function buildCategoryOptions(subjects) {
  const fallback = [
    { key: 'math', name: '数学', subjectId: '', categoryKey: 'math' },
    { key: 'english', name: '英语', subjectId: '', categoryKey: 'english' },
    { key: 'politics', name: '政治', subjectId: '', categoryKey: 'politics' },
    { key: 'major', name: '专业课', subjectId: '', categoryKey: 'major' },
  ];
  const list = Array.isArray(subjects) ? subjects.filter((item) => item && item.name) : [];
  if (!list.length) return fallback;
  const seen = new Set();
  const options = [];
  for (const item of list) {
    const categoryKey = String(item.categoryKey || '').trim();
    const key = categoryKey || String(item.id || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    options.push({ key, name: item.name, subjectId: String(item.id || ''), categoryKey });
  }
  return options.length ? options : fallback;
}

export default function MobileApp({ onPaired } = {}) {
  const [phase, setPhase] = useState('boot');
  const [error, setError] = useState('');
  const [decks, setDecks] = useState([]);
  const [deck, setDeck] = useState(null);
  const [cards, setCards] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [cardKeyword, setCardKeyword] = useState('');
  const [cardCategory, setCardCategory] = useState('');
  const [viewIndex, setViewIndex] = useState(0);
  const [detail, setDetail] = useState(null);
  const [quiz, setQuiz] = useState(null);
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pairInput, setPairInput] = useState('');
  const [serverBase, setServerBase] = useState(() => getBase());
  const [shadowWords, setShadowWords] = useState([]);
  const [shadowTyped, setShadowTyped] = useState([]);
  const [shadowWordIndex, setShadowWordIndex] = useState(0);
  const [shadowDone, setShadowDone] = useState(false);
  const [shadowCard, setShadowCard] = useState(null);
  const [shadowElapsed, setShadowElapsed] = useState(0);
  const [shadowSound, setShadowSound] = useState(() => {
    try { return localStorage.getItem('studystudio:mobile:sound') !== '0'; } catch { return true; }
  });
  const [today, setToday] = useState(null);
  const [wrongItems, setWrongItems] = useState([]);
  const [wrongDetail, setWrongDetail] = useState(null);
  const [notesData, setNotesData] = useState(null);
  const [noteDetail, setNoteDetail] = useState(null);
  const [noteEditing, setNoteEditing] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [noteSaving, setNoteSaving] = useState(false);
  const [wrongQuery, setWrongQuery] = useState('');
  const [wrongCategories, setWrongCategories] = useState([]);
  const [wrongCategory, setWrongCategory] = useState('');
  const [wrongNotice, setWrongNotice] = useState('');
  const [stats, setStats] = useState(null);
  const [learnData, setLearnData] = useState(null);
  const [learnGraph, setLearnGraph] = useState(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [knowledgeNode, setKnowledgeNode] = useState(null);
  const [knowledgeQuestions, setKnowledgeQuestions] = useState([]);
  const [knowledgeQuestion, setKnowledgeQuestion] = useState(null);
  const [knowledgeLoading, setKnowledgeLoading] = useState(false);
  const [knowledgeAnswers, setKnowledgeAnswers] = useState({});
  const [knowledgeResult, setKnowledgeResult] = useState(null);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [knowledgeStart, setKnowledgeStart] = useState(0);
  const [aiMessages, setAiMessages] = useState(() => {
    try {
      const raw = sessionStorage.getItem('studystudio:mobile:ai-messages');
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [aiInput, setAiInput] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const aiBottomRef = useRef(null);
  const [aiGenCategory, setAiGenCategory] = useState('math');
  const [aiGenCount, setAiGenCount] = useState(5);
  const [aiGenDifficulty, setAiGenDifficulty] = useState(3);
  const [aiGenBusy, setAiGenBusy] = useState(false);
  const [aiGenError, setAiGenError] = useState('');
  const [aiGenQuestions, setAiGenQuestions] = useState([]);
  const [aiGenSaved, setAiGenSaved] = useState(null);
  const [mobilePlugins, setMobilePlugins] = useState([]);
  const [gatewayInfo, setGatewayInfo] = useState(null);
  const [pluginDetail, setPluginDetail] = useState(null);
  const [pluginForm, setPluginForm] = useState({});
  const [pluginResult, setPluginResult] = useState(null);
  const [pluginBusy, setPluginBusy] = useState(false);
  
  const [todosData, setTodosData] = useState(null);
  const [papers, setPapers] = useState(null);
  const [subjects, setSubjects] = useState([]);
  const [paperSubject, setPaperSubject] = useState(null);
  const [paper, setPaper] = useState(null);
  const [englishPapers, setEnglishPapers] = useState(null);
  const [englishPaperSel, setEnglishPaperSel] = useState(null);
  const [questions, setQuestions] = useState(null);
  const [qIndex, setQIndex] = useState(0);
  const [showAnswer, setShowAnswer] = useState(false);
  const [examAnswers, setExamAnswers] = useState({});
  const [examStart, setExamStart] = useState(0);
  const [examResult, setExamResult] = useState(null);
  const [syncRev, setSyncRev] = useState(0);
  const quizStartRef = useRef(0);
  const shadowTypedRef = useRef([]);
  const shadowWordIndexRef = useRef(0);
  const shadowDoneRef = useRef(false);
  const shadowStartRef = useRef(0);
  // W10-3 长按菜单：触屏长按 / 右键在列表项上弹出操作面板
  const [ctxMenu, setCtxMenu] = useState(null);
  const longPressRef = useRef({ timer: null, moved: false });

  // W10-6 键盘遮挡：软键盘弹出（visualViewport 变矮）时，把聚焦输入滚动到可见区
  useEffect(() => {
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return undefined;
    const onResize = () => {
      const el = document.activeElement;
      if (!el || !/^(INPUT|TEXTAREA)$/.test(el.tagName)) return;
      const rect = el.getBoundingClientRect();
      if (rect.bottom > vv.height - 12 || rect.top < 8) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);

  function bindLongPress(title, actions) {
    const open = (x, y) => {
      setCtxMenu({
        title,
        actions,
        x: Math.max(8, Math.min(x, window.innerWidth - 188)),
        y: Math.max(8, Math.min(y, window.innerHeight - 44 - actions.length * 44)),
      });
    };
    return {
      onContextMenu: (event) => { event.preventDefault(); open(event.clientX, event.clientY); },
      onTouchStart: (event) => {
        const point = event.touches?.[0];
        if (!point) return;
        longPressRef.current.moved = false;
        clearTimeout(longPressRef.current.timer);
        longPressRef.current.timer = setTimeout(() => {
          if (longPressRef.current.moved) return;
          try { navigator.vibrate?.(12); } catch { /* 无振动能力时忽略 */ }
          open(point.clientX, point.clientY);
        }, 480);
      },
      onTouchMove: () => { longPressRef.current.moved = true; clearTimeout(longPressRef.current.timer); },
      onTouchEnd: () => { clearTimeout(longPressRef.current.timer); },
      onTouchCancel: () => { clearTimeout(longPressRef.current.timer); },
    };
  }

  function closeCtxMenu() { setCtxMenu(null); }

  // W12-6 触屏手势：左右滑动手势，左滑下一张、右滑上一张
  const swipeRef = useRef({ x: 0, y: 0, t: 0 });
  function bindSwipe(onLeft, onRight) {
    return {
      onTouchStart: (event) => {
        const point = event.touches?.[0];
        if (!point) return;
        swipeRef.current = { x: point.clientX, y: point.clientY, t: Date.now() };
      },
      onTouchEnd: (event) => {
        const point = event.changedTouches?.[0];
        if (!point) return;
        const dx = point.clientX - swipeRef.current.x;
        const dy = point.clientY - swipeRef.current.y;
        const dt = Date.now() - swipeRef.current.t;
        if (dt > 650) return;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          if (dx < 0) onLeft?.(); else onRight?.();
        }
      },
    };
  }


  function handleApiError(err) {
    if (isAuthError(err)) {
      clearToken();
      setPhase('pair');
      setError('登录已过期，请重新扫码配对');
      return;
    }
    setError(err.message || '操作失败');
  }

  async function loadDecks() {
    const data = await api.decks();
    setDecks(data.decks || []);
    setPhase('decks');
  }

  function openDecks() {
    setError('');
    loadDecks().catch(handleApiError);
  }

  async function doPair(code) {
    if (!code) return;
    const base = normalizeBase(serverBase);
    if (isNativeShell() && !base) {
      setError('请先填写电脑地址，例如 http://192.168.1.10:39877');
      setPhase('pair');
      return;
    }
    setBase(base);
    setBusy(true);
    setError('');
    try {
      const data = await api.pair(code);
      setToken(data.token);
      setPhase('home');
      if (typeof onPaired === 'function') onPaired();
    } catch (err) {
      setError(err.message || '配对失败');
      setPhase('pair');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const pair = params.get('pair');
    if (pair) {
      window.history.replaceState({}, '', window.location.pathname);
      doPair(pair);
      return;
    }
    if (getToken() && (getBase() || !isNativeShell())) {
      setPhase('home');
      api.decks()
        .then((data) => setDecks(data.decks || []))
        .catch((err) => {
          if (isAuthError(err)) {
            clearToken();
            setPhase('pair');
          }
        });
    } else {
      setPhase('pair');
    }
    // 仅在首次挂载时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadCards(deckId, cursor, keyword, category) {
    try {
      const data = await api.cards(deckId, cursor, keyword, category);
      setCards((prev) => (cursor ? [...prev, ...(data.items || [])] : (data.items || [])));
      setCursor(data.nextCursor);
    } catch (err) {
      handleApiError(err);
    }
  }

  async function openDeck(nextDeck) {
    setDeck(nextDeck);
    setCards([]);
    setCursor(null);
    setCardKeyword('');
    setCardCategory('');
    setError('');
    setPhase('list');
    await loadCards(nextDeck.id, 0, '', '');
  }

  function searchCards() {
    if (!deck) return;
    setCards([]);
    setCursor(null);
    loadCards(deck.id, 0, cardKeyword, cardCategory);
  }

  function pickCardCategory(category) {
    if (!deck) return;
    setCardCategory(category);
    setCards([]);
    setCursor(null);
    loadCards(deck.id, 0, cardKeyword, category);
  }

  function removeFromToday(id) {
    setToday((prev) => {
      if (!prev) return prev;
      const groups = prev.groups
        .map((group) => {
          const items = group.items.filter((item) => item.id !== id);
          return { ...group, items, count: items.length };
        })
        .filter((group) => group.count > 0);
      const total = groups.reduce((sum, group) => sum + group.count, 0);
      return { ...prev, groups, total };
    });
  }

  async function reviewWrong(id, outcome, fromToday = false) {
    setBusy(true);
    try {
      await api.reviewWrong({ id, outcome });
      if (fromToday) removeFromToday(id);
      setWrongItems((prev) => prev.filter((item) => item.id !== id));
      setWrongDetail(null);
      setPhase(fromToday ? 'today' : 'wrong');
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function openEnglishPapers() {
    setError('');
    setEnglishPaperSel(null);
    setPhase('englishPapers');
    setEnglishPapers(null);
    try {
      const data = await api.englishPapers();
      setEnglishPapers(data.items || []);
    } catch (err) {
      handleApiError(err);
    }
  }

  async function openPapers() {
    setError('');
    setPhase('papers');
    try {
      const data = await api.papers();
      setPapers(data.items || []);
    } catch (err) {
      handleApiError(err);
    }
    // 科目列表用于筛选（失败静默，仅少一个筛选能力）
    try {
      const list = await api.desktopInvoke('subject.list');
      setSubjects(Array.isArray(list) ? list.filter(Boolean) : []);
    } catch {
      setSubjects([]);
    }
  }

  /** 按科目筛选题库：显式挂载 + 分类联动（含挂载到同分类其他科目的试卷），口径从宽便于刷题。 */
  function matchPaperSubject(item, subject) {
    if (!subject) return true;
    const byOwner = (() => {
      if (!subject.categoryKey || !item.subjectId) return false;
      const owner = subjects.find((entry) => entry.id === item.subjectId);
      return Boolean(owner && owner.categoryKey === subject.categoryKey);
    })();
    if (subject.id) {
      if (item.subjectId === subject.id) return true;
      if (!item.subjectId && subject.categoryKey && item.category === subject.categoryKey) return true;
      return byOwner;
    }
    if (!subject.categoryKey) return false;
    if (item.category === subject.categoryKey) return true;
    return byOwner;
  }

  function openPapersForSubject(subject) {
    setPaperSubject(subject || null);
    setPapers(null);
    openPapers();
  }

  async function openPaper(nextPaper) {
    setPaper(nextPaper);
    setQuestions(null);
    setQIndex(0);
    setShowAnswer(false);
    setExamAnswers({});
    setExamStart(Date.now());
    setExamResult(null);
    setError('');
    setPhase('paper');
    try {
      const data = await api.questions(nextPaper.id);
      setQuestions(data.items || []);
    } catch (err) {
      handleApiError(err);
    }
  }

  function selectOption(question, key) {
    if (!question || examResult) return;
    setExamAnswers((prev) => {
      const next = { ...prev };
      if (question.type === 'multiple') {
        const selected = Array.isArray(next[question.id]) ? next[question.id] : [];
        const exists = selected.includes(key);
        const updated = exists ? selected.filter((item) => item !== key) : [...selected, key].sort();
        if (updated.length) next[question.id] = updated;
        else delete next[question.id];
      } else {
        next[question.id] = key;
      }
      return next;
    });
  }

  async function submitExam() {
    if (!paper || !questions || !questions.length || busy) return;
    let correctCount = 0;
    let gradedCount = 0;
    const wrongItems = [];
    questions.forEach((question) => {
      if (!isGradedType(question.type)) return;
      const target = String(question.answer || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (!target) return;
      gradedCount += 1;
      const user = examAnswers[question.id];
      const userText = Array.isArray(user) ? user.join('') : String(user || '');
      const normalized = userText.toUpperCase().replace(/[^A-Z]/g, '').split('').sort().join('');
      if (normalized && normalized === target.split('').sort().join('')) {
        correctCount += 1;
      } else if (userText.trim()) {
        wrongItems.push({ questionId: question.id, userAnswer: userText });
      }
    });
    const totalCount = questions.length;
    const accuracy = gradedCount > 0 ? Math.round((correctCount / gradedCount) * 100) : 0;
    setBusy(true);
    try {
      const data = await api.savePractice({
        paperId: paper.id,
        category: paper.subjectId || null,
        subCategory: null,
        startTime: new Date(examStart || Date.now()).toISOString(),
        endTime: new Date().toISOString(),
        duration: Math.max(0, Date.now() - (examStart || Date.now())),
        answers: examAnswers,
        correctCount,
        totalCount,
        accuracy,
        score: accuracy,
        meta: { source: 'mobile' },
      });
      let wrongAdded = 0;
      if (wrongItems.length) {
        try {
          const collected = await api.collectWrong({ paperId: paper.id, items: wrongItems });
          wrongAdded = collected.added || 0;
        } catch {
          /* 练习记录已保存，错题收录失败不阻断 */
        }
      }
      setExamResult({ ...data, gradedCount, wrongAdded });
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function openToday() {
    setError('');
    setPhase('today');
    try {
      setToday(await api.today());
    } catch (err) {
      handleApiError(err);
    }
  }

  async function addWrongToToday(id) {
    try {
      await api.addWrongToday(id);
      setWrongNotice('已加入今日复习');
    } catch (err) {
      handleApiError(err);
    }
  }

  function openWritingList() {
    setError('');
    setPhase('writing');
  }


  useEffect(() => {
    if (phase !== 'home') return;
    api.plugins()
      .then((data) => setMobilePlugins(data.plugins || []))
      .catch(() => setMobilePlugins([]));
    api.ping()
      .then((data) => setGatewayInfo(data))
      .catch(() => { /* 水印失败不影响使用 */ });
    api.stats(7)
      .then((data) => setStats(data))
      .catch(() => { /* 统计失败不影响使用 */ });
    api.decks()
      .then((data) => setDecks(data.decks || []))
      .catch(() => { /* 词库数量失败不影响使用 */ });
    // 首页角标预取：今日复习 / 错题 / 笔记 / 待办数量，失败静默
    api.today()
      .then((data) => setToday(data))
      .catch(() => { /* 角标失败不影响使用 */ });
    api.wrong()
      .then((data) => setWrongItems(data.items || []))
      .catch(() => { /* 角标失败不影响使用 */ });
    api.notes()
      .then((data) => setNotesData(data))
      .catch(() => { /* 角标失败不影响使用 */ });
    api.todos()
      .then((data) => setTodosData(data))
      .catch(() => { /* 角标失败不影响使用 */ });
  }, [phase]);

  // AI 出题科目：进入出题页时拉取真实科目列表（预设 + 自定义），失败静默回退内置四科。
  useEffect(() => {
    if (phase !== 'aiGen') return;
    api.desktopInvoke('subject.list')
      .then((list) => setSubjects(Array.isArray(list) ? list.filter(Boolean) : []))
      .catch(() => { /* 科目接口失败则用内置四科 */ });
  }, [phase]);

  // 科目列表变化后，若当前选中科目已不存在（如删除了自建科目），自动回落到第一个真实科目。
  useEffect(() => {
    if (phase !== 'aiGen') return;
    const options = buildCategoryOptions(subjects);
    if (!options.length) return;
    if (options.some((option) => option.key === aiGenCategory)) return;
    setAiGenCategory(options[0].key);
  }, [phase, subjects, aiGenCategory]);

  function openPlugin(plugin) {
    setPluginDetail(plugin);
    setPluginForm({});
    setPluginResult(null);
    setError('');
    setPhase('plugin');
  }

  function updatePluginField(name, value) {
    setPluginForm((prev) => ({ ...prev, [name]: value }));
  }

  async function submitPlugin() {
    if (!pluginDetail || pluginBusy) return;
    setPluginBusy(true);
    setError('');
    try {
      const data = await api.pluginAction(pluginDetail.id, 'submit', pluginForm);
      setPluginResult(data);
    } catch (err) {
      handleApiError(err);
    } finally {
      setPluginBusy(false);
    }
  }

  function openAiGen() {
    setPhase('aiGen');
    setAiGenError('');
    setAiGenQuestions([]);
    setAiGenSaved(null);
  }

  async function generateAiPaper() {
    if (aiGenBusy) return;
    setAiGenBusy(true);
    setAiGenError('');
    setAiGenSaved(null);
    try {
      const options = buildCategoryOptions(subjects);
      const subjectInfo = options.find((option) => option.key === aiGenCategory) || options[0] || { key: aiGenCategory, name: '', subjectId: '' };
      const data = await api.aiGenerate({
        category: aiGenCategory,
        subjectId: subjectInfo.subjectId,
        subjectName: subjectInfo.name,
        count: Number(aiGenCount) || 5,
        difficulty: Number(aiGenDifficulty) || 3,
        mode: 'single',
        focus: 'standard',
      });
      setAiGenQuestions(data.questions || []);
    } catch (err) {
      if (isAuthError(err)) {
        clearToken();
        setPhase('pair');
        return;
      }
      setAiGenError(err.message || 'AI 出题失败');
    } finally {
      setAiGenBusy(false);
    }
  }

  async function saveAiPaper() {
    if (!aiGenQuestions.length) return;
    setAiGenBusy(true);
    setAiGenError('');
    try {
      const options = buildCategoryOptions(subjects);
      const subjectInfo = options.find((option) => option.key === aiGenCategory) || options[0] || { key: aiGenCategory, name: aiGenCategory, subjectId: '' };
      const data = await api.aiSavePaper({
        title: `AI 出题 · ${subjectInfo.name || aiGenCategory} · ${new Date().toLocaleDateString('zh-CN')}`,
        year: new Date().getFullYear(),
        subject: subjectInfo.name || aiGenCategory,
        subjectId: subjectInfo.subjectId,
        category: aiGenCategory,
        subCategory: 'standard',
        difficulty: Number(aiGenDifficulty) || 3,
        duration: Math.max(20, aiGenQuestions.length * 2),
      }, aiGenQuestions);
      setAiGenSaved(data);
    } catch (err) {
      if (isAuthError(err)) {
        clearToken();
        setPhase('pair');
        return;
      }
      setAiGenError(err.message || '保存失败');
    } finally {
      setAiGenBusy(false);
    }
  }

  async function openLearn() {
    setError('');
    setPhase('learn');
    try {
      setLearnData(await api.learnOverview());
    } catch (err) {
      handleApiError(err);
    }
  }

  async function openGraph() {
    if (graphLoading) return;
    setGraphLoading(true);
    try {
      if (!learnGraph) setLearnGraph(await api.learnGraph());
    } catch (err) {
      handleApiError(err);
    } finally {
      setGraphLoading(false);
    }
  }

  async function openKnowledge(node) {
    setKnowledgeNode(node);
    setKnowledgeQuestions([]);
    setError('');
    setPhase('knowledgeList');
    setKnowledgeLoading(true);
    try {
      const data = await api.knowledgeQuestions({
        category: node.category,
        subCategory: node.subCategory,
        chapter: node.chapter,
        point: node.point,
        limit: 50,
      });
      setKnowledgeQuestions(data.items || []);
    } catch (err) {
      handleApiError(err);
    } finally {
      setKnowledgeLoading(false);
    }
  }

  function openKnowledgeQuestion(question) {
    setKnowledgeQuestion(question);
    setKnowledgeAnswers({});
    setKnowledgeResult(null);
    setKnowledgeBusy(false);
    setKnowledgeStart(Date.now());
    setError('');
    setPhase('knowledgeQuestion');
  }

  function selectKnowledgeOption(question, key) {
    if (knowledgeResult) return;
    setKnowledgeAnswers((prev) => {
      const next = { ...prev };
      if (question.type === 'multiple') {
        const selected = Array.isArray(next[question.id]) ? next[question.id] : [];
        const exists = selected.includes(key);
        const updated = exists ? selected.filter((item) => item !== key) : [...selected, key].sort();
        if (updated.length) next[question.id] = updated;
        else delete next[question.id];
      } else {
        next[question.id] = key;
      }
      return next;
    });
  }

  async function submitKnowledge() {
    if (!knowledgeQuestion || knowledgeBusy) return;
    if (!knowledgeAnswers[knowledgeQuestion.id]) return;
    setKnowledgeBusy(true);
    setError('');
    try {
      const data = await api.learnSubmit({
        answers: knowledgeAnswers,
        category: knowledgeNode?.category || '',
        subCategory: knowledgeNode?.subCategory || '',
        chapter: knowledgeNode?.chapter || '',
        point: knowledgeNode?.point || '',
        duration: Math.max(0, Date.now() - (knowledgeStart || Date.now())),
      });
      setKnowledgeResult(data);
    } catch (err) {
      handleApiError(err);
    } finally {
      setKnowledgeBusy(false);
    }
  }

  async function openStats() {
    setError('');
    setPhase('stats');
    try {
      setStats(await api.stats(7));
    } catch (err) {
      handleApiError(err);
    }
  }

  async function runAiConversation(baseMessages) {
    setAiBusy(true);
    setAiError('');
    try {
      const data = await api.aiChat(baseMessages);
      setAiMessages([...baseMessages, { role: 'assistant', content: data.answer || '（空回答）' }]);
    } catch (err) {
      if (isAuthError(err)) {
        clearToken();
        setPhase('pair');
        return;
      }
      setAiError(err.message || 'AI 调用失败');
    } finally {
      setAiBusy(false);
    }
  }

  // AI 会话随会话存储：刷新页面不丢对话；上限 50 条避免超限
  useEffect(() => {
    try {
      sessionStorage.setItem('studystudio:mobile:ai-messages', JSON.stringify(aiMessages.slice(-50)));
    } catch { /* 存储不可用时忽略 */ }
  }, [aiMessages]);

  // 新回复或进入对话页时滚到底部
  useEffect(() => {
    if (phase !== 'ai') return;
    if (aiBottomRef.current) aiBottomRef.current.scrollIntoView({ block: 'end' });
  }, [phase, aiMessages, aiBusy]);

  function clearAiConversation() {
    if (!aiMessages.length || window.confirm('清空当前 AI 对话？')) setAiMessages([]);
  }

  async function sendAi() {
    const text = aiInput.trim();
    if (!text || aiBusy) return;
    const next = [...aiMessages, { role: 'user', content: text }];
    setAiMessages(next);
    setAiInput('');
    await runAiConversation(next);
  }

  function askAiAboutQuestion(contextText) {
    const content = `请讲解这道题，重点讲思路和易错点：\n\n${contextText}`;
    const base = [{ role: 'user', content }];
    setAiMessages(base);
    setAiInput('');
    setAiError('');
    setPhase('ai');
    runAiConversation(base);
  }

async function openWrong(keyword = '', category = '') {
    setError('');
    setPhase('wrong');
    try {
      const [data, categories] = await Promise.all([
        api.wrong(keyword, category),
        api.wrongCategories().catch(() => null),
      ]);
      setWrongItems(data.items || []);
      if (categories) setWrongCategories(categories.categories || []);
      setWrongCategory(category);
    } catch (err) {
      handleApiError(err);
    }
  }


  async function openNotes() {
    setError('');
    setPhase('notes');
    try {
      setNotesData(await api.notes());
    } catch (err) {
      handleApiError(err);
    }
  }

  async function openNote(id) {
    setError('');
    setNoteEditing(false);
    setNoteDraft('');
    setPhase('note');
    try {
      setNoteDetail(await api.note(id));
    } catch (err) {
      handleApiError(err);
    }
  }

  async function saveNote() {
    if (!noteDetail || noteSaving) return;
    setNoteSaving(true);
    try {
      const data = await api.updateNote(noteDetail.id, noteDraft);
      setNoteDetail(data);
      setNoteEditing(false);
    } catch (err) {
      handleApiError(err);
    } finally {
      setNoteSaving(false);
    }
  }

  async function openTodos() {
    setError('');
    setPhase('todos');
    try {
      setTodosData(await api.todos());
    } catch (err) {
      handleApiError(err);
    }
  }

  async function toggleTodo(item) {
    try {
      await api.toggleTodo({ id: item.id, status: item.status === 'done' ? 'todo' : 'done' });
      setTodosData(await api.todos());
    } catch (err) {
      handleApiError(err);
    }
  }

  async function loadMore() {
    if (!deck || cursor === null) return;
    await loadCards(deck.id, cursor, cardKeyword, cardCategory);
  }

  async function openView(index) {
    setViewIndex(index);
    setDetail(null);
    setError('');
    setPhase('view');
    try {
      const data = await api.card(cards[index].id);
      setDetail(data);
    } catch (err) {
      handleApiError(err);
    }
  }

  function stepView(delta) {
    const next = viewIndex + delta;
    if (next < 0 || next >= cards.length) return;
    openView(next);
  }

  async function openQuiz(card) {
    setQuiz(null);
    setAnswer('');
    setResult(null);
    setError('');
    setPhase('quiz');
    try {
      const data = await api.quiz(card.id);
      setQuiz(data);
      quizStartRef.current = Date.now();
    } catch (err) {
      handleApiError(err);
    }
  }

  async function submitQuiz() {
    if (!quiz || !answer.trim() || busy) return;
    setBusy(true);
    try {
      const data = await api.submit({
        cardId: quiz.id,
        userAnswer: answer,
        durationMs: Date.now() - quizStartRef.current,
      });
      setResult(data);
    } catch (err) {
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }


  function resetShadow() {
    shadowDoneRef.current = false;
    shadowTypedRef.current = [];
    shadowWordIndexRef.current = 0;
    shadowStartRef.current = Date.now();
    setShadowTyped([]);
    setShadowWordIndex(0);
    setShadowDone(false);
    setShadowElapsed(0);
  }

  function openShadow(card) {
    const words = shadowTargetOf(card);
    if (!words.length) {
      setError('该卡片没有可跟打的英文词组');
      return;
    }
    setShadowWords(words);
    setShadowCard({ id: card.id, deckId: card.deckId || '' });
    resetShadow();
    setError('');
    setPhase('shadow');
    if (shadowSound) primeAudio();
  }

  async function openShadowFromList(card) {
    if (shadowSound) primeAudio();
    if (Array.isArray(card?.focusBlocks) && card.focusBlocks.length) {
      openShadow(card);
      return;
    }
    try {
      const data = await api.card(card.id);
      openShadow(data || card);
    } catch (err) {
      handleApiError(err);
    }
  }

  function toggleShadowSound() {
    setShadowSound((value) => {
      const next = !value;
      try { localStorage.setItem('studystudio:mobile:sound', next ? '1' : '0'); } catch { /* 忽略 */ }
      if (next) primeAudio();
      return next;
    });
  }


  function applyShadowChars(value) {
    const index = shadowWordIndexRef.current;
    const target = shadowWords[index] || '';
    if (!target) return;
    const nextValue = sanitizeShadowText(value, target).slice(0, target.length);
    const previous = String(shadowTypedRef.current[index] || '');
    if (nextValue === previous) return;
    if (nextValue.length === previous.length + 1) {
      const position = nextValue.length - 1;
      const expected = target[position] || '';
      const matched = expected && expected.toLowerCase() === nextValue[position].toLowerCase();
      if (shadowSound) {
        if (matched) playKey();
        else playError();
      }
    }
    const next = shadowTypedRef.current.slice();
    next[index] = nextValue;
    shadowTypedRef.current = next;
    setShadowTyped(next);
  }

  // 软键盘和实体键盘都会走到这里：空格只负责切词，不写入内容
  function applyShadowInput(next) {
    if (shadowDoneRef.current) return;
    const { text, commit } = splitShadowInput(next);
    applyShadowChars(text);
    if (commit) commitShadowWord();
  }

  function commitShadowWord() {
    if (shadowDoneRef.current) return;
    const index = shadowWordIndexRef.current;
    if (index >= shadowWords.length - 1) return;
    shadowWordIndexRef.current = index + 1;
    setShadowWordIndex(index + 1);
  }

  function handleShadowBackspace() {
    if (shadowDoneRef.current) return;
    const result = backspaceShadow(shadowTypedRef.current, shadowWordIndexRef.current);
    if (result.index === shadowWordIndexRef.current) return;
    shadowTypedRef.current = result.typed;
    shadowWordIndexRef.current = result.index;
    setShadowTyped(result.typed);
    setShadowWordIndex(result.index);
  }

  function backHome() {
    setDeck(null);
    setCards([]);
    setCursor(null);
    setPhase('home');
  }

  function backList() {
    setDetail(null);
    setQuiz(null);
    setResult(null);
    setPhase('decks');
  }

  // 跟打全绿：与桌面端一致，播放完成音效并落库（不写 FSRS）
  useEffect(() => {
    if (phase !== 'shadow' || shadowDone || !shadowWords.length) return;
    const allGreen = shadowAllGreen(shadowWords, shadowTyped);
    if (!allGreen) return;
    shadowDoneRef.current = true;
    const elapsed = Math.max(0, Math.round((Date.now() - shadowStartRef.current) / 1000));
    setShadowElapsed(elapsed);
    setShadowDone(true);
    if (shadowSound) playLevelUp();
    if (shadowCard?.id) {
      const totalTokens = shadowWords.reduce((sum, word) => sum + word.length, 0);
      api.recordTyping({
        cardId: shadowCard.id,
        hitRatio: 1,
        targetTokens: totalTokens,
        correctTokens: totalTokens,
        durationMs: Math.max(0, Date.now() - shadowStartRef.current),
      }).catch(() => { /* 落库失败不打断跟打 */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shadowTyped, shadowWords, shadowDone, phase, shadowSound, shadowCard]);

  function mainTabbar(active) {
    const tabs = [
      ['today', '今日', '今'],
      ['learn', '学习中心', '学'],
      ['practice', '题库练习', '题'],
      ['ai', 'AI出题', 'AI'],
      ['growth', '我的成长', '长'],
    ];
    const go = (key) => {
      setError('');
      if (key === 'today') setPhase('home');
      else if (key === 'learn') openLearn();
      else if (key === 'practice') openPapers();
      else if (key === 'ai') openAiGen();
      else openStats();
    };
    return (
      <nav className="m-tabbar" role="navigation" aria-label="主导航">
        {tabs.map(([key, label, ico]) => (
          <button
            key={key}
            className={`m-tab${active === key ? ' active' : ''}`}
            onClick={() => go(key)}
            aria-current={active === key ? 'page' : undefined}
          >
            <span className="m-tab-ico" aria-hidden="true">{ico}</span>
            <span className="m-tab-label">{label}</span>
          </button>
        ))}
      </nav>
    );
  }

  function header(title, onBack) {
    return (
      <div className="m-header">
        {onBack ? <button className="m-back" onClick={onBack}>返回</button> : null}
        <h1>{title}</h1>
      </div>
    );
  }

  if (phase === 'boot') {
    return <div className="m-app">{header('StudyStudio')}<div className="m-content"><p className="m-hint">正在加载…</p></div></div>;
  }

  if (phase === 'pair') {
    return (
      <div className="m-app">
        {header('连接电脑')}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-pair">
          <h2>输入配对码</h2>
          <p>在电脑端「设置 → 存储与同步 → 移动端互通」里查看 6 位配对码</p>
          <input
            className="m-pair-base"
            value={serverBase}
            onChange={(event) => setServerBase(event.target.value)}
            placeholder="电脑地址，如 http://192.168.1.10:39877"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <p className="m-pair-hint">
            同一 Wi-Fi 直接扫码即可。跨网络远程使用：电脑与手机都安装 Tailscale / ZeroTier 并加入同一网络，这里把地址改成电脑的组网地址（如 http://100.101.1.5:39877）。
          </p>
          <input
            inputMode="numeric"
            maxLength={6}
            value={pairInput}
            onChange={(event) => setPairInput(event.target.value.replace(/\D/g, '').slice(0, 6))}
            placeholder="000000"
          />
          <button
            className="m-btn primary block"
            style={{ marginTop: 16 }}
            disabled={busy || pairInput.length !== 6 || (isNativeShell() && !normalizeBase(serverBase))}
            onClick={() => doPair(pairInput)}
          >
            {busy ? '连接中…' : '连接'}
          </button>
        </div>
      </div>
    );
  }

  if (phase === 'home') {
    const todayStats = stats?.today || null;
    const ringPercent = todayStats && todayStats.total > 0 ? todayStats.accuracy : 0;
    const daily = Array.isArray(stats?.daily) && stats.daily.length
      ? stats.daily
      : Array.from({ length: 7 }, () => ({ total: 0 }));
    const maxDaily = daily.reduce((max, day) => Math.max(max, Number(day.total) || 0), 0) || 1;
    const quickItems = [
      { key: 'englishHub', label: '英语学习复习', ico: '英', cls: 'am', count: '学习·复习', onClick: () => { setError(''); setPhase('englishHub'); } },
      { key: 'writing', label: '英语写作', ico: '写', cls: 'am', count: '模板 · 跟打', onClick: openWritingList },
      { key: 'englishPapers', label: '英语阅读', ico: '读', cls: 'sk', count: '真题卷', onClick: openEnglishPapers },
      { key: 'quizTab', label: '英语小测', ico: '测', cls: 'am', count: '组题', onClick: () => { setError(''); setPhase('quizTab'); } },
      { key: 'sentence', label: '长难句', ico: '句', cls: 'gr', count: '拆解', onClick: () => { setError(''); setPhase('sentence'); } },
      { key: 'import', label: '导入词条', ico: '入', cls: 'vi', count: 'AI 切分', onClick: () => { setError(''); setPhase('import'); } },
      { key: 'today', label: '今日复习', ico: '复', cls: 'am', count: today?.total ? `${today.total} 题` : '到期错题', onClick: openToday },
      { key: 'papers', label: '试卷题库', ico: '卷', cls: 'sk', count: '刷题', onClick: openPapers },
      { key: 'wrong', label: '错题本', ico: '错', cls: 'rs', count: wrongItems.length ? `${wrongItems.length} 题` : '错题', onClick: openWrong },
      { key: 'ai', label: 'AI 助教', ico: 'AI', cls: 'vi', count: '在线', onClick: () => { setAiError(''); setPhase('ai'); } },
      { key: 'notes', label: '笔记', ico: '记', cls: 'gr', count: notesData?.total ? `${notesData.total} 篇` : '笔记', onClick: openNotes },
      { key: 'todos', label: '备考待办', ico: '办', cls: 'am', count: todosData?.summary?.active ? `剩 ${todosData.summary.active}` : '今日', onClick: openTodos },
    ];
    return (
      <div className="m-app">
        <div className="m-topbar">
          <div className="m-brand"><span className="m-dot" /><b>StudyStudio</b></div>
          <span className="m-top-date">{new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}</span>
          <ThemeToggle />
          <span className="m-avatar">考</span>
        </div>
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <div className="m-ring-row">
            <div
              className="m-ring"
              style={{ background: `conic-gradient(var(--m-accent) 0 ${ringPercent}%, var(--m-track) ${ringPercent}% 100%)` }}
            >
              <b>{ringPercent}%</b>
            </div>
            <div>
              <div className="m-ring-title">今日正确率</div>
              <div className="m-ring-sub">完成 {todayStats?.total || 0} 题 · {todayStats?.minutes || 0} 分钟</div>
              <div className="m-ring-tags">
                <span>连续 <b>{stats?.streak || 0}</b> 天</span>
                <span>场次 <b>{todayStats?.sessions || 0}</b></span>
              </div>
            </div>
          </div>

          <div className="m-sec-label">快捷入口</div>
          <div className="m-quick-grid">
            {quickItems.map((item) => (
              <button key={item.key} className="m-quick" onClick={item.onClick}>
                <span className={`m-quick-ico ${item.cls}`}>{item.ico}</span>
                <span className="m-quick-label">{item.label}</span>
                <span className="m-quick-count">{item.count}</span>
              </button>
            ))}
          </div>

          <div className="m-sec-label">继续学习</div>
          <button className="m-continue" onClick={openDecks}>
            <span className="m-continue-ico">▶</span>
            <div className="m-continue-main">
              <div className="m-continue-title">英语词库</div>
              <div className="m-continue-sub">观看 · 跟打 · 小测</div>
            </div>
            <span className="m-continue-go">继续 ›</span>
          </button>

          <div className="m-sec-label">近 7 天</div>
          <div className="m-mini-chart">
            {daily.slice(-7).map((day, index) => (
              <span
                key={index}
                className="bar"
                style={{ height: `${Math.max(6, Math.round((Number(day.total) || 0) / maxDaily * 100))}%` }}
              />
            ))}
          </div>
          <div className="m-mini-labels">
            <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>今</span>
          </div>

          {mobilePlugins.length ? (
            <>
              <div className="m-sec-label">插件</div>
              <div className="m-list">
                {mobilePlugins.map((plugin) => (
                  <button key={plugin.id} className="m-deck" onClick={() => openPlugin(plugin)}>
                    <div className="m-grow">
                      <div className="m-title">{plugin.label}</div>
                      <div className="m-sub">{plugin.description || '插件'}</div>
                    </div>
                    <div className="m-counts"><span>插件</span></div>
                  </button>
                ))}
              </div>
            </>
          ) : null}

          <p className="m-build">
            网关 v{gatewayInfo?.version || ''} · 构建 {gatewayInfo?.buildTime ? formatBuild(gatewayInfo.buildTime) : '未知'}
          </p>
        </div>
        {mainTabbar('today')}
      </div>
    );
  }

  if (phase === 'learn') {
    const source = learnData || {};
    const daily = Array.isArray(source.daily) && source.daily.length
      ? source.daily
      : (Array.isArray(stats?.daily) && stats.daily.length
        ? stats.daily
        : Array.from({ length: 7 }, () => ({ total: 0 })));
    const maxDaily = daily.reduce((max, day) => Math.max(max, Number(day.total) || 0), 0) || 1;
    const accuracy = source.today?.accuracy || stats?.today?.accuracy || 0;
    const categories = Array.isArray(source.categories) ? source.categories : [];
    const advice = (() => {
      const items = [];
      const wrong = Number(source.practice?.wrongCount ?? source.wrongCount ?? 0);
      if (wrong > 0) items.push(`错题 ${wrong} 道待复习，建议先清错题本`);
      if (accuracy && accuracy < 70) items.push(`近 7 天正确率 ${accuracy}%，建议放慢节奏并复盘`);
      const due = Number(stats?.dueCount ?? source.practice?.dueCount ?? 0);
      if (due > 0) items.push(`有 ${due} 张卡片到期，建议今日完成复习`);
      if (!items.length) items.push('当前状态平稳，继续保持每日练习');
      return items;
    })();
    return (
      <div className="m-app">
        {header('学习中心', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <div className="m-ring-row">
            <div
              className="m-ring"
              style={{ background: `conic-gradient(var(--m-accent) 0 ${accuracy}%, var(--m-track) ${accuracy}% 100%)` }}
            >
              <b>{accuracy}%</b>
            </div>
            <div>
              <div className="m-ring-title">学习中心</div>
              <div className="m-ring-sub">
                完成 {source.today?.total || stats?.today?.total || 0} 题 · 连续 {source.streak || stats?.streak || 0} 天
              </div>
            </div>
          </div>

          {!learnData ? <p className="m-hint">加载中…</p> : (
            <>
              <div className="m-quick-grid">
                <div className="m-quick">
                  <span className="m-quick-label">总题量</span>
                  <span className="m-quick-count">{source.practice?.totalQuestions || 0}</span>
                </div>
                <div className="m-quick">
                  <span className="m-quick-label">已做</span>
                  <span className="m-quick-count">{source.practice?.totalDone || 0}</span>
                </div>
                <div className="m-quick">
                  <span className="m-quick-label">错题</span>
                  <span className="m-quick-count">{source.practice?.wrongCount || 0}</span>
                </div>
              </div>

              <div className="m-sec-label">学科（点按筛选题库）</div>
              <div className="m-list">
                {categories.map((item) => (
                  <button
                    key={item.category}
                    className="m-deck"
                    onClick={() => openPapersForSubject({ id: '', categoryKey: item.category, name: item.label })}
                  >
                    <div className="m-grow">
                      <div className="m-title">{item.label}</div>
                      <div className="m-sub">
                        已做 {item.done}/{item.total} · 笔记 {item.notes}
                      </div>
                    </div>
                    <div className="m-counts"><span>{item.accuracy}%</span></div>
                  </button>
                ))}
                {categories.length === 0 ? <p className="m-hint">还没有题库数据。</p> : null}
              </div>

<div className="m-sec-label">知识图谱</div>
              <div className="m-card-detail">
                {!learnGraph ? (
                  <button className="m-btn primary block" disabled={graphLoading} onClick={openGraph}>
                    {graphLoading ? '加载中…' : '加载知识图谱'}
                  </button>
                ) : learnGraph.tree.length ? (
                  <div className="m-graph">
                    {learnGraph.tree.map((node) => (
                      <GraphNode key={node.id} node={node} depth={0} onSelect={openKnowledge} />
                    ))}
                  </div>
                ) : (
                  <p className="m-hint">题库还没有可用的知识点分类。</p>
                )}
              </div>

              <div className="m-sec-label">近 7 天</div>
              <div className="m-mini-chart">
                {daily.slice(-7).map((day, index) => (
                  <span
                    key={index}
                    className="bar"
                    style={{ height: `${Math.max(6, Math.round((Number(day.total) || 0) / maxDaily * 100))}%` }}
                  />
                ))}
              </div>
              <div className="m-mini-labels">
                <span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span><span>今</span>
              </div>

              <div className="m-sec-label">学习建议</div>
              <div className="m-list">
                {advice.map((item, index) => (
                  <div key={index} className="m-deck">
                    <div className="m-grow">
                      <div className="m-title">{item}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        {mainTabbar('learn')}
      </div>
    );
  }

  if (phase === 'knowledgeList') {
    return (
      <div className="m-app">
        {header(knowledgeNode?.label || '题目', () => setPhase('learn'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {knowledgeLoading ? (
            <p className="m-hint">加载中…</p>
          ) : knowledgeQuestions.length === 0 ? (
            <p className="m-hint">该知识点下暂无可练习题目。</p>
          ) : (
            <div className="m-list">
              {knowledgeQuestions.map((item) => (
                <button key={item.id} className="m-item" onClick={() => openKnowledgeQuestion(item)}>
                  <div className="m-grow">
                    <div className="m-title" style={{ whiteSpace: 'normal' }}>
                      {trimText(stripHtml(item.content), 90) || '（无题干）'}
                    </div>
                    <div className="m-sub">{item.type}{item.hasMaterial ? ' · 含材料' : ''}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'knowledgeQuestion' && knowledgeQuestion) {
    return (
      <div className="m-app">
        {header('题目', () => setPhase('knowledgeList'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <div className="m-card-detail">
            {knowledgeQuestion.hasMaterial && knowledgeQuestion.material ? (
              <div className="m-question-material">
                <RichQuestionContent value={knowledgeQuestion.material} />
              </div>
            ) : null}
            <RichQuestionContent value={knowledgeQuestion.content} />
            {knowledgeQuestion.options.length ? (
              <div className="m-options">
                {knowledgeQuestion.options.map((option) => {
                  const raw = knowledgeAnswers[knowledgeQuestion.id];
                  const chosen = Array.isArray(raw) ? raw.includes(option.key) : raw === option.key;
                  const correctKeys = new Set(
                    String(knowledgeQuestion.answer || '').toUpperCase().replace(/[^A-Z]/g, '').split(''),
                  );
                  let className = 'm-option';
                  if (knowledgeResult) {
                    if (correctKeys.has(option.key)) className += ' correct';
                    else if (chosen) className += ' wrong';
                  } else if (chosen) {
                    className += ' selected';
                  }
                  return (
                    <button
                      key={option.key}
                      type="button"
                      className={className}
                      disabled={Boolean(knowledgeResult)}
                      onClick={() => selectKnowledgeOption(knowledgeQuestion, option.key)}
                    >
                      <span className="m-option-key">{option.key}</span>
                      <RichQuestionContent value={option.text} />
                    </button>
                  );
                })}
              </div>
            ) : null}
            {knowledgeResult ? (
              <>
                <div className="m-section">
                  <div className="m-section-label">答案</div>
                  <RichQuestionContent value={knowledgeQuestion.answer || '（暂无答案）'} />
                </div>
                {knowledgeQuestion.analysis ? (
                  <div className="m-section">
                    <div className="m-section-label">解析</div>
                    <RichQuestionContent value={knowledgeQuestion.analysis} />
                  </div>
                ) : null}
              </>
            ) : (
              <p className="m-hint">选择答案后提交；主观题暂不自动判分。</p>
            )}
            {knowledgeResult ? (
              <div className={`m-result ${knowledgeResult.accuracy >= 60 ? 'correct' : 'wrong'}`}>
                <b>正确 {knowledgeResult.correctCount}/{knowledgeResult.gradedCount}</b>
                <div>
                  正确率 {knowledgeResult.accuracy}% · 已记录练习
                  {knowledgeResult.wrongAdded ? ` · 收录 ${knowledgeResult.wrongAdded} 道错题` : ''}
                </div>
              </div>
            ) : null}
            <div className="m-nav">
              {!knowledgeResult ? (
                <button
                  className="m-btn primary"
                  disabled={knowledgeBusy || !knowledgeAnswers[knowledgeQuestion.id]}
                  onClick={submitKnowledge}
                >
                  {knowledgeBusy ? '提交中…' : '提交本题'}
                </button>
              ) : (
                <button
                  className="m-btn"
                  onClick={() => {
                    setKnowledgeResult(null);
                    setKnowledgeAnswers({});
                    setKnowledgeStart(Date.now());
                  }}
                >
                  再练一次
                </button>
              )}
              <button className="m-btn" onClick={() => setPhase('knowledgeList')}>返回列表</button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (phase === 'quizTab') {
    return (
      <div className="m-app">
        {header('英语 · 小测', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content" style={{ padding: 0 }}><TabletQuiz /></div>
      </div>
    );
  }

  if (phase === 'sentence') {
    return (
      <div className="m-app">
        {header('英语 · 长难句', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content" style={{ padding: 0 }}><TabletSentence /></div>
      </div>
    );
  }

  if (phase === 'import') {
    return (
      <div className="m-app">
        {header('英语 · 导入词条', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content" style={{ padding: 0 }}><TabletImport /></div>
      </div>
    );
  }

  if (phase === 'decks') {
    return (
      <div className="m-app">
        {header('英语 · 词库', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <MobileDecks onQuiz={(activeCard) => openQuiz(activeCard)} />
      </div>
    );
  }

  if (phase === 'englishLearn') {
    return (
      <div className="m-app">
        {header('英语 · 学习', backHome)}
        <MobileLearn />
      </div>
    );
  }

  if (phase === 'englishHub') {
    return (
      <div className="m-app">
        {header('英语 · 学习复习', backHome)}
        <MobileEnglishHub onQuiz={openQuiz} />
      </div>
    );
  }

  if (phase === 'list') {
    return (
      <div className="m-app">
        {header(deck ? deck.name : '卡片', () => setPhase('decks'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <div className="m-search">
            <input
              value={cardKeyword}
              onChange={(event) => setCardKeyword(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') searchCards(); }}
              placeholder="搜索单词 / 释义 / 标签"
            />
            <button className="m-btn" onClick={searchCards}>搜索</button>
          </div>
          <div className="m-chips">
            <button className={`m-chip${cardCategory ? '' : ' active'}`} onClick={() => pickCardCategory('')}>全部</button>
            {[['new', '生词'], ['phrase', '词组'], ['writing', '写作词汇']].map(([key, label]) => (
              <button
                key={key}
                className={`m-chip${cardCategory === key ? ' active' : ''}`}
                onClick={() => pickCardCategory(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {cards.length === 0 ? (
            <p className="m-hint">{cardKeyword || cardCategory ? '没有匹配的卡片。' : '这个词库暂无卡片。'}</p>
          ) : (
            <div className="m-list">
              {cards.map((card, index) => (
                <div
                  key={card.id}
                  className="m-item"
                  {...bindLongPress(card.focusEn, [
                    { label: '查看详情', onClick: () => openView(index) },
                    { label: '发音', onClick: () => speakText(card.focusEn) },
                    { label: '跟打练习', onClick: () => openShadowFromList(card) },
                    { label: '小测', onClick: () => openQuiz(card) },
                  ])}
                >
                  <button className="m-item-main" onClick={() => openView(index)}>
                    <span className="m-title">{card.focusEn}</span>
                    <span className="m-sub">{card.hintZh || card.promptZh}</span>
                  </button>
                  <div className="m-actions">
                    <button className="m-btn" onClick={() => speakText(card.focusEn)}>发音</button>
                    <button className="m-btn" onClick={() => openShadowFromList(card)}>跟打</button>
                    <button className="m-btn" onClick={() => openQuiz(card)}>小测</button>
                  </div>
                </div>
              ))}
              {cursor !== null ? (
                <button className="m-btn block" style={{ marginTop: 8 }} onClick={loadMore}>加载更多</button>
              ) : null}
            </div>
          )}
        </div>
        {ctxMenu ? (
          <div className="m-ctx-backdrop" onClick={closeCtxMenu} onTouchStart={closeCtxMenu}>
            <div
              className="m-ctx-menu"
              style={{ left: ctxMenu.x, top: ctxMenu.y }}
              role="menu"
              onClick={(event) => event.stopPropagation()}
            >
              <div className="m-ctx-title">{ctxMenu.title}</div>
              {ctxMenu.actions.map((action, idx) => (
                <button
                  key={idx}
                  type="button"
                  role="menuitem"
                  className={`m-ctx-item${action.danger ? ' is-danger' : ''}`}
                  onClick={() => { closeCtxMenu(); action.onClick(); }}
                >
                  {action.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  if (phase === 'englishPapers') {
    if (englishPaperSel) {
      return (
        <div className="m-app">
          {header(englishPaperSel.title || '英语阅读', () => setEnglishPaperSel(null))}
          {error ? <div className="m-error">{error}</div> : null}
          <div className="m-content" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, padding: 0 }}>
            <PaperReaderMobile paperId={englishPaperSel.id} />
          </div>
        </div>
      );
    }
    return (
      <div className="m-app">
        {header('英语 · 真题阅读', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <p className="m-hint">完整阅读器 · 划词标记 · 长难句解析 · 英译中练习</p>
          {!englishPapers ? (
            <p className="m-hint">加载中…</p>
          ) : englishPapers.length === 0 ? (
            <p className="m-hint">还没有真题卷。请在桌面端「真题卷」导入原文后再试。</p>
          ) : (
            <div className="m-list">
              {englishPapers.map((item) => (
                <button key={item.id} className="m-deck" onClick={() => setEnglishPaperSel({ id: item.id, title: item.title })}>
                  <div className="m-grow">
                    <div className="m-title">{item.title || '未命名试卷'}</div>
                    <div className="m-sub">{item.paragraphCount} 段 · {item.markCount} 处标记 · 已入库 {item.cardCount} 词</div>
                  </div>
                  <div className="m-counts"><span>{String(item.kind || 'pdf').toUpperCase()}</span></div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'papers') {
    const filteredPapers = (papers || []).filter((item) => matchPaperSubject(item, paperSubject));
    return (
      <div className="m-app">
        {header('试卷 / 题库', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {subjects.length ? (
            <div className="m-chips">
              <button className={`m-chip${!paperSubject ? ' active' : ''}`} onClick={() => setPaperSubject(null)}>全部</button>
              {subjects.map((subject) => (
                <button
                  key={subject.id}
                  className={`m-chip${paperSubject?.id === subject.id ? ' active' : ''}`}
                  onClick={() => setPaperSubject(paperSubject?.id === subject.id ? null : subject)}
                >
                  {subject.name}
                </button>
              ))}
            </div>
          ) : null}
          {!papers ? (
            <p className="m-hint">加载中…</p>
          ) : papers.length === 0 ? (
            <p className="m-hint">题库还没有试卷。</p>
          ) : filteredPapers.length === 0 ? (
            <p className="m-hint">该科目下还没有试卷。</p>
          ) : (
            <div className="m-list">
              {filteredPapers.map((item) => (
                <button key={item.id} className="m-deck" onClick={() => openPaper(item)}>
                  <div className="m-grow">
                    <div className="m-title">{item.title || '未命名试卷'}</div>
                    <div className="m-sub">{[item.year, item.province, item.type].filter(Boolean).join(' · ')}</div>
                  </div>
                  <div className="m-counts">
                    <span>{item.questionCount} 题</span>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
        {mainTabbar('practice')}
      </div>
    );
  }

  if (phase === 'paper') {
    const current = questions ? questions[qIndex] : null;
    return (
      <div className="m-app">
        {header(paper ? paper.title || '试卷' : '试卷', () => setPhase('papers'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {!questions ? (
            <p className="m-hint">加载中…</p>
          ) : questions.length === 0 ? (
            <p className="m-hint">这份试卷没有题目。</p>
          ) : current ? (
            <>
              <div className="m-shadow-progress">第 {qIndex + 1} / {questions.length} 题 · {questionTypeLabel(current.type)}</div>
              <div className="m-card-detail">
                {current.hasMaterial && current.material ? (
                  <div className="m-question-material">
                    <RichQuestionContent value={current.material} />
                  </div>
                ) : null}
                <RichQuestionContent value={current.content} />
                {current.options.length ? (
                  <div className="m-options">
                    {current.options.map((option) => {
                      const correctKeys = answerLetterSet(current.answer);
                      const selected = Array.isArray(examAnswers[current.id])
                        ? examAnswers[current.id]
                        : (examAnswers[current.id] ? [examAnswers[current.id]] : []);
                      const chosen = selected.includes(option.key);
                      let className = 'm-option';
                      if (examResult) {
                        if (correctKeys.has(option.key)) className += ' correct';
                        else if (chosen) className += ' wrong';
                      } else if (chosen) {
                        className += ' selected';
                      }
                      return (
                        <button
                          key={option.key}
                          type="button"
                          className={className}
                          disabled={Boolean(examResult)}
                          onClick={() => selectOption(current, option.key)}
                        >
                          <span className="m-option-key">{option.key}</span>
                          <RichQuestionContent value={option.text} />
                        </button>
                      );
                    })}
                  </div>
                ) : null}
                {showAnswer ? (
                  <>
                    {current.answerImages.length ? (
                      <div className="m-options">
                        {current.answerImages.map((src) => (
                          <img key={src} className="m-answer-img" src={src} alt="答案图" />
                        ))}
                      </div>
                    ) : null}
                    <div className="m-section">
                      <div className="m-section-label">答案</div>
                      <RichQuestionContent value={current.answer || '（暂无答案）'} />
                    </div>
                    {current.analysis ? (
                      <div className="m-section">
                        <div className="m-section-label">解析</div>
                        <RichQuestionContent value={current.analysis} />
                      </div>
                    ) : null}
                  </>
                ) : null}
              </div>
              {examResult ? (
                <div className={`m-result ${examResult.accuracy >= 60 ? 'correct' : 'wrong'}`}>
                  <b>正确 {examResult.correctCount}/{examResult.gradedCount || examResult.totalCount}</b>
                  <div>
                    正确率 {examResult.accuracy}% · 已保存练习记录
                    {examResult.wrongAdded ? ` · 收录 ${examResult.wrongAdded} 道错题` : ''}
                  </div>
                </div>
              ) : null}
              <div className="m-nav">
                <button className="m-btn" disabled={qIndex <= 0} onClick={() => { setQIndex(qIndex - 1); setShowAnswer(false); }}>上一题</button>
                <button className="m-btn" disabled={qIndex >= questions.length - 1} onClick={() => { setQIndex(qIndex + 1); setShowAnswer(false); }}>下一题</button>
              </div>
              <div className="m-nav">
                <button className="m-btn" onClick={() => setShowAnswer((value) => !value)}>{showAnswer ? '隐藏答案' : '显示答案'}</button>
                <button className="m-btn primary" disabled={busy} onClick={submitExam}>{busy ? '保存中…' : examResult ? '重新交卷' : '交卷'}</button>
              </div>
              <div className="m-nav">
                <button className="m-btn" onClick={() => askAiAboutQuestion(buildQuestionContext(current))}>问 AI 讲解</button>
              </div>
            </>
          ) : (
            <p className="m-hint">加载中…</p>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'today') {
    return (
      <div className="m-app">
        {header('今日复习', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {!today ? (
            <p className="m-hint">加载中…</p>
          ) : today.total === 0 ? (
            <p className="m-hint">今天没有到期的错题。</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
              {today.groups.map((group) => (
                <div key={group.key}>
                  <div className="m-section-label">{group.label} · {group.count}</div>
                  <div className="m-list">
                    {group.items.map((item) => (
                      <div key={item.id} className="m-item">
                        <div className="m-grow">
                          <div className="m-title" style={{ whiteSpace: 'normal' }}>{trimText(item.content, 90) || '（无题干）'}</div>
                          <div className="m-sub">{item.paperTitle || item.category}{item.hasImages ? ' · 含图片（请在电脑查看）' : ''}</div>
                        </div>
                        <div className="m-actions">
                          <button className="m-btn" disabled={busy} onClick={() => reviewWrong(item.id, 'again', true)}>忘记</button>
                          <button className="m-btn primary" disabled={busy} onClick={() => reviewWrong(item.id, 'remembered', true)}>记住</button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'wrong') {
    return (
      <div className="m-app">
        {header('错题本', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <div className="m-chips">
            <button className={`m-chip${wrongCategory ? '' : ' active'}`} onClick={() => openWrong(wrongQuery, '')}>全部</button>
            {wrongCategories.map((category) => (
              <button
                key={category}
                className={`m-chip${wrongCategory === category ? ' active' : ''}`}
                onClick={() => openWrong(wrongQuery, category)}
              >
                {category}
              </button>
            ))}
          </div>
          <div className="m-search">
            <input
              value={wrongQuery}
              onChange={(event) => setWrongQuery(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') openWrong(wrongQuery, wrongCategory); }}
              placeholder="搜索题干 / 答案 / 来源"
            />
            <button className="m-btn" onClick={() => openWrong(wrongQuery, wrongCategory)}>搜索</button>
          </div>
          {wrongItems.length === 0 ? (
            <p className="m-hint">错题本是空的。</p>
          ) : (
            <div className="m-list">
              {wrongItems.map((item) => (
                <button key={item.id} className="m-item" onClick={() => { setWrongDetail(item); setWrongNotice(''); setPhase('wrongDetail'); }}>
                  <div className="m-grow">
                    <div className="m-title" style={{ whiteSpace: 'normal' }}>{trimText(item.content, 90) || '（无题干）'}</div>
                    <div className="m-sub">{item.paperTitle || item.category} · 阶段 {item.stage}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'wrongDetail') {
    return (
      <div className="m-app">
        {header('错题', () => setPhase('wrong'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {wrongDetail ? (
            <div className="m-card-detail">
              <div className="m-sub">{wrongDetail.paperTitle || wrongDetail.category} · 阶段 {wrongDetail.stage}</div>
              <RichQuestionContent value={wrongDetail.content || '（无题干）'} className="m-rich-text" />
              {wrongDetail.answer ? (
                <div className="m-section">
                  <div className="m-section-label">答案</div>
                  <RichQuestionContent value={wrongDetail.answer} className="m-rich-text" />
                </div>
              ) : null}
              {wrongDetail.hasImages ? <p className="m-hint">此题含图片，请在电脑端查看。</p> : null}
              <div className="m-nav">
                <button className="m-btn" disabled={busy} onClick={() => addWrongToToday(wrongDetail.id)}>加入今日复习</button>
                <button
                  className="m-btn"
                  onClick={() => askAiAboutQuestion([
                    stripHtml(wrongDetail.content),
                    wrongDetail.answer ? `答案：${stripHtml(wrongDetail.answer)}` : '',
                  ].filter(Boolean).join('\n\n'))}
                >
                  问 AI 讲解
                </button>
              </div>
              {wrongNotice ? <p className="m-hint">{wrongNotice}</p> : null}
              <div className="m-nav">
                <button className="m-btn" disabled={busy} onClick={() => reviewWrong(wrongDetail.id, 'again')}>忘记</button>
                <button className="m-btn primary" disabled={busy} onClick={() => reviewWrong(wrongDetail.id, 'remembered')}>记住</button>
              </div>
            </div>
          ) : <p className="m-hint">加载中…</p>}
        </div>
      </div>
    );
  }

  if (phase === 'plugin' && pluginDetail) {
    const formDef = pluginDetail.form || {};
    const fields = Array.isArray(formDef.fields) ? formDef.fields : [];
    const submitDef = formDef.submit || {};
    const missingRequired = fields.some((field) => field.required && !String(pluginForm[field.name] || '').trim());
    return (
      <div className="m-app">
        {header(pluginDetail.label, backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <p className="m-hint">{pluginDetail.description || '插件'}</p>
          {pluginDetail.view === 'form' && fields.length ? (
            <div className="m-card-detail">
              {fields.map((field) => (
                <div key={field.name} className="m-field">
                  <div className="m-section-label">{field.label}{field.required ? ' *' : ''}</div>
                  {field.type === 'textarea' ? (
                    <textarea
                      className="m-textarea"
                      value={pluginForm[field.name] || ''}
                      onChange={(event) => updatePluginField(field.name, event.target.value)}
                      placeholder={field.placeholder || ''}
                    />
                  ) : (
                    <input
                      className="m-input"
                      value={pluginForm[field.name] || ''}
                      onChange={(event) => updatePluginField(field.name, event.target.value)}
                      placeholder={field.placeholder || ''}
                    />
                  )}
                </div>
              ))}
              <div className="m-nav">
                <button className="m-btn primary" disabled={pluginBusy || missingRequired} onClick={submitPlugin}>
                  {pluginBusy ? '执行中…' : (submitDef.label || '执行')}
                </button>
              </div>
            </div>
          ) : (
            <p className="m-hint">该插件暂未声明移动端表单视图。</p>
          )}
          {pluginResult ? (
            <div className="m-section">
              <div className="m-section-label">结果</div>
              <PluginResult data={pluginResult} />
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (phase === 'writing' || phase === 'writingDetail') {
    return (
      <div className="m-app m-app-studio">
        {header('写作', backHome)}
        <div className="m-studio-body">
          <WritingStudio refreshKey={syncRev} onOpenLibrary={openDecks} />
        </div>
      </div>
    );
  }


  if (phase === 'ai') {
    return (
      <div className="m-app">
        <div className="m-header">
          <button className="m-back" onClick={backHome}>返回</button>
          <h1>AI 助教</h1>
          {aiMessages.length ? (
            <button className="m-back" style={{ marginLeft: 'auto' }} onClick={clearAiConversation}>清空</button>
          ) : null}
        </div>
        {aiError ? <div className="m-error">{aiError}</div> : null}
        <div className="m-content">
          {aiMessages.length === 0 ? (
            <>
              <p className="m-hint">向 AI 提问：解题思路、语法、作文修改建议等。回答由电脑端配置的模型生成。</p>
              <div className="m-chips">
                {[['解释洛必达法则', '用简单例子解释洛必达法则及适用条件'],
                  ['长难句拆解方法', '英语考研长难句应该如何拆解？给出步骤和一个例子'],
                  ['作文衔接词', '列出英语大作文常用的衔接词和替换表达'],
                  ['高效复盘方法', '错题复盘应该怎么做？给出一个可执行的流程']].map(([label, prompt]) => (
                    <button key={label} className="m-chip" onClick={() => { setAiInput(prompt); }}>{label}</button>
                  ))}
              </div>
            </>
          ) : (
            <div className="m-msg-list">
              {aiMessages.map((message, index) => (
                <div key={index} className={`m-msg ${message.role}`}>
                  <div className="m-msg-bubble">
                    {message.role === 'assistant'
                      ? <MarkdownLite text={message.content} />
                      : message.content}
                  </div>
                </div>
              ))}
              {aiBusy ? (
                <div className="m-msg assistant"><div className="m-msg-bubble">思考中…</div></div>
              ) : null}
              <div ref={aiBottomRef} />
            </div>
          )}
        </div>
        <div className="m-chat-input">
          <input
            value={aiInput}
            onChange={(event) => setAiInput(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') sendAi(); }}
            placeholder="输入问题"
          />
          <button className="m-btn primary" disabled={aiBusy || !aiInput.trim()} onClick={sendAi}>发送</button>
        </div>
      </div>
    );
  }

  if (phase === 'aiGen') {
    const aiGenCategoryOptions = buildCategoryOptions(subjects);
    return (
      <div className="m-app">
        {header('AI 出题', backHome)}
        {aiGenError ? <div className="m-error">{aiGenError}</div> : null}
        <div className="m-content">
          <div className="m-card-detail">
            <div className="m-field">
              <div className="m-section-label">科目</div>
              <div className="m-chips">
                {aiGenCategoryOptions.map((option) => (
                  <button
                    key={option.key}
                    className={`m-chip${aiGenCategory === option.key ? ' active' : ''}`}
                    onClick={() => setAiGenCategory(option.key)}
                  >
                    {option.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="m-field">
              <div className="m-section-label">题量（1–20）</div>
              <input
                className="m-input"
                type="number"
                min="1"
                max="20"
                value={aiGenCount}
                onChange={(event) => setAiGenCount(event.target.value)}
              />
            </div>
            <div className="m-field">
              <div className="m-section-label">难度</div>
              <div className="m-chips">
                {[1, 2, 3, 4, 5].map((level) => (
                  <button
                    key={level}
                    className={`m-chip${Number(aiGenDifficulty) === level ? ' active' : ''}`}
                    onClick={() => setAiGenDifficulty(level)}
                  >
                    {level}
                  </button>
                ))}
              </div>
            </div>
            <div className="m-nav">
              <button className="m-btn primary" disabled={aiGenBusy} onClick={generateAiPaper}>
                {aiGenBusy ? '生成中…' : '生成题目'}
              </button>
            </div>
          </div>

          {aiGenQuestions.length ? (
            <>
              <div className="m-sec-label">生成结果 · {aiGenQuestions.length} 题</div>
              <div className="m-list">
                {aiGenQuestions.map((question, index) => (
                  <div key={question.id || index} className="m-item">
                    <div className="m-grow">
                      <div className="m-title">{index + 1}. {trimText(stripHtml(question.content || question.content_html || ''), 90) || '（无题干）'}</div>
                      <div className="m-sub">{questionTypeLabel(question.type)}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="m-nav">
                <button className="m-btn primary" disabled={aiGenBusy || Boolean(aiGenSaved)} onClick={saveAiPaper}>
                  {aiGenSaved ? '已保存' : (aiGenBusy ? '保存中…' : '保存到题库')}
                </button>
                <button className="m-btn" onClick={openPapers}>去题库</button>
              </div>
              {aiGenSaved ? (
                <p className="m-hint">已保存：{aiGenSaved.title || aiGenSaved.paperId}</p>
              ) : null}
            </>
          ) : null}
        </div>
        {mainTabbar('ai')}
      </div>
    );
  }

  if (phase === 'stats') {
    return (
      <div className="m-app">
        {header('学习概览', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {!stats ? (
            <p className="m-hint">加载中…</p>
          ) : (
            <>
              <div className="m-card-detail">
                <div className="m-focus">{stats.today.total} 题</div>
                <div className="m-sub">
                  今日练习 · 正确率 {stats.today.accuracy}% · {stats.today.minutes} 分钟 · {stats.today.sessions} 场
                </div>
                <div className="m-section">
                  <div className="m-section-label">连续学习</div>
                  <div style={{ fontSize: 22, fontWeight: 700, color: 'var(--m-amber)' }}>{stats.streak} 天</div>
                </div>
              </div>
              <div className="m-section-label" style={{ marginTop: 18 }}>近 7 天</div>
              <div className="m-list">
                {stats.daily.map((day) => (
                  <div key={day.date} className="m-item">
                    <div className="m-grow">
                      <div className="m-title">{day.date}</div>
                      <div className="m-bar">
                        <div className="m-bar-fill" style={{ width: `${Math.min(day.accuracy, 100)}%` }} />
                      </div>
                    </div>
                    <div className="m-counts">
                      <span>{day.total} 题</span>
                      <span>{day.accuracy}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
        {mainTabbar('growth')}
      </div>
    );
  }

  if (phase === 'notes') {
    return (
      <div className="m-app">
        {header('笔记', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {!notesData ? (
            <p className="m-hint">加载中…</p>
          ) : notesData.items.length === 0 ? (
            <p className="m-hint">还没有笔记。</p>
          ) : (
            <div className="m-list">
              {notesData.items.map((note) => (
                <button key={note.id} className="m-item" onClick={() => openNote(note.id)}>
                  <div className="m-grow">
                    <div className="m-title">{note.title || '（无标题）'}</div>
                    <div className="m-sub">{note.preview || '（空）'}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'note') {
    return (
      <div className="m-app">
        {header(noteDetail ? noteDetail.title || '笔记' : '笔记', () => setPhase('notes'))}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {noteDetail ? (
            <div className="m-card-detail">
              <div className="m-sub">{noteDetail.updatedAt || ''}</div>
              {noteEditing ? (
                <>
                  <textarea
                    className="m-textarea"
                    value={noteDraft}
                    onChange={(event) => setNoteDraft(event.target.value)}
                  />
                  <div className="m-nav">
                    <button className="m-btn" onClick={() => { setNoteEditing(false); setNoteDraft(noteDetail.content || ''); }}>取消</button>
                    <button className="m-btn primary" disabled={noteSaving} onClick={saveNote}>{noteSaving ? '保存中…' : '保存'}</button>
                  </div>
                </>
              ) : (
                <>
                  <MarkdownLite text={noteDetail.content || '（空）'} />
                  <div className="m-nav">
                    <button className="m-btn primary" onClick={() => { setNoteDraft(noteDetail.content || ''); setNoteEditing(true); }}>编辑</button>
                  </div>
                </>
              )}
            </div>
          ) : <p className="m-hint">加载中…</p>}
        </div>
      </div>
    );
  }

  if (phase === 'todos') {
    return (
      <div className="m-app">
        {header('备考待办', backHome)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {!todosData ? (
            <p className="m-hint">加载中…</p>
          ) : (
            <>
              <div className="m-shadow-progress">
                {todosData.date} · 完成 {todosData.summary?.done || 0}/{todosData.summary?.active || 0}（{todosData.summary?.percent || 0}%）
              </div>
              <div className="m-list">
                {(todosData.items || []).map((item) => (
                  <div key={item.id} className="m-item">
                    <button className={`m-check${item.status === 'done' ? ' done' : ''}`} onClick={() => toggleTodo(item)}>
                      {item.status === 'done' ? '✓' : ''}
                    </button>
                    <div className="m-grow">
                      <div className={`m-title${item.status === 'done' ? ' is-done' : ''}`}>{item.title}</div>
                      <div className="m-sub">进度 {item.progress}/{item.target?.value || 1} · {item.percent}%</div>
                    </div>
                  </div>
                ))}
                {!(todosData.items || []).length ? <p className="m-hint">今天没有待办。</p> : null}
              </div>
              {(todosData.overdue || []).length ? (
                <>
                  <div className="m-section-label" style={{ marginTop: 18 }}>欠账</div>
                  <div className="m-list">
                    {(todosData.overdue || []).map((item) => (
                      <div key={item.id} className="m-item">
                        <button className={`m-check${item.status === 'done' ? ' done' : ''}`} onClick={() => toggleTodo(item)}>
                          {item.status === 'done' ? '✓' : ''}
                        </button>
                        <div className="m-grow">
                          <div className="m-title">{item.title}</div>
                          <div className="m-sub">{item.percent}%</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'view') {
    return (
      <div className="m-app">
        {header('观看', backList)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          {detail ? (
            <>
              <div className="m-card-detail" {...bindSwipe(() => stepView(1), () => stepView(-1))}>
                <div className="m-focus">
                  {detail.focusEn}
                  {detail.tag ? <span className="m-tag">{detail.tag}</span> : null}
                </div>
                <button className="m-btn" style={{ marginTop: 8 }} onClick={() => speakText(detail.focusEn)}>🔊 发音</button>
                {detail.hintZh ? (
                  <div className="m-section">
                    <div className="m-section-label">释义 / 提示</div>
                    <div>{detail.hintZh}</div>
                  </div>
                ) : null}
                {detail.promptZh ? (
                  <div className="m-section">
                    <div className="m-section-label">中文</div>
                    <div>{detail.promptZh}</div>
                  </div>
                ) : null}
                {detail.exampleEn ? (
                  <div className="m-section">
                    <div className="m-section-label">例句</div>
                    <div className="m-example">{detail.exampleEn}</div>
                  </div>
                ) : null}
              </div>
              <div className="m-nav">
                <button className="m-btn" disabled={viewIndex <= 0} onClick={() => stepView(-1)}>上一张</button>
                <button className="m-btn" onClick={() => openShadow(detail || cards[viewIndex])}>跟打</button>
                <button className="m-btn primary" onClick={() => openQuiz(cards[viewIndex])}>小测</button>
                <button className="m-btn" disabled={viewIndex >= cards.length - 1} onClick={() => stepView(1)}>下一张</button>
              </div>
            </>
          ) : (
            <p className="m-hint">加载中…</p>
          )}
        </div>
      </div>
    );
  }

  if (phase === 'shadow') {
    const total = shadowWords.length;
    const hits = shadowWords.reduce((count, word, index) => (
      count + (String(shadowTyped[index] || '').toLowerCase() === word.toLowerCase() ? 1 : 0)
    ), 0);
    const currentValue = String(shadowTyped[shadowWordIndex] || '');
    return (
      <div className="m-app">
        {header('跟打', backList)}
        {error ? <div className="m-error">{error}</div> : null}
        <div className="m-content">
          <p className="m-hint">
            直接打字跟背 · 空格进入下一个词 · 当前词删空后按退格回上一词 · 请用英文输入法
          </p>
          <div className="m-typed-track" aria-hidden="true">
            {shadowWords.map((word, wordPos) => {
              const typed = String(shadowTyped[wordPos] || '');
              const isCurrent = wordPos === shadowWordIndex && !shadowDone;
              const reached = wordPos <= shadowWordIndex;
              const nodes = [];
              Array.from(word).forEach((ch, charPos) => {
                if (isCurrent && charPos === typed.length && typed.length < word.length) {
                  nodes.push(<span key={`caret-${charPos}`} className="m-typed-caret" />);
                }
                if (charPos < typed.length) {
                  const ok = typed[charPos].toLowerCase() === ch.toLowerCase();
                  nodes.push(
                    <span key={charPos} className={`m-typed-char ${ok ? 'is-ok' : 'is-bad'}`}>
                      {ok ? ch : typed[charPos]}
                    </span>
                  );
                } else {
                  nodes.push(
                    <span key={charPos} className={`m-typed-char ${reached ? 'is-idle' : 'is-pending'}`}>{ch}</span>
                  );
                }
              });
              if (isCurrent && typed.length >= word.length) {
                nodes.push(<span key="caret-end" className="m-typed-caret" />);
              }
              return (
                <span key={`${word}-${wordPos}`} className={`m-typed-word${isCurrent ? ' is-current' : ''}`}>
                  {nodes}
                </span>
              );
            })}
          </div>
          <div className="m-shadow-toolbar">
            <div className="m-shadow-progress">
              命中 {hits} / {total} 个词 · 第 {Math.min(shadowWordIndex + 1, total)} / {total} 词
            </div>
            <button
              type="button"
              className={`m-sound-toggle${shadowSound ? ' is-on' : ''}`}
              onClick={toggleShadowSound}
            >
              {shadowSound ? '🔊 音效' : '🔇 静音'}
            </button>
          </div>
          {shadowDone ? (
            <div className="m-result correct">
              <b>全部命中！</b>
              <div>共 {total} 个词{shadowElapsed ? ` · 用时 ${shadowElapsed} 秒` : ''}</div>
            </div>
          ) : (
            <TypingInput
              className="m-input m-shadow-input"
              autoFocus
              value={currentValue}
              onChange={applyShadowInput}
              onSpace={commitShadowWord}
              onEnter={commitShadowWord}
              onBackspaceEmpty={handleShadowBackspace}
              onEscape={resetShadow}
              placeholder={`输入第 ${shadowWordIndex + 1} 个词`}
            />
          )}
          <div className="m-nav">
            <button className="m-btn" onClick={resetShadow}>重新开始</button>
            {shadowDone ? (
              <button className="m-btn primary" onClick={backList}>完成</button>
            ) : (
              <button className="m-btn" onClick={commitShadowWord}>下一词</button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // phase === 'quiz'（含写作跟打局部变量）
  return (
    <div className="m-app">
      {header('小测', backList)}
      {error ? <div className="m-error">{error}</div> : null}
      <div className="m-content">
        {quiz ? (
          <div className="m-card-detail">
            {quiz.hintZh ? (
              <div className="m-section" style={{ marginTop: 0 }}>
                <div className="m-section-label">提示</div>
                <div style={{ fontSize: 18 }}>{quiz.hintZh}</div>
              </div>
            ) : null}
            {quiz.promptZh ? (
              <div className="m-section">
                <div className="m-section-label">中文</div>
                <div style={{ fontSize: 18 }}>{quiz.promptZh}</div>
              </div>
            ) : null}
            <TypingInput
              className="m-input"
              autoFocus
              value={answer}
              disabled={Boolean(result)}
              allowSpace
              onChange={setAnswer}
              onEnter={submitQuiz}
              placeholder="写出对应的英文"
            />
            {!result ? (
              <button
                className="m-btn primary block"
                style={{ marginTop: 14 }}
                disabled={busy || !answer.trim()}
                onClick={submitQuiz}
              >
                {busy ? '提交中…' : '提交'}
              </button>
            ) : (
              <>
                <div className={`m-result ${result.verdict || 'wrong'}`}>
                  <b>{VERDICT_LABEL[result.verdict] || '已提交'}</b>
                  <div>得分 {Math.round((result.score || 0) * 100)}%</div>
                  {result.acceptedAnswer ? <div style={{ marginTop: 6 }}>参考答案：{result.acceptedAnswer}</div> : null}
                </div>
                <div className="m-nav">
                  <button className="m-btn" onClick={backList}>返回列表</button>
                  <button
                    className="m-btn primary"
                    onClick={() => { setResult(null); setAnswer(''); quizStartRef.current = Date.now(); }}
                  >
                    再测一次
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <p className="m-hint">加载中…</p>
        )}
      </div>
    </div>
  );
}