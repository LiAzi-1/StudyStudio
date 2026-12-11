const TOKEN_KEY = 'studystudio_interop_token';
const BASE_KEY = 'studystudio_interop_base';

export function normalizeBase(value) {
  let base = String(value || '').trim();
  if (!base) return '';
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  return base.replace(/\/+$/, '');
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function getBase() {
  try {
    // 显式 ?base= 参数优先：本地预览等跨来源场景用它把请求指向电脑端网关
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      const param = new URLSearchParams(window.location.search).get('base');
      if (param) {
        const explicit = normalizeBase(param);
        if (explicit) {
          localStorage.setItem(BASE_KEY, explicit);
          return explicit;
        }
      }
    }
    const stored = normalizeBase(localStorage.getItem(BASE_KEY) || '');
    if (!stored) return '';
    // 浏览器经 http(s) 打开页面时：若存储的电脑地址与当前页面不同源（如旧配对遗留的 IP/端口），
    // 直接忽略、改用同源请求，避免跨源导致 "Failed to fetch"。
    if (typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)) {
      const storedOrigin = safeOrigin(stored);
      if (storedOrigin && storedOrigin !== window.location.origin) return '';
    }
    return stored;
  } catch {
    return '';
  }
}

export function setBase(value) {
  try {
    const base = normalizeBase(value);
    if (base) localStorage.setItem(BASE_KEY, base);
    else localStorage.removeItem(BASE_KEY);
  } catch {
    /* 忽略 */
  }
}

export function isNativeShell() {
  if (typeof window === 'undefined') return false;
  // 仅 Capacitor 原生壳需要显式电脑地址；
  // 电脑浏览器访问 http://127.0.0.1:39877/mobile.html 属同源页面，不应误判为原生壳
  if (window.location.protocol === 'capacitor:') return true;
  return Boolean(window.Capacitor);
}

export function getToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token) {
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(TOKEN_KEY, token);
  } catch {
    /* 存储不可用时忽略 */
  }
}

export function clearToken() {
  try {
    sessionStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* 忽略 */
  }
}

async function request(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const base = getBase();
  if (!base && isNativeShell()) {
    const error = new Error('请先填写电脑地址');
    error.code = 'E_NO_BASE';
    throw error;
  }
  const url = /^https?:\/\//i.test(path) ? path : `${base}${path}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    /* 非 JSON 响应 */
  }
  if (!response.ok || (payload && payload.ok === false)) {
    const error = new Error((payload && payload.message) || `请求失败（${response.status}）`);
    error.code = (payload && payload.code) || response.status;
    throw error;
  }
  return payload ? payload.data : null;
}

export const api = {
  // 平板复用桌面页面：把桌面 IPC 方法透传到互通层，返回与桌面同形
  desktopInvoke: (method, payload = {}) => request('/api/v1/desktop/invoke', {
    method: 'POST',
    body: { method, payload: payload && typeof payload === 'object' ? payload : {} },
  }),
  ping: () => request('/api/v1/ping'),
  pair: (code) => request('/api/v1/pair', { method: 'POST', body: { code } }),
  decks: () => request('/api/v1/decks'),
  cards: (deckId, cursor = 0, keyword = '', category = '', options = {}) => {
    const params = new URLSearchParams({ deckId: deckId || '', cursor: String(cursor), limit: '200' });
    if (keyword) params.set('keyword', keyword);
    if (category) params.set('category', category);
    if (options.tag) params.set('tag', options.tag);
    if (options.starred) params.set('starred', 'true');
    if (options.extensions) params.set('extensions', options.extensions);
    return request(`/api/v1/cards?${params.toString()}`);
  },
  tags: () => request('/api/v1/tags'),
  categoryStats: () => request('/api/v1/category-stats'),
  englishWrongCards: () => request('/api/v1/english/wrong-cards'),
  englishWrongReset: (cardId) => request('/api/v1/english/wrong-cards/reset', {
    method: 'POST',
    body: { cardId },
  }),
  englishPapers: () => request('/api/v1/english/papers'),
  englishPaper: (id) => request(`/api/v1/english/papers/${encodeURIComponent(id)}`),
  quizStart: (payload = {}) => request('/api/v1/quiz/start', { method: 'POST', body: payload }),
  quizAnswer: (payload = {}) => request('/api/v1/quiz/answer', { method: 'POST', body: payload }),
  quizSkip: (payload = {}) => request('/api/v1/quiz/skip', { method: 'POST', body: payload }),
  quizFinish: (payload = {}) => request('/api/v1/quiz/finish', { method: 'POST', body: payload }),
  quizResume: () => request('/api/v1/quiz/resume'),
  quizCoverage: () => request('/api/v1/quiz/coverage'),
  removeCard: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/remove`, {
    method: 'POST',
    body: {},
  }),
  card: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}`),
  starCard: (id, starred) => request(`/api/v1/cards/${encodeURIComponent(id)}/star`, {
    method: 'POST',
    body: starred === undefined ? {} : { starred },
  }),
  updateCard: (id, payload) => request(`/api/v1/cards/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  }),
  examples: (id, limit = 20) => request(`/api/v1/cards/${encodeURIComponent(id)}/examples?limit=${limit}`),
  removeExample: (cardId, exampleId) => request(`/api/v1/cards/${encodeURIComponent(cardId)}/examples/remove`, {
    method: 'POST',
    body: { exampleId },
  }),
  updateExample: (cardId, exampleId, payload = {}) => request(`/api/v1/cards/${encodeURIComponent(cardId)}/examples/update`, {
    method: 'POST',
    body: { exampleId, ...payload },
  }),
  generateExample: (id, payload = {}) => request(`/api/v1/cards/${encodeURIComponent(id)}/example/generate`, {
    method: 'POST',
    body: payload,
  }),
  classifyCard: (id, payload = {}) => request(`/api/v1/cards/${encodeURIComponent(id)}/classify`, {
    method: 'POST',
    body: payload,
  }),
  breakSentence: (id, payload = {}) => request(`/api/v1/cards/${encodeURIComponent(id)}/sentence`, {
    method: 'POST',
    body: payload,
  }),
  relations: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/relations`),
  enrichRelations: (id, force = false) => request(`/api/v1/cards/${encodeURIComponent(id)}/relations/enrich`, {
    method: 'POST',
    body: { force },
  }),
  promoteExtension: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/extension/promote`, {
    method: 'POST',
    body: {},
  }),
  cardNote: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/note`),
  saveCardNote: (id, note) => request(`/api/v1/cards/${encodeURIComponent(id)}/note`, {
    method: 'PUT',
    body: { note },
  }),
  overrideRating: (id, newRating) => request(`/api/v1/cards/${encodeURIComponent(id)}/rating`, {
    method: 'POST',
    body: { newRating },
  }),
  undoRating: (id, overrideId) => request(`/api/v1/cards/${encodeURIComponent(id)}/rating/undo`, {
    method: 'POST',
    body: { overrideId },
  }),
  recommends: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/recommends`),
  generateRecommends: (id) => request(`/api/v1/cards/${encodeURIComponent(id)}/recommends/generate`, {
    method: 'POST',
    body: {},
  }),
  confirmRecommend: (id, recommendId) => request(`/api/v1/cards/${encodeURIComponent(id)}/recommends/confirm`, {
    method: 'POST',
    body: { id: recommendId },
  }),
  editRecommend: (id, recommendId, payload = {}) => request(`/api/v1/cards/${encodeURIComponent(id)}/recommends/edit`, {
    method: 'POST',
    body: { id: recommendId, ...payload },
  }),
  removeRecommend: (id, recommendId) => request(`/api/v1/cards/${encodeURIComponent(id)}/recommends/remove`, {
    method: 'POST',
    body: { id: recommendId },
  }),
  wordInfo: (word) => request(`/api/v1/words/${encodeURIComponent(word)}/info`),
  quiz: (id) => request(`/api/v1/quiz/${encodeURIComponent(id)}`),
  submit: (payload) => request('/api/v1/reviews', { method: 'POST', body: payload }),
  recordTyping: (payload) => request('/api/v1/typing/records', { method: 'POST', body: payload }),
  today: () => request('/api/v1/review/today'),
  wrong: (query = '', category = '') => {
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    if (category) params.set('category', category);
    const qs = params.toString();
    return request(`/api/v1/wrong${qs ? `?${qs}` : ''}`);
  },
  wrongCategories: () => request('/api/v1/wrong/categories'),
  reviewWrong: (payload) => request('/api/v1/wrong/review', { method: 'POST', body: payload }),
  notes: () => request('/api/v1/notes'),
  searchNotes: (keyword, tag = '') => {
    const params = new URLSearchParams({ keyword, limit: '100' });
    if (tag) params.set('tag', tag);
    return request(`/api/v1/notes/search?${params}`);
  },
  noteTree: () => request('/api/v1/notes/tree'),
  noteTags: () => request('/api/v1/notes/tags'),
  removeNote: (id) => request('/api/v1/notes/remove', { method: 'POST', body: { id } }),
  note: (id) => request(`/api/v1/notes/${encodeURIComponent(id)}`),
  updateNote: (id, content, options = {}) => request(`/api/v1/notes/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: { content, ...options },
  }),
  todos: () => request('/api/v1/todos'),
  toggleTodo: (payload) => request('/api/v1/todos/toggle', { method: 'POST', body: payload }),
  papers: () => request('/api/v1/papers'),
  questions: (paperId) => request(`/api/v1/papers/questions?paperId=${encodeURIComponent(paperId)}`),
  savePractice: (payload) => request('/api/v1/practice/records', { method: 'POST', body: payload }),
  collectWrong: (payload) => request('/api/v1/wrong/collect', { method: 'POST', body: payload }),
  addWrongToday: (id) => request('/api/v1/wrong/today', { method: 'POST', body: { id } }),
  stats: (days = 7) => request(`/api/v1/stats?days=${days}`),
  learnOverview: () => request('/api/v1/learn/overview'),
  learnGraph: () => request('/api/v1/learn/graph'),
  learnSubmit: (payload) => request('/api/v1/learn/submit', { method: 'POST', body: payload }),
  knowledgeQuestions: (params = {}) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && String(value) !== '') search.set(key, String(value));
    }
    return request(`/api/v1/learn/questions?${search.toString()}`);
  },
  aiChat: (messages) => request('/api/v1/ai/chat', { method: 'POST', body: { messages } }),
  aiGenerate: (config) => request('/api/v1/ai/generate', { method: 'POST', body: { config } }),
  aiSavePaper: (paper, questions) => request('/api/v1/ai/save', { method: 'POST', body: { paper, questions } }),
  importWords: (words) => request('/api/v1/import/words', {
    method: 'POST',
    body: { words },
  }),
  importAiExtract: (text) => request('/api/v1/import/ai-extract', {
    method: 'POST',
    body: { text },
  }),
  importAiCommit: (drafts, deckName = 'AI 导入') => request('/api/v1/import/ai-commit', {
    method: 'POST',
    body: { drafts, deckName },
  }),
  paperSentences: (limit = 30) => request(`/api/v1/paper/sentences?limit=${limit}`),
  parseSentence: (sentenceId, force = false) => request('/api/v1/paper/sentence/parse', {
    method: 'POST',
    body: { sentenceId, force },
  }),
  gradeSentence: (sentenceId, userZh) => request('/api/v1/paper/sentence/grade', {
    method: 'POST',
    body: { sentenceId, userZh },
  }),
  writingTemplates: () => request('/api/v1/writing/templates'),
  writingMarks: () => request('/api/v1/writing/marks'),
  writingAddWord: (payload) => request('/api/v1/writing/marks', { method: 'POST', body: payload }),
  writingRemoveWord: (markId) => request('/api/v1/writing/marks/remove', { method: 'POST', body: { markId } }),
  writingImportTemplate: (template, sourceDoc = '') => request('/api/v1/writing/templates/import', { method: 'POST', body: { template, sourceDoc } }),
  writingDeleteTemplate: (id) => request('/api/v1/writing/templates/delete', { method: 'POST', body: { id } }),
  writingParse: (text) => request('/api/v1/writing/parse', { method: 'POST', body: { text } }),
  writingAutoImport: (text, sourceDoc = '') => request('/api/v1/writing/auto-import', { method: 'POST', body: { text, sourceDoc } }),
  writingExtractDocx: (base64) => request('/api/v1/writing/extract-docx', { method: 'POST', body: { base64 } }),
  plugins: () => request('/api/v1/plugins'),
  pluginAction: (pluginId, action, input) => request(`/api/v1/plugins/${encodeURIComponent(pluginId)}/action`, {
    method: 'POST',
    body: { action, input },
  }),
};