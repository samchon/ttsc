import path from "node:path";

import { TsconfigReadTransaction } from "./TsconfigReadTransaction";
import { extendsSpecifiers } from "./extendsSpecifiers";

/**
 * Capture every config source independently of which option declares a value.
 *
 * Relative extends keeps the config's lexical anchor. Physical identity is used
 * only for branch-cycle detection; separate aliases can resolve different
 * bases. An unreadable or unparseable source has null content and cannot prove
 * a config.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Each source is read at its declared spelling, and relative bases resolve
 *   there like the compiler. A physical ancestor set terminates cycles while
 *   independent aliases retain their different relative-resolution contexts.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This traversal owns source observation and delegates extends grammar and
 *   resolution; the caller owns ordering and comparison of the resulting map.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node resolve/readFile preserve the native lexical config anchor. Realpath
 *   is only a physical cycle observation; package resolution remains with the
 *   host resolver instead of reconstructing platform-dependent install paths.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Missing candidates retain explicit null observations rather than fabricated
 *   complete graph entries; no option-specific early stop drops unrelated bases.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain lexical anchoring, cycle identity and unavailable
 *   content, rather than presenting a null observation as successful parsing.
 * @evidence contracts/performance.md#efficient-algorithms
 *   The lexical output map stops repeat source reads and physical branch
 *   ancestry cuts cycles. Native resolution/parsing follows sources, graph
 *   edges and source bytes; copied ancestor sets cost the sum of visited depths.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The output map is shared across the extends chain, and an optional
 *   `TsconfigReadTransaction` shares raw source bytes, physical cycle identities
 *   and resolved `extends` edges with other views read in the same transaction.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The ancestor set is local to each call, and the output map is handed to
 *   the caller.
 */
export function collectTsconfigSourceSnapshot(
  tsconfig: string,
  seen: Set<string>,
  output: Map<string, string | null>,
  configs: TsconfigReadTransaction = new TsconfigReadTransaction(),
): void {
  const resolved = path.resolve(tsconfig);
  if (output.has(resolved)) return;
  const canonical = configs.canonicalPath(resolved);
  if (seen.has(canonical)) return;
  const ancestors = new Set([...seen, canonical]);

  const { contents, parsed } = configs.readSource(resolved);
  output.set(resolved, contents);
  if (parsed === null) return;

  for (const specifier of extendsSpecifiers(
    (parsed as { extends?: unknown }).extends,
  )) {
    const edge = configs.resolveEdge(resolved, specifier);
    if (edge.file !== null) {
      collectTsconfigSourceSnapshot(edge.file, ancestors, output, configs);
      continue;
    }
    for (const candidate of edge.candidates) {
      if (!output.has(candidate)) output.set(candidate, null);
    }
  }
}
