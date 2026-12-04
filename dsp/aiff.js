// AIFF / AIFF-C decoder (PCM 8/16/24/32 big-endian, 'sowt' little-endian, 'fl32'/'fl64' float). Browsers other than
// Safari cannot decode AIFF, so we do it ourselves; this also keeps the file's own sample rate.
export function decodeAiff(ab) {
  const v = new DataView(ab), f = aiffInfo(new Uint8Array(ab), ab.byteLength);
  const n = f.n, ch = Array.from({ length: f.nc }, () => new Float32Array(n));
  let p = f.data;
  for (let i = 0; i < n; i++) for (let c = 0; c < f.nc; c++) { ch[c][i] = aiffSample(v, p, f); p += f.bps; }
  return { channels: ch, fs: f.fs, bits: f.bits };
}
// where the samples of an AIFF are (from its first bytes, up to the SSND chunk header): { nc, fs, bits, bps, le, flt, data, n }
export function aiffInfo(head, fileSize) {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength), id = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (id(0) !== 'FORM' || (id(8) !== 'AIFF' && id(8) !== 'AIFC')) throw new Error('not an AIFF file');
  let o = 12, nc = 0, frames = 0, bits = 0, fs = 0, comp = 'NONE', ssnd = -1;
  while (o + 8 <= v.byteLength) {
    const cid = id(o), size = v.getUint32(o + 4);
    if (cid === 'COMM') {
      nc = v.getUint16(o + 8); frames = v.getUint32(o + 10); bits = v.getUint16(o + 14);
      const exp = v.getUint16(o + 16) & 0x7fff, hi = v.getUint32(o + 18), lo = v.getUint32(o + 22);
      fs = Math.round((hi * Math.pow(2, -31) + lo * Math.pow(2, -63)) * Math.pow(2, exp - 16383));
      if (id(8) === 'AIFC' && size >= 22) comp = id(o + 26);
    }
    if (cid === 'SSND' && o + 12 <= v.byteLength) ssnd = o + 16 + v.getUint32(o + 8);   // COMM may follow SSND (scanned while the bytes reach)
    o += 8 + size + (size & 1);
  }
  if (ssnd < 0 || !nc) throw new Error('AIFF without audio data');
  const le = comp === 'sowt', flt = comp === 'fl32' || comp === 'FL32' || comp === 'fl64' || comp === 'FL64';
  if (!['NONE', 'sowt', 'fl32', 'FL32', 'fl64', 'FL64', 'twos'].includes(comp)) throw new Error('compressed AIFF-C (' + comp + ') is not supported');
  const bps = flt ? (comp.toLowerCase() === 'fl64' ? 8 : 4) : Math.ceil(bits / 8);
  return { nc, fs, bits, bps, le, flt, data: ssnd, n: Math.min(frames, Math.floor((fileSize - ssnd) / (bps * nc))) };
}
export function aiffSample(v, p, f) {
  const { flt, bps, le } = f;
  if (flt) return bps === 8 ? v.getFloat64(p, le) : v.getFloat32(p, le);
  if (bps === 1) return v.getInt8(p) / 128;
  if (bps === 2) return v.getInt16(p, le) / 32768;
  if (bps === 3) { let q = le ? (v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getUint8(p + 2) << 16)) : ((v.getUint8(p) << 16) | (v.getUint8(p + 1) << 8) | v.getUint8(p + 2)); if (q & 0x800000) q -= 0x1000000; return q / 8388608; }
  return v.getInt32(p, le) / 2147483648;
}

// Sample rate from the container header, so compressed files can be decoded at their own rate.
export function sniffRate(ab) {
  const u = new Uint8Array(ab, 0, Math.min(ab.byteLength, 1 << 20)), v = new DataView(ab), s4 = o => String.fromCharCode(u[o], u[o + 1], u[o + 2], u[o + 3]);
  try {
    if (s4(0) === 'fLaC') return (u[18] << 12 | u[19] << 4 | u[20] >> 4);
    // Ogg Vorbis: identification header "\x01vorbis", version (4), channels (1), sample rate (4, little endian).
    // Ogg Opus always decodes at 48 kHz, which is what the browser does anyway.
    if (s4(0) === 'OggS') { for (let i = 27; i < Math.min(u.length - 16, 300); i++) if (u[i] === 1 && s4(i + 1) === 'vorb' && u[i + 5] === 0x69 && u[i + 6] === 0x73) { const r = v.getUint32(i + 12, true); if (r >= 8000 && r <= 192000) return r; } return 48000; }
    let o = 0;
    if (s4(0).startsWith('ID3')) o = 10 + ((u[6] & 127) << 21 | (u[7] & 127) << 14 | (u[8] & 127) << 7 | (u[9] & 127));
    for (let i = o; i < Math.min(u.length - 4, o + 65536); i++) {
      if (u[i] === 0xff && (u[i + 1] & 0xe0) === 0xe0 && (u[i + 1] & 0x06) !== 0) {
        const ver = (u[i + 1] >> 3) & 3, sri = (u[i + 2] >> 2) & 3; if (sri === 3) continue;
        const base = [44100, 48000, 32000][sri];
        return ver === 3 ? base : ver === 2 ? base / 2 : base / 4;
      }
      if (i === o && s4(4) === 'ftyp') break;
    }
    if (s4(4) === 'ftyp') { for (let i = 8; i < u.length - 40; i++) if (u[i] === 0x6d && u[i + 1] === 0x70 && u[i + 2] === 0x34 && u[i + 3] === 0x61) { const r = v.getUint16(i + 4 + 24); if (r >= 8000 && r <= 192000) return r; } }
  } catch (e) { /* fall through */ }
  return 0;
}
