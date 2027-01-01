// 把名牌的像素大頭放到網站：
//   BASE=https://….supabase.co API_KEY=<publishable key> ADMIN_PW=<後台密碼> node scripts/upload-faces.mjs <資料夾>
// 加 FINAL=1 就放正式版的（scripts/final-names.mjs）。整批換掉：這次資料夾裡沒有的人會變回小雞。
// 資料夾裡一人一個 PNG，檔名就是名牌上的名字（王小明.png），52×52 或整數倍的像素圖。對應真人的名字，不要複製進這個公開的 repo。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { finalNames } from './final-names.mjs';

const SIZE = 52;
const CHANNELS = { 2: 3, 6: 4 };

/** 讀 PNG（8 位元 RGB、RGBA，不交錯），回傳 w、h 和 RGBA */
function decode(png) {
  let w = 0;
  let h = 0;
  let bpp = 0;
  const idat = [];
  for (let at = 8; at < png.length; ) {
    const len = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      bpp = CHANNELS[data[9]];
      if (data[8] !== 8 || !bpp || data[12] !== 0) throw new Error('要存成 8 位元的 RGB 或 RGBA');
    } else if (type === 'IDAT') idat.push(data);
    at += len + 12;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * bpp;
  const px = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? px[y * stride + i - bpp] : 0;
      const b = y ? px[(y - 1) * stride + i] : 0;
      const c = i >= bpp && y ? px[(y - 1) * stride + i - bpp] : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      px[y * stride + i] = raw[y * (stride + 1) + 1 + i] + [0, a, b, (a + b) >> 1, paeth][filter];
    }
  }
  const at = (x, y) => {
    const i = y * stride + x * bpp;
    const alpha = bpp === 4 ? px[i + 3] : 255;
    return alpha ? [px[i], px[i + 1], px[i + 2], alpha].join() : '0,0,0,0';
  };
  return { w, h, at };
}

/** 縮回 52×52，存成調色盤 PNG */
function shrink({ w, h, at }) {
  const k = w / SIZE;
  if (w !== h || !Number.isInteger(k)) throw new Error(`大小是 ${w}×${h}，要是 52 的倍數`);
  const colors = new Map();
  const rows = [];
  for (let y = 0; y < SIZE; y++) {
    rows.push(0); // 不用濾鏡
    for (let x = 0; x < SIZE; x++) {
      const c = at(x * k, y * k);
      for (const [dx, dy] of [[k - 1, 0], [0, k - 1], [k - 1, k - 1]]) if (at(x * k + dx, y * k + dy) !== c) throw new Error('不是乾淨的像素圖，格子裡有兩種顏色');
      if (!colors.has(c)) colors.set(c, colors.size);
      rows.push(colors.get(c));
    }
  }
  if (colors.size > 256) throw new Error('顏色太多');
  const list = [...colors.keys()].map((c) => c.split(',').map(Number));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SIZE, 0);
  head.writeUInt32BE(SIZE, 4);
  head.set([8, 3, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head),
    chunk('PLTE', Buffer.from(list.flatMap((c) => c.slice(0, 3)))),
    chunk('tRNS', Buffer.from(list.map((c) => c[3]))),
    chunk('IDAT', deflateSync(Buffer.from(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = process.argv[2];
const { BASE: base, API_KEY: KEY = '', ADMIN_PW } = process.env;
if (!dir || !base || !ADMIN_PW) {
  console.error('需要資料夾、BASE、ADMIN_PW');
  process.exit(2);
}
const faces = {};
for (const file of readdirSync(dir).filter((n) => /\.png$/i.test(n)).sort()) {
  try {
    faces[file.normalize('NFC').replace(/\.png$/i, '')] = `data:image/png;base64,${shrink(decode(readFileSync(join(dir, file)))).toString('base64')}`;
  } catch (err) {
    console.error(`${file}：${err.message}`);
    process.exit(1);
  }
}
const count = Object.keys(faces).length;
if (!count) {
  console.error('資料夾裡沒有 PNG');
  process.exit(1);
}
const res = await fetch(`${base.replace(/\/$/, '')}/rest/v1/rpc/${process.env.FINAL === '1' ? finalNames('lab_admin_faces_save') : 'lab_admin_faces_save'}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(KEY ? { apikey: KEY, authorization: `Bearer ${KEY}` } : {}) },
  body: JSON.stringify({ pw: ADMIN_PW, faces }),
});
const out = await res.json();
if (!res.ok || out.error) {
  console.error('沒有存進去：', res.status, out.message ?? out);
  process.exit(1);
}
console.log(`資料夾裡 ${count} 張，存了 ${out.saved} 張`);
if (out.unknown.length) console.log(`對不上帳號，沒有存：${out.unknown.join('、')}`);
if (out.missing.length) console.log(`還沒有大頭，先用小雞：${out.missing.join('、')}`);
