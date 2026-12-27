import { TtscGraphMemory } from "../model/TtscGraphMemory";
import { TtscGraphReadonly } from "../model/TtscGraphReadonly";
import { ITtscGraphDetails } from "../structures/ITtscGraphDetails";
import { ITtscGraphEdge } from "../structures/ITtscGraphEdge";
import { ITtscGraphEntrypoints } from "../structures/ITtscGraphEntrypoints";
import { ITtscGraphEvidence } from "../structures/ITtscGraphEvidence";
import { ITtscGraphNext } from "../structures/ITtscGraphNext";
import { ITtscGraphNode as NodeShape } from "../structures/ITtscGraphNode";
import { ITtscGraphTour } from "../structures/ITtscGraphTour";
import { ITtscGraphTrace } from "../structures/ITtscGraphTrace";
import { SymbolNotation } from "./SymbolNotation";
import { exportFanIn } from "./exportSurface";
import { identifierWords } from "./identifierWords";
import { isSupportPath, isTestPath } from "./pathPolicy";
import { resolveGraphHandle } from "./resolveHandle";
import { IRunnerOutput, resultNext } from "./resultNext";
import { decoratorsOf, docOf, runDetails, signatureOf } from "./runDetails";
import { runEntrypoints } from "./runEntrypoints";
import { hasDeclarationBody, runTrace } from "./runTrace";
import { searchTerms } from "./searchTerms";

type ITtscGraphNode = TtscGraphReadonly<NodeShape>;

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 5;
/**
 * The share of a tour's seeds the symbols the caller named may take.
 *
 * Two authorities pick a tour, and neither is allowed to be the only one. Half
 * the seeds go to what the caller says the answer is made of — it has read the
 * question and the codebase's docs, and the tour has read neither. The other
 * half goes to what the graph says is central to the question, and the names do
 * not touch that ranking, because a caller cannot name what it does not know is
 * there: Opus named ten symbols along RxJS's subscribe path, and `operate` —
 * the head of the operator chain the question asked about, and the second seed
 * of the same tour with no names at all — fell out of the tour it did not
 * name.
 */
const NAMED_SHARE = 0.5;
const FLOW_SEEDS = 4;
/** How many ranked seeds deep to look for flows that actually move. */
const FLOW_SEED_CANDIDATES = 4;
const TEST_SEEDS = 3;
const MAX_FLOW_ANCHORS = 8;
const MAX_NEARBY = 10;
const MAX_TESTS = 8;
const MAX_READ_NEXT = 14;
// A public entry stands several hops above the code that does the work: an app
// factory calls a mount, which calls a renderer, which calls the patch. Three
// hops stopped at that boundary, and the model finished the chain by hand —
// "the tour stopped short of the actual patch engine", then four more calls.
// The flow reaches the work now.
// Two flows that land in the same places are one flow. Above this share of a
// candidate's reached set already told, it is a synonym of a flow the tour has.
const FLOW_OVERLAP = 0.6;
const TOUR_TRACE_MAX_DEPTH = 6;
const TOUR_TRACE_MAX_NODES = 18;
const STRUCTURAL_KINDS = new Set<string>(["contains", "exports"]);
const EXECUTION_KINDS = new Set<string>([
  "calls",
  "instantiates",
  "accesses",
  "renders",
]);
const TOUR_SEED_KINDS = new Set<ITtscGraphNode["kind"]>([
  "class",
  "function",
  "method",
  "property",
  "variable",
  "enum",
]);

/**
 * Compose a repository-orientation/code-tour answer surface from existing graph
 * operations. It returns selected symbols, flows, nearby edges, test anchors,
 * and answer anchors without reading or embedding source bodies.
 *
 * @evidence contracts/common.md#principled-implementation The tour combines bounded execution traces and graph-derived ranking; named seeds and graph-selected seeds retain separate shares rather than treating identifier matches as question coverage.
 * @evidence contracts/common.md#clear-and-simple-design Existing entrypoint, trace and detail operations own their projections; this composer owns seed selection, flow overlap and orientation anchors.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Ranking is an explicit heuristic over graph facts, not a fabricated completeness claim or a lexical patch for the user's question.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the composition and body-free output; centrality documentation states the implemented heuristic rather than claiming PageRank.
 * @evidence contracts/performance.md#efficient-algorithms Centrality scans graph candidates once, with per-candidate reach limited to four levels and not deepened once 400 nodes have been seen, so a single dense level can exceed 400 and the reach work is bounded by depth rather than by that budget; sorting costs O(V log V), while returned flows have fixed seed and trace budgets.
 * @evidence contracts/performance.md#reuse-equivalent-work Centrality is shared through a WeakMap keyed by the owned frozen graph generation; a new graph computes its own ranks, while request-specific query alignment remains separate.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Cached rank maps remain reachable only while their graph key is reachable; request-local candidate sets and bounded flows are returned or released at completion.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation composes in-memory runners; its only source reads go through graph.source.
 */
export function runTour(
  graph: TtscGraphMemory,
  props: ITtscGraphTour.IRequest,
  question: string,
): IRunnerOutput<ITtscGraphTour> {
  const query = question.trim();
  const named = namedNodesOf(graph, props.reinterpretations);
  // The words that rank the tour are the caller's names, never the question's
  // prose. Which words in a question are its keywords is the caller's judgement
  // to make -- it read the question -- and the server used to make it instead,
  // with a list of sixty-eight words it happened to think were filler.
  const terms = queryTermsOf(graph, props.reinterpretations);
  const limit = bound(props.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const entry = runEntrypoints(graph, {
    type: "entrypoints",
    query,
    limit,
    neighbors: 1,
  }).result;
  const rankedSeeds = rankTourSeedItems(graph, terms);
  const rankedNamedSeeds =
    named.size === 0
      ? undefined
      : rankedSeeds.filter((item) => named.has(item.node.id));
  const seeds = tourSeedsOf(
    graph,
    entry,
    query,
    limit,
    rankedSeeds,
    rankedNamedSeeds,
    terms,
  );
  const seedIds = seeds.map((node) => node.id);
  const entrypoints = seeds.map((node) => graphNodeOf(graph, node));

  // A flow that goes nowhere is a wasted slot: a seed can match the question by
  // name and still drive nothing (a decorator factory, a metadata helper), and
  // tracing the top five seeds blind spent the tour's flows on them — the model
  // read "the tour didn't surface the request pipeline" and went to the files.
  // Walk the ranked seeds instead, keeping the ones whose trace actually moves,
  // until the tour has its flows.
  // A flow the tour already told is not a second flow. zod's four public parse
  // entries — parse, parseAsync, safeParse, safeParseAsync — run the same chain
  // into the same internals, and the tour spent all four of its slots saying it
  // four times: 18 KB of payload, three quarters of it a repeat, and the rest of
  // the library (schema construction, checks, error formatting) unmentioned. A
  // candidate whose trace lands where a kept flow already landed is a synonym,
  // so keep the first and walk on to one that tells something else.
  const primaryFlow: ITtscGraphTour.IFlow[] = [];
  const told: Set<string>[] = [];
  // A flow whose every hop the hub cut would remove is demoted, not deleted.
  // Deleting it is what #809 reports: eleven callers kept the flow and a
  // twelfth erased it, so the tour answered a question about a terminal action
  // with nothing. Telling it regardless is what the cut was written against: a
  // one-line wrapper around a logger became one of the tour's four flows.
  //
  // Demotion settles both without a rule that can tell a commit from a logger,
  // which the graph cannot: the flow is held back, and told only if the tour
  // finishes with nothing else to say. The first such candidate is kept because
  // the seeds arrive ranked.
  let demoted:
    | {
        trace: ITtscGraphTrace;
        start: ITtscGraphTrace.INode;
        hops: ITtscGraphTrace.IHop[];
        reached: ITtscGraphTrace.INode[];
      }
    | undefined;

  for (const id of flowSeedIdsOf(
    tourSeedsOf(
      graph,
      entry,
      query,
      limit * FLOW_SEED_CANDIDATES,
      rankedSeeds,
      rankedNamedSeeds,
      terms,
    ),
  )) {
    if (primaryFlow.length >= FLOW_SEEDS) break;
    const trace = runTrace(graph, {
      type: "trace",
      from: id,
      direction: "forward",
      focus: "execution",
      maxDepth: TOUR_TRACE_MAX_DEPTH,
      maxNodes: TOUR_TRACE_MAX_NODES,
    }).result;
    const start = trace.start;
    if (start === undefined) continue;
    const { kept: hops, demotable } = tourHops(graph, trace.hops);
    if (hops.length === 0) {
      // Held back under the same rule the published path uses: a candidate that
      // reached nothing is not a flow, so it is not worth holding either.
      const demotedReach =
        demotable.length === 0 ? [] : reachedOf(graph, trace, demotable);
      if (demoted === undefined && demotedReach.length > 0)
        demoted = { trace, start, hops: demotable, reached: demotedReach };
      continue;
    }
    const reached = reachedOf(graph, trace, hops);
    // A flow that reached nothing is not a flow. It can still have a hop —
    // `runTrace` records a back-edge to the start without adding a node,
    // because the start travels separately — so `hops.length` does not answer
    // this. What a flow is for is the handles a caller goes on with, and this
    // one has none.
    if (reached.length === 0) continue;
    const landed = new Set(reached.map((node) => node.id));
    if (told.some((earlier) => overlaps(landed, earlier))) continue;
    told.push(landed);
    primaryFlow.push(flowOf(graph, { trace, start, hops, reached }));
  }

  if (primaryFlow.length === 0 && demoted !== undefined)
    primaryFlow.push(flowOf(graph, demoted));

  const details =
    seedIds.length === 0
      ? undefined
      : runDetails(graph, {
          type: "details",
          handles: seedIds,
          neighbors: true,
          memberLimit: 4,
          dependencyLimit: 2,
          neighborLimit: 2,
        }).result;
  const nearby = details === undefined ? [] : nearbyAnchorsOf(details);

  const tests =
    props.includeTests === false
      ? []
      : testAnchorsOf(
          graph,
          uniqueIds([
            ...seedIds.slice(0, TEST_SEEDS),
            ...primaryFlow.flatMap((flow) =>
              flow.reached.map((node) => node.id),
            ),
          ]),
        );
  const answerAnchors = uniqueAnchors([
    ...entrypoints.flatMap((node) =>
      anchorFromNode("central entrypoint", node),
    ),
    ...nearby,
    ...tests,
  ]).slice(0, MAX_READ_NEXT);

  return {
    result: {
      type: "tour",
      entrypoints,
      primaryFlow,
      nearby: nearby.slice(0, MAX_NEARBY),
      tests: tests.slice(0, MAX_TESTS),
      answerAnchors,
      ...(entry.truncated ||
      primaryFlow.some((flow) => flow.truncated === true) ||
      nearby.length > MAX_NEARBY ||
      tests.length > MAX_TESTS
        ? { truncated: true }
        : {}),
    },
    next: tourNext(),
  };
}

/**
 * What the tour says it is.
 *
 * It used to say what it had _covered of the question_, and it could not know
 * that. The claim was decided by matching the question's words against
 * identifier names: a word the tour's own symbols did not spell, and for which
 * some symbol somewhere in the graph did, came back as a stage the tour owed
 * the reader — `inspect`, with the tool description telling the model to make
 * exactly the one request it names.
 *
 * What that string match actually found, on the corpus: shopping-backend's
 * question says "from request handling through auth, provider logic, Prisma",
 * and the tour reported "handling" missing on the strength of `handlePayment`
 * and `handleCancel`, two deposit and order helpers with nothing to do with
 * handling a request. Vue's says "a component/template read", and "template"
 * came back missing because the compiler's AST has a `TemplateLiteral`. Zod's
 * ends "the returned result", and `ParseResult.data` made "result" a stage. In
 * five of the eight project-specific tours the server reported a hole it did
 * not have and spent the model a call on it — and the drill-down started there:
 * shopping-backend's eight follow-ups open with the `lookup` this `next` asked
 * for.
 *
 * The failure is not a threshold. A question names concepts and a graph holds
 * identifiers, and no lexical rule bridges the two: "request handling" is not
 * `handlePayment` and never will be. The server cannot know what the question
 * means, so it cannot know whether it answered it — and the selection audit
 * riding in the same payload says exactly that: each fact is compiler-verified,
 * but the shortlist was ranked against the question and whether it covers the
 * question is the caller's to judge.
 *
 * So the tour states what it returned, which is a fact, and leaves what to do
 * with it to the reader, which was never the server's to decide. A tour that
 * misses what the reader needs is a tour the reader keeps asking past — and the
 * models do exactly that, without being told to.
 */
function tourNext(): ITtscGraphNext {
  return resultNext(
    "answer",
    "This is what the graph holds for the query: the entrypoints it ranked, the flows they run, the paths and tests around them, and the anchors to cite. Nothing in it needs verifying, and anything past it is another request.",
  );
}

/**
 * The symbols the caller named, as the graph knows them.
 *
 * A name is not a word. Ranked as text, the reading `setupRenderEffect` — the
 * render effect Opus was asking about, and had written down — is shredded into
 * "setup", "render", "effect", and the tour opens on `queuePostRenderEffect`
 * instead. The model then traced `setupRenderEffect` by hand, which is the call
 * the tour exists to save.
 *
 * So each entry is resolved the way a handle is: the graph either holds that
 * symbol or it does not, and what it does not hold is dropped without ceremony.
 * A phrase is not a name and resolves to nothing, so prose costs the tour
 * nothing — which is what makes a guess free, and a repository the caller has
 * never seen safe to guess about.
 */
function namedNodesOf(
  graph: TtscGraphMemory,
  names: readonly string[],
): ReadonlySet<string> {
  const out = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (name.length === 0 || /\s/.test(name)) continue;
    // An ambiguous guess is not evidence. A name the project declares once is a
    // symbol the caller named; a name it declares many times is a word, and the
    // graph does not get to decide which one was meant. Resolving to the first
    // candidate decides anyway: Sonnet asked for `handlePointerDown`, Excalidraw
    // declares it on several classes, and the tour of a drawing app opened on
    // its line editor and cost eight calls. Boosting all of them instead only
    // spreads the same guess wider. Both are the graph inventing a belief the
    // caller did not have, so an ambiguous name is dropped, exactly like a name
    // the graph has never heard of.
    const resolved = resolveGraphHandle(graph, name);
    if (resolved.node !== undefined) out.add(resolved.node.id);
  }
  return out;
}

function tourSeedsOf(
  graph: TtscGraphMemory,
  entry: ITtscGraphEntrypoints,
  query: string,
  limit: number,
  rankedSeeds: readonly IRankedTourSeed[],
  rankedNamedSeeds: readonly IRankedTourSeed[] | undefined,
  terms: string[],
): ITtscGraphNode[] {
  const out: ITtscGraphNode[] = [];
  const seen = new Set<string>();
  const add = (node: ITtscGraphNode | undefined): void => {
    if (node === undefined || seen.has(node.id) || !isTourSeed(graph, node))
      return;
    seen.add(node.id);
    out.push(node);
  };
  // A symbol the question names is an entrypoint of the tour, and a name the
  // project declares more than once is not a name the project does not declare.
  // Zod's question says `schema.parse`; the graph holds three `parse`s, so the
  // mention came back as candidates rather than a node, and the tour dropped it
  // and opened on `fromJSONSchema` — the model's first move was to go and trace
  // `ZodType.parse` itself. The candidates arrive ranked by what the package
  // publishes, and a tour is a ranked product: take the reading the ranking put
  // first, which is the one a reader means.
  for (const mention of entry.mentions) {
    const mentioned = mention.node ?? mention.candidates?.[0];
    add(mentioned === undefined ? undefined : graph.node(mentioned.id));
  }
  if (hasExplicitSymbolHandle(graph, query)) {
    for (const hit of entry.hits) add(graph.node(hit.id));
  }
  // The symbols the caller named get seats, and the graph's own centre keeps the
  // rest. A name the *user* wrote is seeded outright, above — it is the symbol
  // the question is about. A name the *caller* wrote is a belief about where the
  // answer lives, which is worth a seat and is not worth the tour: the beliefs
  // are ranked among themselves and take half the seeds, and centrality fills
  // what is left. A caller that names nine symbols does not get nine names and
  // no centre, and one that names the wrong symbol still gets a tour.
  const share = Math.floor(limit * NAMED_SHARE);
  if (
    share > 0 &&
    rankedNamedSeeds !== undefined &&
    rankedNamedSeeds.length !== 0
  ) {
    for (const item of diverseTourSeeds(rankedNamedSeeds, terms, share))
      add(item.node);
  }
  // The other half is the graph's, and the names do not reach it. Weighting the
  // named symbols in this ranking too let them take both halves: Opus named ten
  // symbols along RxJS's subscribe path, they filled the seeds, and `operate` —
  // the second seed of the same tour without any names, and the head of the
  // operator chain the question asked about — fell out of it. The model fetched
  // it by hand and said so. A caller's belief about where the answer lives is
  // worth half a tour; the other half is what the codebase says is central,
  // including the symbol the caller did not think to name.
  for (const item of diverseTourSeeds(rankedSeeds, terms, limit))
    add(item.node);
  if (out.length === 0) {
    for (const hit of entry.hits) add(graph.node(hit.id));
  }
  return out.slice(0, limit);
}

function graphNodeOf(
  graph: TtscGraphMemory,
  node: ITtscGraphNode,
): ITtscGraphTour.INode {
  const span = node.implementation ?? node.evidence;
  const signature = signatureOf(graph, node);
  const doc = docOf(graph, node);
  const decorators = decoratorsOf(node);
  return {
    id: node.id,
    name: node.qualifiedName ?? node.name,
    kind: node.kind,
    file: node.file,
    ...(node.evidence?.startLine !== undefined
      ? { line: node.evidence.startLine }
      : {}),
    ...(span !== undefined
      ? {
          sourceSpan: {
            file: span.file,
            startLine: span.startLine,
            ...(span.endLine !== undefined ? { endLine: span.endLine } : {}),
          },
        }
      : {}),
    ...(signature !== undefined ? { signature } : {}),
    ...(doc !== undefined ? { doc } : {}),
    ...(decorators !== undefined ? { decorators } : {}),
  };
}

/**
 * A node a flow reached, as its handle and its line. Its span and signature are
 * already in the flow's `steps` and `anchors`, and carrying them a second time
 * cost half the tour's payload — enough that a client which caps a tool result
 * spilled the whole thing to a file, and the model shelled out to read back its
 * own answer.
 *
 * The file and the kind went the same way, for the same reason: a node id _is_
 * `path/to/file.ts#Owner.member:kind`, so a reached node that also carried them
 * bought one fact three times, and the flows are two thirds of a tour that is
 * re-sent whole on every turn of the conversation it opened. The flow's start
 * keeps the full node; the chain behind it does not need one.
 */
function traceNodeOf(node: ITtscGraphTrace.INode): ITtscGraphTour.IReached {
  return {
    id: node.id,
    name: node.name,
    ...(node.line !== undefined ? { line: node.line } : {}),
  };
}

/**
 * One flow of the tour, marked when either the walk or its steps were cut.
 *
 * Every node the flow reached is listed, including the ones its steps name. A
 * step is prose — `App.render -[calls at App.tsx:2093]-> renderScene` — and it
 * carries the name and the citation but not the _handle_, and the handle is
 * what a second call needs. Holding back the nodes the steps had named took
 * their ids away with them: Sonnet traced `mutateElement` by name, got the
 * several nodes that name, and re-traced it by id — two calls for one symbol,
 * four times over in a single Excalidraw tour, which went from five graph calls
 * to fifteen. What `reached` is for is not the story, which the steps tell; it
 * is the handles to go on with.
 */
function flowOf(
  graph: TtscGraphMemory,
  flow: {
    trace: ITtscGraphTrace;
    start: ITtscGraphTrace.INode;
    hops: readonly ITtscGraphTrace.IHop[];
    reached: readonly ITtscGraphTrace.INode[];
  },
): ITtscGraphTour.IFlow {
  return {
    start: flowStartOf(flow.start),
    steps: flow.hops
      .slice(0, MAX_FLOW_ANCHORS)
      .map((hop) => flowStepOf(graph, hop)),
    reached: flow.reached.map(traceNodeOf),
    ...(flow.trace.truncated || flow.hops.length > MAX_FLOW_ANCHORS
      ? { truncated: true }
      : {}),
  };
}

function flowStartOf(node: ITtscGraphTrace.INode): ITtscGraphTour.INode {
  return {
    id: node.id,
    name: node.name,
    kind: node.kind,
    file: node.file,
    ...(node.line !== undefined ? { line: node.line } : {}),
    ...(node.sourceSpan !== undefined
      ? {
          sourceSpan: {
            file: node.sourceSpan.file,
            startLine: node.sourceSpan.startLine,
            ...(node.sourceSpan.endLine !== undefined
              ? { endLine: node.sourceSpan.endLine }
              : {}),
          },
        }
      : {}),
    ...(node.signature !== undefined ? { signature: node.signature } : {}),
  };
}

/**
 * Identifier terms from the caller's symbol guesses used to align ranking.
 *
 * A question about TypeORM says "TypeORM", which splits into `type` and `orm`,
 * and both are inside the project's own name — they say nothing about which
 * part of the project is being asked about, while matching a hundred
 * identifiers. Whole-word equality is not enough to drop them, so a term the
 * project name contains goes too.
 *
 * One or two letters of an alphabet say too little to rank by. In a script
 * without case, such as Korean or Japanese, they are a whole word.
 */
function queryTermsOf(
  graph: TtscGraphMemory,
  names: readonly string[],
): string[] {
  const project = graph.project.toLowerCase();
  const out: string[] = [];
  for (const name of names) {
    for (const term of searchTerms(graph, name)) {
      if (SHORT_TERM.test(term) || project.includes(term)) continue;
      if (!out.includes(term)) out.push(term);
    }
  }
  return out;
}

const SHORT_TERM = /^\P{Lo}{1,2}$/u;

interface IRankedTourSeed {
  node: ITtscGraphNode;
  score: number;
  matchedTerms: ReadonlySet<string>;
}

const EMPTY_MATCHED_TERMS: ReadonlySet<string> = new Set();

/**
 * Score and sort every candidate tour seed once per tour request.
 *
 * Ranks each seed by normalized publication, bounded execution reach and
 * fan-in, then applies the caller's identifier alignment and broad-tour
 * damping. `computeCentrality` owns the underlying centrality score.
 */
function rankTourSeedItems(
  graph: TtscGraphMemory,
  terms: string[],
): IRankedTourSeed[] {
  const hasTerms = terms.length > 0;
  const termStems = hasTerms ? terms.map(stemWord) : [];
  // A word matches a term by equality, by an equal stem or by six leading
  // characters of the stems, and a stem opens its word. Either way the word
  // holds the first six characters of the term's stem.
  const termHeads = termStems.map((stem) => stem.slice(0, 6));
  const fileTermMatches = hasTerms ? new Map<string, number>() : undefined;
  const items: IRankedTourSeed[] = [];
  for (const node of graph.nodes) {
    if (!isTourSeed(graph, node)) continue;
    let matched: ReadonlySet<string>;
    let matchScore: number;
    if (hasTerms) {
      matched = matchedQueryTerms(node, terms, termStems, termHeads);
      let fileMatches = fileTermMatches!.get(node.file);
      if (fileMatches === undefined) {
        fileMatches = matchedTerms(
          identifierWords(node.file),
          terms,
          termStems,
        ).size;
        fileTermMatches!.set(node.file, fileMatches);
      }
      matchScore = matched.size * 8 + fileMatches * 2;
    } else {
      matched = EMPTY_MATCHED_TERMS;
      matchScore = 0;
    }
    let score = centralityOf(graph, node.id) + matchScore;
    score *= queryAlignmentFactor(matchScore, hasTerms);
    score *= broadTourDamping(node);
    if (score > 0) items.push({ node, score, matchedTerms: matched });
  }
  items.sort((a, b) => b.score - a.score);
  return items;
}

/** Centrality is reported on a 0..100 scale: 100 is this graph's most central. */
const CENTRALITY_SCALE = 100;
/** Execution reach is walked this deep and no further. */
const REACH_DEPTH = 4;
/**
 * Reach stops descending to another level once this many nodes are seen. The
 * check runs between levels, so one level may add more than this budget.
 */
const REACH_NODE_BUDGET = 400;
/** Invocation: the edges that mean "this makes that run". */
const INVOKE_KINDS = new Set<string>(["calls", "instantiates", "renders"]);
const DISPATCH_KINDS = new Set<string>(["overrides", "implements"]);

const centralityCache = new WeakMap<TtscGraphMemory, Map<string, number>>();

function centralityOf(graph: TtscGraphMemory, id: string): number {
  let ranks = centralityCache.get(graph);
  if (ranks === undefined) {
    ranks = computeCentrality(graph);
    centralityCache.set(graph, ranks);
  }
  return ranks.get(id) ?? 0;
}

/**
 * Three facts, one product: `log2(1 + published) * max(reach, fan-in)`.
 *
 * - _Published_: how many modules put the symbol on the wire, counting the class
 *   that owns it — a member is published by publishing its owner.
 * - _Reach_: how many production files its forward invocation chain touches,
 *   crossing from an abstract declaration to the implementations, the way
 *   execution does. This is what separates an entry that drives half the
 *   framework from a fat method whose fifty calls stay in its own file.
 * - _Fan-in_: how many production call sites invoke it. This is what separates
 *   the spine everything runs through from a leaf beside it.
 *
 * The product means a symbol must be public _and_ load-bearing: a utility is
 * published everywhere but drives nothing and dies on the max term's
 * normalization; an internal engine drives everything but is published nowhere
 * and dies on the surface term. Tests and generated support files are not part
 * of the structure being toured and stay out of all three.
 */
function computeCentrality(graph: TtscGraphMemory): Map<string, number> {
  const productionFileCache = new Map<string, boolean>();
  const production = (node: ITtscGraphNode): boolean => {
    if (node.external || node.ignored) return false;
    let cached = productionFileCache.get(node.file);
    if (cached === undefined) {
      cached = !isTestPath(node.file) && !isNoisePath(node.file);
      productionFileCache.set(node.file, cached);
    }
    return cached;
  };

  const invokedCache = new Map<string, string[]>();
  const invoked = (id: string): string[] => {
    const cached = invokedCache.get(id);
    if (cached !== undefined) return cached;
    const out: string[] = [];
    for (const edge of graph.outgoing(id)) {
      if (INVOKE_KINDS.has(edge.kind)) out.push(edge.to);
    }
    // Whether the declaration has a body is a declaration fact, not an edge
    // count. A concrete method that returns a literal, does local arithmetic or
    // throws has a body and no invocation edges at all, and counting edges
    // ranked it as though it were an abstract member — then walked its
    // implementations as if the call had to dispatch. `runTrace` stopped using
    // that proxy in #828; this was the second copy of it.
    const node = graph.node(id);
    if (node !== undefined && !hasDeclarationBody(graph, node)) {
      for (const edge of graph.incoming(id)) {
        if (DISPATCH_KINDS.has(edge.kind)) out.push(edge.from);
      }
    }
    invokedCache.set(id, out);
    return out;
  };

  const reachOf = (id: string): number => {
    const seen = new Set<string>([id]);
    const files = new Set<string>();
    let frontier = [id];
    for (
      let depth = 0;
      depth < REACH_DEPTH && seen.size < REACH_NODE_BUDGET;
      depth++
    ) {
      const next: string[] = [];
      for (const current of frontier) {
        for (const to of invoked(current)) {
          if (seen.has(to)) continue;
          const target = graph.node(to);
          if (target === undefined || !production(target)) continue;
          seen.add(to);
          files.add(target.file);
          next.push(to);
        }
      }
      if (next.length === 0) break;
      frontier = next;
    }
    return files.size;
  };

  const out = new Map<string, number>();
  const candidates: { id: string; surface: number; fanIn: number }[] = [];
  for (const node of graph.nodes) {
    if (!production(node)) continue;
    const surface = publicFanIn(graph, node.id);
    if (surface <= 0) continue;
    let fanIn = 0;
    for (const edge of graph.incoming(node.id)) {
      if (!INVOKE_KINDS.has(edge.kind)) continue;
      const caller = graph.node(edge.from);
      if (caller !== undefined && production(caller)) fanIn++;
    }
    candidates.push({ id: node.id, surface, fanIn });
  }

  let reachMax = 1;
  let fanInMax = 1;
  const reaches = new Map<string, number>();
  for (const candidate of candidates) {
    const reach = reachOf(candidate.id);
    reaches.set(candidate.id, reach);
    if (reach > reachMax) reachMax = reach;
    if (candidate.fanIn > fanInMax) fanInMax = candidate.fanIn;
  }

  let max = 0;
  const raw = new Map<string, number>();
  for (const candidate of candidates) {
    const load = Math.max(
      (reaches.get(candidate.id) ?? 0) / reachMax,
      candidate.fanIn / fanInMax,
    );
    const score = Math.log2(1 + candidate.surface) * load;
    raw.set(candidate.id, score);
    if (score > max) max = score;
  }
  if (max > 0) {
    for (const [id, score] of raw)
      out.set(id, (score / max) * CENTRALITY_SCALE);
  }
  return out;
}

/**
 * A tour ranks and walks the project's surface.
 *
 * Not because a closure is beneath an index — a trace, a lookup, or a details
 * request answers with one, and that is what the specific-flow lane needed. It
 * is because the seed score leans on reach, and reach breaks when it counts
 * them. Reach stands in for "gets to the code that does the work", and a method
 * whose body is full of callbacks lands in more files than one that calls three
 * things and means them: TypeORM's `SelectQueryBuilder` outranked its insert
 * path on breadth alone, and the tour it led came back a walk through the query
 * builder's fluent API — escape, clone, addSelect, limit, offset — while the
 * insert flow that reaches the broadcaster, the metadata, and the driver fell
 * out of the tour entirely. Wide and shallow beat deep and few, and the model
 * went back to the files.
 *
 * So the surface is scored by the surface, and the body is answered when it is
 * asked for. The specific-flow lane wants the closures and gets them; the
 * orientation lane wants the surface and gets that. Judged by the answer rather
 * than the token count, the gated tour is the better one: it reaches the
 * broadcaster and the driver, where the ungated tour reached `limit` and
 * `offset`.
 */
function isTourSeed(graph: TtscGraphMemory, node: ITtscGraphNode): boolean {
  return (
    node.closure !== true &&
    TOUR_SEED_KINDS.has(node.kind) &&
    (node.kind !== "property" || executionDegree(graph, node.id).out > 0) &&
    !node.external &&
    !node.ignored &&
    node.evidence !== undefined &&
    !isNoisePath(node.file)
  );
}

function flowSeedIdsOf(seeds: ITtscGraphNode[]): string[] {
  const executable = seeds.filter((node) =>
    ["function", "method", "property", "variable"].includes(node.kind),
  );
  const source = executable.length === 0 ? seeds : executable;
  return source.map((node) => node.id);
}

/**
 * True when two flows land in mostly the same places — the same story told
 * twice. Overlap is measured against the smaller flow, so a short chain fully
 * contained in a longer one counts as told, which is what a sibling entry
 * (`parse` beside `safeParse`) actually is.
 *
 * Neither side matches when it is empty, and the two are empty for different
 * reasons. An empty CANDIDATE reached nothing, so it is not a flow at all and
 * the caller settles it before asking here. An empty TOLD would mean the tour
 * had published a flow that reached nothing; it cannot now, and while it could,
 * this function reported every later candidate as a synonym of that emptiness.
 * One directly self-recursive function — a retry loop, a tree walk, a parser's
 * descent — produced exactly that set, and the tour lost every real flow ranked
 * after it.
 */
function overlaps(candidate: Set<string>, told: Set<string>): boolean {
  if (candidate.size === 0 || told.size === 0) return false;
  const smaller = candidate.size <= told.size ? candidate : told;
  const larger = smaller === candidate ? told : candidate;
  let shared = 0;
  for (const id of smaller) if (larger.has(id)) shared++;
  return shared / smaller.size >= FLOW_OVERLAP;
}

function isTourTraceNode(
  graph: TtscGraphMemory,
  node: ITtscGraphTrace.INode,
): boolean {
  return graph.node(node.id)?.closure !== true && !isNoisePath(node.file);
}

/**
 * The nodes a flow reached, derived from the hops that survived.
 *
 * Deriving it rather than filtering it beside them is what makes a dangling
 * step impossible: a step can only name endpoints of a kept hop, and every such
 * endpoint is here. Filtering the two independently is what let a step narrate
 * a chain from a node the same flow reported it had never reached.
 */
function reachedOf(
  graph: TtscGraphMemory,
  trace: ITtscGraphTrace,
  hops: readonly ITtscGraphTrace.IHop[],
): ITtscGraphTrace.INode[] {
  const touched = new Set(hops.flatMap((hop) => [hop.from, hop.to]));
  return trace.reached.filter(
    (node) => touched.has(node.id) && isTourTraceNode(graph, node),
  );
}

/**
 * The hops a flow keeps, and the hops it would keep if the cut were not
 * applied.
 *
 * Degree cannot tell a logger from a database commit. Both are called from many
 * sites and call nothing onward, so no threshold on `isSharedUtility` separates
 * the noise the cut exists to remove from the point where a runtime flow does
 * its work. Rather than guess, this returns both readings and lets the caller
 * demote instead of delete.
 *
 * A hub the flow continues past always keeps its inbound hop. Dropping it left
 * the outbound step narrating a chain from a node the same flow reported it
 * never reached, which is incoherent whatever that node means, so this one is
 * not a judgement call and is applied unconditionally.
 *
 * `demotable` is non-empty exactly when the cut would empty the flow — when
 * every hop it has lands on a hub. That is the shape the caller holds back and
 * tells only if the tour finishes with nothing else, so a wrapper around a
 * logger never displaces a real chain and a lone terminal action is never
 * erased.
 */
function tourHops(
  graph: TtscGraphMemory,
  hops: readonly ITtscGraphTrace.IHop[],
): { kept: ITtscGraphTrace.IHop[]; demotable: ITtscGraphTrace.IHop[] } {
  const eligible = hops.filter((hop) => isTourHop(graph, hop));
  const departures = new Set(eligible.map((hop) => hop.from));
  const kept = eligible.filter(
    (hop) => !isSharedUtility(graph, hop.to) || departures.has(hop.to),
  );
  return { kept, demotable: kept.length === 0 ? eligible : [] };
}

function isTourHop(graph: TtscGraphMemory, hop: ITtscGraphTrace.IHop): boolean {
  const from = graph.node(hop.from);
  const to = graph.node(hop.to);
  return (
    from !== undefined &&
    to !== undefined &&
    from.closure !== true &&
    to.closure !== true &&
    !STRUCTURAL_KINDS.has(hop.kind) &&
    !isNoisePath(from.file) &&
    !isNoisePath(to.file)
  );
}

// A fan-in hub that drives no further execution: reached from a dozen-plus
// sites yet calling nothing onward (a shared type, guard, or leaf helper). It is
// a terminus, not a step in the runtime call chain, so the tour drops it from
// the flow to keep the meaningful chain legible — it still surfaces as a seed,
// nearby node, or detail when it is itself the subject.
//
// The `in >= 12` cut is not a fixture-tuned constant: because real-in-degree is
// heavy-tailed, this fixed count lands at the ~93rd percentile of fan-in across
// every benchmark project (900–16k nodes, 92.4–95.5%), so it selects the same
// "top few percent of hubs" band regardless of project size, while the absolute
// floor makes it a no-op on small graphs that have no genuine hub. The `out <= 1`
// guard keeps thin pass-throughs out but never prunes a real branching step.
//
// The fan-in counted is EXECUTION fan-in. `realDegree` also counts `type_ref`
// and `extends`, and a widely referenced type is not a call hub: a `Config`
// class named in twelve parameter positions and constructed once was read as a
// hub and cut out of the flow that constructs it. Popularity as a name is not
// popularity as a call.
function isSharedUtility(graph: TtscGraphMemory, id: string): boolean {
  const execution = executionDegree(graph, id);
  return execution.in >= 12 && execution.out <= 1;
}

function flowStepOf(graph: TtscGraphMemory, hop: ITtscGraphTrace.IHop): string {
  const from = graph.node(hop.from);
  const to = graph.node(hop.to);
  const lhs = from?.qualifiedName ?? from?.name ?? hop.from;
  const rhs = to?.qualifiedName ?? to?.name ?? hop.to;
  const evidence = hop.evidence;
  const at =
    evidence === undefined ? "" : ` at ${evidence.file}:${evidence.startLine}`;
  return `${lhs} -[${hop.kind}${at}]-> ${rhs}`;
}

/**
 * True when the node at the other end of an edge is a closure.
 *
 * A tour scores the surface, and a closure is not on it — but a closure's edges
 * still land on surface nodes, and counted there they move the score of the
 * very declarations a tour ranks. Keeping closures out of the seed list was not
 * enough: TypeORM's tour still traded its insert flow for a walk through the
 * query builder's fluent API. The surface is scored by the surface.
 */
function touchesClosure(graph: TtscGraphMemory, id: string): boolean {
  return graph.node(id)?.closure === true;
}

function executionDegree(
  graph: TtscGraphMemory,
  id: string,
): {
  in: number;
  out: number;
} {
  let incoming = 0;
  let outgoing = 0;
  for (const edge of graph.outgoing(id))
    if (EXECUTION_KINDS.has(edge.kind) && !touchesClosure(graph, edge.to))
      outgoing++;
  for (const edge of graph.incoming(id))
    if (EXECUTION_KINDS.has(edge.kind) && !touchesClosure(graph, edge.from))
      incoming++;
  return { in: incoming, out: outgoing };
}

/**
 * How many modules put a symbol on the wire — counting the one that owns it.
 *
 * A method is not exported; its class is. `Observable.subscribe` and
 * `ZodType.parse` carry an export fan-in of zero, because nothing re-exports a
 * member: what a package publishes is `Observable`, and calling `subscribe` on
 * it is what publishing `Observable` was for. Scored on its own fan-in, the
 * public method a whole library exists to be called through ranks below every
 * loose function beside it, and a list of English verbs — `parse`, `subscribe`,
 * `render` — was what used to put it back.
 *
 * A member inherits the surface of what contains it. That is an edge the graph
 * already draws, and it says the same thing in a codebase whose classes are
 * named in Japanese.
 */
function publicFanIn(graph: TtscGraphMemory, id: string): number {
  const own = exportFanIn(graph, id);
  const owner = ownerOf(graph, id);
  return owner === undefined ? own : Math.max(own, exportFanIn(graph, owner));
}

function ownerOf(graph: TtscGraphMemory, id: string): string | undefined {
  for (const edge of graph.incoming(id)) {
    if (edge.kind !== "contains") continue;
    const owner = graph.node(edge.from);
    if (owner !== undefined && owner.kind !== "file") {
      return owner.id;
    }
  }
  return undefined;
}

function matchedQueryTerms(
  node: ITtscGraphNode,
  terms: string[],
  termStems: readonly string[],
  termHeads: readonly string[],
): ReadonlySet<string> {
  const wordsOf = (name: string): readonly string[] =>
    identifierWords.matching(name, name.toLowerCase(), termHeads);
  const own = wordsOf(node.name);
  const qualified =
    node.qualifiedName !== undefined && node.qualifiedName !== node.name
      ? wordsOf(node.qualifiedName)
      : own;
  const words = qualified === own ? own : [...own, ...qualified];
  return words.length === 0
    ? EMPTY_MATCHED_TERMS
    : matchedTerms(words, terms, termStems);
}

function matchedTerms(
  words: readonly string[],
  terms: string[],
  termStems: readonly string[],
): Set<string> {
  const wordSet = new Set(words);
  const wordStems = words.map(stemWord);
  const stems = new Set(wordStems);
  const matched = new Set<string>();
  for (let i = 0; i < terms.length; i++) {
    const term = terms[i]!;
    const termStem = termStems[i]!;
    if (
      wordSet.has(term) ||
      stems.has(termStem) ||
      wordStems.some((wordStem) => commonPrefixLength(termStem, wordStem) >= 6)
    ) {
      matched.add(term);
    }
  }
  return matched;
}

/**
 * Greedy set cover over the query's terms: each pick is the highest-scoring
 * candidate that still covers a term no pick covers yet, so the seeds spread
 * across the question instead of crowding onto its loudest word.
 *
 * It picks `count` of them, not all of them. Ordering every candidate cost
 * O(n²) — on VS Code, where tens of thousands of symbols score above zero, one
 * tour spent six minutes ranking seeds it then threw away, because the caller
 * keeps only the first few. Stopping at `count` makes the cover O(count · n)
 * candidate visits, marking same-file restatements once per pick so neither
 * restatement checks nor array splicing scale quadratically.
 */
function diverseTourSeeds<
  T extends {
    node: ITtscGraphNode;
    score: number;
    matchedTerms: ReadonlySet<string>;
  },
>(items: readonly T[], terms: string[], count: number): T[] {
  if (items.length <= 1 || terms.length === 0) return items.slice(0, count);
  const out: T[] = [];
  const excluded = new Uint8Array(items.length);
  const byFile = new Map<string, number[]>();
  for (let i = 0; i < items.length; i++) {
    const file = items[i]!.node.file;
    let group = byFile.get(file);
    if (group === undefined) {
      group = [];
      byFile.set(file, group);
    }
    group.push(i);
  }
  const stemmedNameWords: (string[] | undefined)[] = new Array(items.length);
  const wordsOf = (index: number): string[] =>
    (stemmedNameWords[index] ??= identifierWords(items[index]!.node.name).map(
      stemWord,
    ));
  const uncovered = new Set(terms);
  while (out.length < count) {
    let bestIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < items.length; i++) {
      if (excluded[i] !== 0) continue;
      const item = items[i]!;
      let coverage = 0;
      for (const term of item.matchedTerms) if (uncovered.has(term)) coverage++;
      const score = coverage * 120 + item.score;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i;
      }
    }
    if (bestIndex === -1) break;
    const picked = items[bestIndex]!;
    out.push(picked);
    excluded[bestIndex] = 1;
    for (const term of picked.matchedTerms) uncovered.delete(term);
    const sameFile = byFile.get(picked.node.file);
    if (sameFile !== undefined && sameFile.length > 1) {
      const pickedWords = wordsOf(bestIndex);
      for (const index of sameFile) {
        if (excluded[index] === 0 && restatesWords(pickedWords, wordsOf(index)))
          excluded[index] = 1;
      }
    }
  }
  return out;
}

/**
 * Whether a candidate seed in the same file would only say again what a chosen
 * seed says: a name the chosen one already contains word for word.
 *
 * `LinearElementEditor.handlePointerMove` and its `...InEditMode` sibling, and
 * `renderNewElementScene` beside its own throttled twin, took four of the five
 * seeds on Excalidraw's edit-pipeline tour. The mutation and history layers the
 * question named took none, and Sonnet spent twenty-two graph calls finding
 * them. A seed that restates a chosen one is a slot spent on a fact the tour
 * already has.
 */
function restatesWords(
  chosenWords: readonly string[],
  candidateWords: readonly string[],
): boolean {
  const [shorter, longer] =
    chosenWords.length <= candidateWords.length
      ? [chosenWords, candidateWords]
      : [candidateWords, chosenWords];
  return (
    shorter.length > 0 && shorter.every((word, index) => longer[index] === word)
  );
}

function queryAlignmentFactor(matchScore: number, hasTerms: boolean): number {
  if (!hasTerms) return 1;
  if (matchScore >= 24) return 1.45;
  if (matchScore >= 8) return 1.15;
  return 0.45;
}

/**
 * What a tour demotes, without reading a word of the name.
 *
 * This used to hold four lists of English words -- error, exception, config,
 * env, option, port, serialize, deserialize, internal, private -- and it
 * quartered the score of any symbol whose name contained one, unless the
 * question contained it too. A codebase that names its errors `エラー` was never
 * damped, and a question asked in Japanese never lifted the damping. The lists
 * were a guess about the language, not a fact about the code.
 *
 * A leading underscore stays: it is punctuation, and it means the same thing in
 * every language a symbol can be named in. Everything else a tour used to
 * demote by vocabulary -- a config bag, an error type, a serializer -- the
 * score already demotes by structure: they run nothing, so they carry no
 * execution degree and no execution reach.
 */
function broadTourDamping(node: ITtscGraphNode): number {
  return isPrivateLike(node) ? 0.25 : 1;
}

function isPrivateLike(node: ITtscGraphNode): boolean {
  // The leading underscore is punctuation, not vocabulary: it means the same
  // in a codebase whose symbols are named in Japanese as in one named in
  // English. The words that used to sit here -- "inner", "internal",
  // "private" -- did not.
  const name = node.qualifiedName ?? node.name;
  return name.startsWith("_") || name.includes("._");
}

function hasExplicitSymbolHandle(
  graph: TtscGraphMemory,
  query: string,
): boolean {
  return (
    /`[^`]+`/.test(query) || SymbolNotation.dotted(graph, query).length !== 0
  );
}

/** How many leading path segments two files share. */
function sharedPathDepth(a: string, b: string): number {
  const left = a.split("/");
  const right = b.split("/");
  let shared = 0;
  while (
    shared < left.length - 1 &&
    shared < right.length - 1 &&
    left[shared] === right[shared]
  )
    shared++;
  return shared;
}

function isNoisePath(file: string): boolean {
  return isSupportPath(file);
}

/**
 * A question and the code it asks about name the same thing in different parts
 * of speech: the asker writes "scene mutation", the symbol is `mutateElement`.
 * Inflection alone does not bridge that — "mutation" and "mutate" share five
 * characters and the prefix rule wants six — so a tour of Excalidraw's edit
 * pipeline seeded four renderers, never surfaced the mutation layer the
 * question named, and Sonnet went and found it itself in twenty-one further
 * graph calls.
 *
 * Stripping the derivational suffixes as well collapses both spellings onto the
 * same stem, so the noun in the question reaches the verb in the code.
 */
function stemWord(word: string): string {
  for (const suffix of [
    "ation",
    "ing",
    "ment",
    "ence",
    "ance",
    "ion",
    "ity",
    "ed",
    "es",
    "s",
  ]) {
    if (word.length > suffix.length + 3 && word.endsWith(suffix)) {
      return trimTrailingE(word.slice(0, -suffix.length));
    }
  }
  return trimTrailingE(word);
}

function trimTrailingE(word: string): string {
  return word.length > 4 && word.endsWith("e") ? word.slice(0, -1) : word;
}

function commonPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * The code paths around each selected symbol: what runs it, what it runs, and
 * what it is declared against — in that order, once each.
 *
 * `dependsOn` is the union of what a symbol calls and what it names in a type
 * position, so walking `calls`, then `types`, then `dependsOn` listed the same
 * neighbour under three labels, and the ten nearby slots of Excalidraw's edit
 * tour went: `_renderInteractiveScene` as a call, `_renderInteractiveScene` as
 * a type, `InteractiveSceneRenderConfig` as a type, and the same again for the
 * next symbol. Two of five stages consumed the whole list, and the stage the
 * reader would have to look up next — who calls the mutation — was not in it.
 * Sonnet then asked the graph "who calls this" thirteen times.
 *
 * So a neighbour is named once, and the callers come first. A tour follows what
 * runs; a type reference is the weakest thing a symbol can say about itself,
 * and it goes last, where the cap can drop it without dropping a call path.
 */
function nearbyAnchorsOf(details: ITtscGraphDetails): ITtscGraphTour.IAnchor[] {
  const perNode = details.nodes.map((node) => {
    // The selected symbol is not near itself. It is an entrypoint, with its
    // span, its signature and its doc, and it is an answer anchor under that
    // name — a third copy here spent half the nearby list saying what the top
    // of the tour already said.
    const anchors: ITtscGraphTour.IAnchor[] = [];
    const named = new Set<string>([node.name]);
    for (const ref of [
      ...(node.dependedOnBy ?? []),
      ...(node.calls ?? []),
      ...(node.implementedBy ?? []),
      ...(node.dependsOn ?? []),
      ...(node.types ?? []),
    ]) {
      if (named.has(ref.name)) continue;
      named.add(ref.name);
      anchors.push(
        ...anchorFromEvidence(
          `${ref.relation} ${ref.name}`,
          ref.name,
          ref.evidence,
        ),
      );
    }
    return anchors;
  });

  // A stage at a time, not a symbol at a time. The list is capped, and taken
  // symbol by symbol the first one's neighbourhood filled it: Excalidraw's
  // renderer spent six of the ten slots on its own callees and types, and the
  // mutation, the history and the collaboration the question named got none.
  const anchors: ITtscGraphTour.IAnchor[] = [];
  const told = new Set<string>();
  const depth = Math.max(0, ...perNode.map((list) => list.length));
  for (let index = 0; index < depth; index++)
    for (const list of perNode) {
      const anchor = list[index];
      if (anchor === undefined || told.has(anchor.name)) continue;
      told.add(anchor.name);
      anchors.push(anchor);
    }
  return uniqueAnchors(anchors);
}

/**
 * The tests that exercise the tour's symbols, nearest first.
 *
 * A subject is covered by more than one suite: NestJS's
 * `NestFactoryStatic.create` is called by three GraphQL end-to-end specs under
 * integration/ and by the unit spec that sits beside the code, and the tour's
 * slots went to whichever the edge list happened to hold first — the e2e ones.
 * So the model globbed the disk for `packages/core/test/nest-factory.spec.ts`,
 * which the graph had all along. A test that lives next to its subject is the
 * one a newcomer reads, so the anchors come back ordered by how much of the
 * subject's path the test shares.
 */
function testAnchorsOf(
  graph: TtscGraphMemory,
  seedIds: string[],
): ITtscGraphTour.IAnchor[] {
  const anchors: ITtscGraphTour.IAnchor[] = [];
  for (const id of seedIds) {
    const subject = graph.node(id);
    const near: Array<{
      proximity: number;
      anchors: ITtscGraphTour.IAnchor[];
    }> = [];
    for (const edge of graph.incoming(id)) {
      const node = graph.node(edge.from);
      if (node === undefined || !isTestPath(node.file)) continue;
      near.push({
        proximity: sharedPathDepth(subject?.file ?? "", node.file),
        anchors: [
          ...anchorFromNode("test coverage", graphNodeOf(graph, node)),
          ...anchorFromEvidence(
            `${edge.kind} ${node.qualifiedName ?? node.name}`,
            node.qualifiedName ?? node.name,
            edge.evidence,
          ),
        ],
      });
    }
    near.sort((a, b) => b.proximity - a.proximity);
    for (const item of near) anchors.push(...item.anchors);
    const impact = runTrace(graph, {
      type: "trace",
      from: id,
      direction: "impact",
      maxDepth: 4,
      maxNodes: 16,
    }).result;
    for (const node of impact.reached) {
      if (node.roles?.includes("test")) {
        anchors.push(...anchorFromNode("test coverage", node));
      }
    }
  }
  return uniqueAnchors(anchors);
}

function uniqueIds(ids: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function anchorFromNode(
  reason: string,
  node: ITtscGraphTour.INode | ITtscGraphTrace.INode | undefined,
): ITtscGraphTour.IAnchor[] {
  if (node === undefined) return [];
  const span =
    "sourceSpan" in node && node.sourceSpan !== undefined
      ? node.sourceSpan
      : node.line !== undefined
        ? { file: node.file, startLine: node.line }
        : undefined;
  if (span === undefined) return [];
  return [
    {
      reason,
      id: node.id,
      name: node.name,
      kind: node.kind,
      file: span.file,
      startLine: span.startLine,
      ...(span.endLine !== undefined ? { endLine: span.endLine } : {}),
    },
  ];
}

function anchorFromEvidence(
  reason: string,
  name: string,
  evidence: ITtscGraphEvidence | undefined,
): ITtscGraphTour.IAnchor[] {
  if (evidence === undefined) return [];
  return [
    {
      reason,
      name,
      file: evidence.file,
      startLine: evidence.startLine,
      ...(evidence.endLine !== undefined ? { endLine: evidence.endLine } : {}),
    },
  ];
}

function uniqueAnchors(
  anchors: ITtscGraphTour.IAnchor[],
): ITtscGraphTour.IAnchor[] {
  const out: ITtscGraphTour.IAnchor[] = [];
  const seen = new Set<string>();
  for (const anchor of anchors) {
    const key = `${anchor.file}:${anchor.startLine}:${anchor.name}:${anchor.reason}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(anchor);
  }
  return out;
}

function bound(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n = value === undefined || !Number.isFinite(value) ? fallback : value;
  return Math.max(min, Math.min(max, Math.floor(n)));
}
