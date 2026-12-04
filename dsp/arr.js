// Full-length sample arrays for the block renderer (pro review PRO-12, 2026-12-03).
// Every full-length pass of the engine (filters, compressors, clipper, limiter, meters) works through these arrays in
// blocks of ctx.BL samples and carries its state – filter memory, envelopes, look-ahead windows, running sums – from one
// block to the next. A song held in memory is one block (BL = Infinity: the loops are the ones the engine always had); an
// hour-long file keeps its arrays in one scratch file on disk (OPFS in the browser, a temp file in Node) and needs only a
// few blocks in memory. The arithmetic is the same in both cases, so the output is bit-identical.
//   ctx = { BL, alloc(n, zero) }   memCtx(): in memory · diskCtx(io): io = { read(u8, at), write(u8, at) } on one file

// in memory: read() returns a view, so in-place work needs no copy (write() of that view is a no-op)
export class MemArr {
  constructor(a) { this.a = typeof a === 'number' ? new Float32Array(a) : a; this.n = this.a.length; }
  read(s, e) { return this.a.subarray(s, e); }
  buf(s, e) { return this.a.subarray(s, e); }        // a buffer to fill for [s, e) (no read needed)
  write(s, v) { if (v.buffer !== this.a.buffer) this.a.set(v, s); }
  free() {}
}
// a window [start, start + n) of another array (trimmed silence)
export class SubArr {
  constructor(p, start, n) { this.p = p; this.o = start; this.n = n; }
  read(s, e) { return this.p.read(this.o + s, this.o + e); }
  buf(s, e) { return this.p.buf(this.o + s, this.o + e); }
  write(s, v) { this.p.write(this.o + s, v); }
  free() {}
}
// on disk: a region of the scratch file; read() returns a copy, write() stores it
class DiskArr {
  constructor(heap, off, n) { this.h = heap; this.off = off; this.n = n; }
  read(s, e) { const v = new Float32Array(e - s); if (e > s) this.h.io.read(new Uint8Array(v.buffer), this.off + 4 * s); return v; }
  buf(s, e) { return new Float32Array(e - s); }
  write(s, v) { if (v.length) this.h.io.write(new Uint8Array(v.buffer, v.byteOffset, v.byteLength), this.off + 4 * s); }
  free() { if (this.h) { this.h.release(this.off, 4 * this.n); this.h = null; } }
}
// first-fit allocator over one scratch file: regions are reused when freed, the file grows only when nothing fits
export class Heap {
  constructor(io) { this.io = io; this.end = 0; this.holes = []; this.peak = 0; this.live = 0; }
  alloc(n, zero = false) {
    const bytes = 4 * n; let off = -1;
    for (let i = 0; i < this.holes.length; i++) { const h = this.holes[i]; if (h.size >= bytes) { off = h.off; h.off += bytes; h.size -= bytes; if (!h.size) this.holes.splice(i, 1); break; } }
    if (off < 0) { off = this.end; this.end += bytes; }
    this.live += bytes; if (this.end > this.peak) this.peak = this.end;
    const a = new DiskArr(this, off, n);
    if (zero) { const z = new Float32Array(Math.min(n, 1 << 18)); for (let s = 0; s < n; s += z.length) a.write(s, s + z.length <= n ? z : z.subarray(0, n - s)); }
    return a;
  }
  release(off, size) {
    this.live -= size;
    this.holes.push({ off, size }); this.holes.sort((a, b) => a.off - b.off);
    const m = []; for (const h of this.holes) { const l = m[m.length - 1]; if (l && l.off + l.size === h.off) l.size += h.size; else m.push({ ...h }); }
    // a hole at the end of the file shrinks the file instead
    const l = m[m.length - 1]; if (l && l.off + l.size === this.end) { this.end = l.off; m.pop(); }
    this.holes = m;
  }
}

export const memCtx = () => ({ BL: Infinity, alloc: n => new MemArr(n), mem: true });
export const diskCtx = (io, BL = 1 << 20) => { const heap = new Heap(io); return { BL, alloc: (n, zero) => heap.alloc(n, zero), heap, mem: false }; };
// wrap plain Float32Arrays (the in-memory API of the engine) as arrays of the renderer
export const asArr = chs => chs.map(x => (x instanceof Float32Array ? new MemArr(x) : x));
// the whole array as one Float32Array (in memory: the array itself)
export const wholeOf = A => (A instanceof MemArr ? A.a : A.read(0, A.n));
