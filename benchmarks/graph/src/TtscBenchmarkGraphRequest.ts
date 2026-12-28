import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";

/**
 * Reads the requests of `@ttsc/graph` and its answers in a recorded trace.
 *
 * `ITtscGraphApplication` declares both. A unit holds the kinds and the fields
 * that are read here to that declaration.
 */
export namespace TtscBenchmarkGraphRequest {
  /** The kinds of requests that the server takes. */
  export type Kind =
    | "details"
    | "entrypoints"
    | "escape"
    | "lookup"
    | "overview"
    | "tour"
    | "trace";

  /** Parts of an answer whose size the audit reports. */
  export type Part =
    | "detailsDependency"
    | "detailsMemberSignature"
    | "detailsSignature"
    | "lookupSignature"
    | "tour"
    | "traceEvidence"
    | "tracePathSignature";

  /** The choices of one request, without its names and texts. */
  export type Choices = Record<string, string | number | boolean | undefined>;

  /** What one answer holds. */
  export interface IAnswer {
    /** Kind of the request that it answers. */
    kind: Kind;

    /** Entries of each list. */
    counts: Record<string, number>;

    /** Characters of each reported part. */
    chars: Partial<Record<Part, number>>;

    /** Whether the answer says that it left something out. */
    truncated: boolean;
  }

  type Fields = Record<string, unknown>;

  /** The single tool of the server. */
  const TOOL = "inspect_typescript_graph";

  /** Lists of one declaration in `details` that name other declarations. */
  const REFERENCES = [
    "calls",
    "types",
    "implementedBy",
    "dependsOn",
    "dependedOnBy",
  ];

  const REQUESTS: Record<Kind, (request: Fields) => Choices> = {
    details: (request) => ({
      handles: list(request.handles).length,
      neighbors: request.neighbors === true,
      neighborLimit: number(request.neighborLimit),
      memberLimit: number(request.memberLimit),
      dependencyLimit: number(request.dependencyLimit),
    }),
    entrypoints: (request) => ({
      limit: number(request.limit),
      neighbors: number(request.neighbors),
      queryChars: length(request.query),
    }),
    escape: (request) => ({ reasonChars: length(request.reason) }),
    lookup: (request) => ({
      limit: number(request.limit),
      queryChars: length(request.query),
    }),
    overview: (request) => ({ aspect: text(request.aspect) ?? "all" }),
    tour: (request) => ({
      reinterpretations: list(request.reinterpretations).length,
      limit: number(request.limit),
      includeTests: request.includeTests !== false,
    }),
    trace: (request) => ({
      direction: text(request.direction) ?? "forward",
      focus: text(request.focus) ?? "all",
      path: length(request.to) > 0,
      complete: request.complete === true,
      maxDepth: number(request.maxDepth),
      maxNodes: number(request.maxNodes),
    }),
  };

  const ANSWERS: Record<
    Kind,
    (answer: Fields) => Pick<IAnswer, "chars" | "counts">
  > = {
    details: (answer) => {
      const nodes = list(answer.nodes);
      const members = nodes.flatMap((node) => list(node.members));
      const references = nodes.flatMap((node) =>
        REFERENCES.map((name) => node[name]),
      );
      return {
        counts: {
          ...counts(answer, "nodes", "unknown", "ambiguous"),
          members: members.length,
          references: sum(references.map((value) => size(value))),
        },
        chars: {
          detailsDependency: sum(references.map(json)),
          detailsMemberSignature: signatures(members),
          detailsSignature: signatures(nodes),
        },
      };
    },
    entrypoints: (answer) => ({
      counts: counts(answer, "hits", "mentions", "neighborhood"),
      chars: { lookupSignature: signatures(list(answer.hits)) },
    }),
    escape: () => ({ counts: {}, chars: {} }),
    lookup: (answer) => ({
      counts: counts(answer, "hits"),
      chars: { lookupSignature: signatures(list(answer.hits)) },
    }),
    overview: (answer) => ({
      counts: counts(answer, "publicApi", "hotspots", "layers"),
      chars: {},
    }),
    tour: (answer) => ({
      counts: counts(
        answer,
        "entrypoints",
        "primaryFlow",
        "nearby",
        "tests",
        "answerAnchors",
      ),
      chars: { tour: json(answer) },
    }),
    trace: (answer) => ({
      counts: counts(answer, "hops", "reached", "path", "candidates"),
      chars: {
        traceEvidence: sum(list(answer.hops).map((hop) => json(hop.evidence))),
        tracePathSignature: signatures(list(answer.path)),
      },
    }),
  };

  /** Returns the request inside the arguments of a call of the server. */
  export function of(name: string, input: unknown): Fields | undefined {
    const { isRecord } = TtscBenchmarkObject;
    return name === TOOL && isRecord(input) && isRecord(input.request)
      ? input.request
      : undefined;
  }

  /** Returns the choices of a request, or nothing for a call of another tool. */
  export function choices(name: string, input: unknown): Choices {
    const request = of(name, input);
    return request !== undefined && isKind(request.type)
      ? { type: request.type, ...REQUESTS[request.type](request) }
      : {};
  }

  /** Measures the text that the server answered. */
  export function measure(name: string, answer: string): IAnswer | undefined {
    if (name !== TOOL) return undefined;
    let output: unknown;
    try {
      output = JSON.parse(answer);
    } catch {
      return undefined;
    }
    const { isRecord } = TtscBenchmarkObject;
    if (!isRecord(output) || !isRecord(output.result)) return undefined;
    const { result } = output;
    if (!isKind(result.type)) return undefined;
    return {
      kind: result.type,
      ...ANSWERS[result.type](result),
      truncated: result.truncated === true,
    };
  }

  /**
   * Tells whether a trace without a target asked for, or returned, a broad part
   * of the graph. A path between two named symbols is cheaper.
   */
  export function isBroadTrace(choice: Choices, outputChars: number): boolean {
    return (
      choice.type === "trace" &&
      choice.path !== true &&
      (choice.complete === true ||
        number(choice.maxNodes) >= 30 ||
        number(choice.maxDepth) >= 6 ||
        outputChars >= 16_000)
    );
  }

  function isKind(value: unknown): value is Kind {
    return typeof value === "string" && Object.hasOwn(REQUESTS, value);
  }

  function counts(answer: Fields, ...names: string[]): Record<string, number> {
    return Object.fromEntries(names.map((name) => [name, size(answer[name])]));
  }

  function signatures(entries: readonly Fields[]): number {
    return sum(entries.map((entry) => length(entry.signature)));
  }

  function list(value: unknown): Fields[] {
    return Array.isArray(value)
      ? value.map((entry) => (TtscBenchmarkObject.isRecord(entry) ? entry : {}))
      : [];
  }

  function size(value: unknown): number {
    return Array.isArray(value) ? value.length : 0;
  }

  function json(value: unknown): number {
    return JSON.stringify(value)?.length ?? 0;
  }

  function length(value: unknown): number {
    return typeof value === "string" ? value.length : 0;
  }

  function text(value: unknown): string | undefined {
    return typeof value === "string" ? value : undefined;
  }

  function number(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) ? value : 0;
  }

  function sum(values: readonly number[]): number {
    return values.reduce((total, value) => total + value, 0);
  }
}
