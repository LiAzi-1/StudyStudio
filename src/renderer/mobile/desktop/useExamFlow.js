import { useCallback, useEffect, useRef, useState } from 'react';
import { useDialog } from '../../components/DialogProvider.jsx';
import { actions } from '../../store/examStore.js';
import { MAX_ASSISTANT_IMAGES } from '../../utils/imageInput.js';

/**
 * 平板端练习/考试流转：1:1 移植桌面 App.jsx 的 examFlow 状态机
 * （findResumableRecord / archiveRecord / handleStartExam / handleOpenPaper /
 *   handleStartPractice / handleStartWrongRedo / handleStartTodayReview /
 *   handleStartDailyPractice / handleOpenPracticeRecord / handleOpenReview /
 *   handleFinishExam / handleExitExam / handleBackToList / handleRedoWrongFromResult …）。
 * 数据经通用 openexam 桥走互通 HTTP，与桌面同源同形。
 *
 * examPhase: '' | 'exam'（整卷/看题） | 'practice-exam'（专项/每日/错题重做） | 'result'
 */
const RETURN_PAGE_TO_PHASE = {
  practice: 'papers',
  papers: 'papers',
  materials: 'materials',
  today: 'today',
  home: 'home',
  'wrong-book': 'wrong',
  'ai-generate': 'aiGen',
  history: 'history',
  growth: 'growth',
  achievements: 'achievements',
  'translation-review': 'english',
  subjects: 'subjects',
  result: 'history',
  settings: 'settings',
};

const buildPracticeSessionKey = (category, subCategory = 'all') => `practice_${category}__${subCategory || 'all'}`;

const hasAnyAnswer = (record) => {
  if (!record?.answers || typeof record.answers !== 'object') return false;
  return Object.values(record.answers).some((value) => {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === 'object') {
      const raw = value.userAnswer ?? value.answer ?? '';
      return String(raw).trim().length > 0;
    }
    return String(value || '').trim().length > 0;
  });
};

// 题目插图可能放在 figure/answer_images，也可能藏在 HTML 的 <img src> 里（与桌面一致）
const collectQuestionImageUrls = (question = {}) => {
  const found = [];
  const seen = new Set();
  const addUrl = (raw) => {
    const url = String(raw || '').trim();
    if (!url) return;
    if (!url.startsWith('openexam-asset://') && !/^data:image\//i.test(url)) return;
    if (seen.has(url)) return;
    seen.add(url);
    found.push(url);
  };
  const push = (value) => {
    const items = Array.isArray(value) ? value : [value];
    for (const item of items) {
      if (!item) continue;
      if (typeof item === 'object') {
        addUrl(item.url || item.src || item.dataUrl || '');
        continue;
      }
      const text = String(item);
      if (!text) continue;
      addUrl(text);
      (text.match(/openexam-asset:\/\/[^\s"'<>)]+/g) || []).forEach(addUrl);
      (text.match(/<img[^>]+src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi) || []).forEach((tag) => {
        const match = /src\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
        if (match) addUrl(match.slice(1).find(Boolean));
      });
    }
  };
  push(question.figure);
  push(question.figures);
  push(question.answer_images);
  push(question.answerImages);
  push(question.images);
  push(question.material_html);
  push(question.content_html);
  push(question.analysis_html);
  push(question.content);
  return found.slice(0, MAX_ASSISTANT_IMAGES);
};

export function useExamFlow({ goPhase, goAI }) {
  const { alert: showAlert, confirm: showConfirm } = useDialog();
  const [examPhase, setExamPhase] = useState('');
  const [practiceQuestions, setPracticeQuestions] = useState(null);
  const [practiceConfig, setPracticeConfig] = useState(null);
  const [examResumeRecord, setExamResumeRecord] = useState(null);
  const [examResult, setExamResult] = useState(null);
  const [resultReturnPage, setResultReturnPage] = useState('today');
  const [currentPaperId, setCurrentPaperId] = useState(null);
  const stateRef = useRef({ resultReturnPage: 'today' });
  stateRef.current.resultReturnPage = resultReturnPage;
  useEffect(() => { stateRef.current.examResult = examResult; }, [examResult]);
  useEffect(() => { stateRef.current.currentPaperId = currentPaperId; }, [currentPaperId]);

  const backTo = useCallback((returnPage) => {
    goPhase(RETURN_PAGE_TO_PHASE[returnPage] || 'today');
  }, [goPhase]);

  const findResumableRecord = useCallback(async (paperId) => {
    if (!paperId || !window.openexam?.db?.getPracticeRecords) return null;
    const records = await window.openexam.db.getPracticeRecords();
    return (records || []).find((record) => (
      record?.paper_id === paperId &&
      ['ongoing', 'paused'].includes(String(record?.status || '').toLowerCase()) &&
      hasAnyAnswer(record)
    )) || null;
  }, []);

  const archiveRecord = useCallback(async (record) => {
    if (!record?.id || !window.openexam?.db?.savePracticeRecord) return;
    await window.openexam.db.savePracticeRecord({
      id: record.id,
      paperId: record.paper_id || record.paperId || null,
      category: record.category || null,
      subCategory: record.sub_category || record.subCategory || null,
      startTime: record.start_time || record.startTime || new Date().toISOString(),
      endTime: new Date().toISOString(),
      duration: Number(record.duration || 0),
      status: 'abandoned',
      answers: record.answers || {},
      correctCount: Number(record.correct_count || record.correctCount || 0),
      totalCount: Number(record.total_count || record.totalCount || 0),
      accuracy: Number(record.accuracy || 0),
      score: Number(record.score || 0),
      meta: record.meta || null,
    });
  }, []);

  const goAskAI = useCallback((question, extra = {}) => {
    if (!question) return;
    try {
      localStorage.setItem('openexam_question_context', JSON.stringify({
        questionId: question.id || question.question_id || '',
        paperTitle: extra.paperTitle || '',
        index: extra.index || '?',
        total: extra.total || '?',
        category: question.category || '',
        subCategory: question.sub_category || question.subCategory || '',
        content: question.content || '',
        options: Array.isArray(question.options) ? question.options : [],
        answer: question.answer || question.correct_answer || '',
        analysis: question.analysis || '',
        imageUrls: collectQuestionImageUrls(question),
        userAnswer: extra.userAnswer || question.user_answer || '',
        subjectId: extra.subjectId || question.subject_id || '',
        updatedAt: new Date().toISOString(),
      }));
      localStorage.setItem('openexam_ai_autofill', JSON.stringify({
        prompt: extra.prompt || '请讲解这道题：拆解考点、说明为什么选这个答案、再给一个类似练习。',
        at: Date.now(),
      }));
    } catch (error) {
      console.error('写入 AI 上下文失败:', error);
    }
    goAI && goAI();
  }, [goAI]);

  const startExam = useCallback(async (paperId, options = {}) => {
    await actions.startExam(paperId);
    setExamResumeRecord(options.resumeRecord || null);
    setCurrentPaperId(paperId);
    setPracticeConfig(options.mock ? {
      mode: 'mock',
      title: options.title || '整卷练习',
      sourcePaperId: paperId,
      durationMinutes: Number(options.durationMinutes || 120),
    } : { sourcePaperId: paperId, title: options.title || '' });
    setResultReturnPage(options.returnPage || 'papers');
    setExamPhase('exam');
  }, []);

  const startSavedPractice = useCallback(async (paperId, paperTitle, returnPage = 'papers', resumeRecord = null) => {
    if (!window.openexam?.db?.getQuestions) {
      await showAlert({ title: '无法开始练习', message: '数据库未连接，请稍后重试。', tone: 'warning' });
      return;
    }
    try {
      const questions = await window.openexam.db.getQuestions(paperId);
      if (!questions.length) {
        await showAlert({ title: '暂无题目', message: '这份自定义练习还没有可用题目。', tone: 'info' });
        return;
      }
      setPracticeQuestions(questions);
      setPracticeConfig({ mode: 'practice', title: paperTitle || 'AI 自定义练习', sourcePaperId: paperId });
      setExamResumeRecord(resumeRecord || null);
      setResultReturnPage(returnPage);
      setExamPhase('practice-exam');
    } catch (err) {
      console.error('加载练习失败:', err);
      await showAlert({ title: '加载练习失败', message: '未能读取这份练习，请稍后再试。', tone: 'danger' });
    }
  }, [showAlert]);

  const openPaper = useCallback(async (paper, returnPage = 'papers') => {
    const target = paper && typeof paper === 'object' ? paper : { id: paper };
    if (!target?.id) return;
    let resumeRecord = target.resumeRecord || null;
    if (!resumeRecord) {
      try { resumeRecord = await findResumableRecord(target.id); } catch (error) { console.error('加载继续记录失败:', error); }
    }
    if (resumeRecord && !target.mock) {
      const answeredCount = Object.keys(resumeRecord.answers || {}).length;
      const continueResume = await showConfirm({
        title: '检测到未完成作答',
        message: `这套题有 ${answeredCount} 题已作答，是否继续上次进度？`,
        confirmText: '继续作答',
        cancelText: '重新开始',
        tone: 'info',
      });
      if (!continueResume) {
        try { await archiveRecord(resumeRecord); } catch (error) { console.error('更新旧记录状态失败:', error); }
        resumeRecord = null;
      }
    }
    if (target.type === 'ai_practice') {
      await startSavedPractice(target.id, target.title, returnPage, resumeRecord);
      return;
    }
    await startExam(target.id, {
      returnPage,
      resumeRecord: target.mock ? null : resumeRecord,
      mock: Boolean(target.mock),
      title: target.title,
      durationMinutes: Number(target.duration || 120),
    });
  }, [archiveRecord, findResumableRecord, showConfirm, startExam, startSavedPractice]);

  const startPractice = useCallback(async (category, subCategory, config) => {
    if (!window.openexam?.db) {
      await showAlert({ title: '无法开始练习', message: '数据库未连接，请稍后重试。', tone: 'warning' });
      return;
    }
    const sessionKey = buildPracticeSessionKey(category, subCategory || 'all');
    let resumeRecord = null;
    try { resumeRecord = await findResumableRecord(sessionKey); } catch (error) { console.error(error); }
    if (resumeRecord) {
      const answeredCount = Object.keys(resumeRecord.answers || {}).length;
      const continueResume = await showConfirm({
        title: '检测到未完成专项练习',
        message: `该专项有 ${answeredCount} 题已作答，是否继续上次进度？`,
        confirmText: '继续作答',
        cancelText: '重新开始',
        tone: 'info',
      });
      if (!continueResume) {
        try { await archiveRecord(resumeRecord); } catch (error) { console.error(error); }
        resumeRecord = null;
      }
    }
    try {
      let questions = [];
      if (resumeRecord?.meta?.questions?.length) {
        questions = resumeRecord.meta.questions;
      } else if (resumeRecord?.meta?.questionIds?.length && window.openexam.db.getQuestionsByIds) {
        questions = await window.openexam.db.getQuestionsByIds(resumeRecord.meta.questionIds);
      } else {
        questions = await window.openexam.db.getQuestionsByCategory(
          category,
          subCategory,
          config?.questionCount || 10,
          config?.shuffle !== false
        );
      }
      if (!questions.length) {
        await showAlert({ title: '暂无题目', message: '当前筛选分类下还没有题目。', tone: 'info' });
        return;
      }
      const mode = config?.mode || 'practice';
      const titlePrefix = mode === 'mock' ? '模考' : (mode === 'memorize' ? '背题' : '专项');
      setPracticeQuestions(questions);
      setPracticeConfig({
        ...config,
        mode,
        category,
        subCategory,
        sourcePaperId: sessionKey,
        title: config?.title || `${titlePrefix} · ${category}`,
        durationMinutes: Number(config?.durationMinutes || Math.max(10, Math.ceil(questions.length * 1.2))),
      });
      setExamResumeRecord(resumeRecord);
      setResultReturnPage('papers');
      setExamPhase('practice-exam');
    } catch (err) {
      console.error('加载题目失败:', err);
      await showAlert({ title: '加载题目失败', message: '题目读取异常，请稍后重试。', tone: 'danger' });
    }
  }, [archiveRecord, findResumableRecord, showAlert, showConfirm]);

  const startWrongRedo = useCallback(async (questions, meta = {}) => {
    if (!Array.isArray(questions) || questions.length === 0) {
      await showAlert({ title: '暂无可重做题目', message: '当前筛选下没有可重做的错题。', tone: 'info' });
      return;
    }
    setPracticeQuestions(questions);
    setPracticeConfig({
      mode: 'wrong-redo',
      title: meta.title || `错题重做（${questions.length}题）`,
      category: 'wrong-book',
      sourcePaperId: `wrong_redo_${meta.filter || 'all'}`,
      filter: meta.filter || 'all',
    });
    setExamResumeRecord(null);
    setResultReturnPage(meta.returnPage || 'wrong');
    setExamPhase('practice-exam');
  }, [showAlert]);

  const startTodayReview = useCallback(async (items, group = {}) => {
    const rows = Array.isArray(items) ? items : [];
    const seen = new Set();
    const questions = rows.map((item, index) => {
      const questionId = String(item.question_id || item.id || `today_review_${index}`);
      if (seen.has(questionId)) return null;
      seen.add(questionId);
      return {
        id: questionId,
        type: item.type || 'single',
        category: item.category || '',
        sub_category: item.sub_category || '',
        content: item.content || '',
        content_html: item.content_html || '',
        options: Array.isArray(item.options) ? item.options : [],
        answer: item.answer || item.correct_answer || '',
        analysis: item.analysis || '',
        analysis_html: item.analysis_html || '',
        paper_id: item.paper_id || null,
      };
    }).filter((item) => item && item.content && item.answer && item.options.length > 0);
    if (!questions.length) {
      await showAlert({
        title: '暂无可重做题目',
        message: '这组到期复习里是图片题或缺少选项的题，请到错题本里对照复习。',
        tone: 'info',
      });
      return;
    }
    await startWrongRedo(questions, {
      filter: 'today-due',
      returnPage: 'today',
      title: `今日复习 · ${group.label || '错题'}`,
    });
  }, [showAlert, startWrongRedo]);

  const openPracticeRecord = useCallback(async (record, returnPage = 'history') => {
    if (!record) return;
    const status = String(record.status || '').toLowerCase();
    const meta = record.meta || {};
    if (['ongoing', 'paused'].includes(status)) {
      if (record.paper_id && !String(record.paper_id).startsWith('practice_') && !String(record.paper_id).startsWith('wrong_redo_')) {
        await openPaper({ id: record.paper_id, title: record.paper_title, type: meta.mode === 'ai_practice' ? 'ai_practice' : undefined, resumeRecord: record }, returnPage);
        return;
      }
      let questions = meta.questions || [];
      if (!questions.length && meta.questionIds?.length && window.openexam?.db?.getQuestionsByIds) {
        questions = await window.openexam.db.getQuestionsByIds(meta.questionIds);
      }
      if (!questions.length && record.paper_id && window.openexam?.db?.getQuestions) {
        questions = await window.openexam.db.getQuestions(record.paper_id);
      }
      if (!questions.length) {
        await showAlert({ title: '无法继续', message: '未找到该次练习的题目快照。', tone: 'warning' });
        return;
      }
      setPracticeQuestions(questions);
      setPracticeConfig({
        mode: meta.mode || 'practice',
        title: meta.title || record.paper_title || '继续练习',
        category: record.category || null,
        subCategory: record.sub_category || null,
        sourcePaperId: record.paper_id || buildPracticeSessionKey(record.category || 'mixed', record.sub_category || 'all'),
        durationMinutes: meta.durationMinutes,
      });
      setExamResumeRecord(record);
      setResultReturnPage(returnPage);
      setExamPhase('practice-exam');
      return;
    }

    // completed / awaiting_review -> 结果页（awaiting_review 继续完成自评）
    let questions = meta.questions || [];
    if (!questions.length && meta.questionIds?.length && window.openexam?.db?.getQuestionsByIds) {
      questions = await window.openexam.db.getQuestionsByIds(meta.questionIds);
    }
    if (!questions.length && record.paper_id && window.openexam?.db?.getQuestions) {
      questions = await window.openexam.db.getQuestions(record.paper_id);
    }
    setExamResult({
      totalCount: Number(record.total_count || questions.length || 0),
      correctCount: Number(record.correct_count || 0),
      wrongCount: Math.max(0, Number(record.total_count || 0) - Number(record.correct_count || 0)),
      unanswered: 0,
      accuracy: Number(record.accuracy || 0),
      status,
      timeElapsed: Number(record.duration || 0),
      answers: record.answers || {},
      verdicts: meta.verdicts || {},
      questions,
      recordId: record.id,
      config: {
        title: meta.title || record.paper_title || '历史练习',
        category: record.category,
        mode: meta.mode,
        sourcePaperId: record.paper_id,
        dailyDate: String(record.paper_id || '').startsWith('daily_') ? String(record.paper_id).slice(6) : undefined,
      },
      paperTitle: meta.title || record.paper_title || '历史练习',
    });
    setResultReturnPage(returnPage);
    setExamPhase('result');
  }, [openPaper, showAlert]);

  const startDailyPractice = useCallback(async (category) => {
    if (!window.openexam?.dailyPractice?.ensure || !window.openexam?.db?.getQuestionsByIds) {
      await showAlert({ title: '无法开始', message: '数据库未连接，请稍后重试。', tone: 'warning' });
      return;
    }
    try {
      const data = await window.openexam.dailyPractice.ensure({ category });
      if (String(data?.record?.status || '').toLowerCase() === 'awaiting_review') {
        await openPracticeRecord(data.record, 'today');
        return;
      }
      const set = data?.set;
      const ids = Array.isArray(set?.questionIds) ? set.questionIds : [];
      if (!ids.length) {
        await showAlert({ title: '暂无题目', message: '今天的每日一练还没有可用题目。', tone: 'info' });
        return;
      }
      const loaded = await window.openexam.db.getQuestionsByIds(ids);
      const byId = new Map((loaded || []).map((q) => [q.id, q]));
      const questions = ids.map((id) => byId.get(id)).filter(Boolean);
      if (!questions.length) {
        await showAlert({ title: '题目已失效', message: '今天的题目已不可用，请明天再试。', tone: 'warning' });
        return;
      }
      const sessionKey = set.sessionKey || `daily_${set.date}`;
      let resumeRecord = null;
      try { resumeRecord = await findResumableRecord(sessionKey); } catch (error) { console.error('加载每日一练进度失败:', error); }
      setPracticeQuestions(questions);
      setPracticeConfig({
        mode: 'daily',
        title: `每日一练 · ${set.categoryLabel || '今日'}`,
        category: set.category,
        sourcePaperId: sessionKey,
        dailyDate: set.date,
        questionCount: questions.length,
        durationMinutes: Math.max(10, Math.ceil(questions.length * 1.5)),
      });
      setExamResumeRecord(resumeRecord);
      setResultReturnPage('today');
      setExamPhase('practice-exam');
    } catch (error) {
      console.error('开始每日一练失败:', error);
      await showAlert({ title: '无法开始每日一练', message: error?.message || '题目读取异常，请稍后重试。', tone: 'danger' });
    }
  }, [findResumableRecord, openPracticeRecord, showAlert]);

  const openReview = useCallback(async (paperId, title = '', options = {}) => {
    const id = String(paperId || '').trim();
    if (!id) return;
    try {
      const ok = await actions.startExam(id);
      if (ok === false) {
        await showAlert({ title: '无法打开试卷', message: '这份试卷已不存在或没有题目。', tone: 'warning' });
        return;
      }
    } catch (err) {
      await showAlert({ title: '无法打开试卷', message: err?.message || '读取题目失败。', tone: 'danger' });
      return;
    }
    setExamResumeRecord(null);
    setCurrentPaperId(id);
    setPracticeConfig({
      mode: 'review',
      title: title || '看题',
      sourcePaperId: id,
      startAtMissing: Boolean(options?.startAtMissing),
    });
    setResultReturnPage('papers');
    setExamPhase('exam');
  }, [showAlert]);

  const startKnowledgePractice = useCallback(async (node) => {
    if (!node?.category) {
      await showAlert({ title: '无法定位题目', message: '这个节点没有关联到具体科目。', tone: 'warning' });
      return;
    }
    if (!window.openexam?.db?.getQuestionsByKnowledge) {
      await showAlert({ title: '无法开始练习', message: '数据库未连接，请稍后重试。', tone: 'warning' });
      return;
    }
    try {
      const questions = await window.openexam.db.getQuestionsByKnowledge({
        category: node.category,
        subCategory: node.subCategory || '',
        chapter: node.chapter || '',
        point: node.point || '',
        limit: 120,
      });
      if (!questions.length) {
        await showAlert({ title: '暂无题目', message: `「${node.label}」下还没有可练习的题目。`, tone: 'info' });
        return;
      }
      const scope = [node.chapter, node.point].filter(Boolean).join(' · ') || node.label || node.category;
      setPracticeQuestions(questions);
      setPracticeConfig({
        mode: 'practice',
        category: node.category,
        subCategory: node.subCategory || 'all',
        sourcePaperId: `kg_${String(node.id || node.label || 'node').replace(/[^\w:-]/g, '_')}`.slice(0, 120),
        title: `知识点练习 · ${scope}`,
        questionCount: questions.length,
        shuffle: false,
        durationMinutes: Math.max(10, Math.ceil(questions.length * 1.2)),
      });
      setExamResumeRecord(null);
      setResultReturnPage('home');
      setExamPhase('practice-exam');
    } catch (err) {
      console.error('按知识点取题失败:', err);
      await showAlert({ title: '加载题目失败', message: '题目读取异常，请稍后重试。', tone: 'danger' });
    }
  }, [showAlert]);

  const startRecommend = useCallback(async (item) => {
    if (!item) return;
    if (item.action === 'wrong_redo' || item.type === 'wrong_due') {
      const rows = await window.openexam?.db?.getWrongQuestions?.({ dueOnly: true }) || [];
      const seen = new Set();
      const questions = rows.map((row, index) => {
        const id = String(row.question_id || row.id || `wrong_${index}`);
        if (seen.has(id)) return null;
        seen.add(id);
        return {
          id,
          type: row.type || 'single',
          category: row.category || '',
          sub_category: row.sub_category || '',
          content: row.content || '',
          content_html: row.content_html || '',
          options: Array.isArray(row.options) ? row.options : [],
          answer: row.answer || row.correct_answer || '',
          analysis: row.analysis || '',
          analysis_html: row.analysis_html || '',
          paper_id: row.paper_id || null,
        };
      }).filter((q) => q && q.content && q.answer && q.options.length);
      await startWrongRedo(questions, { filter: 'due' });
      return;
    }
    if (item.category) {
      await startPractice(item.category, item.subCategory || 'all', {
        questionCount: item.count || 10,
        mode: 'practice',
        shuffle: true,
        title: item.title,
      });
    }
  }, [startPractice, startWrongRedo]);

  const finishExam = useCallback((result) => {
    // 每日一练的完成状态由 practice_records 同步；待自评的练习不能在这里直接标完成
    setExamResumeRecord(null);
    setExamResult(result);
    setExamPhase('result');
  }, []);

  const exitExam = useCallback(() => {
    actions.resetExam();
    setExamResumeRecord(null);
    setCurrentPaperId(null);
    setExamPhase('');
    backTo(stateRef.current.resultReturnPage);
  }, [backTo]);

  const exitPractice = useCallback(() => {
    setPracticeQuestions(null);
    setPracticeConfig(null);
    setExamResumeRecord(null);
    setExamPhase('');
    backTo(stateRef.current.resultReturnPage);
  }, [backTo]);

  const backToList = useCallback(() => {
    actions.resetExam();
    setExamResult(null);
    setCurrentPaperId(null);
    setPracticeQuestions(null);
    setPracticeConfig(null);
    setExamResumeRecord(null);
    setExamPhase('');
    backTo(stateRef.current.resultReturnPage);
  }, [backTo]);

  const redoWrongFromResult = useCallback((result) => {
    const source = result || stateRef.current.examResult;
    const questions = source?.questions || [];
    const answers = source?.answers || {};
    const verdicts = source?.verdicts || source?.subjectiveVerdicts || {};
    const wrong = questions.filter((q) => {
      if (verdicts[q.id]) return verdicts[q.id] === 'wrong';
      const ua = answers[q.id];
      if (ua == null || ua === '') return false;
      const uaText = Array.isArray(ua) ? ua.join(',') : String(ua);
      const caText = Array.isArray(q.answer) ? q.answer.join(',') : String(q.answer || '');
      return uaText !== caText;
    });
    if (!wrong.length) {
      showAlert({ title: '没有错题', message: '本次没有答错的题目可重做。', tone: 'info' });
      return;
    }
    startWrongRedo(wrong.map((q) => ({
      ...q,
      options: Array.isArray(q.options) ? q.options : [],
    })), { filter: 'result' });
  }, [showAlert, startWrongRedo]);

  const practiceWeakFromResult = useCallback((category) => {
    if (!category) {
      backTo('papers');
      return;
    }
    startPractice(category, 'all', { questionCount: 10, mode: 'practice', shuffle: true });
  }, [backTo, startPractice]);

  const askAIFromExam = useCallback((question, extra = {}) => {
    goAskAI(question, {
      ...extra,
      prompt: extra.prompt || '请讲解这道题：拆解考点、说明为什么选这个答案、再给一个类似练习。',
    });
  }, [goAskAI]);

  const askAIFromResult = useCallback((result) => {
    const source = result || stateRef.current.examResult;
    const questions = source?.questions || [];
    const firstWrong = questions.find((q) => {
      const ua = source?.answers?.[q.id];
      if (ua == null || ua === '') return true;
      return String(ua) !== String(q.answer || '');
    }) || questions[0];
    goAskAI(firstWrong, {
      paperTitle: source?.paperTitle || source?.config?.title || '',
      prompt: '请根据本次练习表现，总结薄弱点并讲解最需要复盘的题目。',
    });
  }, [goAskAI]);

  const switchExamToPractice = useCallback((title) => {
    setExamResumeRecord(null);
    setPracticeConfig({ mode: 'practice', title: title || '', sourcePaperId: stateRef.current.currentPaperId });
  }, []);

  return {
    examPhase, practiceQuestions, practiceConfig, examResumeRecord, examResult,
    resultReturnPage, currentPaperId,
    setStateRefPaperId: setCurrentPaperId,
    startExam, openPaper, openReview, startPractice, startSavedPractice,
    startWrongRedo, startTodayReview, startDailyPractice, openPracticeRecord,
    startKnowledgePractice, startRecommend, finishExam,
    exitExam, exitPractice, backToList, redoWrongFromResult, practiceWeakFromResult,
    askAIFromExam, askAIFromResult, switchExamToPractice,
  };
}

export default useExamFlow;
