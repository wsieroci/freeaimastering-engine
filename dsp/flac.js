// FLAC encoder written for this site (no third-party code): fixed predictors (order 0-4), partitioned Rice coding,
// per-frame choice of independent / left-side / right-side / mid-side stereo. Lossless: a FLAC decoder returns exactly
// the integer samples given here. 16-bit output gets TPDF dither first (toInt16 in wav.js), 24-bit is rounded.
// Format reference: https://xiph.org/flac/format.html (RFC 9639).
// Frame headers carry an explicit sample-rate code (2026-12-12): Apple's decoder (CoreAudio = Safari/WebKit, Music,
// QuickTime, Finder, iOS Files) finds only the first frame when the code is 0 ("get from STREAMINFO") and decodes 0 samples.
// STREAMINFO carries the real min/max frame size and the MD5 of the PCM, as libFLAC writes them.
import { rng } from './wav.js';

const BS = 4096;

class Bits {
  constructor(n) { this.buf = new Uint8Array(n); this.pos = 0; this.acc = 0; this.nb = 0; }
  grow(k) { if (this.pos + k + 8 > this.buf.length) { const b = new Uint8Array(Math.max(this.buf.length * 2, this.pos + k + 1024)); b.set(this.buf); this.buf = b; } }
  put(v, n) {                       // n <= 24 bits per call
    this.acc = (this.acc * (1 << n)) + (v & ((1 << n) - 1)); this.nb += n;
    while (this.nb >= 8) { this.nb -= 8; this.grow(1); this.buf[this.pos++] = Math.floor(this.acc / (1 << this.nb)) & 255; this.acc %= (1 << this.nb); }
  }
  putBig(v, n) { while (n > 24) { n -= 24; this.put(Math.floor(v / Math.pow(2, n)) & 0xFFFFFF, 24); v %= Math.pow(2, n); } this.put(v, n); }
  signed(v, n) { this.putBig(v < 0 ? v + Math.pow(2, n) : v, n); }
  unary0(q) { while (q >= 24) { this.put(0, 24); q -= 24; } this.put(1, q + 1); }   // q zeros, then a one
  align() { if (this.nb) this.put(0, 8 - this.nb); }
}

let CRC8 = null, CRC16 = null;
function tables() {
  if (CRC8) return;
  CRC8 = new Uint8Array(256); CRC16 = new Uint16Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xFF : (c << 1) & 0xFF; CRC8[i] = c;
    let d = i << 8; for (let k = 0; k < 8; k++) d = d & 0x8000 ? ((d << 1) ^ 0x8005) & 0xFFFF : (d << 1) & 0xFFFF; CRC16[i] = d;
  }
}
const crc8 = (b, a, e) => { let c = 0; for (let i = a; i < e; i++) c = CRC8[c ^ b[i]]; return c; };
const crc16 = (b, a, e) => { let c = 0; for (let i = a; i < e; i++) c = ((c << 8) & 0xFFFF) ^ CRC16[(c >> 8) ^ b[i]]; return c; };

// residual of a fixed predictor (order 0..4), from sample `order` on
function residual(x, n, order, out) {
  for (let i = order; i < n; i++) {
    let p = 0;
    if (order === 1) p = x[i - 1]; else if (order === 2) p = 2 * x[i - 1] - x[i - 2];
    else if (order === 3) p = 3 * x[i - 1] - 3 * x[i - 2] + x[i - 3]; else if (order === 4) p = 4 * x[i - 1] - 6 * x[i - 2] + 4 * x[i - 3] - x[i - 4];
    out[i - order] = x[i] - p;
  }
  return n - order;
}
// Rice cost estimate from the sum of zigzagged residuals (the usual encoder shortcut): bits ~ len*(k+1) + sum/2^k
function riceEst(sum, len) {
  if (!len) return [0, 0];
  let k = Math.max(0, Math.min(30, Math.floor(Math.log2(sum / len + 1e-9))));
  const c = kk => len * (kk + 1) + Math.floor(sum / Math.pow(2, kk));
  let best = [c(k), k];
  if (k < 30 && c(k + 1) < best[0]) best = [c(k + 1), k + 1];
  if (k > 0 && c(k - 1) < best[0]) best = [c(k - 1), k - 1];
  return best;
}
// best (order, partition order, params) for one channel block; returns the plan with its cost in bits
const PS = new Float64Array(64);
function plan(x, n, bps, tmp) {
  let best = null, maxPo = 0;
  while (maxPo < 6 && n % (1 << (maxPo + 1)) === 0 && (n >> (maxPo + 1)) > 4) maxPo++;
  for (let order = 0; order <= Math.min(4, n - 1); order++) {
    if ((n >> maxPo) <= order) continue;
    const m = residual(x, n, order, tmp), P = 1 << maxPo, ps = n >> maxPo;
    PS.fill(0, 0, P);
    for (let i = 0; i < m; i++) { const v = tmp[i]; PS[Math.floor((i + order) / ps)] += v < 0 ? -2 * v - 1 : 2 * v; }
    for (let po = maxPo; po >= 0; po--) {
      const np = 1 << po, len = n >> po;
      if (len <= order) continue;
      let cost = 2 + 4 + order * bps; const ks = [];
      for (let p = 0; p < np; p++) {
        let sum = 0; const span = 1 << (maxPo - po); for (let j = 0; j < span; j++) sum += PS[p * span + j];
        const [c, k] = riceEst(sum, p === 0 ? len - order : len); cost += 5 + c; ks.push(k);
      }
      if (!best || cost < best.cost) best = { order, po, ks, cost };
    }
  }
  const verb = n * bps;
  return best && best.cost < verb ? best : { verbatim: true, cost: verb };
}
function writeSub(w, x, n, bps, pl, tmp) {
  if (pl.verbatim) { w.put(0, 1); w.put(1, 6); w.put(0, 1); for (let i = 0; i < n; i++) w.signed(x[i], bps); return; }
  w.put(0, 1); w.put(8 | pl.order, 6); w.put(0, 1);
  for (let i = 0; i < pl.order; i++) w.signed(x[i], bps);
  residual(x, n, pl.order, tmp);
  w.put(1, 2); w.put(pl.po, 4);                      // RICE2 (5-bit parameters)
  const ps = n >> pl.po; let a = 0;
  for (let p = 0; p < (1 << pl.po); p++) {
    const e = p === 0 ? ps - pl.order : a + ps, k = pl.ks[p], div = Math.pow(2, k);
    w.put(k, 5);
    for (let i = a; i < e; i++) { const v = tmp[i], u = v < 0 ? -2 * v - 1 : 2 * v, q = Math.floor(u / div); w.grow(q / 8 + 8); w.unary0(q); if (k) w.putBig(u - q * div, k); }
    a = e;
  }
}
// MD5 (RFC 1321) of the interleaved little-endian PCM, written for this file; integer maths only
const MD5K = Int32Array.from([0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501, 0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821, 0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8, 0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a, 0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70, 0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665, 0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1, 0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391], v => v | 0), MD5S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
class Md5 {
  constructor() { this.h = Int32Array.of(0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476); this.blk = new Uint8Array(64); this.nb = 0; this.len = 0; this.x = new Int32Array(16); }
  block(b, o) {
    const x = this.x; for (let i = 0; i < 16; i++) x[i] = b[o + 4 * i] | (b[o + 4 * i + 1] << 8) | (b[o + 4 * i + 2] << 16) | (b[o + 4 * i + 3] << 24);
    const h = this.h; let a = h[0], bb = h[1], c = h[2], d = h[3];
    for (let i = 0; i < 64; i++) {
      let f, g; const r = i >> 4;
      if (r === 0) { f = (bb & c) | (~bb & d); g = i; } else if (r === 1) { f = (d & bb) | (~d & c); g = (5 * i + 1) & 15; }
      else if (r === 2) { f = bb ^ c ^ d; g = (3 * i + 5) & 15; } else { f = c ^ (bb | ~d); g = (7 * i) & 15; }
      const t = (a + f + MD5K[i] + x[g]) | 0, s = MD5S[(r << 2) | (i & 3)];
      a = d; d = c; c = bb; bb = (bb + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    h[0] += a; h[1] += bb; h[2] += c; h[3] += d;
  }
  update(u, n) {
    let i = 0; this.len += n;
    if (this.nb) { while (i < n && this.nb < 64) this.blk[this.nb++] = u[i++]; if (this.nb < 64) return; this.block(this.blk, 0); this.nb = 0; }
    for (; i + 64 <= n; i += 64) this.block(u, i);
    while (i < n) this.blk[this.nb++] = u[i++];
  }
  digest() {
    const bits = this.len * 8, pad = new Uint8Array(((this.nb < 56 ? 56 : 120) - this.nb) + 8); pad[0] = 0x80;
    for (let i = 0; i < 8; i++) pad[pad.length - 8 + i] = Math.floor(bits / Math.pow(2, 8 * i)) & 255;
    const L = this.len; this.update(pad, pad.length); this.len = L;
    const out = new Uint8Array(16); for (let i = 0; i < 16; i++) out[i] = (this.h[i >> 2] >>> (8 * (i & 3))) & 255; return out;
  }
}
// frame-header sample-rate code (RFC 9639 9.1.2); 0 only for a rate no code can say
function rateCode(fs) {
  const c = { 88200: 1, 176400: 2, 192000: 3, 8000: 4, 16000: 5, 22050: 6, 24000: 7, 32000: 8, 44100: 9, 48000: 10, 96000: 11 }[fs];
  if (c) return [c, 0, 0];
  if (fs % 1000 === 0 && fs / 1000 < 256) return [12, fs / 1000, 8];
  if (fs < 65536) return [13, fs, 16];
  if (fs % 10 === 0 && fs / 10 < 65536) return [14, fs / 10, 16];
  return [0, 0, 0];
}
function utf8num(w, v) {
  if (v < 0x80) { w.put(v, 8); return; }
  const bytes = []; let n = v, len = v < 0x800 ? 2 : v < 0x10000 ? 3 : v < 0x200000 ? 4 : 5;
  for (let i = 1; i < len; i++) { bytes.unshift(0x80 | (n & 0x3F)); n >>= 6; }
  w.put(((0xFF00 >> len) & 0xFF) | n, 8); for (const b of bytes) w.put(b, 8);
}

// channels: Float32Array[] (-1..1). bits: 16 (TPDF dither) or 24. Returns an ArrayBuffer (.flac).
export function encodeFlac(channels, fs, bits = 24, seed = 1) {
  tables();
  const nc = channels.length, n = channels[0].length, full = Math.pow(2, bits - 1) - 1, r = rng(seed);
  const ints = channels.map(x => { const y = new Int32Array(n); for (let i = 0; i < n; i++) { let v = Math.round(x[i] * full + (bits === 16 ? r() - r() : 0)); y[i] = v > full ? full : v < -full - 1 ? -full - 1 : v; } return y; });
  const w = new Bits(Math.max(1 << 16, Math.round(n * nc * bits / 8 * 0.7)));
  // header + STREAMINFO (min/max frame size at byte 12, MD5 at byte 26: filled in at the end)
  w.put(0x664C, 16); w.put(0x6143, 16);
  w.put(0x80, 8); w.put(34, 24);
  w.put(BS, 16); w.put(BS, 16); w.put(0, 24); w.put(0, 24);
  w.put(fs >> 4, 16); w.put(fs & 15, 4); w.put(nc - 1, 3); w.put(bits - 1, 5); w.putBig(n, 36);
  for (let i = 0; i < 16; i++) w.put(0, 8);
  const tmp = new Int32Array(BS), A = new Int32Array(BS), B = new Int32Array(BS), S = new Int32Array(BS), M = new Int32Array(BS);
  const [rc, rv, rb] = rateCode(fs), md5 = new Md5(), by = bits >> 3, pcm = new Uint8Array(BS * nc * by);
  let fMin = 0, fMax = 0;
  for (let f = 0, start = 0; start < n; f++, start += BS) {
    const len = Math.min(BS, n - start);
    for (let i = 0, k = 0; i < len; i++) for (let c = 0; c < nc; c++) { const v = ints[c][start + i]; for (let j = 0; j < by; j++) pcm[k++] = (v >> (8 * j)) & 255; }
    md5.update(pcm, len * nc * by);
    // choose the channel assignment
    let assign = nc === 1 ? 0 : 1, subs;
    if (nc === 1) subs = [[ints[0].subarray(start, start + len), bits]];
    else if (nc === 2) {
      for (let i = 0; i < len; i++) { const l = ints[0][start + i], rr = ints[1][start + i]; A[i] = l; B[i] = rr; S[i] = l - rr; M[i] = (l + rr) >> 1; }
      const pL = plan(A, len, bits, tmp), pR = plan(B, len, bits, tmp), pS = plan(S, len, bits + 1, tmp), pM = plan(M, len, bits, tmp);
      const opts = [[1, pL.cost + pR.cost], [8, pL.cost + pS.cost], [9, pS.cost + pR.cost], [10, pM.cost + pS.cost]];
      opts.sort((a, b) => a[1] - b[1]); assign = opts[0][0];
      subs = assign === 1 ? [[A, bits, pL], [B, bits, pR]] : assign === 8 ? [[A, bits, pL], [S, bits + 1, pS]] : assign === 9 ? [[S, bits + 1, pS], [B, bits, pR]] : [[M, bits, pM], [S, bits + 1, pS]];
    } else subs = ints.map(c => [c.subarray(start, start + len), bits]);
    if (nc > 2 || nc === 1) assign = nc - 1;
    w.align(); const h0 = w.pos;
    w.put(0x3FFE, 14); w.put(0, 1); w.put(0, 1);
    w.put(len === BS ? 12 : 7, 4); w.put(rc, 4);                // block size code, sample-rate code (explicit, see top)
    w.put(nc === 2 ? assign : nc - 1, 4); w.put(bits === 16 ? 4 : bits === 24 ? 6 : 0, 3); w.put(0, 1);
    utf8num(w, f);
    if (len !== BS) w.put(len - 1, 16);
    if (rb) w.put(rv, rb);
    w.put(crc8(w.buf, h0, w.pos), 8);
    for (const [x, b, pl] of subs) writeSub(w, x, len, b, pl || plan(x, len, b, tmp), tmp);
    w.align();
    const c = crc16(w.buf, h0, w.pos); w.put(c >> 8, 8); w.put(c & 255, 8);
    const fl = w.pos - h0; fMin = fMin ? Math.min(fMin, fl) : fl; fMax = Math.max(fMax, fl);
  }
  const out = w.buf.slice(0, w.pos);
  for (let i = 0; i < 3; i++) { out[12 + i] = (fMin >> (16 - 8 * i)) & 255; out[15 + i] = (fMax >> (16 - 8 * i)) & 255; }
  out.set(md5.digest(), 26);
  return out.buffer;
}
