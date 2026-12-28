import fs from "node:fs";
import path from "node:path";
import {
  extendsSpecifiers,
  inheritDeclaration,
  parseJsonc,
  tsconfigExtendsFileCandidates,
} from "ttsc/tsconfig";

import { resolveExtendsConfig } from "./resolveExtendsConfig";
import { resolveRealPath } from "./resolveRealPath";

/**
 * Share config observations and contextual selections within one synchronous
 * read.
 *
 * Lexical paths own parsing and relative extends resolution. Physical paths
 * only guard ancestry cycles. A completed selection can be borrowed when the
 * current ancestors intersect its encountered physical identities exactly as
 * they did originally; otherwise a different cycle cut requires evaluation.
 * Ordered source observations travel with a completed selection, including
 * unresolved file candidates, so reuse preserves the caller's invalidation
 * inputs.
 *
 * Create a new transaction for each independent freshness observation. This
 * owner neither validates reuse across reads nor supplies compiler diagnostics.
 * Shared observations do not establish an atomic filesystem snapshot.
 *
 * @evidence contracts/common.md#principled-implementation
 *   A memo entry depends on the lexical source/edge observations and the
 *   intersection of its encountered physical identities with initial ancestry.
 *   Equal intersections preserve every cycle decision; changed intersections
 *   recompute. First-value and last-array queries retain their distinct order.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One owner shares decoded sources, identities and resolved edges; query-local
 *   completed selections keep selector semantics and cycle contexts separate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The existing host JSONC and extends primitives remain authoritative here.
 *   Missing candidates stay observed, aliases retain lexical anchors, and no
 *   cycle-truncated answer is borrowed under a different ancestry intersection.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs explain identity, contextual reuse, source replay and
 *   freshness lifetime. Members describe selector and invalid-list semantics.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node native paths preserve lexical declaring directories; realpath supplies
 *   physical cycle identity without case folding. Host extends/candidate APIs
 *   own file/package lookup and preserve their supported native spellings.
 * @evidence contracts/performance.md#efficient-algorithms
 *   Each lexical config is decoded and physically resolved once per transaction;
 *   each visited outgoing specifier resolves once. Acyclic shared subgraphs
 *   select once per query and lexical config, including absent answers. Context
 *   validation and ordered source/identity unions follow accumulated subtree
 *   volume, potentially quadratic on chains; changed cycle contexts can require
 *   re-evaluation. Source bytes, path text and selector work contribute costs.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Invocation-owned nodes share source, failed reads, identity and resolved
 *   edges across keys. Query-local memo entries share only the same selector
 *   and matching ancestry intersection. No module cache or historical metadata
 *   grants continued authority; later observations construct a new transaction.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The caller owns the transaction until its synchronous read ends. Node state
 *   grows with lexical configs, source bytes and edges. Query maps retain at
 *   most one completed entry per lexical config, with subtree-sized witnesses,
 *   and become reclaimable after find returns. No handle or task is retained.
 */
export class TsconfigReadTransaction {
  private readonly nodes = new Map<string, ConfigNode>();
  private readonly rawSources = new Map<
    string,
    { contents: string | null; parsed: object | null }
  >();

  /**
   * Optional decoded sources belong to this same caller-owned transaction.
   * `readText` reads one config's UTF-8 text, or throws.
   */
  public constructor(
    private readonly configs = new Map<string, unknown>(),
    private readonly readText = (file: string): string =>
      fs.readFileSync(file, "utf8"),
  ) {}

  /**
   * Read raw UTF-8 text and decoded JSONC for a lexical config once.
   *
   * Matches `collectTsconfigSourceSnapshot`: both an unreadable file and a file
   * whose JSONC fails to parse record `null` contents and `null` parsed object.
   * Valid non-object JSON values retain their raw source text while reporting a
   * `null` parsed object.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Shares one native read and JSONC parse across raw-snapshot and decoded-option
   *   consumers within the transaction; failed reads or parses keep null contents.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One loader populates both raw text and parsed JSONC maps so derived views
   *   and source snapshots observe identical bytes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Uses the same host JSONC parser without fabricating config text or reusing
   *   bytes across independent transactions.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose states failed-read, parse-error and non-object value handling.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Node reads the caller's native lexical path spelling without case folding.
   * @evidence contracts/performance.md#efficient-algorithms
   *   Reads and parses each lexical config at most once per transaction, avoiding
   *   redundant disk reads and JSONC parses across membership, paths, templates
   *   and source-snapshot views.
   * @evidence contracts/performance.md#reuse-equivalent-work
   *   Both decoded objects and raw UTF-8 source strings are shared by lexical key
   *   within this caller-owned transaction only.
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Retains raw source strings in the caller-owned transaction map until the
   *   synchronous read ends; no native handle is retained.
   */
  public readSource(file: string): {
    contents: string | null;
    parsed: object | null;
  } {
    let entry = this.rawSources.get(file);
    if (entry === undefined) {
      try {
        const contents = this.readText(file);
        const parsed = parseJsonc(contents);
        entry = {
          contents,
          parsed: typeof parsed === "object" && parsed !== null ? parsed : null,
        };
        this.configs.set(file, parsed);
      } catch {
        entry = { contents: null, parsed: null };
        this.configs.set(file, undefined);
      }
      this.rawSources.set(file, entry);
    }
    return entry;
  }

  /**
   * Resolve and memoize a lexical config's physical path for cycle detection
   * within this transaction.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Physical identity is cached per lexical key only within one synchronous
   *   transaction so branch-cycle detection matches across views.
   * @evidence contracts/common.md#clear-and-simple-design
   *   Shares the same ConfigNode table used by option inheritance queries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Delegates to resolveRealPath without merging lexical keys or caching across
   *   separate reads.
   * @evidence contracts/common.md#meaningful-documentation
   *   States per-transaction cycle-identity purpose.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Uses native realpath resolution through resolveRealPath without OS case guesses.
   * @evidence contracts/performance.md#efficient-algorithms
   *   Resolves each lexical config's realpath at most once per transaction.
   * @evidence contracts/performance.md#reuse-equivalent-work
   *   Shares physical identity across option queries and source snapshots within
   *   one synchronous transaction.
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Retained in the transaction's caller-owned node map until return.
   */
  public canonicalPath(file: string): string {
    return this.nodeOf(file).canonical;
  }

  /**
   * Resolve and memoize one outgoing `extends` edge from `file` within this
   * transaction.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Caches both resolved base paths and unresolved candidate lists per lexical
   *   config and specifier so all views observe identical `extends` edges.
   * @evidence contracts/common.md#clear-and-simple-design
   *   Shares the transaction node edge table between `find` and source snapshot
   *   collection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Uses host extends resolution and candidate enumeration without synthesizing
   *   missing configs.
   * @evidence contracts/common.md#meaningful-documentation
   *   States edge resolution and candidate caching scope.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Delegates native package/relative resolution to host extends primitives.
   * @evidence contracts/performance.md#efficient-algorithms
   *   Each visited outgoing specifier from a lexical config resolves at most once
   *   per transaction.
   * @evidence contracts/performance.md#reuse-equivalent-work
   *   Option inheritance and source snapshot traversal share resolved edges within
   *   one transaction only.
   * @evidence contracts/performance.md#bound-retention-and-release-resources
   *   Edges live in the caller-owned transaction node map until the read ends.
   */
  public resolveEdge(
    file: string,
    specifier: string,
  ): { file: string | null; candidates: readonly string[] } {
    const node = this.nodeOf(file);
    let edge = node.edges.get(specifier);
    if (edge === undefined) {
      const base = resolveExtendsConfig(file, specifier);
      edge = {
        file: base,
        candidates:
          base === null
            ? (tsconfigExtendsFileCandidates(file, specifier) ?? [])
            : [],
      };
      node.edges.set(specifier, edge);
    }
    return edge;
  }

  private nodeOf(file: string): ConfigNode {
    let node = this.nodes.get(file);
    if (node === undefined) {
      node = { canonical: resolveRealPath(file), edges: new Map() };
      this.nodes.set(file, node);
    }
    return node;
  }

  /**
   * Read a lexical source once; unavailable or non-object sources return null.
   *
   * Failed reads are retained for this observation too. The returned object is
   * shared with other selectors and must not be mutated; independent later
   * observations need a new transaction to read current bytes.
   *
   * @evidence contracts/common.md#principled-implementation Lexical keys preserve declaring contexts. Existing JSONC parsing supplies the source value; object/null discrimination keeps malformed and unavailable inputs unproven.
   * @evidence contracts/common.md#clear-and-simple-design One map lookup owns decoded and failed source observations independently of option selection and graph traversal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No fallback config or metadata cache replaces current source bytes. This best-effort view leaves diagnostics to the native compiler.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains failure reuse, shared-object immutability and the independent observation lifetime.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads the caller's native lexical file spelling; no physical alias merging or OS-wide case normalization changes its key.
   * @evidence contracts/performance.md#efficient-algorithms One lexical lookup avoids repeated decoding; the first successful read and parse scale with source bytes and parser work. Lookup and retained path text also contribute cost.
   * @evidence contracts/performance.md#reuse-equivalent-work Parsed and failed observations are shared by lexical key within this caller-owned transaction. A new freshness observation constructs a new owner rather than trusting the previous map.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Synchronous reads leave no open handle. Decoded values and failed keys remain in the transaction's caller-owned map until that observation ends; an explicitly supplied map retains its caller's lifetime.
   */
  public read(file: string): object | null {
    if (this.configs.has(file)) {
      const parsed = this.configs.get(file);
      return typeof parsed === "object" && parsed !== null ? parsed : null;
    }
    return this.readSource(file).parsed;
  }

  /**
   * Select one declaration, preserving its lexical directory and observations.
   *
   * An undefined own selection inherits. Null masks inheritance without
   * supplying a value. First queries search later bases first; last queries
   * visit all bases forward. The caller's physical ancestor set is copied once
   * and never mutated. A selector also receives the lexical path of the config,
   * for an option whose default depends on the file name. Selectors must
   * preserve the parsed inputs and give the same declaration for the same
   * source and path; query reuse does not repeat their incidental effects.
   *
   * What a base passes on is decided by `inheritDeclaration` of ttsc. A first
   * query asks it for an option and visits no base behind the deciding one. A
   * last query asks it for a file list.
   *
   * @evidence contracts/common.md#principled-implementation A completed answer is reusable only when its encountered physical identities have the same intersection with current ancestry. That preserves every observed cycle decision, including cuts; own declarations and first/last traversal retain lexical origins and key-specific precedence.
   * @evidence contracts/common.md#clear-and-simple-design A query-local visitor owns selection and contextual completed answers; transaction nodes separately share lexical source, identity and edge observations across keys.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Physical identity only guards cycles, never merges lexical aliases. Ordered observations include missing candidates and cycle cuts under the caller's traversal policy; no answer gains authority across independent reads.
   * @evidence contracts/common.md#meaningful-documentation Native prose describes undefined/null selection, base order, immutable caller ancestry and the pure-selector obligation; the class explains contextual replay and freshness.
   * @evidence contracts/portability.md#os-neutral-implementation Native resolve/dirname keep lexical anchors. Actual realpath guards physical ancestry, and existing host extends/candidate APIs own native lookup and spelling.
   * @evidence contracts/performance.md#efficient-algorithms Acyclic shared nodes select once per query; transaction nodes resolve each visited lexical identity and outgoing specifier once. Context checks and source/identity unions follow accumulated subtree volume, potentially quadratic on chains; changed cycle contexts can recompute, and selector/path/source work remains additional.
   * @evidence contracts/performance.md#reuse-equivalent-work Completed selected and absent answers share only this selector and an equal ancestry intersection. Shared transaction observations serve other key queries; new independent observations use a fresh transaction.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each query retains one completed entry per lexical node with subtree-sized identity/source witnesses, plus the active depth ancestry set. Those maps become reclaimable on return or throw; transaction nodes and caller collections retain their caller's lifetime. No handle or task is acquired.
   */
  public find<T>(
    tsconfig: string,
    select: (parsed: object, file: string) => T | undefined | null,
    seen: Set<string>,
    collect?: Set<string>,
    order: "first" | "last" = "first",
  ): { baseDir: string; value: T } | null {
    type Selection = {
      /** Null where the config itself clears it, undefined without one. */
      declared: { baseDir: string; value: T } | null | undefined;
      identities: Set<string>;
      blocked: Set<string>;
      sources: Set<string>;
    };
    const completed = new Map<string, Selection>();
    const ancestors = new Set(seen);
    const visit = (file: string): Selection => {
      const canonical = this.canonicalPath(file);
      if (ancestors.has(canonical))
        return {
          declared: undefined,
          identities: new Set([canonical]),
          blocked: new Set([canonical]),
          sources: new Set(order === "last" ? [file] : []),
        };
      const cached = completed.get(file);
      if (cached !== undefined) {
        let equivalent = true;
        for (const identity of cached.identities)
          if (ancestors.has(identity) !== cached.blocked.has(identity)) {
            equivalent = false;
            break;
          }
        if (equivalent) return cached;
      }

      const identities = new Set([canonical]);
      const sources = new Set([file]);
      let declared: Selection["declared"];
      const parsed = this.read(file);
      const own = parsed === null ? undefined : select(parsed, file);
      if (own === null) declared = null;
      else if (own !== undefined)
        declared = { baseDir: path.dirname(file), value: own };
      else {
        const specifiers = extendsSpecifiers(
          (parsed as { extends?: unknown } | null)?.extends,
        );
        const inherited = (specifier: string): Selection["declared"] => {
          const edge = this.resolveEdge(file, specifier);
          if (edge.file === null) {
            for (const candidate of edge.candidates) sources.add(candidate);
            return undefined;
          }
          const child = visit(edge.file);
          for (const identity of child.identities) identities.add(identity);
          for (const source of child.sources) sources.add(source);
          return child.declared;
        };
        ancestors.add(canonical);
        try {
          declared =
            order === "first"
              ? inheritDeclaration(
                  undefined,
                  lazily(specifiers.reverse(), inherited),
                  "option",
                )
              : inheritDeclaration(
                  undefined,
                  specifiers.map(inherited).reverse(),
                  "list",
                );
        } finally {
          ancestors.delete(canonical);
        }
      }
      const blocked = new Set<string>();
      for (const identity of identities)
        if (ancestors.has(identity)) blocked.add(identity);
      const selection = {
        declared,
        identities,
        blocked,
        sources,
      };
      completed.set(file, selection);
      return selection;
    };
    const result = visit(path.resolve(tsconfig));
    for (const source of result.sources) collect?.add(source);
    return result.declared ?? null;
  }
}

/** Ask each item only when the consumer reaches it. */
function* lazily<Item, Answer>(
  items: Iterable<Item>,
  ask: (item: Item) => Answer,
): Generator<Answer> {
  for (const item of items) yield ask(item);
}

/** Native observations shared across option-specific selection queries. */
interface ConfigNode {
  canonical: string;
  edges: Map<string, { file: string | null; candidates: readonly string[] }>;
}
