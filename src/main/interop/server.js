'use strict';
/**
 * 移动端互通：HTTP 网关。
 *
 * 安全边界：只接受私有网段请求；/api/v1/pair 用配对码换令牌；其余 /api/v1/* 需 Bearer 令牌。
 * 数据接口由 handlers 提供，网关只负责鉴权、路由、JSON 收发与静态托管。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { createStaticHandler } = require('./static.js');
const { isPrivateAddress } = require('../phoneUpload.js');

const ASSET_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
};

const PREFERRED_PORT = 39877;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(data),
    'Cache-Control': 'no-store',
    // 允许跨来源访问（本地预览、Capacitor 等场景）；鉴权仍由配对令牌兜底
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  });
  res.end(data);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('请求体过大'), { code: 'E_BODY_TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('请求体不是合法 JSON'), { code: 'E_BAD_JSON' }));
      }
    });
    req.on('error', reject);
  });
}

function getBearer(req) {
  const header = String(req.headers['authorization'] || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

/** 来源地址准入判定：默认仅私有网段；开启公网访问后全部放行（鉴权仍由令牌兜底）。 */
function remoteAllowed(remote, publicAllowed) {
  return publicAllowed || isPrivateAddress(remote);
}

function createInteropServer({ pairing, deviceStore, handlers, staticRoot, assetResolver, shouldAllowPublic, log = () => {} } = {}) {
  const staticHandler = createStaticHandler({ root: staticRoot });

  const server = http.createServer(async (req, res) => {
    try {
      const remote = String(req.socket.remoteAddress || '').replace(/^::ffff:/i, '');
      // 默认只接受私有网段；开启「允许公网/远程访问」后放行公网地址（仍需配对码/设备令牌鉴权）
      const publicAllowed = typeof shouldAllowPublic === 'function' ? Boolean(shouldAllowPublic()) : false;
      if (!remoteAllowed(remote, publicAllowed)) {
        return sendJson(res, 403, { ok: false, code: 'E_NOT_PRIVATE', message: '只接受同一局域网内的请求' });
      }
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      // CORS 预检：本地浏览器预览 / Capacitor 等跨来源场景直接放行
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Max-Age': '86400',
        });
        res.end();
        return;
      }

      if (pathname.startsWith('/api/v1/')) {
        return await handleApi(req, res, pathname, url.searchParams);
      }
      // 题目图片：<img> 无法携带 Authorization，故仅在私网内公开；路径由白名单根目录解析
      if (req.method === 'GET' && pathname === '/version') {
        const info = handlers.ping();
        const text = [
          `StudyStudio ${info.version || 'unknown'}`,
          `build: ${info.buildTime || 'unknown'}`,
          `schema: ${info.schemaVersion}`,
          '',
        ].join('\n');
        res.writeHead(200, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(text);
        return true;
      }
      if (req.method === 'GET' && pathname.startsWith('/asset/')) {
        return serveAsset(req, res, pathname);
      }
      if (staticHandler.serve(req, res, pathname)) return;
      return sendJson(res, 404, { ok: false, code: 'E_NOT_FOUND', message: 'Not Found' });
    } catch (error) {
      log(`[Interop] ${error?.code || 'E_INTEROP'} ${error?.message || error}`);
      sendJson(res, 500, { ok: false, code: error?.code || 'E_INTEROP', message: error?.message || '服务异常' });
    }
  });

  function serveAsset(req, res, pathname) {
    let relative = '';
    try {
      relative = decodeURIComponent(pathname.slice('/asset/'.length));
    } catch {
      return sendJson(res, 400, { ok: false, code: 'E_BAD_ASSET', message: '资源路径不合法' });
    }
    const file = typeof assetResolver === 'function' ? assetResolver(relative) : '';
    if (!file) return sendJson(res, 404, { ok: false, code: 'E_ASSET_NOT_FOUND', message: '资源不存在' });
    try {
      const stat = fs.statSync(file);
      const type = ASSET_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      });
      fs.createReadStream(file).pipe(res);
    } catch {
      return sendJson(res, 404, { ok: false, code: 'E_ASSET_NOT_FOUND', message: '资源不存在' });
    }
    return true;
  }

  async function handleApi(req, res, pathname, query) {
    let match;
    if (req.method === 'GET' && pathname === '/api/v1/ping') {
      return sendJson(res, 200, { ok: true, data: handlers.ping() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/health') {
      return sendJson(res, 200, { ok: true, data: handlers.health() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/pair') {
      const body = await readJsonBody(req);
      if (!pairing.verifyPairCode(String(body.code || ''))) {
        return sendJson(res, 401, { ok: false, code: 'E_PAIR_INVALID', message: '配对码无效或已过期，请在电脑上刷新二维码' });
      }
      const issued = deviceStore
        ? deviceStore.issue(String(body.deviceName || '移动设备'))
        : pairing.issueToken();
      pairing.consumePairCode();
      return sendJson(res, 200, { ok: true, data: issued });
    }

    const token = getBearer(req);
    const authorized = pairing.verifyToken(token) || (deviceStore ? deviceStore.verify(token) : false);
    if (!authorized) {
      return sendJson(res, 401, { ok: false, code: 'E_UNAUTHORIZED', message: '未授权或登录已过期，请重新扫码配对' });
    }

    const q = Object.fromEntries(query.entries());
    if (req.method === 'POST' && pathname === '/api/v1/desktop/invoke') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.desktopInvoke(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/decks') {
      return sendJson(res, 200, { ok: true, data: handlers.listDecks() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/tags') {
      return sendJson(res, 200, { ok: true, data: handlers.listCardTags() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/category-stats') {
      return sendJson(res, 200, { ok: true, data: handlers.listCategoryStats() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/english/wrong-cards') {
      return sendJson(res, 200, { ok: true, data: handlers.listWrongCards() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/english/wrong-cards/reset') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.resetWrongCount(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/english/papers') {
      return sendJson(res, 200, { ok: true, data: handlers.listEnglishPapers() });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/english\/papers\/([^/]+)$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.getEnglishPaper({ paperId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && pathname === '/api/v1/quiz/start') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.startQuizSession(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/quiz/answer') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.submitQuizAnswer(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/quiz/skip') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.skipQuizQuestion(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/quiz/finish') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.finishQuizSession(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/quiz/resume') {
      return sendJson(res, 200, { ok: true, data: handlers.resumeQuizSession() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/quiz/coverage') {
      return sendJson(res, 200, { ok: true, data: handlers.quizCoverage(q) });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/remove$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.removeCard({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'GET' && pathname === '/api/v1/cards') {
      return sendJson(res, 200, { ok: true, data: handlers.listCards(q) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/review/today') {
      return sendJson(res, 200, { ok: true, data: handlers.todayReview() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/wrong') {
      return sendJson(res, 200, { ok: true, data: handlers.listWrong(q) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/wrong/categories') {
      return sendJson(res, 200, { ok: true, data: handlers.listWrongCategories() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/wrong/review') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.reviewWrong(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/wrong/today') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.addWrongToToday(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/stats') {
      return sendJson(res, 200, { ok: true, data: handlers.getStats(q) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/learn/overview') {
      return sendJson(res, 200, { ok: true, data: handlers.learnOverview() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/learn/graph') {
      return sendJson(res, 200, { ok: true, data: handlers.learnGraph() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/learn/questions') {
      return sendJson(res, 200, { ok: true, data: handlers.knowledgeQuestions(q) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/learn/submit') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.learnSubmit(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/ai/chat') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.aiChat(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/ai/generate') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.aiGenerate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/ai/save') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.aiSavePaper(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/import/words') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.importWords(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/sentences') {
      return sendJson(res, 200, { ok: true, data: await handlers.listPaperSentences({ limit: query.get('limit') }) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/sentence/parse') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.parseSentence(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/sentence/grade') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.gradeSentence(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/overview') {
      return sendJson(res, 200, { ok: true, data: await handlers.paperOverview({ paperId: query.get('paperId') }) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/block') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperBlock(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/review') {
      return sendJson(res, 200, { ok: true, data: await handlers.paperReviewList({ paperId: query.get('paperId') }) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/review/update') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperReviewUpdate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/reextract') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperReExtract(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/mark/add') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkAdd(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/mark/remove') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkRemove(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/mark/revert') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkRevert(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/mark/info') {
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkInfo({ markId: query.get('markId') }) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/marked-words') {
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkedWords() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/word/enrich') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperWordEnrich(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/mark/add-to-deck') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperMarkAddToDeck(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/sentence/mark') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperSentenceMark(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/sentence/list') {
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.paperSentencesList({
          paperId: query.get('paperId'),
          cursor: query.get('cursor'),
          limit: query.get('limit'),
        }),
      });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/sentence/zh') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperSentenceZhSave(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/practice/open') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperPracticeOpen(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/practice/next') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperPracticeNext(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/practice/submit') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperPracticeSubmit(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/practice/skip') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperPracticeSkip(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/practice/close') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperPracticeClose(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/paper/answers') {
      return sendJson(res, 200, { ok: true, data: await handlers.paperAnswers({ paperId: query.get('paperId') }) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/paper/recommend/generate') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.paperRecommendGenerate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/import/ai-extract') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.importAiExtract(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/import/ai-commit') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.importAiCommit(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/writing/templates') {
      return sendJson(res, 200, { ok: true, data: handlers.listWritingTemplates() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/writing/marks') {
      return sendJson(res, 200, { ok: true, data: handlers.listWritingMarks() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/marks') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.addWritingWord(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/marks/remove') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.removeWritingWord(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/templates/import') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.importWritingTemplate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/templates/delete') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.deleteWritingTemplate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/parse') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.parseWritingTemplate(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/auto-import') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.autoImportWriting(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/writing/extract-docx') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: await handlers.extractWritingDocx(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/plugins') {
      return sendJson(res, 200, { ok: true, data: handlers.listMobilePlugins() });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/plugins\/([^/]+)\/action$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.runPluginAction({
          pluginId: decodeURIComponent(match[1]),
          action: body.action,
          input: body.input,
        }),
      });
    }
    
    if (req.method === 'GET' && pathname === '/api/v1/notes') {
      return sendJson(res, 200, { ok: true, data: handlers.listNotes(q) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/notes/search') {
      return sendJson(res, 200, { ok: true, data: handlers.searchNotes(q) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/notes/tree') {
      return sendJson(res, 200, { ok: true, data: handlers.noteTree() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/notes/tags') {
      return sendJson(res, 200, { ok: true, data: handlers.noteTags() });
    }
    if (req.method === 'POST' && pathname === '/api/v1/notes/remove') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.removeNote(body) });
    }
    if (req.method === 'GET' && pathname === '/api/v1/todos') {
      return sendJson(res, 200, { ok: true, data: handlers.listTodos() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/papers') {
      return sendJson(res, 200, { ok: true, data: handlers.listPapers() });
    }
    if (req.method === 'GET' && pathname === '/api/v1/papers/questions') {
      return sendJson(res, 200, { ok: true, data: handlers.getPaperQuestions(q) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/practice/records') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.savePractice(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/wrong/collect') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.collectWrong(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/todos/toggle') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.toggleTodo(body) });
    }

    if (req.method === 'GET' && (match = /^\/api\/v1\/cards\/([^/]+)$/.exec(pathname))) {
      return sendJson(res, 200, { ok: true, data: handlers.getCard(decodeURIComponent(match[1])) });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/quiz\/([^/]+)$/.exec(pathname))) {
      return sendJson(res, 200, { ok: true, data: handlers.getQuiz(decodeURIComponent(match[1])) });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/notes\/([^/]+)$/.exec(pathname))) {
      return sendJson(res, 200, { ok: true, data: handlers.getNote(decodeURIComponent(match[1])) });
    }
    if (req.method === 'PUT' && (match = /^\/api\/v1\/notes\/([^/]+)$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.updateNote({ id: decodeURIComponent(match[1]), content: body.content, pinned: body.pinned }),
      });
    }
    if (req.method === 'POST' && pathname === '/api/v1/reviews') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.submitReview(body) });
    }
    if (req.method === 'POST' && pathname === '/api/v1/typing/records') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, { ok: true, data: handlers.recordTyping(body) });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/star$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.setCardStar({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/cards\/([^/]+)\/relations$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.cardRelationTree({ cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/relations\/enrich$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.cardTreeEnrich({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/extension\/promote$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.promoteExtensionCard({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/sentence$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.breakCardSentence({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/cards\/([^/]+)\/note$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.getCardNote({ cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'PUT' && (match = /^\/api\/v1\/cards\/([^/]+)\/note$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.setCardNote({ cardId: decodeURIComponent(match[1]), note: body.note }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/rating$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.overrideCardRating({ cardId: decodeURIComponent(match[1]), newRating: body.newRating }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/rating\/undo$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.undoCardRating({ cardId: decodeURIComponent(match[1]), overrideId: body.overrideId }),
      });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/cards\/([^/]+)\/recommends$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.listCardRecommends({ cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/recommends\/generate$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.generateCardRecommends({ cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/recommends\/confirm$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.confirmCardRecommend({ id: body.id }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/recommends\/edit$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.editCardRecommend({ id: body.id, en: body.en, zh: body.zh }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/recommends\/remove$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.removeCardRecommend({ id: body.id }),
      });
    }
    if (req.method === 'PATCH' && (match = /^\/api\/v1\/cards\/([^/]+)$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.updateCard({ ...body, cardId: decodeURIComponent(match[1]) }),
      });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/cards\/([^/]+)\/examples$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.listExamples({
          cardId: decodeURIComponent(match[1]),
          limit: query.get('limit'),
        }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/examples\/add$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.addCardExample({
          cardId: decodeURIComponent(match[1]),
          focus: body.focus,
          text: body.text,
          translation: body.translation,
        }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/examples\/remove$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.removeCardExample({ exampleId: body.exampleId }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/examples\/update$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: handlers.updateCardExample({
          exampleId: body.exampleId,
          text: body.text,
          translation: body.translation,
        }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/example\/generate$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.generateCardExample({
          ...body,
          cardId: decodeURIComponent(match[1]),
        }),
      });
    }
    if (req.method === 'POST' && (match = /^\/api\/v1\/cards\/([^/]+)\/classify$/.exec(pathname))) {
      const body = await readJsonBody(req);
      return sendJson(res, 200, {
        ok: true,
        data: await handlers.classifyCardByAI({
          ...body,
          cardId: decodeURIComponent(match[1]),
        }),
      });
    }
    if (req.method === 'GET' && (match = /^\/api\/v1\/words\/([^/]+)\/info$/.exec(pathname))) {
      return sendJson(res, 200, {
        ok: true,
        data: handlers.wordInfo(decodeURIComponent(match[1])),
      });
    }
    return sendJson(res, 404, { ok: false, code: 'E_NOT_FOUND', message: 'Not Found' });
  }

  return { server };
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '0.0.0.0');
  });
}

module.exports = { createInteropServer, listen, remoteAllowed, PREFERRED_PORT, MAX_BODY_BYTES };