import { api } from '../api.js';

/**
 * 移动端阅读器桥：把桌面 paper 组件里 `window.openexam.translationReview.paper`
 * 的方法签名，转接到互通的 HTTP 接口（api.js）。组件本身保持与桌面一致。
 */
const mobilePaperApi = {
  overview: ({ paperId } = {}) => api.paperOverview(paperId),
  block: (payload = {}) => api.paperBlock(payload),
  reviewList: ({ paperId } = {}) => api.paperReviewList(paperId),
  reviewUpdate: (payload = {}) => api.paperReviewUpdate(payload),
  reExtract: ({ paperId } = {}) => api.paperReExtract(paperId),
  markAdd: (payload = {}) => api.paperMarkAdd(payload),
  markRemove: ({ markId } = {}) => api.paperMarkRemove(markId),
  markRevert: ({ markId } = {}) => api.paperMarkRevert(markId),
  markInfo: ({ markId } = {}) => api.paperMarkInfo(markId),
  markedWords: () => api.paperMarkedWords(),
  wordEnrich: (payload = {}) => api.paperWordEnrich(payload),
  markAddToDeck: (payload = {}) => api.paperMarkAddToDeck(payload),
  sentenceMark: (payload = {}) => api.paperSentenceMark(payload),
  sentences: (payload = {}) => api.paperSentencesList(payload),
  sentenceZhSave: (payload = {}) => api.paperSentenceZhSave(payload),
  sentenceParse: ({ sentenceId, force } = {}) => api.parseSentence(sentenceId, force),
  practiceOpen: ({ paperId } = {}) => api.paperPracticeOpen(paperId),
  practiceNext: ({ sessionId } = {}) => api.paperPracticeNext(sessionId),
  practiceSubmit: (payload = {}) => api.paperPracticeSubmit(payload),
  practiceSkip: (payload = {}) => api.paperPracticeSkip(payload),
  practiceClose: ({ sessionId } = {}) => api.paperPracticeClose(sessionId),
  answers: ({ paperId } = {}) => api.paperAnswers(paperId),
  recommendGenerate: ({ cardId } = {}) => api.paperRecommendGenerate(cardId),
};

/** 安装全局桥，让复用的桌面 paper 组件可直接工作。 */
export function installMobilePaperBridge() {
  if (typeof window === 'undefined') return;
  try {
    const root = window.openexam || (window.openexam = {});
    const review = root.translationReview || (root.translationReview = {});
    // 在同时挂了桌面 preload 的混合环境里，translationReview.paper 可能是只读的，
    // 此时保留桌面桥即可，无需覆盖；纯移动端环境下这里能正常写入。
    try { review.paper = mobilePaperApi; } catch { /* 只读则沿用已有桥 */ }
    const app = root.app || (root.app = {});
    if (!app.openExternal) {
      app.openExternal = (url) => {
        try { window.open(url, '_blank', 'noopener'); } catch { /* 忽略 */ }
      };
    }
  } catch { /* 全局桥不可写时静默降级 */ }
}

export default mobilePaperApi;
