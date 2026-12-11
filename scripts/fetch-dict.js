'use strict';
const https = require('https');
const fs = require('fs');
const path = require('path');

const URL = 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv';
const SIZE = 66009548;
const CHUNKS = 16;
const CONCURRENCY = 2;
const DIR = path.join(__dirname, '..', '.test-tmp', 'dict-build');
const OUT = path.join(DIR, 'ecdict.csv');

function fetchRange(start, end, file, attempt = 1) {
  const expected = end - start + 1;
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const retry = (error) => {
      if (attempt < 12) {
        setTimeout(() => fetchRange(start, end, file, attempt + 1).then(resolve, reject), 1500);
      } else {
        reject(error);
      }
    };
    const req = https.get(URL, { headers: { Range: `bytes=${start}-${end}` } }, (res) => {
      if (res.statusCode !== 206 && res.statusCode !== 200) {
        res.resume();
        return retry(new Error(`HTTP ${res.statusCode}`));
      }
      const ws = fs.createWriteStream(file);
      res.on('data', (chunk) => { bytes += chunk.length; });
      res.pipe(ws);
      ws.on('finish', () => {
        if (bytes === expected) resolve();
        else retry(new Error(`size ${bytes}/${expected}`));
      });
      ws.on('error', retry);
    });
    req.setTimeout(300000, () => req.destroy(new Error('timeout')));
    req.on('error', retry);
  });
}

async function main() {
  fs.mkdirSync(DIR, { recursive: true });
  const parts = [];
  const size = Math.ceil(SIZE / CHUNKS);
  for (let i = 0; i < CHUNKS; i += 1) {
    const start = i * size;
    const end = Math.min(SIZE - 1, start + size - 1);
    parts.push({ start, end, file: path.join(DIR, `part-${String(i).padStart(2, '0')}.bin`) });
  }

  let cursor = 0;
  let done = 0;
  const workers = Array.from({ length: CONCURRENCY }, async () => {
    while (cursor < parts.length) {
      const part = parts[cursor++];
      await fetchRange(part.start, part.end, part.file);
      done += 1;
      console.log(`part ${done}/${parts.length} ${part.start}-${part.end}`);
    }
  });
  await Promise.all(workers);

  const out = fs.createWriteStream(OUT);
  for (const part of parts) {
    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(part.file);
      rs.on('error', reject);
      rs.on('end', resolve);
      rs.pipe(out, { end: false });
    });
  }
  out.end();
  await new Promise((resolve) => out.on('close', resolve));
  const stat = fs.statSync(OUT);
  console.log('bytes:', stat.size, 'expected:', SIZE);
  if (stat.size !== SIZE) throw new Error('size mismatch');
  for (const part of parts) fs.unlinkSync(part.file);
  console.log('done', OUT);
}

main().catch((error) => { console.error(error); process.exit(1); });