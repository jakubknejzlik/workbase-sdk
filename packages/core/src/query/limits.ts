/** ADR 0001 Amendment 1; RFC 0003 findings 9–10. Staging measurement follows in task 5. */
export const QUERY_LIMITS = Object.freeze({
  // Bound skipped root rows per request; deeper traversal should use cursors.
  root: 100, maxOffset: 10_000, children: 20, relationDepth: 2, filterDepth: 8, nodes: 400,
  relations: 8, exists: 16, fieldRows: 100_000, parents: 100,
  levelRows: 2_000, rows: 5_000, statements: 16, bindings: 100,
  tableReferences: 64, sqlLength: 64_000, inputBytes: 64_000, cursorBytes: 8_000,
})
// relations, exists, fieldRows and nodes bound one statement (the page with its
// includes, or one count). View counts share this multiple of them per request.
// Not part of QUERY_LIMITS: /schema publishes those as client input limits.
export const QUERY_REQUEST_FACTOR = 4
export interface QueryCost { expressionSources?: number; statements: number; depth: number; relations: number; fieldRows: number; exists: number; nodes: number }
