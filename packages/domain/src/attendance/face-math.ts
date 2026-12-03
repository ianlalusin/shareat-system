/**
 * Face-embedding arithmetic. T-659 S1. A DB-free LEAF: plain vector maths, no model, no network, no LLM.
 *
 * The match is COSINE SIMILARITY between two embeddings the on-device model produced (`@vladmandic/human`, S2). It is the whole of "does this selfie look
 * like that enrolled face" on the server: a dot product over two norms. Nothing here decides a threshold; the caller reads
 * `attendance.face_match_threshold` through the business-rules door and passes the number in.
 */

/** The embedding length of the on-device model. The DB CHECK says the same number (a test pins both). */
export const EMBEDDING_DIM = 1024;

/** True for an array of exactly `EMBEDDING_DIM` finite numbers that is not all zeros. */
export function isValidEmbedding(v: unknown): v is number[] {
  if (!Array.isArray(v) || v.length !== EMBEDDING_DIM) return false;
  let nonZero = false;
  for (const x of v) {
    if (typeof x !== 'number' || !Number.isFinite(x)) return false;
    if (x !== 0) nonZero = true;
  }
  return nonZero;
}

/** Cosine similarity in [-1, 1]. Both vectors must be valid embeddings (the caller checks); a zero vector would divide by zero. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) throw new RangeError(`cosineSimilarity: lengths differ (${a.length} vs ${b.length})`);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  if (denom === 0) throw new RangeError('cosineSimilarity: a zero vector has no direction');
  return Math.max(-1, Math.min(1, dot / denom));
}

/** A similarity as the 5-decimal string the `best_score numeric(6,5)` column stores. */
export function scoreText(similarity: number): string {
  return similarity.toFixed(5);
}
