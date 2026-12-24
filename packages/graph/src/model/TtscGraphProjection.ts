import { ITtscGraphDump } from "../structures/ITtscGraphDump";
import { ITtscGraphEdge } from "../structures/ITtscGraphEdge";
import { ITtscGraphEvidence } from "../structures/ITtscGraphEvidence";
import { ITtscGraphNode } from "../structures/ITtscGraphNode";
import { ITtscGraphSpan } from "../structures/ITtscGraphSpan";
import { isArtifactNodeKind } from "../structures/TtscGraphArtifactNodeKind";
import { TtscGraphLayeredMap } from "./TtscGraphLayeredMap";
import { ttscGraphNodeIdPath } from "./TtscGraphNodeId";
import { TtscGraphOrder } from "./TtscGraphOrder";
import { TtscGraphReadonly } from "./TtscGraphReadonly";
import { TtscGraphRows } from "./TtscGraphRows";
import type { TtscGraphShardStore } from "./TtscGraphShardStore";
import { copyGraphSnapshot } from "./copyGraphSnapshot";

/**
 * Immutable structural projection components for validated resident facts.
 *
 * Node refinement and containment depend on all declarations in the same file;
 * export reanchoring depends on the source node's module declaration. Grouping
 * both raw nodes and source-owned edges by that file captures these
 * dependencies, including metadata/artifact nodes sharing it. A delta names the
 * files it touches, and a projected fact knows its place in the generation, so
 * advancing by one costs those files. Without one, create compares every file,
 * and changed global metadata invalidates all components.
 *
 * @evidence contracts/common.md#principled-implementation Frozen raw reference sequences prove unchanged component inputs; all same-file declarations and source edges participate, so lexical collisions, module folding and artifact parents cannot borrow stale derived facts.
 * @evidence contracts/common.md#clear-and-simple-design Full synthesis remains one implementation used by cold construction and invalidated components; create owns dependency partitioning and immutable component reuse.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The store still validates the complete generation first. No content witness, owner or raw edge is skipped to obtain reuse, and public DTOs are never frozen by borrowing.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains actual synthesis dependencies, metadata invalidation and generation ordering rather than claiming universally delta-only work.
 * @evidence contracts/performance.md#efficient-algorithms create groups, compares and orders all raw references; advance works on the delta's own files. Only changed file components synthesize and freeze outer records; the nested facts stay the store's own. Reference arrays/maps remain linear in generation size.
 * @evidence contracts/performance.md#reuse-equivalent-work Equal frozen node/edge sequences and equal project/config/producer/capability/universe metadata retain the component. Cross-file edge changes invalidate their owning component; target absence remains a store validation error.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Returned state retains only current file components and generation arrays; deleted components are omitted and no previous State reference is stored.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory fact coordinates and reference identity select reuse; no native filesystem or process operation runs here.
 */
export namespace TtscGraphProjection {
  /**
   * Current projection and the inputs qualifying each immutable component.
   *
   * @evidence contracts/common.md#principled-implementation The metadata witness and complete raw reference sequences distinguish reusable components from invalidated ones; the dump names the projected generation and the output rows preserve global order.
   * @evidence contracts/common.md#clear-and-simple-design One current state groups dependency witnesses and projected output; it contains no previous-state link.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Component validity is established by create after store validation rather than assumed from a file name.
   * @evidence contracts/common.md#meaningful-documentation The headline describes the dependency witness; member comments distinguish its coordinates and ordered outputs.
   * @evidenceExclude contracts/performance.md#efficient-algorithms State describes data; create owns scanning and synthesis.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work State carries witnesses; create decides whether they qualify reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources State owns no lifecycle operation; its model and session control lifetime.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory data only, without native coordinates being opened or resolved.
   */
  export interface State {
    /** Project, build-universe and producer authority for these components. */
    readonly metadata: Metadata;

    /** The projected generation, by which advance recognizes its base. */
    readonly dump: TtscGraphReadonly<ITtscGraphDump>;

    /** Complete same-file synthesis inputs and their projected immutable facts. */
    readonly components: TtscGraphLayeredMap<string, Component>;

    /** Non-module declarations followed by file containers in full-model order. */
    readonly nodes: TtscGraphRows<TtscGraphReadonly<ITtscGraphNode>>;

    /** Original relation order followed by synthesized ownership relations. */
    readonly edges: TtscGraphRows<TtscGraphReadonly<ITtscGraphEdge>>;
  }

  /**
   * Detach a caller's full dump before exposing synthesized immutable facts.
   *
   * Synthesis borrows nested facts synchronously and changes only new outer
   * records. Final recursive copying detaches those facts before freezing or
   * exposing the result, because a caller can still change its dump. The rows
   * of the resident store are frozen, so create and advance share them
   * instead.
   *
   * @evidence contracts/common.md#principled-implementation Readonly borrowed synthesis inputs preserve caller ownership; only fresh outer records change, and final recursive copying isolates every nested record before freezing and publication.
   * @evidence contracts/common.md#clear-and-simple-design Cold models and invalidated components use the same synthesis implementation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Native export relations remain authoritative and no caller-owned DTO is frozen in place.
   * @evidence contracts/common.md#meaningful-documentation Native prose states caller ownership, synchronous borrowing, construction-local changes and the final immutable publication boundary.
   * @evidence contracts/performance.md#efficient-algorithms Synthesis scans facts and indexes owner handles; only colliding handles require candidate scans. One final recursive copy costs the selected fact population's nested bytes, without an intermediate mutable DTO copy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This operation constructs a supplied population; create selects components requiring construction.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned frozen facts transfer to the model/component owner; no historical state is retained here.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory synthesis and copying perform no native operations.
   */
  export function full(
    dump: TtscGraphReadonly<Pick<ITtscGraphDump, "nodes" | "edges">>,
  ) {
    return copyGraphSnapshot(synthesize(dump));
  }

  /**
   * Compare two projected nodes by their places in a generation.
   *
   * Declarations come first, by id. File containers follow in the order their
   * first declarations have, and after them those of files declaring nothing.
   *
   * @evidence contracts/common.md#principled-implementation full emits declarations in raw order and then one container for each file as it meets that file, so the raw id that introduced a container is its place.
   * @evidence contracts/common.md#clear-and-simple-design The place of a container is recorded where it is synthesized; a declaration's is its own id.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The comparison reproduces the full model's order instead of defining another one for edited models.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the three groups and the order within each.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups and one text comparison decide.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The recorded place lives as long as its container, because a WeakMap holds it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings in memory.
   */
  export function compareNodes(left: Node, right: Node): number {
    const first = containers.get(left);
    const second = containers.get(right);
    if (first === undefined && second === undefined)
      return TtscGraphOrder.text(left.id, right.id);
    if (first !== undefined && second !== undefined)
      return TtscGraphOrder.text(first, second);
    return first === undefined ? -1 : 1;
  }

  /**
   * Compare two projected edges by their places in a generation.
   *
   * Raw relations come first, by the source the producer gave them, target and
   * kind. The ownership relations follow in the order of what they contain.
   *
   * @evidence contracts/common.md#principled-implementation full keeps raw edges in raw order and appends one contains edge for each contained node in raw order. The dump has no edge of that kind, so the kind tells the groups apart.
   * @evidence contracts/common.md#clear-and-simple-design Only an edge moved from a module to its file differs from its raw source, which is recorded where it is synthesized.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The comparison reproduces the full model's order instead of defining another one for edited models.
   * @evidence contracts/common.md#meaningful-documentation Native prose states both groups and the order within each.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups and at most three text comparisons decide.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A comparison has no result another one could share.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The recorded source lives as long as its edge, because a WeakMap holds it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation compares strings in memory.
   */
  export function compareEdges(left: Edge, right: Edge): number {
    const owned = left.kind === "contains";
    if (owned !== (right.kind === "contains")) return owned ? 1 : -1;
    if (owned) return TtscGraphOrder.text(left.to, right.to);
    return (
      TtscGraphOrder.text(
        anchors.get(left) ?? left.from,
        anchors.get(right) ?? right.from,
      ) ||
      TtscGraphOrder.text(left.to, right.to) ||
      TtscGraphOrder.text(left.kind, right.kind)
    );
  }

  /**
   * Reuse only components with the same complete synthesis input sequence.
   *
   * The caller supplies store-owned frozen facts after complete validation.
   * Same-file declarations determine lexical owners and module anchors; source
   * edges belong to that same component. Output ordering remains
   * generation-wide.
   *
   * @evidence contracts/common.md#principled-implementation Complete ordered raw inputs and global metadata qualify each component. Synthesis dependencies are local to a node's file, while cross-file edge target existence has already been validated by the store.
   * @evidence contracts/common.md#clear-and-simple-design Partitioning, component selection and global output ordering are separate stages; synthesis is the implementation full uses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Every raw node and source edge participates; no ownership, provenance or manifest validation is skipped and no native relation is invented.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the frozen-input premise and why same-file declarations and source edges form the dependency boundary.
   * @evidence contracts/performance.md#efficient-algorithms Linear reference grouping/equality and generation ordering remain necessary. Invalidated components share the store's frozen nested facts and freeze only the records synthesis made, with temporary maps/arrays proportional to current facts.
   * @evidence contracts/performance.md#reuse-equivalent-work Exact raw reference sequences plus project/config/schema/capability/producer/universe metadata retain equivalent components. Changed owner declarations or source relations invalidate the whole dependent file component.
   * @evidence contracts/performance.md#bound-retention-and-release-resources New state retains only current components and output arrays; deleted components disappear and no previous state is linked.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Fact coordinates select in-memory groups; no filesystem or process operation interprets them.
   */
  export function create(
    dump: TtscGraphReadonly<ITtscGraphDump>,
    previous?: State,
  ): State {
    const metadata = metadataOf(dump);
    const retained =
      previous !== undefined && sameMetadata(metadata, previous.metadata)
        ? previous.components
        : undefined;
    const inputs = new Map<string, { nodes: RawNode[]; edges: RawEdge[] }>();
    const files = new Map<string, string>();
    for (const node of dump.nodes) {
      let input = inputs.get(node.file);
      if (input === undefined) {
        input = { nodes: [], edges: [] };
        inputs.set(node.file, input);
      }
      input.nodes.push(node);
      files.set(node.id, node.file);
    }
    for (const edge of dump.edges)
      inputs.get(files.get(edge.from)!)!.edges.push(edge);
    const components = new Map<string, Component>();
    for (const [file, input] of inputs) {
      const old = retained?.get(file);
      if (
        old !== undefined &&
        same(input.nodes, old.rawNodes) &&
        same(input.edges, old.rawEdges)
      ) {
        components.set(file, old);
        continue;
      }
      components.set(file, component(input));
    }

    // A component keeps its file's facts in generation order, so one cursor for
    // each finds the fact every raw row became.
    const cursors = new Map<string, Cursor>();
    for (const [file, component] of components)
      cursors.set(file, { component, node: 0, edge: 0, owned: 0 });
    const nodes: Node[] = [];
    const structural: Edge[] = [];
    for (const node of dump.nodes) {
      if (node.kind === "module") continue;
      const cursor = cursors.get(node.file)!;
      nodes.push(cursor.component.nodes[cursor.node++]!);
      const edge = cursor.component.structural[cursor.owned];
      if (edge?.to !== node.id) continue;
      structural.push(edge);
      cursor.owned++;
    }
    const edges = dump.edges.map((edge) => {
      const cursor = cursors.get(files.get(edge.from)!)!;
      return cursor.component.edges[cursor.edge++]!;
    });
    const fileNodes = [...components.values()]
      .flatMap(({ file }) => (file === undefined ? [] : [file]))
      .sort(compareNodes);
    return Object.freeze({
      metadata,
      dump,
      components: TtscGraphLayeredMap.of(components),
      nodes: TtscGraphRows.of(
        Object.freeze(nodes.concat(fileNodes)),
        compareNodes,
      ),
      edges: TtscGraphRows.of(
        Object.freeze(edges.concat(structural)),
        compareEdges,
      ),
    });
  }

  /**
   * Advance the projection of a delta's base generation by that delta.
   *
   * Only the files the touched shards name facts of are synthesized again. A
   * component depends on its raw rows alone, so a changed build universe keeps
   * it: the store has proven every row of the new generation. The result is
   * undefined when previous does not project the delta's base.
   *
   * @evidence contracts/common.md#principled-implementation The base's identity proves which generation previous projects. A file's nodes come from every shard naming it and its edges from its one source shard, so the files of the touched shards' nodes are every changed synthesis input.
   * @evidence contracts/common.md#clear-and-simple-design Collecting a touched file's rows, synthesizing it and replacing its facts follow each other; synthesis and order are the ones create uses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Another base refuses instead of guessing, and a retained component is the one its unchanged rows produced.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the premise, the dependency of a component and the refusal.
   * @evidence contracts/performance.md#efficient-algorithms Every step costs the touched files; the rows of the others are neither visited nor copied here.
   * @evidence contracts/performance.md#reuse-equivalent-work Every untouched file keeps its component, and the returned difference lets the model keep the index entries of the rest.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The new state holds the current components and rows only and no link to previous.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Fact coordinates select in-memory groups; no filesystem or process operation interprets them.
   */
  export function advance(
    dump: TtscGraphReadonly<ITtscGraphDump>,
    previous: State,
    delta: TtscGraphShardStore.IDelta,
  ): Advance | undefined {
    if (previous.dump !== delta.base) return undefined;
    // What each touched file loses and gains. Its edges are given only when its
    // own source shard moved, and are then all of that shard's.
    const touched = new Map<
      string,
      { lost: RawNode[]; gained: RawNode[]; edges?: RawEdge[] }
    >();
    const at = (file: string) => {
      let change = touched.get(file);
      if (change === undefined) {
        change = { lost: [], gained: [] };
        touched.set(file, change);
      }
      return change;
    };
    for (const shard of delta.removed) {
      for (const node of shard.nodes) at(node.file).lost.push(node);
      if (shard.source !== undefined) at(shard.source.file).edges = [];
    }
    for (const shard of delta.added) {
      for (const node of shard.nodes) at(node.file).gained.push(node);
      if (shard.source !== undefined)
        at(shard.source.file).edges = [...shard.edges].sort(
          TtscGraphOrder.edges,
        );
    }

    const components = new Map<string, Component | undefined>();
    const removed: Facts = { nodes: [], edges: [] };
    const added: Facts = { nodes: [], edges: [] };
    for (const [file, { lost, gained, edges }] of touched) {
      const old = previous.components.get(file);
      if (old !== undefined) collect(removed, old);
      const nodes = TtscGraphRows.of(
        old?.rawNodes ?? [],
        TtscGraphOrder.nodes,
      ).advance(lost, gained).all;
      if (nodes.length === 0) {
        components.set(file, undefined);
        continue;
      }
      const next = component({ nodes, edges: edges ?? old?.rawEdges ?? [] });
      components.set(file, next);
      collect(added, next);
    }
    return {
      state: Object.freeze({
        metadata: metadataOf(dump),
        dump,
        components: previous.components.advance(components),
        nodes: previous.nodes.advance(removed.nodes, added.nodes),
        edges: previous.edges.advance(removed.edges, added.edges),
      }),
      removed,
      added,
    };
  }
}

/** The raw id that gives each synthesized file container its place. */
const containers = new WeakMap<Node, string>();

/** The raw source of each edge that was moved from a module to its file. */
const anchors = new WeakMap<Edge, string>();

/** Project, build-universe and producer authority of one generation. */
function metadataOf(dump: TtscGraphReadonly<ITtscGraphDump>): Metadata {
  return {
    project: dump.project,
    tsconfig: dump.tsconfig,
    schemaVersion: dump.provenance.schemaVersion,
    capabilities: dump.provenance.capabilities,
    producer: dump.provenance.producer,
    artifactProducer: dump.provenance.artifactProducer,
    universe: dump.provenance.universe,
  };
}

/** Compare by contents, but only the parts two generations do not share. */
function sameMetadata(left: Metadata, right: Metadata): boolean {
  return (Object.keys(left) as (keyof Metadata)[]).every(
    (key) =>
      left[key] === right[key] ||
      JSON.stringify(left[key]) === JSON.stringify(right[key]),
  );
}

/**
 * Synthesize one file's facts and record the places only its rows know.
 *
 * The rows are the store's own and frozen all the way down, and the component
 * keeps them. So the facts share what synthesis left as it was, and only the
 * records synthesis made are frozen here.
 */
function component(input: {
  nodes: readonly RawNode[];
  edges: readonly RawEdge[];
}): Component {
  const projected = synthesize(input);
  for (const node of projected.nodes) {
    Object.freeze(node.evidence);
    Object.freeze(node.implementation);
    Object.freeze(node);
  }
  for (const edge of projected.edges) {
    Object.freeze(edge.evidence);
    Object.freeze(edge);
  }
  const declared = input.nodes.filter((node) => node.kind !== "module");
  const file = projected.nodes[declared.length];
  if (file !== undefined) {
    const first = declared.find(
      (node) => !node.external && !isArtifactNodeKind(node.kind),
    );
    containers.set(
      file,
      first !== undefined
        ? "0" + first.id
        : "1" + input.nodes.find((node) => node.kind === "module")!.id,
    );
  }
  const edges = projected.edges.slice(0, input.edges.length);
  for (const [index, { from }] of input.edges.entries())
    if (edges[index]!.from !== from) anchors.set(edges[index]!, from);
  return {
    rawNodes: Object.freeze(input.nodes),
    rawEdges: Object.freeze(input.edges),
    nodes: projected.nodes.slice(0, declared.length),
    file,
    edges,
    structural: projected.edges.slice(input.edges.length),
  };
}

/** Append every projected fact of one component. */
function collect(facts: Facts, component: Component): void {
  for (const node of component.nodes) facts.nodes.push(node);
  if (component.file !== undefined) facts.nodes.push(component.file);
  for (const edge of component.edges) facts.edges.push(edge);
  for (const edge of component.structural) facts.edges.push(edge);
}

type Node = TtscGraphReadonly<ITtscGraphNode>;
type Edge = TtscGraphReadonly<ITtscGraphEdge>;
/** Projected facts of the files one delta touched, in no particular order. */
interface Facts {
  readonly nodes: Node[];
  readonly edges: Edge[];
}
/** An advanced projection and the facts it lost and gained on the way. */
interface Advance {
  readonly state: TtscGraphProjection.State;
  readonly removed: Facts;
  readonly added: Facts;
}
/** Frozen parts of one generation's dump, borrowed without its facts. */
type Metadata = TtscGraphReadonly<
  Pick<ITtscGraphDump, "project" | "tsconfig"> &
    Omit<ITtscGraphDump.IProvenance, "sources">
>;
type RawNode = TtscGraphReadonly<ITtscGraphDump.INode>;
type RawEdge = TtscGraphReadonly<ITtscGraphDump.IEdge>;
/** Fresh outer node whose borrowed nested facts stay readonly. */
type SynthesizedNode = Omit<TtscGraphReadonly<ITtscGraphNode>, "kind"> & {
  kind: ITtscGraphNode["kind"];
};
/**
 * One file's complete immutable raw dependencies and derived output, all in
 * generation order. Edges correspond to the raw ones by position.
 */
interface Component {
  readonly rawNodes: readonly RawNode[];
  readonly rawEdges: readonly RawEdge[];
  readonly nodes: readonly Node[];
  readonly file: Node | undefined;
  readonly edges: readonly Edge[];
  readonly structural: readonly Edge[];
}
/** How far create has read the facts of one component. */
interface Cursor {
  readonly component: Component;
  node: number;
  edge: number;
  owned: number;
}

/** Reference order is part of synthesis and query result identity. */
function same<T>(left: readonly T[], right: readonly T[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

/** Append to a construction-local bucket; published outputs are frozen later. */
function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/**
 * The within-file identity of a node: its owner-qualified name when it has one
 * (`Class.method`), else its simple name. Merged declarations can share this
 * handle; declaration ranges disambiguate their member ownership.
 */
function keyOf(node: TtscGraphReadonly<ITtscGraphNode>): string {
  return node.qualifiedName ?? node.name;
}

/**
 * The owner key derived from facts the producer serialized separately.
 *
 * A quoted member named `"a.b"` has Name `a.b` and QualifiedName `Box.a.b`.
 * Cutting the qualified name at its last dot invents owner `Box.a`; removing
 * the exact `.${name}` suffix instead preserves the producer's real boundary.
 * Object keys containing dots, brackets or no characters carry a JSON bracket
 * suffix, keeping their identity distinct from nested object ownership.
 */
function ownerKey(node: TtscGraphReadonly<ITtscGraphNode>): string | undefined {
  if (node.qualifiedName === undefined || node.qualifiedName === node.name)
    return undefined;
  const suffix = `.${node.name}`;
  let owner: string | undefined;
  if (node.qualifiedName.endsWith(suffix)) {
    owner = node.qualifiedName.slice(0, -suffix.length);
  } else if (node.qualifiedName.endsWith('"]')) {
    // The native producer brackets reserved/empty object keys using JSON. Find
    // the opening string quote without treating an escaped quote inside the
    // key as a boundary; JSON decoding accepts equivalent Unicode escapes.
    const qualified = node.qualifiedName;
    for (let index = qualified.length - 3; index > 0; index--) {
      if (qualified[index] !== '"') continue;
      let escapes = 0;
      for (
        let before = index - 1;
        before >= 0 && qualified[before] === "\\";
        before--
      )
        escapes++;
      if (escapes % 2 !== 0) continue;
      if (qualified[index - 1] !== "[") break;
      try {
        if (JSON.parse(qualified.slice(index, -1)) === node.name)
          owner = qualified.slice(0, index - 1);
      } catch {
        // A malformed qualified coordinate proves no owner.
      }
      break;
    }
  }
  return owner === "" ? undefined : owner;
}

/** Prove lexical ownership using complete same-file declaration coordinates. */
function enclosesDeclaration(
  owner: TtscGraphReadonly<ITtscGraphNode>,
  member: TtscGraphReadonly<ITtscGraphNode>,
): boolean {
  const outer = owner.evidence;
  const inner = member.evidence;
  if (
    outer === undefined ||
    inner === undefined ||
    outer.file !== inner.file ||
    outer.startCol === undefined ||
    outer.endLine === undefined ||
    outer.endCol === undefined ||
    inner.startCol === undefined ||
    inner.endLine === undefined ||
    inner.endCol === undefined
  )
    return false;
  return (
    (outer.startLine < inner.startLine ||
      (outer.startLine === inner.startLine &&
        outer.startCol <= inner.startCol)) &&
    (outer.endLine > inner.endLine ||
      (outer.endLine === inner.endLine && outer.endCol >= inner.endCol))
  );
}

/** A file's id and node name from its dump path coordinate. */
function fileNodeId(file: string): string {
  return file;
}

/**
 * A wire span with its file put back: the one the builder left out because the
 * reader has it, or the one it kept because it could not be derived (an
 * implementation in another file).
 */
function spanIn(
  span: TtscGraphReadonly<ITtscGraphSpan>,
  file: string,
): ITtscGraphEvidence {
  return { ...span, file: span.file ?? file };
}

/**
 * The source file a node id names. An id is `path#Qualified.Name:kind`, and a
 * file node's id is the path itself.
 */
function fileOfNodeId(id: string): string {
  return ttscGraphNodeIdPath(id) ?? id;
}

function basename(file: string): string {
  const slash = file.lastIndexOf("/");
  return slash >= 0 ? file.slice(slash + 1) : file;
}

/**
 * Derive the structural layer from a dump's faithful facts: refine class-member
 * variables to properties, add a `file` node per workspace source, connect the
 * `contains` ownership tree, and re-anchor compiler-owned `exports` edges.
 */
function synthesize(
  dump: TtscGraphReadonly<Pick<ITtscGraphDump, "nodes" | "edges">>,
): {
  nodes: TtscGraphReadonly<ITtscGraphNode>[];
  edges: TtscGraphReadonly<ITtscGraphEdge>[];
} {
  // A module node is the dump's name for a source file's export surface, and a
  // file node is this layer's name for the same file. Fold the two: the module
  // keeps its file present here even when the file declares nothing (a barrel),
  // and its `exports` edges are re-anchored on the file id every other tool
  // already traverses. What the module carried, the file now carries.
  const moduleFiles = new Set(
    dump.nodes.filter((n) => n.kind === "module").map((n) => n.file),
  );
  const moduleIds = new Map(
    dump.nodes.filter((n) => n.kind === "module").map((n) => [n.id, n.file]),
  );
  // Create outer nodes so property refinement does not mutate the caller's dump, and
  // put back the file the builder left out of every span: a node's span is in
  // the node's file, an edge's span is in the file its `from` id names. The
  // builder omits both because they are exactly reconstructible and they are not
  // small — the two copies are 17% of the document, 55 MB of VS Code's 323 MB,
  // paid again in the encode, the pipe, the parse and the validation. Nothing
  // downstream of this line sees a span without its file.
  const nodes: SynthesizedNode[] = dump.nodes.flatMap(
    (n): SynthesizedNode[] => {
      if (n.kind === "module") return [];
      const { evidence, implementation, ...rest } = n;
      return [
        {
          ...rest,
          kind: n.kind,
          ...(evidence !== undefined
            ? { evidence: spanIn(evidence, n.file) }
            : {}),
          ...(implementation !== undefined
            ? { implementation: spanIn(implementation, n.file) }
            : {}),
        },
      ];
    },
  );
  const edges: TtscGraphReadonly<ITtscGraphEdge>[] = dump.edges.map((edge) => {
    const { evidence, ...rest } = edge;
    const from = moduleIds.get(edge.from);
    return {
      ...rest,
      ...(from !== undefined ? { from: fileNodeId(from) } : {}),
      ...(evidence !== undefined
        ? { evidence: spanIn(evidence, fileOfNodeId(edge.from)) }
        : {}),
    };
  });

  // Index workspace nodes by (file, within-file key) so ownership can resolve a
  // member to its declaring class/namespace.
  const byFileKey = new Map<string, SynthesizedNode[]>();
  for (const node of nodes) {
    if (!node.external) push(byFileKey, node.file + "\0" + keyOf(node), node);
  }
  const owners = new Map<SynthesizedNode, SynthesizedNode | undefined>();
  const owner = (node: SynthesizedNode): SynthesizedNode | undefined => {
    if (owners.has(node)) return owners.get(node);
    const parent = ownerKey(node);
    const candidates =
      parent === undefined
        ? undefined
        : byFileKey.get(node.file + "\0" + parent);
    // A unique checker handle also owns merged namespace members outside its
    // primary declaration span. Only a colliding handle needs lexical evidence.
    // Ambiguous or incomplete ranges prove no declaration owner; retain file
    // containment rather than assigning an arbitrary merged declaration.
    const enclosing =
      candidates?.length === 1
        ? candidates
        : candidates?.filter((candidate) =>
            enclosesDeclaration(candidate, node),
          );
    const selected = enclosing?.length === 1 ? enclosing[0] : undefined;
    owners.set(node, selected);
    return selected;
  };

  // Refine: a `variable` whose owner is a class or interface is a property.
  for (const node of nodes) {
    if (node.kind !== "variable" || node.external) continue;
    const parent = owner(node);
    if (parent && (parent.kind === "class" || parent.kind === "interface")) {
      node.kind = "property";
    }
  }

  // One file container node per distinct workspace source file, plus every file
  // the dump saw an export surface on — a barrel declares nothing, so its only
  // trace in the dump is its module node, and it is exactly the file a consumer
  // imports the package from.
  const fileNodes = new Map<string, ITtscGraphNode>();
  const addFileNode = (file: string): void => {
    if (file === "" || fileNodes.has(file)) return;
    fileNodes.set(file, {
      id: fileNodeId(file),
      kind: "file",
      name: basename(file),
      file,
      external: false,
    });
  };
  for (const node of nodes) {
    if (node.external || isArtifactNodeKind(node.kind)) continue;
    addFileNode(node.file);
  }
  for (const file of moduleFiles) addFileNode(file);

  // Ownership: a member is contained by its owner; a top-level declaration by
  // its file. Exports are not synthesized here: the dump's `exports` edges come
  // from the checker's export table, which follows re-exports and barrels, so
  // they say which module puts a symbol on the wire. Deriving them from the
  // `exported` flag instead would say only that the declaring file made it
  // public, which is the fact that cannot tell a package's front door from its
  // legacy subpath.
  const structural: ITtscGraphEdge[] = [];
  for (const node of nodes) {
    // An artifact is contained by the artifact its producer named, and by
    // nothing when that producer named none. It is never contained by a `file`
    // node: a document is already its own node, a Prisma address carries no
    // path on purpose, and an API operation has no file at all.
    if (isArtifactNodeKind(node.kind)) {
      if (node.parent !== undefined && node.parent !== "")
        structural.push({ from: node.parent, to: node.id, kind: "contains" });
      continue;
    }
    if (node.external || node.file === "") continue;
    const parent = owner(node);
    const container = parent ? parent.id : fileNodeId(node.file);
    structural.push({
      from: container,
      to: node.id,
      kind: "contains",
    });
  }

  return {
    nodes: [...nodes, ...fileNodes.values()],
    edges: [...edges, ...structural],
  };
}
