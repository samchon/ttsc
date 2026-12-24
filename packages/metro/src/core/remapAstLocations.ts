import path from "node:path";
import { createFilesystemPathIdentityContext } from "ttsc/path-identity";

/**
 * Move every source location in an upstream transformer's AST from the ttsc
 * transformed text back to the text the module's author wrote
 * (samchon/ttsc#1392).
 *
 * Metro's Babel transformer contract returns an AST, never a map, and Metro
 * builds the module's source map from that AST's `loc` positions against the
 * file it read. The upstream transformer parsed the ttsc transformed text, so
 * without this pass every position after the first change points at the
 * reprinted lines: breakpoints, stack traces, and the error overlay would all
 * be off. Each node's `loc` start and end are looked up in `map` with the usual
 * greatest-lower-bound rule. A node whose start has no mapping into `file`,
 * such as generated code, loses its `loc`, which Babel treats as a synthesized
 * node, so it takes the mapping of the code around it.
 *
 * Babel locations have one-based lines and zero-based UTF-16 columns; source
 * map segments have zero-based lines and columns. The map points from generated
 * text to the authored file. Missing or reversed mapped ends clamp to the
 * mapped start. Traversal tracks visited objects and mutates only AST
 * locations. Absolute sources are compared by filesystem identity within this
 * call, so links and actual directory case capabilities determine the owning
 * source.
 *
 * @param ast The upstream transformer's AST, rewritten in place.
 * @param map The adapter's map from the transformed text to `file`, with
 *   absolute `sources`.
 * @param file Absolute path of the module.
 * @evidence contracts/common.md#principled-implementation
 *   The adapter consumes its own source-map VLQ segments using
 *   greatest-lower-bound lookup, then updates the upstream-owned AST through
 *   Metro's returned-AST extension boundary. Iterative traversal tracks
 *   visited objects to handle shared/cyclic AST references. Unmapped starts
 *   lose loc and invalid ends clamp to the mapped start rather than
 *   manufacturing authored positions.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Mapping decoding, position lookup and object traversal remain distinct
 *   steps; the traversal owns AST mutation and the local lookup owns coordinate
 *   conversion without adding a second Babel parser.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Mapping decoding is linear in encoded bytes. A visited Set walks each
 *   AST object once; each endpoint uses binary search on its generated line's
 *   segments. Temporary storage follows decoded segments and reachable AST
 *   objects, and the iterative stack avoids call-depth dependence on the AST.
 *   A source spelled like the module is found by text alone. Otherwise source
 *   identity resolution is shared within this call; missing sources can
 *   additionally require ancestor and directory-capability observations.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This call mutates one returned AST using that delivery's map; it owns no
 *   shared cache and repeated calls would remap already moved coordinates.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The caller owns the AST. Local decoded lines and traversal state end with
 *   the call; no handle or cross-delivery state is retained.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No Babel methods or compiler internals are patched.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Equal native spellings name one file. Every other pair of an absolute map
 *   source and the delivered file is compared by the shared
 *   filesystem-identity context, using physical spelling and actual directory
 *   case capabilities. Source coordinates remain line/column values independent
 *   of native newline spelling; OS names do not fold distinct filenames.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains map direction, in-place mutation, coordinate
 *   indexing and generated/unmapped locations. Checked against the
 *   documentation skill: separate paragraphs state the contract and why its
 *   nonobvious boundary matters; field comments retain their own useful
 *   facts.
 */
export function remapAstLocations(
  ast: unknown,
  map: { mappings: string; sources: readonly string[] },
  file: string,
): void {
  const own = findOwnSource(map.sources, file);
  if (own < 0) {
    return;
  }
  const lines = decodeSegments(map.mappings);
  const locate = (
    position: unknown,
  ): { column: number; line: number } | undefined => {
    if (typeof position !== "object" || position === null) return undefined;
    const { column, line } = position as { column?: unknown; line?: unknown };
    if (typeof line !== "number" || typeof column !== "number") {
      return undefined;
    }
    const segments = lines[line - 1];
    if (segments === undefined) return undefined;
    let low = 0;
    let high = segments.length - 1;
    let found: Segment | undefined;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const segment = segments[middle]!;
      if (segment.generatedColumn <= column) {
        found = segment;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found === undefined || found.source !== own
      ? undefined
      : { column: found.column, line: found.line + 1 };
  };

  const visited = new Set<object>();
  const pending: object[] =
    typeof ast === "object" && ast !== null ? [ast] : [];
  while (pending.length !== 0) {
    const value = pending.pop()!;
    if (visited.has(value)) {
      continue;
    }
    visited.add(value);
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const entry = value[i];
        if (typeof entry === "object" && entry !== null) pending.push(entry);
      }
      continue;
    }
    const node = value as Record<string, unknown>;
    for (const key in node) {
      if (key === "loc" || !Object.prototype.hasOwnProperty.call(node, key)) {
        continue;
      }
      const child = node[key];
      if (typeof child === "object" && child !== null) pending.push(child);
    }
    const loc = node.loc;
    if (typeof loc !== "object" || loc === null) continue;
    const { end, start } = loc as { end?: unknown; start?: unknown };
    const mappedStart = locate(start);
    if (mappedStart === undefined) {
      node.loc = null;
      continue;
    }
    const mappedEnd = locate(end);
    node.loc = {
      ...loc,
      end:
        mappedEnd === undefined ||
        mappedEnd.line < mappedStart.line ||
        (mappedEnd.line === mappedStart.line &&
          mappedEnd.column < mappedStart.column)
          ? mappedStart
          : mappedEnd,
      start: mappedStart,
    };
  }
}

/**
 * Index of `file` in the map's absolute `sources`, or `-1`.
 *
 * One spelling names one file, so only a map that spells the module another way
 * has to ask the filesystem.
 */
function findOwnSource(sources: readonly string[], file: string): number {
  const spelled = path.resolve(file);
  const same = sources.findIndex((source) => path.resolve(source) === spelled);
  if (same >= 0) return same;
  const identities = createFilesystemPathIdentityContext({
    throwOnRealpathError: false,
  });
  const key = identities.resolve(file).key;
  return sources.findIndex((source) => identities.resolve(source).key === key);
}

/** One decoded mapping on a generated line. */
interface Segment {
  /** Zero-based generated column. */
  generatedColumn: number;

  /** Index into the map's `sources`, or `-1` for an unmapped segment. */
  source: number;

  /** Zero-based source line. */
  line: number;

  /** Zero-based source column. */
  column: number;
}

const VLQ_DECODE: Int8Array = (() => {
  const table = new Int8Array(128).fill(-1);
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alphabet.length; i++) {
    table[alphabet.charCodeAt(i)] = i;
  }
  return table;
})();

/**
 * Decode `mappings` into its segments per generated line, in column order.
 * Segments of every source are kept, and a segment with no source position is
 * kept with source `-1`, so a lookup that lands on either reports no position
 * instead of reaching past it to an earlier mapping.
 */
function decodeSegments(mappings: string): Segment[][] {
  const lines: Segment[][] = [];
  let segments: Segment[] = [];
  let generatedColumn = 0;
  let source = 0;
  let line = 0;
  let column = 0;
  let hasEncodedChar = false;
  let fieldCount = 0;
  let field0 = 0;
  let field1 = 0;
  let field2 = 0;
  let field3 = 0;
  let value = 0;
  let shift = 0;

  const finishSegment = (): void => {
    if (!hasEncodedChar) return;
    generatedColumn += fieldCount > 0 ? field0 : 0;
    if (fieldCount < 4) {
      segments.push({ column: 0, generatedColumn, line: 0, source: -1 });
    } else {
      source += field1;
      line += field2;
      column += field3;
      segments.push({ column, generatedColumn, line, source });
    }
    hasEncodedChar = false;
    fieldCount = 0;
    value = 0;
    shift = 0;
  };

  for (let i = 0; i < mappings.length; i++) {
    const code = mappings.charCodeAt(i);
    if (code === 59 /* ; */) {
      finishSegment();
      lines.push(segments);
      segments = [];
      generatedColumn = 0;
      continue;
    }
    if (code === 44 /* , */) {
      finishSegment();
      continue;
    }
    const digit = code < 128 ? VLQ_DECODE[code]! : -1;
    if (digit < 0) return lines;
    hasEncodedChar = true;
    value += (digit & 31) << shift;
    if ((digit & 32) !== 0) {
      shift += 5;
      continue;
    }
    const decoded = (value & 1) !== 0 ? -(value >>> 1) : value >>> 1;
    if (fieldCount === 0) field0 = decoded;
    else if (fieldCount === 1) field1 = decoded;
    else if (fieldCount === 2) field2 = decoded;
    else if (fieldCount === 3) field3 = decoded;
    fieldCount++;
    value = 0;
    shift = 0;
  }
  finishSegment();
  lines.push(segments);
  return lines;
}
