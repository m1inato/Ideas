/**
 * Does a commit reference stored on a node (full or abbreviated hash) point at this commit?
 * Abbreviated hashes are only trusted from 7 characters on — git may print longer `%h`
 * values in large repositories, so never compare fixed-length prefixes.
 */
export function commitMatches(nodeCommit: string | undefined, fullHash: string): boolean {
  if (!nodeCommit || nodeCommit.length < 7 || !fullHash) return false
  return fullHash.toLowerCase().startsWith(nodeCommit.toLowerCase())
}

export function isCommitHash(value: string): boolean {
  return /^[0-9a-f]{4,64}$/i.test(value)
}
