// WAV encode (16-bit with TPDF dither, 24-bit, 32-bit float) and a small decoder (PCM 16/24/32, float 32/64).
export function rng(seed = 1) { let s = seed >>> 0 || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }

export function encodeWav(channels, fs, bits = 24, seed = 1) {
  const nc = channels.length, n = channels[0].length, bps = bits / 8;
  const data = n * nc * bps, buf = new ArrayBuffer(44 + data);
  new Uint8Array(buf).set(wavHeader(n, nc, fs, bits));
  wavPcm(channels, 0, n, bits, rng(seed), new DataView(buf), 44);
  return buf;
}
// the 44-byte header of a PCM (16/24-bit) or float (32-bit) WAV with n frames
export function wavHeader(n, nc, fs, bits) {
  const bps = bits / 8, data = n * nc * bps, u8 = new Uint8Array(44), v = new DataView(u8.buffer);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, bits === 32 ? 3 : 1, true); v.setUint16(22, nc, true); v.setUint32(24, fs, true); v.setUint32(28, fs * nc * bps, true);
  v.setUint16(32, nc * bps, true); v.setUint16(34, bits, true); str(36, 'data'); v.setUint32(40, data, true);
  return u8;
}
// interleaved PCM of frames [a, b) of the channels (Float32Arrays indexed from a), written at byte o of v; r = the dither
// generator, carried from block to block (16-bit TPDF dither draws two numbers per sample, frame by frame, channel by channel)
export function wavPcm(channels, a, b, bits, r, v, o) {
  const nc = channels.length;
  if (bits === 16) {
    for (let i = a; i < b; i++) for (let c = 0; c < nc; c++) {
      const d = r() - r();                                // TPDF dither, +-1 LSB
      let q = Math.round(channels[c][i - a] * 32767 + d);
      q = q > 32767 ? 32767 : q < -32768 ? -32768 : q;
      v.setInt16(o, q, true); o += 2;
    }
  } else if (bits === 24) {
    const u8 = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    for (let i = a; i < b; i++) for (let c = 0; c < nc; c++) {
      let q = Math.round(channels[c][i - a] * 8388607);
      q = q > 8388607 ? 8388607 : q < -8388608 ? -8388608 : q;
      u8[o] = q & 255; u8[o + 1] = (q >> 8) & 255; u8[o + 2] = (q >> 16) & 255; o += 3;
    }
  } else {
    for (let i = a; i < b; i++) for (let c = 0; c < nc; c++) { v.setFloat32(o, channels[c][i - a], true); o += 4; }
  }
  return o;
}
// Where the samples of a WAV are, from its first bytes (the header chunks; 64 kB is plenty): { fmt, nc, fs, bits, bps, data
// (byte offset), n (frames) }; fileSize bounds n for files whose data size field is wrong.
export function wavInfo(head, fileSize) {
  const v = new DataView(head.buffer, head.byteOffset, head.byteLength), id = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (id(0) !== 'RIFF' || id(8) !== 'WAVE') throw new Error('not a WAV file');
  let o = 12, fmt = null, nc = 0, fs = 0, bits = 0;
  while (o + 8 <= v.byteLength) {
    const cid = id(o), size = v.getUint32(o + 4, true);
    if (cid === 'fmt ') { fmt = v.getUint16(o + 8, true); nc = v.getUint16(o + 10, true); fs = v.getUint32(o + 12, true); bits = v.getUint16(o + 22, true); if (fmt === 0xfffe) fmt = v.getUint16(o + 32, true); }
    if (cid === 'data') { const bps = bits / 8; return { fmt, nc, fs, bits, bps, data: o + 8, n: Math.floor(Math.min(size, fileSize - o - 8) / (bps * nc)) }; }
    o += 8 + size + (size & 1);
  }
  throw new Error('no data chunk in the first part of the file');
}
// one sample of a WAV at byte p (the reader decodeWav always used)
export function wavSample(v, p, fmt, bits) {
  if (fmt === 3) return bits === 64 ? v.getFloat64(p, true) : v.getFloat32(p, true);
  if (bits === 16) return v.getInt16(p, true) / 32768;
  if (bits === 24) { let q = v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getUint8(p + 2) << 16); if (q & 0x800000) q -= 0x1000000; return q / 8388608; }
  if (bits === 32) return v.getInt32(p, true) / 2147483648;
  return (v.getUint8(p) - 128) / 128;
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
      for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { ch[c][i] = wavSample(v, p, fmt, bits); p += bps; }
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
