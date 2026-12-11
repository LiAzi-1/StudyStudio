'use strict';
/**
 * 单词/词组发音：优先在线神经网络语音（msedge-tts，Edge Read Aloud），
 * 生成的 mp3 缓存到插件 data/speech-cache，按 sha1(voice|text) 去重。
 * 失败时返回 ok:false，由前端降级到系统 speechSynthesis。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const DEFAULT_VOICE = 'en-US-AriaNeural';
const MAX_TEXT = 300;
const CONNECT_TIMEOUT_MS = 8000;
const SYNTH_TIMEOUT_MS = 15000;

const ctx = { getDb: null, getSettings: null };
const inflight = new Map();

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
  if (options.getSettings) ctx.getSettings = options.getSettings;
}

function normalizeText(value) {
  return String(value == null ? '' : value).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

function escapeXml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function cacheDir() {
  let base = '';
  try {
    const db = ctx.getDb ? ctx.getDb() : null;
    const file = db && db.name;
    if (file && file !== ':memory:') base = path.dirname(file);
  } catch { base = ''; }
  if (!base) base = path.join(process.cwd(), 'data');
  const dir = path.join(base, 'speech-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveVoice(input) {
  const explicit = String((input && input.voice) || '').trim();
  if (explicit) return explicit;
  try {
    const settings = ctx.getSettings ? ctx.getSettings() : null;
    const saved = String((settings && (settings.tts_voice || settings.ttsVoice)) || '').trim();
    if (saved) return saved;
  } catch { /* 回退默认 */ }
  return DEFAULT_VOICE;
}

async function synthesize(text, voice) {
  const hash = crypto.createHash('sha1').update(`${voice}|${text}`).digest('hex');
  const dir = cacheDir();
  const file = path.join(dir, `${hash}.mp3`);
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    return { file, cached: true };
  }
  const tts = new MsEdgeTTS({
    connectionTimeoutMs: CONNECT_TIMEOUT_MS,
    synthesisTimeoutMs: SYNTH_TIMEOUT_MS,
  });
  try {
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    const stream = tts.toStream(escapeXml(text));
    const audioStream = stream && stream.audioStream ? stream.audioStream : stream;
    const chunks = [];
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = () => { if (!settled) { settled = true; resolve(); } };
      const fail = (error) => { if (!settled) { settled = true; reject(error); } };
      audioStream.on('data', (data) => chunks.push(Buffer.from(data)));
      audioStream.on('end', done);
      audioStream.on('close', done);
      audioStream.on('error', fail);
    });
    const buffer = Buffer.concat(chunks);
    if (!buffer.length) throw new Error('空音频');
    fs.writeFileSync(file, buffer);
    return { file, cached: false };
  } finally {
    try { tts.close?.(); } catch { /* 忽略关闭错误 */ }
  }
}

async function speak(payload = {}) {
  const text = normalizeText(payload.text);
  if (!text) return { ok: false, code: 'E-TTS-001', message: '缺少文本' };
  const voice = resolveVoice(payload);
  const key = `${voice}|${text}`;
  if (inflight.has(key)) return inflight.get(key);
  const task = (async () => {
    try {
      const { file, cached } = await synthesize(text, voice);
      const buffer = fs.readFileSync(file);
      return {
        ok: true,
        dataUrl: `data:audio/mpeg;base64,${buffer.toString('base64')}`,
        mime: 'audio/mpeg',
        voice,
        cached,
        bytes: buffer.length,
      };
    } catch (error) {
      return { ok: false, code: 'E-TTS-002', message: (error && error.message) || '语音合成失败' };
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

module.exports = { DEFAULT_VOICE, attach, speak };