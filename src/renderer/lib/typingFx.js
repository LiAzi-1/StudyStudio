/**
 * 跟打音效（Web Audio 实时合成，参考「背什么背」的振荡器参数，零外部文件、无版权风险）。
 * 按键：sine 600Hz / 40ms / 增益 .06；错误：triangle 240→160Hz / 160ms；全绿：C-E-G-C 琶音和弦。
 */
let audio = null;

function ctx() {
  try {
    if (!audio) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) return null;
      audio = new Ctor();
    }
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    return audio;
  } catch {
    return null;
  }
}

function tone({ type = 'sine', from = 600, to = null, dur = 0.04, gain = 0.1, delay = 0 } = {}) {
  const ac = ctx();
  if (!ac) return;
  const t0 = ac.currentTime + delay;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t0);
  if (to && to !== from) osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t0 + dur);
  amp.gain.setValueAtTime(gain, t0);
  amp.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(amp);
  amp.connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export function primeAudio() { ctx(); }
export function playKey() { tone({ type: 'sine', from: 600, to: 600, dur: 0.04, gain: 0.06 }); }
export function playError() { tone({ type: 'triangle', from: 240, to: 160, dur: 0.16, gain: 0.14 }); }
export function playLevelUp() {
  [523.25, 659.25, 783.99, 1046.5].forEach((freq, index) => {
    tone({ type: 'sine', from: freq, to: freq, dur: 0.35, gain: 0.22, delay: index * 0.08 });
  });
}