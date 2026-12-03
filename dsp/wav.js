// WAV encode (16-bit with TPDF dither, 24-bit, 32-bit float) and a small decoder (PCM 16/24/32, float 32/64).
export function rng(seed = 1) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

export function encodeWav(channels, fs, bits = 24, seed = 1) {
  const nc = channels.length, n = channels[0].length, bps = bits / 8;
  const fmt = bits === 32 ? 3 : 1;
  const data = n * nc * bps, buf = new ArrayBuffer(44 + data), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, fmt, true); v.setUint16(22, nc, true); v.setUint32(24, fs, true); v.setUint32(28, fs * nc * bps, true);
  v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true); str(36, 'data'); v.setUint32(40, data, true);
  const u8 = new Uint8Array(buf), r = rng(seed);
  let o = 44;
  if (bits === 16) {
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      const d = r() - r();                                // TPDF dither, +-1 LSB
      let q = Math.round(channels[c][i] * 32767 + d);
      q = q > 32767 ? 32767 : q < -32768 ? -32768 : q;
      v.setInt16(o, q, true); o += 2;
    }
  } else if (bits === 24) {
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
      let q = Math.round(channels[c][i] * 8388607);
      q = q > 8388607 ? 8388607 : q < -8388608 ? -8388608 : q;
      u8[o] = q & 255; u8[o + 1] = (q >> 8) & 255; u8[o + 2] = (q >> 16) & 255; o += 3;
    }
  } else {
    for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { v.setFloat32(o, channels[c][i], true); o += 4; }
  }
  return buf;
}

export function decodeWav(arrayBuffer) {
  const v = new DataView(arrayBuffer), id = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('not a WAV file');
  let o = 12, fmt = null, nc = 0, fs = 0, bits = 0;
  while (o + 8 <= v.byteLength) {
    const cid = id(o), size = v.getUint32(o + 4, true);
    if (cid === 'fmt ') { fmt = v.getUint16(o + 8, true); nc = v.getUint16(o + 10, true); fs = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); if (fmt === 0xfffe) fmt = v.getUint16(o + 32, true); }
    if (cid === 'data') {
      const bps = bits / 8, n = Math.floor(Math.min(size, v.byteLength - o - 8) / (bps * nc)), ch = Array.from({ length: nc }, () => new Float32Array(n));
      let p = o + 8;
      for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) {
        let x;
        if (fmt === 3) x = bits === 64 ? v.getFloat64(p, true) : v.getFloat32(p, true);
        else if (bits === 16) x = v.getInt16(p, true) / 32768;
        else if (bits === 24) { let q = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getUint8(p + 2) << 16); if (q & 0x800000) q -= 0x1000000; x = q / 8388608; }
        else if (bits === 32) x = v.getInt32(p, true) / 2147483648;
        else x = (v.getUint8(p) - 128) / 128;
        ch[c][i] = x; p += bps;
      }
      return { channels: ch, fs, bits };
    }
    o += 8 + size + (size & 1);
  }
  throw new Error('no data chunk');
}

// 16-bit integer channels with TPDF dither (for the MP3 encoder).
export function toInt16(channels, seed = 1) {
  const r = rng(seed);
  return channels.map(x => { const y = new Int16Array(x.length); for (let i = 0; i < x.length; i++) { let v = Math.round(x[i] * 32767 + r() - r()); y[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v; } return y; });
}
