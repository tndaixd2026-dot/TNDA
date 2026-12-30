// 解 gzip。新的瀏覽器用內建的 DecompressionStream；沒有的（iOS 16.3 以前）用下面這份。
/* eslint no-bitwise: 0 */

export async function gunzip(src: Uint8Array, size: number): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([src as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return inflateGzip(src, size);
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** 查表：接下來 15 個位元 → 符號 × 16 ＋ 用掉幾個位元 */
function table(lengths: Uint8Array): Uint16Array {
  const count = new Uint16Array(16);
  for (const l of lengths) if (l) count[l]++;
  const next = new Uint16Array(16);
  for (let l = 1, code = 0; l < 16; l++) next[l] = code = (code + count[l - 1]) << 1;
  const out = new Uint16Array(1 << 15);
  lengths.forEach((l, sym) => {
    if (!l) return;
    let code = next[l]++;
    let rev = 0;
    for (let i = 0; i < l; i++, code >>= 1) rev = (rev << 1) | (code & 1);
    for (let i = rev; i < 1 << 15; i += 1 << l) out[i] = (sym << 4) | l;
  });
  return out;
}

export function inflateGzip(src: Uint8Array, size: number): Uint8Array {
  // 檔頭固定 10 個位元組（建置時不寫檔名等額外欄位）
  if (src[0] !== 31 || src[1] !== 139 || src[3] !== 0) throw new Error('不是 gzip');
  let at = 10;
  let hold = 0;
  let have = 0;
  let o = 0;
  const out = new Uint8Array(size);
  const need = (n: number) => {
    while (have < n) {
      hold |= src[at++] << have;
      have += 8;
    }
  };
  const bits = (n: number) => {
    if (n === 0) return 0;
    need(n);
    const v = hold & ((1 << n) - 1);
    hold >>>= n;
    have -= n;
    return v;
  };
  const symbol = (t: Uint16Array) => {
    need(15);
    const e = t[hold & 0x7fff];
    hold >>>= e & 15;
    have -= e & 15;
    return e >> 4;
  };
  const fixedLen = new Uint8Array(288).map((_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
  for (let last = 0; !last; ) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      // 原樣存放：先把多讀的整個位元組退回去
      at -= have >> 3;
      hold = have = 0;
      const n = src[at] | (src[at + 1] << 8);
      at += 4;
      out.set(src.subarray(at, at + n), o);
      at += n;
      o += n;
      continue;
    }
    let lens = fixedLen;
    let dists = new Uint8Array(30).fill(5);
    if (type === 2) {
      const nl = bits(5) + 257;
      const nd = bits(5) + 1;
      const nc = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < nc; i++) cl[ORDER[i]] = bits(3);
      const ct = table(cl);
      const all = new Uint8Array(nl + nd);
      for (let i = 0; i < nl + nd; ) {
        const s = symbol(ct);
        if (s < 16) all[i++] = s;
        else {
          const [v, n] = s === 16 ? [all[i - 1], 3 + bits(2)] : s === 17 ? [0, 3 + bits(3)] : [0, 11 + bits(7)];
          all.fill(v, i, (i += n));
        }
      }
      lens = all.slice(0, nl);
      dists = all.slice(nl);
    }
    const lt = table(lens);
    const dt = table(dists);
    for (;;) {
      const s = symbol(lt);
      if (s < 256) out[o++] = s;
      else if (s === 256) break;
      else {
        const n = LEN_BASE[s - 257] + bits(LEN_EXTRA[s - 257]);
        const d = symbol(dt);
        let from = o - DIST_BASE[d] - bits(DIST_EXTRA[d]);
        for (let i = 0; i < n; i++) out[o++] = out[from++];
      }
    }
  }
  if (o !== size) throw new Error('解壓縮後大小不對');
  return out;
}
