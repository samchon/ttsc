import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { runtimeBuildEnvironment } from "../../../compiler/internal/build/runtimeBuildEnvironment";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { TrustedNodeOptions } from "../../../internal/TrustedNodeOptions";
import { runtimeExecutableIdentity } from "../../../internal/runtimeExecutableIdentity";
import { PluginCacheRecord } from "../PluginCacheRecord";
import type { PluginContentIdentities } from "../source/PluginContentIdentities";
import { SourceBuildCacheLayout } from "../source/SourceBuildCacheLayout";
import type { SourceBuildCachePreparation } from "../source/SourceBuildCachePreparation";
import { recordCacheFileUse } from "../source/recordCacheFileUse";
import { resolveSourceBuildCachePaths } from "../source/resolveSourceBuildCachePaths";
import { HostInputObservationPhase } from "./HostInputObservationPhase";
import { declaresHostInputReads } from "./declaresHostInputReads";
import { hashHostInputPaths } from "./hashHostInputPaths";
import { realpathHostInputPaths } from "./realpathHostInputPaths";

/**
 * The persistent answers of isolated descriptor evaluations, each recorded with
 * the state it was computed from.
 *
 * Isolated evaluation loads the descriptor graph in a fresh runtime module
 * cache. Its recorded module/candidate content and physical paths, plus the
 * descriptor's own external-read declarations, supply persistence premises;
 * their presence is not detection of every omitted read or side effect. An
 * answer is kept under everything else the evaluation was given: the
 * descriptor, its factory context, the working directory, the effective
 * environment except ttsc's per-run channels and reporting switches
 * (`runtimeBuildEnvironment.unkeyed`), the runtimes that ran it, and this ttsc
 * build. A hit requires matching current stored content/realpath projections;
 * these sequential observations are not an atomic filesystem snapshot and do
 * not distinguish every cause of an unavailable null value.
 *
 * The files a descriptor reads outside its module graph are its own to declare
 * (`hostInputHashes`), so only the answer of a descriptor supplying that
 * declaration is recorded (`declaresHostInputReads`). Each declared hash and
 * any supplied physical target must still match on a later read. Missing or
 * contradictory observations prevent publication and reuse. The caller excludes
 * evaluations that printed diagnostics because a hit replays none. Startup
 * preloads run before these observations and cannot authorize persistence
 * merely through a stable NODE_OPTIONS string. Besides options that load no
 * code, only `--require`/`-r` preloads whose exact physical paths are listed in
 * `TTSC_CACHE_TRUSTED_PRELOADS` are accepted. The key includes the graph
 * observed by the caller. Publication requires a matching startup graph in the
 * evaluator, which records the files from its startup and final graphs for
 * `read()` to verify on every hit.
 *
 * @evidence contracts/common.md#principled-implementation Persistent evaluation identity includes evaluator format, descriptor/context, working directory, effective environment, actual primary/secondary executable content identities, any trusted `--require` startup preload key part and ttsc version, while the evaluator child records the observed preload module graph into the entry's input proofs verified by `read()`. Acceptance checks recorded input observations and producer-declared external content, not every possible read; untrusted preloads, `--import` and `NODE_OPTIONS` that load code or change resolution refuse persistence.
 * @evidence contracts/common.md#clear-and-simple-design Locate/read/write separate key construction, proof validation and publication while the loader owns evaluation and its diagnostics.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A descriptor without its explicit external-read declaration is not persisted, and the caller excludes nonempty captured diagnostics because a cache hit cannot replay them.
 * @evidence contracts/common.md#meaningful-documentation Native JSDoc explains isolation cost, input-proof responsibility, working-directory/environment identity and write refusal in distinct paragraphs; exported operation comments and tag spacing follow the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native executable identity and same-directory publication handle OS-neutral paths; sorted environment data and actual content/lexical/physical observations detect replacement without OS-name guesses.
 * @evidence contracts/performance.md#efficient-algorithms Key construction includes working-directory normalization, environment/name sorting, context serialization, executable hashing and delegated cache-root lookup. Reads validate full JSON/maps and observe content/realpaths; writes normalize proof keys and serialize complete entries. Native path/query work and environment/context/record/file bytes contribute cost; a valid hit avoids evaluation without establishing an unmeasured launch-time ranking.
 * @evidence contracts/performance.md#reuse-equivalent-work Entries share only fully keyed evaluations whose declared inputs still match; incomplete or contradictory fingerprints refuse persistence rather than reviving an unproved answer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Default JSON entries and staging leftovers are eligible for single-file pruning subject to its interval/protection/error policy; explicit roots remain caller-owned. Hits attempt usage refresh, and writes attempt staging removal in finally. Cleanup or later pruning can fail; no unconditional deletion, entry-count or byte ceiling is supplied here.
 */
export namespace PluginDescriptorEvaluationCache {
  /**
   * One evaluation's answer and the state it was computed from.
   *
   * @evidence contracts/common.md#principled-implementation Unknown descriptor data remains untrusted until the loader validates it; input hashes and physical paths preserve the evaluation's own observations rather than later filesystem readings.
   * @evidence contracts/common.md#clear-and-simple-design One serializable payload transfers the evaluation result and its input proof together without retaining the child's module cache.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The record does not assume a descriptor shape or promote absent proof to a valid cached answer.
   * @evidence contracts/common.md#meaningful-documentation Native member comments identify unvalidated answer, observed content/identity and input population; member and tag spacing follow the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Input keys and realpaths are separate native identities supplied by the evaluator; the data shape imposes neither slash-only spelling nor blanket case folding.
   *
   * @evidenceExclude contracts/performance.md#efficient-algorithms This payload type performs no computation; cache operations own the hashing and collection algorithms.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The representation records evidence but establishes no reuse identity by itself; locate/read/write own acceptance.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources These fields contain serialized data, not child handles or a retained cache population; the cache namespace owns entry lifetime.
   */
  export interface IEvaluation {
    /** Serialized factory answer, validated by the plugin loader. */
    descriptor: unknown;

    /** Content observations captured during evaluation, including null. */
    hostInputHashes: Record<string, string | null>;

    /** Physical-path observations captured alongside the input reads. */
    hostInputRealpaths: Record<string, string | null>;

    /** Module and resolution-candidate inputs that the evaluator observed. */
    inputs: string[];

    /**
     * Whether the owning runtime finished recording every observation without
     * failure.
     */
    observationsComplete: boolean;
  }

  /**
   * Where the answer for one evaluation lives, or `null` when no cache root can
   * be resolved, either runtime cannot be identified, or `NODE_OPTIONS` carries
   * anything other than options that load no code and trusted `--require`/`-r`
   * preloads (`TrustedNodeOptions`).
   *
   * @param props.projectRoot The project whose cache root holds the entry.
   * @param props.cacheDir The plugin cache directory the caller selected.
   * @param props.request The resolved descriptor module.
   * @param props.context The factory context the descriptor is invoked with.
   * @param props.cwd The working directory passed to the actual evaluator.
   * @param props.env The complete environment the evaluation runs under.
   * @param props.runtime The runtime executable that evaluates it.
   * @param props.additionalRuntime Selected Node executable exposed to the
   *   descriptor and used by ttsx/config loaders, when distinct from runtime.
   * @param props.expectedPreloadGraph Evaluator startup paths to match against
   *   the caller's current graph before publication.
   * @param props.version This ttsc build's version.
   * @evidence contracts/common.md#principled-implementation Canonical identity includes factory context, normalized evaluator working directory, sorted effective environment, fresh content/lexical/physical proof of both actual runtime authorities and the trusted-preload key part when NODE_OPTIONS is non-empty; untrusted preloads, `--import`, options outside the inert list and unreadable runtimes cannot select a reusable entry.
   * @evidence contracts/common.md#clear-and-simple-design The locator delegates cache-root policy and runtime observation, then constructs only the descriptor entry identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unidentifiable runtime/storage returns null for uncached evaluation rather than weakening the key or selecting a fixture-specific runtime.
   * @evidence contracts/common.md#meaningful-documentation Native JSDoc identifies every key premise and null result; parameter entries and separate tags follow the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Native realpath/stat and path.resolve/join preserve executable, working-directory and cache paths; environment ordering is lexical map data, not shell syntax.
   * @evidence contracts/performance.md#efficient-algorithms Environment entries are merged/filtered/sorted by name bytes; context and key fields are serialized and hashed. Primary/secondary executable observation uses bounded read buffers but native metadata/path and escaping identity text also cost work; identical supplied spellings share one proof. Delegated root selection can walk ancestors/read manifests and inspect cache layout, so environment/runtime bytes are not the complete cost dimensions.
   * @evidence contracts/performance.md#reuse-equivalent-work The key shares only evaluations with identical descriptor/context/working-directory/environment/runtime/version authorities; observed source state is separately checked by read.
   *
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The locator stores no handle or historical entry population; executable observation owns its transient descriptor/close attempt and returns an unproved result on failure. Serialized key/context and returned path transfer without freezing mutable caller authority; persistence/pruning own stored entry lifetime.
   */
  export function locate(
    props: IEvaluatorProps & {
      /** Complete JSON-serializable factory context passed to evaluation. */
      context: unknown;

      /** Resolved descriptor entry module whose evaluation is cached. */
      request: string;
    },
  ): string | null {
    const selected = evaluator(props);
    return selected === null ? null : entry(selected, props);
  }

  /**
   * Everything an entry is named under besides the descriptor and its context.
   *
   * @evidence contracts/common.md#principled-implementation The fields are what the evaluator child receives and what selects its storage.
   * @evidence contracts/common.md#clear-and-simple-design One record serves every descriptor of a load.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Paths and variables are the real evaluation's, never defaults assumed here.
   * @evidence contracts/common.md#meaningful-documentation Each member names its part of the evaluation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The functions that read the record own native semantics.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The functions that read the record own reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the record.
   */
  export interface IEvaluatorProps {
    /** Additional actual Node authority used by the descriptor host. */
    additionalRuntime?: string;

    /** The load's shared selection for the same project, root and environment. */
    cache?: Pick<SourceBuildCachePreparation, "select">;

    /** Explicit caller-owned cache root, or default workspace policy. */
    cacheDir: string | undefined;

    /** Actual evaluator working directory, independent of its factory context. */
    cwd: string;

    /** Complete child environment, with undefined values omitted from identity. */
    env: NodeJS.ProcessEnv;

    /** Project anchoring cache-root selection. */
    projectRoot: string;

    /** Executable that runs evaluation, identified by actual bytes and paths. */
    runtime: string;

    /** Ttsc build version, invalidating answers from another build. */
    version: string;

    /**
     * Record store proving the runtimes' bytes from metadata (#1723); without
     * it each runtime is streamed again.
     */
    identities?: PluginContentIdentities.Store;

    /** Sorted startup module paths reported by the evaluator at publication. */
    expectedPreloadGraph?: readonly unknown[];
  }

  /**
   * One proven evaluator: the part of an entry's name every descriptor of a
   * load shares, and the store that holds the entries.
   *
   * @evidence contracts/common.md#principled-implementation The identity digests the runtimes, options, environment and directory as they were observed once.
   * @evidence contracts/common.md#clear-and-simple-design Two fields carry what an entry's path needs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The value claims nothing about a later moment; `holds` observes again.
   * @evidence contracts/common.md#meaningful-documentation Members state what they were computed from.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The functions that build it own native semantics.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work Every descriptor of one load is named from this one observation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Two strings owned by the load.
   */
  export interface IEvaluator {
    /** Digest of the format, version, directory, environment and runtimes. */
    readonly identity: string;

    /** Cache root that holds the entries. */
    readonly root: string;
  }

  /**
   * Observe the evaluator of a load, or `null` for each reason `locate` names.
   *
   * WARNING (samchon/ttsc#2482): a load asks once and names every descriptor
   * from the answer. Asking per descriptor proved the same runtimes and
   * searched the same root twice for each plugin.
   *
   * @evidence contracts/common.md#principled-implementation Options, both runtimes and the environment are observed together; one that cannot be proven yields no evaluator.
   * @evidence contracts/common.md#clear-and-simple-design The identity and the root are selected separately, so a later proof repeats only the identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unproven state means an uncached evaluation, never a weaker name.
   * @evidence contracts/common.md#meaningful-documentation The warning states the repetition this function removes.
   * @evidence contracts/portability.md#os-neutral-implementation Root selection and executable identity stay with their native owners.
   * @evidence contracts/performance.md#efficient-algorithms One proof of each distinct runtime, one serialization of the environment and one root search.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller keeps the answer for the descriptors of one load and closes it with `holds`.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained here.
   */
  export function evaluator(props: IEvaluatorProps): IEvaluator | null {
    const identity = evaluatorIdentity(props);
    if (identity === null) return null;
    try {
      return {
        identity,
        root: (
          props.cache?.select() ??
          resolveSourceBuildCachePaths(
            props.projectRoot,
            props.cacheDir,
            SidecarEnvironment.merge(props.env),
          )
        ).root,
      };
    } catch {
      return null;
    }
  }

  /**
   * Whether the evaluator is still the one that was observed. An answer read
   * between the observation and this proof belongs to that evaluator.
   *
   * @evidence contracts/common.md#principled-implementation A new observation of the same authorities must give the same identity.
   * @evidence contracts/common.md#clear-and-simple-design One comparison closes the bracket around every answer of a load.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The runtimes are observed again, not assumed.
   * @evidence contracts/common.md#meaningful-documentation The comment states what the proof covers.
   * @evidence contracts/portability.md#os-neutral-implementation Executable identity stays with its native owner.
   * @evidence contracts/performance.md#efficient-algorithms The cost of one identity, without the root search.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A proof must observe anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function holds(known: IEvaluator, props: IEvaluatorProps): boolean {
    return evaluatorIdentity(props) === known.identity;
  }

  /**
   * The entry of one descriptor under an evaluator.
   *
   * @evidence contracts/common.md#principled-implementation The name digests the evaluator, the resolved request and the whole factory context.
   * @evidence contracts/common.md#clear-and-simple-design A pure function of its arguments.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No part of the context is left out as irrelevant.
   * @evidence contracts/common.md#meaningful-documentation The comment names both parts.
   * @evidence contracts/portability.md#os-neutral-implementation Native path operations form the request and the entry.
   * @evidence contracts/performance.md#efficient-algorithms One digest of the request and its context; no filesystem call.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The evaluator carries the shared part.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function entry(
    known: IEvaluator,
    props: { context: unknown; request: string },
  ): string {
    const key = crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          known.identity,
          path.resolve(props.request),
          props.context,
        ]),
      )
      .digest("hex");
    return path.join(
      known.root,
      SourceBuildCacheLayout.DESCRIPTOR_CACHE_DIRNAME,
      `${key}.json`,
    );
  }

  /** The digest `IEvaluator.identity` holds, or `null` when it is unproven. */
  function evaluatorIdentity(props: IEvaluatorProps): string | null {
    const environment = SidecarEnvironment.merge(props.env);
    const preloadKey = TrustedNodeOptions.key({
      cwd: props.cwd,
      env: environment,
      runtime: props.runtime,
      expectedPreloadGraph: props.expectedPreloadGraph,
      identities: props.identities,
    });
    if (preloadKey === null) return null;
    const runtime = runtimeIdentity(props.runtime, props.identities);
    if (runtime === null) return null;
    const additionalRuntime =
      props.additionalRuntime === undefined
        ? undefined
        : props.additionalRuntime === props.runtime
          ? runtime
          : runtimeIdentity(props.additionalRuntime, props.identities);
    if (additionalRuntime === null) return null;
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          FORMAT,
          props.version,
          path.resolve(props.cwd),
          // A ttsx child carries its run's own channels, which name that run's
          // directories; keying them missed every evaluation of every run
          // (samchon/ttsc#1852). They and the reporting switches select no
          // answer, which the recorded module reads prove.
          Object.entries(environment)
            .filter(
              (entry): entry is [string, string] =>
                entry[1] !== undefined &&
                !runtimeBuildEnvironment.unkeyed(entry[0]),
            )
            .sort(([left], [right]) =>
              left < right ? -1 : left > right ? 1 : 0,
            ),
          runtime,
          additionalRuntime,
          ...(preloadKey === "" ? [] : [preloadKey]),
        ]),
      )
      .digest("hex");
  }

  /**
   * The recorded answer when its validated content/realpath projections match
   * fresh observations, otherwise `null` meaning "evaluate the descriptor".
   * Declared external content need not have a separately observed realpath;
   * sequential matching is not atomic and unavailable null values do not
   * distinguish every failure cause.
   *
   * @evidence contracts/common.md#principled-implementation Record/format validation, complete-observation status and bidirectional current hash/realpath projections require nonempty fingerprint data before returning the evaluation. Producer-declared external content and separately observed physical targets remain distinct premises, not a complete-world identity certificate.
   * @evidence contracts/common.md#clear-and-simple-design The reader answers only valid-entry or null; real descriptor execution remains the caller's response to a miss.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unreadable, malformed or changed entries become misses, without accepting stale descriptor data because the file exists.
   * @evidence contracts/common.md#meaningful-documentation Native JSDoc states the exact observation-state condition and null fallback, with separate acknowledgment prose under the documentation skill.
   * @evidence contracts/portability.md#os-neutral-implementation Current native hash/realpath observations preserve content and physical selection independently, including symlink/junction retargeting.
   * @evidence contracts/performance.md#efficient-algorithms After JSON validation, recorded positives group bounded directory observations that can replace separate native kind and path work for exact ordinary entries. Full file hashing and the remaining native observations still run. A hit refreshes usage metadata and avoids child evaluation.
   * @evidence contracts/performance.md#reuse-equivalent-work Recorded content and physical-path projections must match current observations and the content map must be nonempty. An optional caller-owned phase map receives the just-observed content hashes and realpaths so the caller's immediate post-evaluation merge does not re-observe the same paths; the map is never retained here. External declarations can contribute content without separate physical observations; this is the existing proof scope, not atomic or complete-world equivalence.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned parsed data belongs to the caller; recordCacheFileUse attempts disk-entry last-use refresh for pruning and can skip or fail, with no global in-memory answer map.
   */
  export function read(
    file: string,
    observed?:
      | HostInputObservationPhase.Phase
      | {
          hashes: Map<string, string | null>;
          realpaths: Map<string, string | null>;
        },
  ): IEvaluation | null {
    const evaluation = parseEntry(PluginCacheRecord.read(file));
    if (evaluation === null || !declaresHostInputReads(evaluation.descriptor))
      return null;
    const proof = proofOf(evaluation);
    if (proof === null) return null;
    const phase = HostInputObservationPhase.isPhase(observed)
      ? observed
      : HostInputObservationPhase.create();
    HostInputObservationPhase.observeRecordedFiles(
      proof.realpaths,
      proof.hashes,
      phase,
    );
    const currentHashes = hashHostInputPaths(Object.keys(proof.hashes), phase);
    const currentRealpaths = sameMap(proof.hashes, currentHashes)
      ? realpathHostInputPaths(Object.keys(proof.realpaths), phase)
      : null;
    if (
      observed !== undefined &&
      !HostInputObservationPhase.isPhase(observed)
    ) {
      for (const [key, value] of phase.hashes)
        if (value !== undefined) observed.hashes.set(key, value);
      for (const [key, value] of phase.realpaths)
        observed.realpaths.set(key, value);
    }
    if (
      currentRealpaths === null ||
      !sameMap(proof.realpaths, currentRealpaths)
    )
      return null;
    recordCacheFileUse(file);
    return evaluation;
  }

  /**
   * Record an evaluation's answer with the state it was computed from.
   *
   * The state is the one the evaluation proved while it ran, never a reading
   * taken now: hashing the inputs here would pair the answer with a state it
   * may not have been computed from. An evaluation input without both proofs
   * leaves nothing that could prove the entry later, so nothing is recorded,
   * and neither is an evaluation that observed a path it does not name as an
   * input, a fingerprint declaration no proof can use, nor the answer of a
   * descriptor lacking its explicit external-read declaration
   * (`declaresHostInputReads`). Declaration completeness still depends on the
   * producer; this writer cannot detect omitted reads. The owning runtime must
   * explicitly finish its observations; a partial side channel cannot establish
   * the population. Each directory marker costs one following stat at
   * publication. A write failure only costs the next launch an evaluation.
   *
   * `defaultWorkspaceRoot` is supplied only when the caller selected default
   * storage. Its ownership marker precedes the first answer, so a later root
   * search does not mistake this newly populated cache for an older orphan. The
   * answer uses the marker's returned physical spelling to avoid the original
   * alias. That spelling is not a retained directory handle: placement still
   * requires the resulting path to remain stable through publication.
   *
   * @evidence contracts/common.md#principled-implementation Persistence requires explicit external-read declarations, the producer's complete-observation flag and both recorded states for evaluation inputs; conflicting declared content refuses publication. A caller-authorized default root is marked before publication, subject to the resulting native path remaining stable.
   * @evidence contracts/common.md#clear-and-simple-design One writer assembles proof and publishes the copied serialization while the loader decides whether printed side effects permit caching.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Fresh hashing is not used to bless a past answer, and missing or contradictory declaration proof refuses a write rather than compensating with guesses.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain evaluation-time identity, non-persistable inputs, best-effort writing and the caller's default-root authority before the tags.
   * @evidence contracts/portability.md#os-neutral-implementation Native path operations and the shared physical-root marker precede same-directory staging/rename without OS-specific shell publication.
   * @evidence contracts/performance.md#efficient-algorithms Input path normalization/Set deduplication and declared key/value checks assemble proof without rereading source bytes. The entry names each input once, with only the observations that differ from the usual absent or ordinary file, so its bytes and the parse of every later read grow with the inputs and not with a multiple of them. Serialization, native root/marker/directory publication, staging write/rename and cleanup still cost path/context/record bytes and native queries.
   * @evidence contracts/performance.md#reuse-equivalent-work Each declared hash and optional physical path must agree with every observation of the same resolved input. An omitted external realpath stays unobserved.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Publication transfers the JSON entry to its cache-root owner and finally attempts temporary staging removal. Cleanup errors are tolerated and default pruning has interval/protection/failure limits; explicit roots stay caller-owned. Entry/staging bytes scale with full serialization, with no independent byte/count bound or guaranteed reclamation here.
   */
  export function write(
    file: string,
    evaluation: IEvaluation,
    defaultWorkspaceRoot?: string,
  ): void {
    if (
      evaluation.observationsComplete !== true ||
      !declaresHostInputReads(evaluation.descriptor)
    )
      return;
    const inputs = [
      ...new Set(evaluation.inputs.map((input) => path.resolve(input))),
    ];
    if (proofOf({ ...evaluation, inputs }, true) === null) return;
    const recorded = new Set(inputs);
    for (const observations of [
      evaluation.hostInputHashes,
      evaluation.hostInputRealpaths,
    ])
      if (Object.keys(observations).some((file) => !recorded.has(file))) return;
    const stored: IEntry = {
      descriptor: evaluation.descriptor,
      format: FORMAT,
      inputs: inputs.map((file) =>
        inputRow(
          file,
          evaluation.hostInputHashes[file]!,
          evaluation.hostInputRealpaths[file]!,
        ),
      ),
    };
    let output = file;
    if (defaultWorkspaceRoot !== undefined) {
      if (
        path.dirname(file) !==
        path.join(
          defaultWorkspaceRoot,
          SourceBuildCacheLayout.DESCRIPTOR_CACHE_DIRNAME,
        )
      )
        return;
      try {
        const physicalRoot =
          SourceBuildCacheLayout.markDefaultWorkspaceCacheRoot(
            defaultWorkspaceRoot,
          );
        output = path.join(
          physicalRoot,
          SourceBuildCacheLayout.DESCRIPTOR_CACHE_DIRNAME,
          path.basename(file),
        );
      } catch {
        return;
      }
    }
    const staging = `${output}.${process.pid}.${crypto.randomUUID()}.tmp`;
    try {
      SourceBuildCacheLayout.prepareRecordDirectory(output);
      // Written beside the entry and renamed, so a reader never sees a partial
      // entry that happens to parse.
      fs.writeFileSync(
        staging,
        PluginCacheRecord.encode(output, stored),
        "utf8",
      );
      fs.renameSync(staging, output);
    } catch {
      // The cache is an optimization over an evaluation that still works.
    } finally {
      try {
        fs.rmSync(staging, { force: true });
      } catch {
        // Best-effort staging cleanup cannot replace descriptor evaluation.
      }
    }
  }

  /**
   * Entry format tag. Moves when the entry shape or its proof rule changes, so
   * an entry written under another rule is evaluated again.
   */
  // Earlier records could have reported a regular file as a directory (#3343).
  const FORMAT = "ttsc-descriptor-evaluation-v11";

  /**
   * The stored form of one evaluation. An evaluation has hundreds of inputs,
   * most of them absent or their own physical path, so an entry names each
   * input once. The proof is the inputs and what the descriptor declares, and
   * is derived from them again instead of being stored beside them.
   */
  interface IEntry {
    descriptor: unknown;
    format: string;
    inputs: InputRow[];
  }

  /**
   * One input: `[file]` when it was absent, with neither content nor physical
   * path; `[file, hash]` when the file is its own physical path; otherwise
   * `[file, hash, realpath]`.
   */
  type InputRow =
    | [file: string]
    | [file: string, hash: string | null]
    | [file: string, hash: string | null, realpath: string | null];

  function inputRow(
    file: string,
    hash: string | null,
    realpath: string | null,
  ): InputRow {
    if (realpath === file) return [file, hash];
    return hash === null && realpath === null ? [file] : [file, hash, realpath];
  }

  /**
   * The evaluation an entry of this format stores, or `null` for any other
   * value.
   */
  function parseEntry(value: unknown): IEvaluation | null {
    if (typeof value !== "object" || value === null) return null;
    const entry = value as Partial<Record<keyof IEntry, unknown>>;
    if (entry.format !== FORMAT || !Array.isArray(entry.inputs)) return null;
    const evaluation: IEvaluation = {
      descriptor: entry.descriptor,
      hostInputHashes: {},
      hostInputRealpaths: {},
      inputs: [],
      observationsComplete: true,
    };
    for (const row of entry.inputs as unknown[]) {
      if (!Array.isArray(row) || row.length === 0 || row.length > 3)
        return null;
      const file: unknown = row[0];
      const hash: unknown = row.length === 1 ? null : row[1];
      const realpath: unknown =
        row.length === 1 ? null : row.length === 2 ? file : row[2];
      if (
        typeof file !== "string" ||
        !path.isAbsolute(file) ||
        evaluation.hostInputHashes[file] !== undefined ||
        !isState(hash) ||
        !isState(realpath)
      )
        return null;
      evaluation.inputs.push(file);
      evaluation.hostInputHashes[file] = hash;
      evaluation.hostInputRealpaths[file] = realpath;
    }
    return evaluation;
  }

  /**
   * After `declaresHostInputReads`, collect every declared and observed input.
   * Return `null` for an empty proof, an incomplete evaluation input, an
   * invalid declaration or a conflict under any resolved path.
   */
  function proofOf(
    evaluation: IEvaluation,
    publishing = false,
  ): {
    hashes: Record<string, string | null>;
    realpaths: Record<string, string | null>;
  } | null {
    const hashes: Record<string, string | null> = {};
    const realpaths: Record<string, string | null> = {};
    for (const input of evaluation.inputs) {
      const hash = evaluation.hostInputHashes[input];
      const realpath = evaluation.hostInputRealpaths[input];
      if (hash === undefined || realpath === undefined) return null;
      if (publishing && !HostInputObservationPhase.acceptsKind(input, hash))
        return null;
      hashes[input] = hash;
      realpaths[input] = realpath;
    }
    // Keep the descriptor's own targets even when the module loader never
    // touched those files. Equal bytes can resolve relative imports from
    // different directories after a junction changes (#3385).
    const declared = evaluation.descriptor as {
      hostInputHashes: Record<string, unknown>;
      hostInputRealpaths?: unknown;
    };
    for (const [file, hash] of Object.entries(declared.hostInputHashes)) {
      if (
        !path.isAbsolute(file) ||
        !isState(hash) ||
        (hash !== null && !/^[0-9a-f]{64}$/.test(hash))
      )
        return null;
      const input = path.resolve(file);
      if (hashes[input] !== undefined) {
        if (hashes[input] !== hash) return null;
        continue;
      }
      if (publishing && !HostInputObservationPhase.acceptsKind(input, hash))
        return null;
      hashes[input] = hash;
    }
    const targets = declared.hostInputRealpaths;
    if (targets !== undefined) {
      if (
        typeof targets !== "object" ||
        targets === null ||
        Array.isArray(targets)
      )
        return null;
      for (const [file, target] of Object.entries(targets)) {
        if (
          !path.isAbsolute(file) ||
          !isState(target) ||
          (target !== null && !path.isAbsolute(target))
        )
          return null;
        const input = path.resolve(file);
        const resolved = target === null ? null : path.resolve(target);
        if (
          hashes[input] === undefined ||
          (realpaths[input] !== undefined && realpaths[input] !== resolved)
        )
          return null;
        realpaths[input] = resolved;
      }
    }
    if (evaluation.inputs.length === 0 && Object.keys(hashes).length === 0)
      return null;
    return { hashes, realpaths };
  }

  /** Whether a stored value is an observation: a text, or `null` when absent. */
  function isState(value: unknown): value is string | null {
    return value === null || typeof value === "string";
  }

  /**
   * The runtime executable as the key names it: its physical path with the
   * content digest and bracketed lexical/physical metadata, so replaced bytes
   * cannot reuse an evaluation by restoring size/timestamps. Null is unproved.
   */
  function runtimeIdentity(
    runtime: string,
    identities: PluginContentIdentities.Store | undefined,
  ): string | null {
    return runtimeExecutableIdentity(runtime, identities) ?? null;
  }

  /**
   * Whether two snapshots describe the same state, compared both ways: a key
   * the fresh snapshot lacks means the two were taken over different sets.
   */
  function sameMap(
    recorded: Record<string, string | null>,
    current: Record<string, string | null>,
  ): boolean {
    const keys = Object.keys(recorded);
    if (keys.length !== Object.keys(current).length) return false;
    return keys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(current, key) &&
        recorded[key] === current[key],
    );
  }
}
