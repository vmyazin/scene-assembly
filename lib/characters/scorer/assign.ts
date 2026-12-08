/**
 * Which face in a frame belongs to which character. Pure.
 *
 * Each character gets its best-matching face, and each face is given out once:
 * two characters can never both claim the same face. The best pair in the
 * whole frame is settled first, so a strong match is never traded away to make
 * a weak one slightly better.
 */

export interface FaceAssignment {
  /** Index into the cast. */
  member: number;
  /** Index into the frame's faces. */
  face: number;
  cosine: number;
}

/**
 * `similarity[member][face]` is the raw cosine of that character's master to
 * that face. Returns at most one face per character and one character per
 * face; a character is left out when the frame has fewer faces than the cast.
 */
export function assignFaces(similarity: readonly (readonly number[])[]): FaceAssignment[] {
  const pairs: FaceAssignment[] = [];
  similarity.forEach((row, member) => {
    row.forEach((cosine, face) => {
      if (Number.isFinite(cosine)) pairs.push({ member, face, cosine });
    });
  });
  // Ties keep cast order, then face order, so the outcome never depends on sort stability.
  pairs.sort((a, b) => b.cosine - a.cosine || a.member - b.member || a.face - b.face);
  const members = new Set<number>();
  const faces = new Set<number>();
  const assigned: FaceAssignment[] = [];
  for (const pair of pairs) {
    if (members.has(pair.member) || faces.has(pair.face)) continue;
    members.add(pair.member);
    faces.add(pair.face);
    assigned.push(pair);
  }
  return assigned.sort((a, b) => a.member - b.member);
}
