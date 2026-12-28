import { GraphHost } from "../internal/GraphHost";
import { GraphWireGuard } from "../internal/GraphWireGuard";
import type { IGraphHost } from "../internal/IGraphHost";
import { InstalledGraphBinary } from "../internal/InstalledGraphBinary";
import { resolveGraphBinary } from "../resolveGraphBinary";
import { ITtscGraphDump } from "../structures/ITtscGraphDump";
import {
  TtscGraphMemory,
  UNDOCUMENTED_SCHEMA_VERSION,
} from "./TtscGraphMemory";
import { runNativeDump } from "./runNativeDump";

/**
 * The dump schema version this client reads.
 *
 * Keep it equal to `DumpSchemaVersion` in
 * `packages/ttsc/internal/graph/provenance.go`. The two are hand-synchronized.
 *
 * Exported because the resident session reads the same dump body over the serve
 * protocol and has to hold it to the same number: the envelope's version and
 * the body's are independent, so a producer can speak this protocol and still
 * send a body from another schema.
 */
export const DUMP_SCHEMA_VERSION = 9;

/**
 * Build the resident {@link TtscGraphMemory} for a project by running `ttscgraph
 * dump` once and loading its JSON. This is the one-shot path for direct callers
 * and the viewer. The MCP server uses `TtscGraphSession` instead so source
 * edits refresh a resident compiler session.
 *
 * Throws when the binary cannot be resolved, the dump command fails, or its
 * output is not a readable graph — the server surfaces the failure rather than
 * answering from an empty graph.
 *
 * @evidence contracts/common.md#principled-implementation The selected native producer builds the target project and its JSON is schema-version checked and structurally validated before model construction.
 * @evidence contracts/common.md#clear-and-simple-design runNativeDump owns the producer run and its capture, and parseDump the validation; the resident MCP path remains a different lifetime owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed resolution or native execution throws rather than returning an invented empty graph.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state direct/viewer usage, project/binary defaults and every externally visible failure boundary.
 * @evidence contracts/portability.md#os-neutral-implementation Native argv carries cwd, tsconfig and artifact paths without a shell; installation-anchored binary resolution and permission repair account for host execution differences.
 * @evidence contracts/performance.md#efficient-algorithms One native dump is followed by linear JSON parsing/validation and model indexing; output is file-backed rather than constrained by a guessed pipe budget.
 * @evidence contracts/performance.md#reuse-equivalent-work Direct loads intentionally build the requested current project anew; callers needing repeated equivalent snapshots use TtscGraphSession's resident producer and model.
 * @evidence contracts/performance.md#bound-retention-and-release-resources runNativeDump has released its capture when it returns; returned graph ownership transfers to the caller, while artifact storage remains process/project scoped.
 */
export function loadGraph(
  options: {
    /** Project root the graph is built for (default: `process.cwd()`). */
    cwd?: string;

    /** Project tsconfig, relative to `cwd` (default: `tsconfig.json`). */
    tsconfig?: string;

    /** Upstream mapper permission; explicit false overrides inherited flags. */
    runExternalCode?: boolean;

    /**
     * Absolute path to the `ttscgraph` binary. Defaults to the per-platform
     * binary installed with `@ttsc/graph`; pass it explicitly to point at a
     * custom build.
     */
    binary?: string;
  } = {},
  host: IGraphHost = GraphHost.NATIVE,
): TtscGraphMemory {
  const cwd = options.cwd ?? process.cwd();
  const tsconfig = options.tsconfig ?? "tsconfig.json";
  // The producer belongs to this package's installation; the selected project
  // becomes the native process's --cwd and, by its TypeScript line, picks
  // which of the installation's producers runs.
  const binary = options.binary ?? resolveGraphBinary(host.env, cwd, host);
  if (binary === null)
    throw new Error(InstalledGraphBinary.missingMessage(host));
  const dump = runNativeDump(
    { binary, cwd, tsconfig, runExternalCode: options.runExternalCode },
    host,
  );
  if (dump.error) {
    throw new Error(
      `@ttsc/graph: ttscgraph dump failed: ${dump.error.message}`,
    );
  }
  if (dump.status !== 0) {
    throw new Error(
      `@ttsc/graph: ttscgraph dump exited with ${dump.status}: ${dump.stderr.trim()}`,
    );
  }

  return TtscGraphMemory.from(parseDump(dump.stdout));
}

/**
 * Parse and validate `ttscgraph dump` output. The guard asserts the full
 * {@link ITtscGraphDump} shape so a malformed or stale dump fails loudly here
 * rather than producing wrong answers downstream, and the schema version is
 * checked so an incompatible producer is refused.
 *
 * The version is read before the shape: a dump from another schema is entitled
 * to another shape, so asserting first would report the mismatch as a field
 * complaint about a contract that producer never agreed to. A dump also
 * outlives the process that wrote it — this is the one-shot path, and the JSON
 * on disk may be from any build — so the version is the first question to ask
 * of it. A saved dump of schema 8 is read too; its model tells that the dump
 * holds no documentation.
 *
 * @evidence contracts/common.md#principled-implementation Parsing to unknown, reading schema version first and then asserting the full wire type reject mismatched producers before interpreting their shape.
 * @evidence contracts/common.md#clear-and-simple-design This boundary owns dump decoding and validation for direct loads; model construction remains separate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed JSON and incompatible schemas do not become empty or partially trusted graph facts.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain version-before-shape ordering and why persisted dumps require independent validation.
 * @evidence contracts/performance.md#efficient-algorithms JSON parsing and shape validation process the dump once before model indexing; cost grows with serialized bytes and graph facts.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This parser validates a supplied exchange string; loadGraph/session own producer sharing and generation identity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Parsed data transfers to TtscGraphMemory; this operation acquires no native handle or historical cache.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Parsing serialized graph facts performs no native filesystem or process operation.
 */
export function parseDump(json: string): ITtscGraphDump {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    throw new Error(
      `@ttsc/graph: dump output is not valid JSON: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const version: number | undefined = GraphWireGuard.schemaVersion(value);
  if (
    version !== DUMP_SCHEMA_VERSION &&
    version !== UNDOCUMENTED_SCHEMA_VERSION
  ) {
    throw new Error(
      `@ttsc/graph: ttscgraph dump is schema ${
        version === undefined ? "unknown" : `v${String(version)}`
      }, this client reads v${String(DUMP_SCHEMA_VERSION)}. ` +
        InstalledGraphBinary.MISMATCH_REMEDY,
    );
  }
  try {
    return GraphWireGuard.dump(value);
  } catch (error) {
    throw new Error(
      `@ttsc/graph: dump output does not match schema v${String(
        version,
      )}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}
