/**
 * W12 可访问性 / 输入偏好（桌面与移动端共用）。
 * 只处理与渲染无关的全局开关：色盲友好配色、关闭拼写检查。
 * 通过 documentElement 的 data-* 与 CSS 联动，持久化在 localStorage。
 */

const CB_KEY = 'openexam_cb_friendly';

export function getColorBlind() {
  try { return localStorage.getItem(CB_KEY) === '1'; } catch { return false; }
}
export function applyColorBlind(on) {
  try { document.documentElement.dataset.cbFriendly = on ? '1' : '0'; } catch { /* 忽略 */ }
}
export function setColorBlind(on) {
  applyColorBlind(on);
  try { localStorage.setItem(CB_KEY, on ? '1' : '0'); } catch { /* 忽略 */ }
}

// spellcheck 是可继承属性：在根节点关闭即可对全部输入生效，仍允许个别输入单独开启
export function disableSpellcheck() {
  try {
    document.documentElement.spellcheck = false;
    if (document.body) document.body.spellcheck = false;
  } catch { /* 忽略 */ }
}
