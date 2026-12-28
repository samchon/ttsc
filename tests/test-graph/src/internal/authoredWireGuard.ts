import type { ITtscGraphDecorator } from "../../../../packages/graph/src/structures/ITtscGraphDecorator";
import type { ITtscGraphDocTag } from "../../../../packages/graph/src/structures/ITtscGraphDocTag";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphNode } from "../../../../packages/graph/src/structures/ITtscGraphNode";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import type { ITtscGraphSpan } from "../../../../packages/graph/src/structures/ITtscGraphSpan";
import type { TtscGraphDumpEdgeKind } from "../../../../packages/graph/src/structures/TtscGraphDumpEdgeKind";
import type { TtscGraphDumpNodeKind } from "../../../../packages/graph/src/structures/TtscGraphDumpNodeKind";
import type { TtscGraphNodeModifier } from "../../../../packages/graph/src/structures/TtscGraphNodeModifier";

/**
 * The wire guard of the unit cases, in place of the one typia generates.
 *
 * `config/register-unit-loader.mjs` serves this file as the product's
 * `internal/GraphWireGuard.ts`, whose answers exist only in a build that ran
 * the typia transform. The product never loads it.
 *
 * Each shape below is typed by the interface it checks, so a field or literal
 * the interface gains does not compile until its shape names it. A field the
 * interface does not declare passes, as it does the generated guard.
 */
export namespace GraphWireGuard {
  /**
   * The schema version a dump declares, or `undefined` if it declares none.
   *
   * @internal
   */
  export function schemaVersion(value: unknown): number | undefined {
    return SCHEMA_VERSIONED(value) === null
      ? (value as ISchemaVersioned).provenance.schemaVersion
      : undefined;
  }

  /**
   * The value as a dump. Throws an error naming the first wrong field.
   *
   * @internal
   */
  export function dump(value: unknown): ITtscGraphDump {
    return admit(DUMP, value);
  }

  /**
   * The version a serve frame declares, or `undefined` if it declares none.
   *
   * @internal
   */
  export function protocolVersion(value: unknown): number | undefined {
    return PROTOCOL_VERSIONED(value) === null
      ? (value as IProtocolVersioned).protocolVersion
      : undefined;
  }

  /**
   * The value as a serve frame. Throws an error naming the first wrong field.
   *
   * @internal
   */
  export function snapshot(value: unknown): ITtscGraphSnapshot {
    return admit(SNAPSHOT, value);
  }
}

interface ISchemaVersioned {
  provenance: { schemaVersion: number };
}

interface IProtocolVersioned {
  protocolVersion: number;
}

/** The first wrong field of a value, and what the field had to be. */
interface IRefusal {
  path: string;
  expected: string;
  actual: unknown;
}

/** Answers `null` for a value of type `T`, else its first refusal. */
interface IShape<T> {
  (value: unknown): IRefusal | null;

  /**
   * Never present. It makes `T` invariant, so a shape that accepts more or less
   * than its field declares does not compile.
   */
  readonly exactly?: (value: T) => T;
}

/** One shape for every field; an optional field needs an `optional` shape. */
type Fields<T> = { readonly [K in keyof T]-?: IShape<T[K]> };

const TEXT: IShape<string> = primitive("string");
const NUMBER: IShape<number> = primitive("number");
const FLAG: IShape<boolean> = primitive("boolean");

const SCHEMA_VERSIONED = record<ISchemaVersioned>({
  provenance: record<ISchemaVersioned["provenance"]>({
    schemaVersion: NUMBER,
  }),
});

const PROTOCOL_VERSIONED = record<IProtocolVersioned>({
  protocolVersion: NUMBER,
});

const SPAN = record<ITtscGraphSpan>({
  file: optional(TEXT),
  startLine: NUMBER,
  startCol: optional(NUMBER),
  endLine: optional(NUMBER),
  endCol: optional(NUMBER),
});

const NODE = record<ITtscGraphDump.INode>({
  id: TEXT,
  kind: literal<TtscGraphDumpNodeKind>({
    module: true,
    function: true,
    class: true,
    interface: true,
    type: true,
    enum: true,
    variable: true,
    method: true,
    markdown_document: true,
    markdown_section: true,
    prisma_model: true,
    prisma_column: true,
    prisma_relation: true,
    swagger_operation: true,
  }),
  parent: optional(TEXT),
  name: TEXT,
  qualifiedName: optional(TEXT),
  file: TEXT,
  external: FLAG,
  ignored: optional(FLAG),
  exported: optional(FLAG),
  closure: optional(FLAG),
  modifiers: optional(
    list(
      literal<TtscGraphNodeModifier>({
        export: true,
        default: true,
        declare: true,
        abstract: true,
        static: true,
        readonly: true,
        async: true,
        const: true,
        public: true,
        private: true,
        protected: true,
      }),
    ),
  ),
  literals: optional(list(TEXT)),
  enumMembers: optional(
    list(
      record<ITtscGraphNode.IEnumMember>({
        name: TEXT,
        value: optional(TEXT),
      }),
    ),
  ),
  objectMembers: optional(
    list(
      record<ITtscGraphNode.IObjectMember>({
        name: TEXT,
        kind: literal<ITtscGraphNode.IObjectMember["kind"]>({
          property: true,
          method: true,
        }),
        line: optional(NUMBER),
        signature: optional(TEXT),
      }),
    ),
  ),
  decorators: optional(
    list(
      record<ITtscGraphDecorator>({
        name: TEXT,
        arguments: list(
          record<ITtscGraphDecorator.IArgument>({
            literal: optional(
              primitive<string | number | boolean>(
                "string",
                "number",
                "boolean",
              ),
            ),
          }),
        ),
      }),
    ),
  ),
  docTags: optional(
    list(record<ITtscGraphDocTag>({ name: TEXT, text: optional(TEXT) })),
  ),
  signature: optional(TEXT),
  doc: optional(TEXT),
  evidence: optional(SPAN),
  implementation: optional(SPAN),
});

const EDGE = record<ITtscGraphDump.IEdge>({
  from: TEXT,
  to: TEXT,
  kind: literal<TtscGraphDumpEdgeKind>({
    exports: true,
    calls: true,
    accesses: true,
    instantiates: true,
    type_ref: true,
    doc_ref: true,
    extends: true,
    implements: true,
    overrides: true,
    renders: true,
  }),
  evidence: optional(SPAN),
});

const DIAGNOSTIC = record<ITtscGraphDump.IDiagnostic>({
  file: TEXT,
  line: NUMBER,
  column: NUMBER,
  code: NUMBER,
  category: literal<ITtscGraphDump.IDiagnostic["category"]>({
    error: true,
    warning: true,
  }),
  message: TEXT,
});

const PRODUCER = record<ITtscGraphDump.IProducer>({
  tool: TEXT,
  version: TEXT,
  typescript: TEXT,
});

const FILE_DIGEST = record<ITtscGraphDump.IFileDigest>({
  file: TEXT,
  digest: TEXT,
});

const SOURCE_DIGEST = record<ITtscGraphDump.ISourceDigest>({
  file: TEXT,
  checkerDigest: TEXT,
  diskDigest: TEXT,
});

const UNIVERSE = record<ITtscGraphDump.IUniverse>({
  configs: list(FILE_DIGEST),
  roots: list(record<ITtscGraphDump.IRootFile>({ config: TEXT, file: TEXT })),
});

const DUMP = record<ITtscGraphDump>({
  project: TEXT,
  tsconfig: TEXT,
  provenance: record<ITtscGraphDump.IProvenance>({
    schemaVersion: NUMBER,
    capabilities: list(TEXT),
    producer: PRODUCER,
    artifactProducer: optional(PRODUCER),
    universe: UNIVERSE,
    sources: list(SOURCE_DIGEST),
  }),
  diagnostics: list(DIAGNOSTIC),
  nodes: list(NODE),
  edges: list(EDGE),
});

const SNAPSHOT = record<ITtscGraphSnapshot>({
  id: NUMBER,
  protocolVersion: NUMBER,
  mode: literal<ITtscGraphSnapshot.Mode>({
    initial: true,
    reload: true,
    unchanged: true,
    incremental: true,
    rebuild: true,
    error: true,
  }),
  capabilities: list(TEXT),
  changed: FLAG,
  dump: optional(DUMP),
  snapshot: optional(
    record<ITtscGraphSnapshot.ITransaction>({
      protocolVersion: NUMBER,
      schemaVersion: NUMBER,
      project: TEXT,
      tsconfig: TEXT,
      producer: PRODUCER,
      capabilities: list(TEXT),
      universe: optional(UNIVERSE),
      sequence: NUMBER,
      generation: TEXT,
      baseSequence: optional(NUMBER),
      baseGeneration: optional(TEXT),
      upserts: list(
        record<ITtscGraphSnapshot.IShardUpsert>({
          digest: TEXT,
          shard: record<ITtscGraphSnapshot.IShard>({
            key: TEXT,
            source: optional(SOURCE_DIGEST),
            config: optional(FILE_DIGEST),
            nodes: list(NODE),
            edges: list(EDGE),
            diagnostics: list(DIAGNOSTIC),
          }),
        }),
      ),
      deletes: list(TEXT),
      manifest: optional(
        list(
          record<ITtscGraphSnapshot.IShardReference>({
            key: TEXT,
            digest: TEXT,
          }),
        ),
      ),
    }),
  ),
  error: optional(TEXT),
});

function primitive<T extends string | number | boolean>(
  ...types: string[]
): IShape<T> {
  const expected = types.join(" or ");
  return (value) =>
    types.includes(typeof value) ? null : { path: "", expected, actual: value };
}

function literal<T extends string>(members: Record<T, true>): IShape<T> {
  const known: ReadonlySet<unknown> = new Set(Object.keys(members));
  return (value) =>
    known.has(value)
      ? null
      : { path: "", expected: [...known].join(" | "), actual: value };
}

function optional<T>(shape: IShape<T>): IShape<T | undefined> {
  return (value) => (value === undefined ? null : shape(value));
}

function list<T>(item: IShape<T>): IShape<T[]> {
  return (value) => {
    if (!Array.isArray(value))
      return { path: "", expected: "array", actual: value };
    for (let index = 0; index < value.length; ++index) {
      const refusal = item(value[index]);
      if (refusal !== null)
        return { ...refusal, path: `[${index}]${refusal.path}` };
    }
    return null;
  };
}

function record<T extends object>(fields: Fields<T>): IShape<T> {
  const shapes = Object.entries(fields) as [string, IShape<unknown>][];
  return (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value))
      return { path: "", expected: "object", actual: value };
    for (const [key, shape] of shapes) {
      const refusal = shape((value as Record<string, unknown>)[key]);
      if (refusal !== null)
        return { ...refusal, path: `.${key}${refusal.path}` };
    }
    return null;
  };
}

function admit<T>(shape: IShape<T>, value: unknown): T {
  const refusal = shape(value);
  if (refusal !== null)
    throw new Error(
      `expected ${refusal.expected} at $input${refusal.path}, but got ${describe(refusal.actual)}`,
    );
  return value as T;
}

/** A parsed JSON value in a diagnostic; a structure shows only its type. */
function describe(value: unknown): string {
  if (value === undefined) return "nothing";
  if (Array.isArray(value)) return "array";
  return typeof value === "object" && value !== null
    ? "object"
    : JSON.stringify(value);
}
