import type {
  TtscWatchInput,
  TtscWatchInputBaseline,
  TtscWatchInputEvidence,
} from "@ttsc/unplugin/api";
import {
  captureWatchInputBaseline,
  resolveCompilerEnvironment,
  watchInputEvidenceMatchesBaseline,
} from "@ttsc/unplugin/api";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import path from "node:path";

/** Config field carrying the wrapped worker transformer path to the adapter. */
export const ORIGINAL_WORKER_TRANSFORMER_KEY =
  "__ttscMetroOriginalTransformerPath";

/** Result field carrying per-module invalidation evidence through Metro caches. */
export const WORKER_TRANSFORM_EVIDENCE_KEY = "unstable_ttscMetroEvidence";

/**
 * One module input recorded with the evidence the transform generation
 * observed.
 *
 * @evidence contracts/common.md#principled-implementation The input keeps its exact native spelling and generation evidence so a later cache read can compare current facts instead of trusting project-wide invalidation.
 * @evidence contracts/common.md#clear-and-simple-design One pair separates the input path from the generation-owned evidence needed for validation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing evidence is represented honestly rather than synthesized from a path or file metadata guess.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes the lexical input path from its optional generation certificate.
 * @evidence contracts/portability.md#os-neutral-implementation The native absolute spelling is preserved as data; identity and state interpretation remain with the generation evidence owner.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration stores one path and evidence reference without traversing either.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The pair only carries facts; validation belongs to the cache owner.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The record retains only caller-owned strings and evidence fields transferred through the transform result.
 */
export interface TransformEvidenceInput {
  /** Native absolute input path observed by the transform generation. */
  file: string;

  /** Generation facts for the input; absent when the generation reported none. */
  evidence?: TtscWatchInputEvidence;
}

/**
 * Serialized per-module evidence stored with one Metro transform result.
 *
 * @evidence contracts/common.md#principled-implementation The evidence lists exactly the inputs derived for this module, their generation certificates and recorded environment value digests so cache reuse is checked per result.
 * @evidence contracts/common.md#clear-and-simple-design One protocol shape carries version, volatility and the input/environment facts across worker transport and cache stores.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Volatile, malformed, unsupported or unproven evidence makes validation fail closed instead of admitting a cached output.
 * @evidence contracts/common.md#meaningful-documentation Member and interface prose explain the evidence version, volatility and per-module input/environment scope.
 * @evidence contracts/portability.md#os-neutral-implementation Paths and environment names remain native spellings; no platform-specific comparison is encoded in the transport shape.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The shape stores already-derived facts without performing collection or comparison.
 * @evidence contracts/performance.md#reuse-equivalent-work The record names the exact module inputs that a later cache read must revalidate before reusing this result.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The value is bounded to one module's derived input list and environment digest map and is owned by the transform result.
 */
export interface TransformEvidence {
  /** Protocol version; mismatched values fail validation closed. */
  version: 1;

  /** Present when the result must not be served from a persistent cache. */
  volatile?: true;

  /** Inputs derived for this module, each with generation evidence when known. */
  inputs: readonly TransformEvidenceInput[];

  /** Recorded environment-variable value digests keyed by native names. */
  environment: Readonly<Record<string, string>>;
}

interface EvidenceSlot {
  evidence?: TransformEvidence;
}

type CaptureOptions = NonNullable<
  Parameters<typeof captureWatchInputBaseline>[2]
>;

const slots = new AsyncLocalStorage<EvidenceSlot>();

function nativeEnvironmentName(name: string): string {
  return process.platform === "win32" ? name.toUpperCase() : name;
}

function environmentValueDigest(value: string | null): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function environmentDigests(
  environmentInputs: Readonly<Record<string, string | null>> | undefined,
): Record<string, string> {
  if (environmentInputs === undefined) return {};
  return Object.fromEntries(
    Object.entries(environmentInputs).map(([name, value]) => [
      nativeEnvironmentName(name),
      environmentValueDigest(value),
    ]),
  );
}

function environmentMatches(
  expected: Readonly<Record<string, string>>,
  runExternalCode: boolean | undefined,
): boolean {
  for (const [name, digest] of Object.entries(expected)) {
    if (typeof digest !== "string") return false;
    if (nativeEnvironmentName(name) !== name) return false;
    // Only this channel changes under an explicit invocation permission.
    // Resolve it lazily without copying unrelated process variables (#2185).
    const inherited = Object.hasOwn(process.env, name)
      ? process.env[name]
      : undefined;
    const value =
      name === "TTSC_TSGO_ARGS" && runExternalCode !== undefined
        ? resolveCompilerEnvironment(runExternalCode, {
            TTSC_TSGO_ARGS: inherited,
          }).TTSC_TSGO_ARGS
        : inherited;
    if (environmentValueDigest(value === undefined ? null : value) !== digest) {
      return false;
    }
  }
  return true;
}

function captureOptions(
  evidence: TtscWatchInputEvidence,
  base: string,
): { options: CaptureOptions; signature: string } | undefined {
  const state = evidence.state;
  if (state === undefined) return undefined;
  if (state.codec === "host" || state.codec === "graph") {
    return { options: { projectRoot: base }, signature: "plain" };
  }
  if (state.codec === "tree") {
    return {
      options: { projectRoot: base, tree: true },
      signature: "tree",
    };
  }
  if (state.codec === "predicates") {
    const observation = state.observation;
    const nativePredicates = [
      ...new Set(
        (observation.nativePredicates ?? []).map((predicate) => predicate.kind),
      ),
    ].sort();
    const options: CaptureOptions = { projectRoot: base };
    if (nativePredicates.length !== 0) {
      options.nativePredicates = nativePredicates as NonNullable<
        CaptureOptions["nativePredicates"]
      >;
    }
    if (observation.accessibleEntries !== undefined) {
      options.accessibleEntries = true;
    }
    return {
      options,
      signature: `predicates:${observation.accessibleEntries === undefined ? 0 : 1}:${nativePredicates.join(",")}`,
    };
  }
  return undefined;
}

/**
 * Build serialized evidence for one transform result.
 *
 * @evidence contracts/common.md#principled-implementation Copies observed inputs and computes SHA-256 environment value digests without persisting plaintext values.
 * @evidence contracts/common.md#clear-and-simple-design Converts one callback batch and optional environment read map into the fixed transport shape.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing inputs remain an empty list and volatility remains an explicit refusal flag rather than an inferred cache decision.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the callback batch, environment digest and volatility inputs.
 * @evidence contracts/portability.md#os-neutral-implementation Environment names use the same native canonicalization as the Metro fingerprint; no path is rewritten here.
 * @evidence contracts/performance.md#efficient-algorithms Maps each supplied input and environment entry once in linear time.
 * @evidence contracts/performance.md#reuse-equivalent-work Records the exact facts a later cache read will need to validate before reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Transfers one input array and digest map to the caller without retaining shared state.
 */
export function buildTransformEvidence(
  inputs: readonly TtscWatchInput[] | undefined,
  environmentInputs: Readonly<Record<string, string | null>> | undefined,
  volatile = false,
): TransformEvidence {
  return {
    version: 1,
    ...(volatile ? { volatile: true as const } : {}),
    inputs: (inputs ?? []).map((input) => ({
      file: input.file,
      ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    })),
    environment: environmentDigests(environmentInputs),
  };
}

/**
 * Create a call-scoped baseline memo for one cache-store read.
 *
 * @evidence contracts/common.md#principled-implementation Each cache read owns fresh comparisons and never shares validated facts across reads.
 * @evidence contracts/common.md#clear-and-simple-design One factory hides the private baseline memo type from cache-store wiring.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No historical validation result or cached output is preloaded.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the call-scoped ownership and fresh comparisons.
 * @evidence contracts/portability.md#os-neutral-implementation The memo stores no path interpretation of its own.
 * @evidence contracts/performance.md#efficient-algorithms Creating the map is constant work and later captures reuse only within this memo.
 * @evidence contracts/performance.md#reuse-equivalent-work Memoization shares only one fresh baseline read among duplicate input records in one cache read.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Released when the owning cache read completes.
 */
export function createTransformEvidenceMemo(): Map<
  string,
  TtscWatchInputBaseline | null
> {
  return new Map();
}

/**
 * Validate serialized evidence against fresh native facts and effective
 * compiler arguments. Only an absent volatility marker permits reuse (#2184).
 *
 * @evidence contracts/common.md#principled-implementation Re-captures current input baselines and compares every recorded evidence fact and environment value digest before admitting a cache result.
 * @evidence contracts/common.md#clear-and-simple-design One validator checks protocol shape, volatility, environment and inputs in that order, delegating codec comparison to the shared baseline owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed evidence, unsupported membership or missing codes, missing captures and changed facts all return false.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies fail-closed rejection and the comparison owners.
 * @evidence contracts/portability.md#os-neutral-implementation Fresh baselines use native reads and identity rules; environment names use the same native canonicalization as capture.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct input and capture configuration is observed at most once per memo; comparisons visit recorded facts linearly.
 * @evidence contracts/performance.md#reuse-equivalent-work True authorizes result reuse only under matching current input and environment facts.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Borrows the caller-owned memo and retains no state beyond the call.
 */
export function validateTransformEvidence(
  evidence: unknown,
  base: string,
  memo: Map<string, TtscWatchInputBaseline | null>,
  runExternalCode?: boolean,
): evidence is TransformEvidence {
  try {
    if (
      typeof evidence !== "object" ||
      evidence === null ||
      Array.isArray(evidence)
    ) {
      return false;
    }
    const candidate = evidence as Partial<TransformEvidence>;
    if (
      candidate.version !== 1 ||
      "volatile" in candidate ||
      !Array.isArray(candidate.inputs) ||
      typeof candidate.environment !== "object" ||
      candidate.environment === null ||
      Array.isArray(candidate.environment) ||
      !environmentMatches(candidate.environment, runExternalCode)
    ) {
      return false;
    }
    for (const input of candidate.inputs) {
      if (
        typeof input !== "object" ||
        input === null ||
        typeof input.file !== "string" ||
        !path.isAbsolute(input.file) ||
        input.evidence === undefined
      ) {
        return false;
      }
      const captured = captureOptions(input.evidence, base);
      if (captured === undefined) return false;
      const key = `${input.file}\0${captured.signature}`;
      let baseline = memo.get(key);
      if (baseline === undefined) {
        baseline =
          captureWatchInputBaseline(input.file, undefined, captured.options) ??
          null;
        if (baseline !== null) memo.set(key, baseline);
      }
      if (
        baseline === null ||
        !watchInputEvidenceMatchesBaseline(input.evidence, baseline)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Run one worker transform inside a fresh evidence slot.
 *
 * @evidence contracts/common.md#principled-implementation Establishes the per-call slot so concurrent or nested transforms cannot share evidence.
 * @evidence contracts/common.md#clear-and-simple-design Delegates propagation to AsyncLocalStorage.run.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A new slot is created for the call and discarded when its promise settles.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the per-call slot semantics.
 * @evidence contracts/portability.md#os-neutral-implementation Uses only the Node async context primitive.
 * @evidence contracts/performance.md#efficient-algorithms Constant context setup and restoration.
 * @evidence contracts/performance.md#reuse-equivalent-work Carries one invocation's facts without sharing them across calls.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The slot transfers no state beyond the invocation lifetime.
 */
export function runWithTransformEvidence<T>(
  slot: { evidence?: TransformEvidence },
  body: () => Promise<T>,
): Promise<T> {
  return slots.run(slot, body);
}

/**
 * Record evidence into the current worker transform slot.
 *
 * @evidence contracts/common.md#principled-implementation Updates only the enclosing transform call's slot; absent context is ignored.
 * @evidence contracts/common.md#clear-and-simple-design One lookup and assignment store the evidence produced by the Babel transformer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No module-global map is keyed by filename or process state.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the current-slot and absent-context behavior.
 * @evidence contracts/portability.md#os-neutral-implementation AsyncLocalStorage lookup has no platform dependency.
 * @evidence contracts/performance.md#efficient-algorithms One context lookup and field assignment.
 * @evidence contracts/performance.md#reuse-equivalent-work Recording evidence authorizes no reuse itself.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Stores one serializable evidence value in the call slot.
 */
export function recordTransformEvidence(evidence: TransformEvidence): void {
  const slot = slots.getStore();
  if (slot !== undefined) slot.evidence = evidence;
}
