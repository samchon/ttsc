import type { RawDump } from "./structures/RawDump";
import type { RawEdge } from "./structures/RawEdge";
import type { RawNode } from "./structures/RawNode";
import type { ViewerLink } from "./structures/ViewerLink";
import type { ViewerNode } from "./structures/ViewerNode";
import type { ViewerPayload } from "./structures/ViewerPayload";

// Reduce a raw `ttscgraph dump` to the payload the bundled 3D viewer renders.
// The same pure transform is copied in
// website/src/components/graph/TtscWebsiteGraphReduce.ts and
// benchmarks/graph/src/TtscBenchmarkGraphReduce.ts, because neither consumer
// depends on this package and adding one would be a new build dependency for a
// browser bundle and a dependency-free benchmark. The copies are held together
// by tests/test-graph rather than by this comment. The CLI reduces in Node
// before serving, so the browser viewer only ever renders a ready
// `{ nodes, links }`.

function posix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Absolute POSIX, Windows drive, or UNC path; relative dumps skip rerooting. */
function isAbsolute(p: string): boolean {
  return /^(?:[A-Za-z]:)?\//.test(posix(p));
}

function directoryOf(file: string): string {
  const normalized = posix(file).replace(/\/+$/, "");
  const slash = normalized.lastIndexOf("/");
  return slash === 0 ? "/" : normalized.slice(0, slash);
}

function commonRoot(directories: string[]): string {
  let parts = posix(directories[0]!).split("/");
  for (const directory of directories.slice(1)) {
    const other = posix(directory).split("/");
    let i = 0;
    while (
      i < parts.length &&
      i < other.length &&
      legacyPathSegmentsEqual(parts, other, i)
    )
      i++;
    parts = parts.slice(0, i);
  }
  return parts.join("/");
}

function legacyPathSegmentsEqual(
  left: readonly string[],
  right: readonly string[],
  index: number,
): boolean {
  const leftVolume = windowsVolumeSegmentCount(left);
  const rightVolume = windowsVolumeSegmentCount(right);
  return leftVolume !== 0 && leftVolume === rightVolume && index < leftVolume
    ? left[index]!.toLowerCase() === right[index]!.toLowerCase()
    : left[index] === right[index];
}

function windowsVolumeSegmentCount(parts: readonly string[]): number {
  if (/^[A-Za-z]:$/.test(parts[0] ?? "")) return 1;
  return parts[0] === "" &&
    parts[1] === "" &&
    parts[2] !== undefined &&
    parts[2] !== "" &&
    parts[3] !== undefined &&
    parts[3] !== ""
    ? 4
    : 0;
}

function legacyPathIsWithin(candidate: string, root: string): boolean {
  const candidateParts = posix(candidate).split("/");
  const rootParts = posix(root).split("/");
  return (
    rootParts.length <= candidateParts.length &&
    rootParts.every((_, index) =>
      legacyPathSegmentsEqual(rootParts, candidateParts, index),
    )
  );
}

// A null root means the dump's paths are already project-relative (the current
// `ttscgraph dump` contract); they pass through structure-intact.
function relativize(abs: string, root: string | null): string {
  const a = posix(abs);
  if (root === null) return a;
  const normalizedRoot = posix(root);
  const r = normalizedRoot === "/" ? "/" : normalizedRoot.replace(/\/+$/, "");
  if (r && (r === "/" || legacyPathIsWithin(a, r)))
    return a.slice(r.length).replace(/^\/+/, "");
  const nm = a.lastIndexOf("node_modules/");
  // A package tail is a deliberate normalization: the same dependency reached
  // through two roots is one thing to look at.
  if (nm >= 0) return a.slice(nm);
  // Anything else keeps its whole path. Collapsing to the basename made the
  // projection non-injective, and node ids are rewritten with it, so two
  // declarations in two files could become one viewer node and an edge could
  // resolve back to the wrong end. A longer label is a cosmetic cost; a
  // collided id is a wrong picture.
  return a;
}

function rewriteId(id: string, root: string | null): string {
  const hash = graphNodeIdHash(id);
  if (hash < 0) return id;
  return (
    escapeGraphNodeIdPart(
      relativize(unescapeGraphNodeIdPart(id.slice(0, hash)), root),
    ) + id.slice(hash)
  );
}

function escapeGraphNodeIdPart(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("#", "\\#");
}

function unescapeGraphNodeIdPart(value: string): string {
  let result = "";
  for (let index = 0; index < value.length; index++) {
    const next = value[index + 1];
    if (value[index] === "\\" && next !== undefined) {
      if (next === "#" || (next === "\\" && !legacyUNCStart(value, index))) {
        result += next;
        index++;
        continue;
      }
    }
    result += value[index];
  }
  return result;
}

function legacyUNCStart(value: string, index: number): boolean {
  return (
    index === 0 && value.length > 2 && value[2] !== "\\" && value[2] !== "#"
  );
}

function graphNodeIdHash(id: string): number {
  for (let index = 0; index < id.length; index++) {
    if (id[index] !== "#") continue;
    let slashes = 0;
    for (let slash = index - 1; slash >= 0 && id[slash] === "\\"; slash--)
      slashes++;
    if (slashes % 2 === 0) return index;
  }
  return -1;
}

function degreeOf(
  nodes: { id: string }[],
  edges: { from: string; to: string }[],
): Map<string, number> {
  const degree = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {
    if (degree.has(e.from)) degree.set(e.from, degree.get(e.from)! + 1);
    if (degree.has(e.to)) degree.set(e.to, degree.get(e.to)! + 1);
  }
  return degree;
}

/**
 * Collapse every wire kind `ttscgraph dump` emits into the display families the
 * viewer colors and its legend names. An unknown kind passes through and
 * renders with the fallback color.
 *
 * The map has to be total over what a dump can carry. `exports` was missing and
 * therefore drawn in the fallback color under no legend entry and, on the
 * website, under no filter row — visible, unnamed, and unfilterable. The two
 * kinds `TtscGraphEdgeKind` declares beyond this map cannot reach a dump:
 * `contains` is synthesized by the TypeScript memory layer and `dispatches` is
 * trace-only.
 */
const DISPLAY_KIND: Record<string, string> = {
  calls: "value-call",
  instantiates: "value-call",
  renders: "value-call",
  accesses: "value-call",
  type_ref: "type-ref",
  doc_ref: "doc-ref",
  extends: "heritage",
  implements: "heritage",
  overrides: "heritage",
  exports: "exports",
};

function displayKind(kind: string): string {
  return Object.hasOwn(DISPLAY_KIND, kind) ? DISPLAY_KIND[kind]! : kind;
}

/**
 * Project a dump into a connected viewer graph, retaining high-degree nodes.
 *
 * Current portable coordinates retain their spelling. Legacy absolute paths are
 * rerooted together, and node ids and edge endpoints use the same rewrite.
 * Boundary and cap counters explain selection; isolated nodes are not drawn.
 *
 * @evidence contracts/common.md#principled-implementation Boundary selection precedes induced-edge filtering and degree ranking; final edge membership and matching identity rewrites preserve the displayed subgraph.
 * @evidence contracts/common.md#clear-and-simple-design Pure projection separates path/identity codec, degree calculation and display-family mapping through private helpers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Paths outside the common root keep identity rather than collapse to basename; filters use producer flags and general kinds without fixture lists.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains legacy/current coordinates and selection losses; DTO members document identity, degree and each counter.
 * @evidence contracts/performance.md#efficient-algorithms Node/edge scans and degree maps cost O(N+E); degree selection sorts at most N nodes, adding O(N log N), with temporary maps/arrays proportional to the input.
 * @evidence contracts/performance.md#reuse-equivalent-work Within one projection, indexed live/kept id sets and degree maps serve multiple filters; callers share the resulting payload across render requests rather than repeat reduction.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Temporary arrays and indexes become unreachable after return; the caller owns only selected DTO arrays and counts, with selected populations bounded by maxNodes and induced edges.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation rewrites path strings as text (separators and common root); it never opens, stats or resolves them.
 */
export function reduce(
  raw: RawDump,
  {
    maxNodes = 1200,
    keepExternal = false,
    keepIgnored = false,
  }: {
    maxNodes?: number;
    keepExternal?: boolean;
    keepIgnored?: boolean;
  } = {},
): ViewerPayload {
  // Drop external boundary leaves and git-ignored generated code (a Prisma
  // client and the like, tagged `ignored` by the dump) so the authored graph is
  // not buried under codegen. The cap is by degree, and generated clients are
  // large and densely connected, so leaving them in does not merely add noise:
  // they outrank authored code for the surviving slots.
  //
  // One pass over raw.nodes classifies boundary membership, collects absolute
  // project directories for legacy rerooting, and counts dropped nodes. Each
  // counter reports what its own filter dropped, and reports zero when that
  // filter was turned off. The two are disjoint: a node that is both is counted
  // as external, unless external nodes are kept.
  const keptByBoundary: RawNode[] = [];
  const liveIds = new Set<string>();
  let reroot: boolean | undefined;
  const absoluteProjectDirs: string[] = [];
  let droppedExternal = 0;
  let droppedIgnored = 0;
  for (let i = 0; i < raw.nodes.length; i++) {
    const n = raw.nodes[i]!;
    if (!n.external && !n.ignored) {
      // Reroot only absolute paths (the legacy dump contract); a current dump's
      // paths are already project-relative and keep their structure as-is.
      // A dump may mix path forms from one valid project: in-project sources
      // are relative, package sources carry a node_modules tail, and other
      // out-of-project sources stay absolute. Mixing those into one common
      // root yields the empty string, so only absolute directories vote.
      if (reroot === undefined) reroot = isAbsolute(n.file);
      if (reroot && isAbsolute(n.file))
        absoluteProjectDirs.push(directoryOf(n.file));
    }
    if (n.external) {
      if (!keepExternal) {
        droppedExternal++;
        continue;
      }
      if (n.ignored && !keepIgnored) {
        droppedIgnored++;
        continue;
      }
    } else if (n.ignored && !keepIgnored) {
      droppedIgnored++;
      continue;
    }
    keptByBoundary.push(n);
    liveIds.add(n.id);
  }
  const root = reroot ? commonRoot(absoluteProjectDirs) : null;

  const liveEdges = raw.edges.filter(
    (e) => liveIds.has(e.from) && liveIds.has(e.to),
  );

  const degree = degreeOf(keptByBoundary, liveEdges);
  let kept = keptByBoundary;
  let droppedByCap = 0;
  if (kept.length > maxNodes) {
    kept = [...kept]
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
      .slice(0, maxNodes);
    droppedByCap = keptByBoundary.length - kept.length;
  }

  const keptIds = new Set(kept.map((n) => n.id));
  const edges = liveEdges.filter(
    (e) => keptIds.has(e.from) && keptIds.has(e.to),
  );
  const finalDegree = degreeOf(kept, edges);

  const nodes: ViewerNode[] = [];
  const nodeIds = new Set<string>();
  for (const n of kept) {
    const deg = finalDegree.get(n.id) ?? 0;
    if (deg <= 0) continue;
    const id = rewriteId(n.id, root);
    nodes.push({
      id,
      name: n.name,
      kind: n.kind,
      file: relativize(n.file, root),
      degree: deg,
    });
    nodeIds.add(id);
  }

  const links: ViewerLink[] = [];
  for (const e of edges) {
    const source = rewriteId(e.from, root);
    const target = rewriteId(e.to, root);
    if (nodeIds.has(source) && nodeIds.has(target)) {
      links.push({ source, target, kind: displayKind(e.kind) });
    }
  }

  return {
    project: raw.project ?? "",
    counts: {
      rawNodes: raw.nodes.length,
      rawEdges: raw.edges.length,
      nodes: nodes.length,
      links: links.length,
      droppedExternal,
      droppedIgnored,
      droppedByCap,
    },
    nodes,
    links,
  };
}
