// 统一的英文朗读工具：优先走主进程 TTS（msedge-tts，返回 dataUrl），
// 失败时降级到浏览器内置 speechSynthesis。供单词卡、小测、写作逐句朗读共用。

let currentAudio = null;
// 朗读请求序号：每次 stopSpeaking / 新请求都自增，await 返回后若已过期则丢弃，
// 避免并发朗读时后发先至、两段音频叠加播放
let speakToken = 0;

export function stopSpeaking() {
  speakToken += 1;
  if (currentAudio) {
    try { currentAudio.pause(); currentAudio.currentTime = 0; } catch { /* 忽略 */ }
    currentAudio = null;
  }
  try { window.speechSynthesis?.cancel(); } catch { /* 忽略 */ }
}

function fallbackSpeak(text, onEnd) {
  if (!window.speechSynthesis) {
    if (typeof onEnd === "function") onEnd();
    return null;
  }
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = "en-US";
  if (typeof onEnd === "function") utterance.onend = () => onEnd();
  window.speechSynthesis.speak(utterance);
  return utterance;
}

export async function speakText(text, { onEnd } = {}) {
  const content = String(text || "").trim();
  if (!content) {
    if (typeof onEnd === "function") onEnd();
    return null;
  }
  stopSpeaking();
  const token = ++speakToken;
  try {
    const response = await window.openexam?.english?.speech?.speak?.({ text: content });
    // 期间又发起了新的朗读（或已停止），本次结果作废，避免叠音
    if (token !== speakToken) return null;
    const data = response?.ok === false ? null : (response?.data ?? response);
    if (data && data.dataUrl) {
      const audio = new Audio(data.dataUrl);
      currentAudio = audio;
      audio.onended = () => {
        if (currentAudio === audio) currentAudio = null;
        if (typeof onEnd === "function") onEnd();
      };
      audio.onerror = () => {
        if (currentAudio === audio) currentAudio = null;
        fallbackSpeak(content, onEnd);
      };
      await audio.play();
      return audio;
    }
  } catch { /* 降级到系统语音 */ }
  return fallbackSpeak(content, onEnd);
}
