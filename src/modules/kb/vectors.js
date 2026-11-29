/** Embedding storage (Float32 BLOBs), cosine similarity and Reciprocal Rank Fusion. */

export function toBlob(vec) {
  const f = vec instanceof Float32Array ? vec : Float32Array.from(vec);
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength);
}

export function fromBlob(buf) {
  if (!buf) return null;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  // Copy into an aligned buffer (mysql2 buffers may not be 4-byte aligned).
  const copy = new Uint8Array(b.length);
  copy.set(b);
  return new Float32Array(copy.buffer);
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/**
 * Reciprocal Rank Fusion of several ranked lists of ids.
 * @param {Array<string[]>} rankings
 * @param {{k?: number, weights?: number[]}} [opts]
 * @returns {Map<string, number>} id → fused score
 */
export function rrf(rankings, { k = 60, weights = [] } = {}) {
  const scores = new Map();
  rankings.forEach((list, li) => {
    const w = weights[li] ?? 1;
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + w / (k + rank + 1)));
  });
  return scores;
}
