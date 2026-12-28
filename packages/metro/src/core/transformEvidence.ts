import type {
  TtscWatchInput,
  TtscWatchInputEvidence,
  WatchInputWitnesses,
  projectMembershipMatches,
} from "@ttsc/unplugin/api";
import {
  compilerEnvironment,
  resolveCompilerEnvironment,
  watchInputEvidenceMatchesBaseline,
} from "@ttsc/unplugin/api";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import path from "node:path";
import { windowsEnvironmentNames } from "ttsc/internal/compiler-input";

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
 * Per-module evidence attached to one Metro transform result. A cache entry
 * stores it with references to shared facts instead of the facts themselves
 * (`TransformFactStore`).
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
  /** Required for output from a plugin with undeclared reads. */
  wholeEnvironment?: string;
}

/**
 * What the validations of one round share.
 *
 * @evidence contracts/common.md#principled-implementation Every member is filled by observations of the round, so a shared answer is as current as the round.
 * @evidence contracts/common.md#clear-and-simple-design Three lookups hold the round's inputs, verdicts and environment digests beside the environment they are read from. One question asks for a project's root files.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The shape carries no answer from an earlier round.
 * @evidence contracts/common.md#meaningful-documentation Member comments state what each lookup is keyed by.
 * @evidence contracts/portability.md#os-neutral-implementation Inputs and names keep their native spelling.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type declares no computation.
 * @evidence contracts/performance.md#reuse-equivalent-work A fact shared by several results is compared once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The round's owner drops all three together.
 */
export interface TransformEvidenceRound {
  /** Digest of each environment value read in this round, by native name. */
  environment: Map<string, string>;
  /** Computed once if any result in this round requires an entire snapshot. */
  wholeEnvironment?: string;
  /** Selected spellings for this round's first Windows variable read. */
  windowsNames?: ReadonlyMap<string, string>;

  /**
   * Whether a project still selects the root files a result was compiled with.
   *
   * @evidence contracts/common.md#principled-implementation The project is walked when the round asks, so a file added or removed since the compilation changes the answer.
   * @evidence contracts/common.md#clear-and-simple-design One project and its recorded state give one answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The recorded state is compared with the project, not trusted for its age.
   * @evidence contracts/common.md#meaningful-documentation The summary states the question the member answers.
   * @evidence contracts/portability.md#os-neutral-implementation The project keeps its native spelling; the owner of the walk applies the identity rules.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A signature performs no work.
   * @evidence contracts/performance.md#reuse-equivalent-work The round keeps the answer as the verdict of the fact, so results that share the fact ask once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A signature retains nothing.
   */
  membership: (root: string, state: MembershipState) => boolean;

  /** Current baseline of an input with the facts its evidence needs. */
  observe: ReturnType<WatchInputWitnesses["round"]>;

  /** The system whose rule for variable names applies; the running one. */
  platform?: NodeJS.Platform;

  /** The environment the digests are read from. */
  variables: NodeJS.ProcessEnv;

  /** Whether each fact holds, by the object results share. */
  verdicts: Map<TransformEvidenceInput, boolean>;
}

type MembershipState = Parameters<typeof projectMembershipMatches>[1];

interface EvidenceSlot {
  evidence?: TransformEvidence;
}

type CaptureOptions = NonNullable<
  Parameters<TransformEvidenceRound["observe"]>[1]
>;

const slots = new AsyncLocalStorage<EvidenceSlot>();

function nativeEnvironmentName(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? name.toUpperCase() : name;
}

function environmentValueDigest(value: string | null): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function environmentDigests(
  environmentInputs: Readonly<Record<string, string | null>> | undefined,
  platform: NodeJS.Platform | undefined,
): Record<string, string> {
  if (environmentInputs === undefined) return {};
  return Object.fromEntries(
    Object.entries(environmentInputs).map(([name, value]) => [
      nativeEnvironmentName(name, platform),
      environmentValueDigest(value),
    ]),
  );
}

/** Digest of one effective environment value, read once per round. */
function currentEnvironmentDigest(
  name: string,
  round: TransformEvidenceRound,
  runExternalCode: boolean | undefined,
): string {
  let digest = round.environment.get(name);
  if (digest === undefined) {
    // Only this channel changes under an explicit invocation permission.
    // Resolve it lazily without copying unrelated process variables (#2185).
    const key =
      (round.platform ?? process.platform) === "win32"
        ? (round.windowsNames ??= windowsEnvironmentNames(round.variables)).get(
            name,
          )
        : name;
    const inherited =
      key !== undefined && Object.hasOwn(round.variables, key)
        ? round.variables[key]
        : undefined;
    const value =
      name === "TTSC_TSGO_ARGS" && runExternalCode !== undefined
        ? resolveCompilerEnvironment(runExternalCode, {
            TTSC_TSGO_ARGS: inherited,
          }).TTSC_TSGO_ARGS
        : inherited;
    digest = environmentValueDigest(value ?? null);
    round.environment.set(name, digest);
  }
  return digest;
}

/** The facts beyond a plain baseline that one recorded state compares. */
function captureOptions(
  evidence: TtscWatchInputEvidence,
): CaptureOptions | undefined {
  const state = evidence.state;
  if (state?.codec === "host" || state?.codec === "graph") return {};
  if (state?.codec === "tree") return { tree: true };
  if (state?.codec !== "predicates") return undefined;
  const {
    accessibleEntries,
    directoryLinks,
    nativePredicates = [],
  } = state.observation;
  return {
    accessibleEntries:
      accessibleEntries !== undefined || directoryLinks !== undefined,
    nativePredicates: [...new Set(nativePredicates.map(({ kind }) => kind))],
  };
}

/** Whether one recorded fact holds in this round. */
function inputHolds(
  input: TransformEvidenceInput,
  round: TransformEvidenceRound,
): boolean {
  if (
    typeof input !== "object" ||
    input === null ||
    typeof input.file !== "string" ||
    !path.isAbsolute(input.file) ||
    input.evidence === undefined
  )
    return false;
  const state = input.evidence.state;
  if (state?.codec === "membership") return round.membership(input.file, state);
  const options = captureOptions(input.evidence);
  if (options === undefined) return false;
  const baseline = round.observe(input.file, options);
  return (
    baseline !== undefined &&
    watchInputEvidenceMatchesBaseline(input.evidence, baseline)
  );
}

/**
 * A membership is proven by its digest and policy. The directories it was
 * walked in serve a watcher alone, and every entry would store their names.
 */
function storedEvidence(
  evidence: TtscWatchInputEvidence,
): TtscWatchInputEvidence {
  return evidence.state?.codec === "membership"
    ? { ...evidence, state: { ...evidence.state, directories: [] } }
    : evidence;
}

/**
 * Build serialized evidence for one transform result.
 *
 * @evidence contracts/common.md#principled-implementation Copies observed inputs and computes SHA-256 environment value digests without persisting plaintext values.
 * @evidence contracts/common.md#clear-and-simple-design Converts one callback batch and optional environment read map into the fixed transport shape.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing inputs remain an empty list and volatility remains an explicit refusal flag rather than an inferred cache decision.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the callback batch, environment digest and volatility inputs.
 * @evidence contracts/portability.md#os-neutral-implementation Environment names use the native canonicalization that the comparison uses; no path is rewritten here.
 * @evidence contracts/performance.md#efficient-algorithms Maps each supplied input and environment entry once in linear time.
 * @evidence contracts/performance.md#reuse-equivalent-work Records the exact facts a later cache read will need to validate before reuse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Transfers one input array and digest map to the caller without retaining shared state.
 */
export function buildTransformEvidence(
  inputs: readonly TtscWatchInput[] | undefined,
  environmentInputs: Readonly<Record<string, string | null>> | undefined,
  volatile = false,
  wholeEnvironment?: string,
  /** The system whose rule for variable names applies; the running one. */
  platform?: NodeJS.Platform,
): TransformEvidence {
  return {
    version: 1,
    ...(volatile ? { volatile: true as const } : {}),
    inputs: (inputs ?? []).map((input) => ({
      file: input.file,
      ...(input.evidence === undefined
        ? {}
        : { evidence: storedEvidence(input.evidence) }),
    })),
    environment: environmentDigests(environmentInputs, platform),
    ...(wholeEnvironment === undefined ? {} : { wholeEnvironment }),
  };
}

/**
 * Validate one result's evidence against the facts of a round and the effective
 * compiler arguments.
 *
 * @evidence contracts/common.md#principled-implementation Every recorded fact and environment value digest must equal the round's current observation before a cache result is admitted.
 * @evidence contracts/common.md#clear-and-simple-design One validator checks the environment and then the inputs, delegating observation to the round and codec comparison to the shared baseline owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Malformed facts, missing codecs, missing captures, incomplete project walks and changed facts all return false.
 * @evidence contracts/common.md#meaningful-documentation Native prose names the two authorities compared.
 * @evidence contracts/portability.md#os-neutral-implementation Fresh baselines use native reads and identity rules; environment names use the same native canonicalization as capture.
 * @evidence contracts/performance.md#efficient-algorithms Each distinct fact and environment value is compared at most once per round; a repeated one costs a lookup. A project's root files cost one walk of its directories, which reads no file.
 * @evidence contracts/performance.md#reuse-equivalent-work True authorizes result reuse only under matching current input and environment facts.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Borrows the caller-owned round and retains no state beyond the call.
 */
export function validateTransformEvidence(
  evidence: TransformEvidence,
  round: TransformEvidenceRound,
  runExternalCode?: boolean,
): boolean {
  try {
    return (
      (evidence.wholeEnvironment === undefined ||
        evidence.wholeEnvironment ===
          (round.wholeEnvironment ??= compilerEnvironment.whole(
            resolveCompilerEnvironment(runExternalCode, round.variables),
            round.platform,
          ))) &&
      Object.entries(evidence.environment).every(
        ([name, digest]) =>
          nativeEnvironmentName(name, round.platform) === name &&
          currentEnvironmentDigest(name, round, runExternalCode) === digest,
      ) &&
      evidence.inputs.every((input) => {
        let verdict = round.verdicts.get(input);
        if (verdict === undefined) {
          verdict = inputHolds(input, round);
          round.verdicts.set(input, verdict);
        }
        return verdict;
      })
    );
  } catch {
    // A malformed fact proves nothing.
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
