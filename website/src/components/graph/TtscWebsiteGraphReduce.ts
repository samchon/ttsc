// Browser-side port of benchmarks/graph/src/TtscBenchmarkGraphReduce.ts
// `TtscBenchmarkGraphReduce.reduce()`, so the
// 3D viewer can take a raw `@ttsc/graph` dump (what `ttscgraph dump` prints) and
// turn it into the render payload without any server. Keep in sync with that
// file; both are the same pure transform.
import type { ITtscWebsiteGraphViewer } from "../../structures/ITtscWebsiteGraphViewer";

type RawNode = ITtscWebsiteGraphViewer.RawNode;
type RawDump = ITtscWebsiteGraphViewer.RawDump;
type ViewerNode = ITtscWebsiteGraphViewer.Node;
type ViewerLink = ITtscWebsiteGraphViewer.Link;
type ViewerPayload = ITtscWebsiteGraphViewer.Payload;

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

/** Longest shared prefix of POSIX-normalized directories. */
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

/**
 * Make an absolute path project-relative. A path outside the project keeps the
 * part from its last node_modules/ segment, and without one it stays whole. A
 * null root means the dump's paths are already project-relative (the current
 * `ttscgraph dump` contract), so they pass through with their structure
 * intact.
 */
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

/**
 * A node id quotes `#` and `\\` inside its `<path>#<name>:<kind>` components.
 * Rewrite only the decoded path so ids stay stable keys and every edge endpoint
 * (also an id) relativizes identically.
 */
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
 * Reduce a raw dump to the viewer payload: relativized, external-free, capped
 * to the highest-degree nodes, with orphans pruned.
 */
function reduce(
  raw: RawDump,
  {
    maxNodes = 1000,
    keepExternal = false,
    keepIgnored = false,
  }: ITtscWebsiteGraphViewer.ReduceOptions = {},
): ViewerPayload {
  // Drop external boundary leaves and git-ignored generated code (a Prisma
  // client and the like, tagged `ignored` by the dump) so the authored graph is
  // not buried under codegen.
  //
  // One pass over raw.nodes classifies boundary membership, collects absolute
  // project directories for legacy rerooting, and counts dropped nodes. Each
  // counter reports what its own filter dropped, and reports zero when that
  // filter was turned off. The two are disjoint: a node that is both is counted
  // as external, unless external nodes are kept.
  const keptBoundary: RawNode[] = [];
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
    keptBoundary.push(n);
    liveIds.add(n.id);
  }
  const root = reroot ? commonRoot(absoluteProjectDirs) : null;

  const liveEdges = raw.edges.filter(
    (e) => liveIds.has(e.from) && liveIds.has(e.to),
  );

  const degree = degreeOf(keptBoundary, liveEdges);
  let kept = keptBoundary;
  let droppedByCap = 0;
  if (kept.length > maxNodes) {
    kept = [...kept]
      .sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0))
      .slice(0, maxNodes);
    droppedByCap = keptBoundary.length - kept.length;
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
      external: n.external === true,
      ignored: n.ignored === true,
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
    schemaVersion: 1,
    project: raw.project ?? "",
    provenance: raw.provenance ?? "checker-resolved",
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A `ttscgraph dump`: `{ nodes: [...], edges: [{from,to,kind}] }`. */
function isRawDump(json: unknown): json is RawDump {
  return (
    isObject(json) && Array.isArray(json.nodes) && Array.isArray(json.edges)
  );
}

/**
 * An already-reduced viewer payload: `{ nodes: [...], links: [{source,target}]
 * }`.
 */
function isViewerPayload(json: unknown): json is ViewerPayload {
  return (
    isObject(json) && Array.isArray(json.nodes) && Array.isArray(json.links)
  );
}

/** Accept either shape (a `ttscgraph dump` raw graph or a pre-reduced payload). */
function toViewerPayload(
  json: unknown,
  opts?: { maxNodes?: number },
): ViewerPayload | null {
  if (isViewerPayload(json)) return json;
  if (isRawDump(json)) return reduce(json, opts);
  return null;
}

const TtscWebsiteGraphReduce = {
  isRawDump,
  isViewerPayload,
  reduce,
  toViewerPayload,
};

export default TtscWebsiteGraphReduce;
