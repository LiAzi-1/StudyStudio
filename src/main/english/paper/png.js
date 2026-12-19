'use strict';
/**
 * 最小 PNG 编码器（纯 Node，无依赖）：把 PDF 里解出的位图（灰度/RGB/RGBA）
 * 编成 PNG，供文章插图直接以内嵌 data URL 存库。只在抽取图片时用。
 */
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

/**
 * @param {{ width:number, height:number, data:Uint8Array|Buffer, channels?:number }} input
 *   channels: 1 灰度 / 3 RGB / 4 RGBA；不传时按 data 长度推断。
 * @returns {Buffer} PNG 字节
 */
function encodePng({ width, height, data, channels } = {}) {
  const w = Math.max(1, Number(width) || 0);
  const h = Math.max(1, Number(height) || 0);
  const src = data instanceof Buffer ? data : Buffer.from(data || []);
  let ch = Number(channels) || 0;
  if (![1, 3, 4].includes(ch)) {
    if (src.length >= w * h * 4) ch = 4;
    else if (src.length >= w * h * 3) ch = 3;
    else ch = 1;
  }
  const colorType = ch === 1 ? 0 : ch === 3 ? 2 : 6;
  const stride = w * ch;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    const from = y * stride;
    src.copy(raw, y * (stride + 1) + 1, from, Math.min(from + stride, src.length));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { encodePng };
