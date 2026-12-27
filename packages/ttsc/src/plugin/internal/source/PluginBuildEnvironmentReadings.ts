import crypto from "node:crypto";
import path from "node:path";
import { SHARE_ENV, Worker } from "node:worker_threads";

import { HostProcessStart } from "../../../compiler/internal/HostProcessStart";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { workerModuleUrl } from "../../../internal/workerModuleUrl";
import { CompilerTarget } from "./CompilerTarget";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { createGoToolMemo } from "./createGoToolMemo";
import { pluginBuildEnvironment } from "./pluginBuildEnvironment";
import type { projectClockReferences } from "./projectClockReferences";

/**
 * Share native build-environment observations between synchronous clients and
 * asynchronous hosts. Variables and pre-read external metadata qualify every
 * reading. When the compiler needs stored flags, the directory Go reads them
 * from also qualifies the reading. An unproved selection serves only the
 * current request and takes no space in the cache.
 *
 * Cold asynchronous reads run in an exclusively owned worker. Its complete
 * environment snapshot is passed explicitly to the native reader. Publication
 * rechecks both current host variables and external witnesses after transfer.
 * Each request anchors relative paths before it enters the cache or queue. The
 * worker reads the parent's shared environment for native fallback rules;
 * neither it nor this owner writes that environment. Explicit reader inputs
 * still use the request snapshot and publication still qualifies that
 * snapshot.
 *
 * @evidence contracts/common.md#principled-implementation Readings pair complete environment identity with the producer's native pre-read witness. Cached reuse validates that witness, asynchronous publication rechecks variables and witnesses after transfer, and synchronous fresh reads retry once if a comparable observation changed during acquisition.
 * @evidence contracts/common.md#clear-and-simple-design One owner shares observation records across synchronous reads, cache-only proof and asynchronous preparation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Cold preparation performs the same actual native Go/toolchain reading off-thread; failed or stale observations are never replaced by producer-expected state.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes preparation, publication and cache-only authority; members document their separate execution responsibilities.
 * @evidence contracts/portability.md#os-neutral-implementation Complete environment snapshots use the shared native-name merger; metadata witnesses preserve actual native filesystem and link identity. A supported module URL requires the CommonJS source or emitted worker entry while Node retains inherited execution options and preload hooks.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Individual members own variable indexing, witness validation and native preparation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The members specify the invalidation and sharing boundaries.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The 64 most recently used variable sets retain their readings. Directory counts, project counts and witness sizes within a set have no fixed bound. One idle worker stays unreferenced. Active work holds a reference and removes its listeners at settlement. Distinct requests can queue without a bound or timeout. A stalled request can delay successors. Failed worker termination starts without joining its promise.
 */
export namespace PluginBuildEnvironmentReadings {
  /**
   * The native digest and first-read path evidence transported by a worker.
   *
   * @evidence contracts/common.md#principled-implementation A digest remains paired with every pre-read external-path witness; representation alone grants no current authority.
   * @evidence contracts/common.md#clear-and-simple-design One transfer record carries the native reading and its validity premises.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The record contains actual observed metadata rather than a producer-expected digest with no evidence.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the provenance and transfer responsibility of the fields.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation This transport type performs no native operation; the witness and reader own identity semantics.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type defines representation; reading and validation members own computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type grants no reuse authority on its own.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The creating request or process memo owns this record's lifetime.
   */
  export interface Reading {
    readonly environment: string;
    readonly witness: PluginBuildEnvironmentWitness.Record;
  }

  /**
   * The variables and working directory a synchronous reading belongs to: this
   * process's own unless the caller names others.
   *
   * @evidence contracts/common.md#principled-implementation Both facts decide which reading answers, so one value carries them together.
   * @evidence contracts/common.md#clear-and-simple-design `process` already has this shape.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A caller names another scope instead of changing the process.
   * @evidence contracts/common.md#meaningful-documentation The comment states the default and what the value decides.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The shape reads nothing.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The shape has no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The shape grants no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The shape owns nothing.
   */
  export type Scope = Pick<NodeJS.Process, "cwd" | "env">;

  // A bundler can prepare any number of directories before one cachedAll
  // proof. Retire entire variable sets, never part of that batch (#3105).
  const readings = createGoToolMemo<Map<string, Reading>>();
  const pending = new Map<
    string,
    {
      reading: Promise<{ value: Reading; proof: ReturnType<typeof promote> }>;
      results: Map<Scope, Promise<string>>;
    }
  >();
  let worker: Worker | undefined;
  let queue: Promise<void> = Promise.resolve();

  /**
   * Return a qualified reading without starting a native subprocess or cold
   * content/environment preparation. Witness validation still queries native
   * filesystem/link/ambient-variable state. Undefined requires preparation or
   * invalidation. Omit `projectRoot` only when the plugin directory supplies
   * any stored flags.
   *
   * @evidence contracts/common.md#principled-implementation Both current full variables and every external-path witness must match before cached authority is returned.
   * @evidence contracts/common.md#clear-and-simple-design One optional digest boundary distinguishes usable proof from unavailable proof.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A stale or absent reading returns undefined instead of trusting a pathname, source watcher or reported expected digest.
   * @evidence contracts/common.md#meaningful-documentation The prose explicitly excludes native subprocess and cold-content preparation.
   * @evidence contracts/portability.md#os-neutral-implementation Native metadata and canonical environment names determine equality without OS-wide casing guesses.
   * @evidence contracts/performance.md#efficient-algorithms Variable indexing reads all names and values. Validation checks native metadata, links and variables. Unsettled SDK files require hashing their bytes. Unproved directories require sorting and hashing their entries. No Go command or clock probe runs.
   * @evidence contracts/performance.md#reuse-equivalent-work Only a qualified reading with the same variables, plugin directory and any stored flag query directory can answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The operation borrows a process-owned record and retains no request history.
   */
  export function cached(
    directory: string,
    scope: Scope = process,
    projectRoot?: string,
  ): string | undefined {
    directory = anchorDirectory(directory, scope);
    if (projectRoot !== undefined)
      projectRoot = anchorDirectory(projectRoot, scope);
    return lookup(readings.get(key(scope.env)), directory, projectRoot);
  }

  /**
   * Qualify a batch in one synchronous observation transaction. Shared SDK
   * paths and the complete variable identity are read once, even when several
   * plugin directories use them. Pass the same `projectRoot` as the original
   * preparation to select its stored flags. Missing readings remain missing.
   *
   * WARNING (#1712): this map belongs only to the following synchronous proof.
   * Never retain it across an await, delivery, build boundary or publication. A
   * process-permanent positive witness would miss changed Go tools and GOENV
   * files (#1516); independently checking it in every helper instead multiplies
   * a thousands-file GOROOT scan by modules and proof layers.
   *
   * @evidence contracts/common.md#principled-implementation One current variable snapshot and native path observation are compared against each reading's own expected witness; conflicting expected states cannot both pass.
   * @evidence contracts/common.md#clear-and-simple-design One batch operation owns shared validation without changing synchronous reads or native worker publication boundaries.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Undefined is retained for absent or stale authority; no positive verdict survives this explicit observation transaction.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs state scope, missing semantics and the performance/correctness regressions prevented by the lifetime restriction.
   * @evidence contracts/portability.md#os-neutral-implementation Existing native witness keys preserve filesystem, link and ambient-variable distinctions; no platform case assumption is added.
   * @evidence contracts/performance.md#efficient-algorithms Full variables are indexed once. Each distinct witness key costs one native observation, including hashing unsettled file bytes or sorting and hashing unproved directory entries. Each reading compares its own entries.
   * @evidence contracts/performance.md#reuse-equivalent-work Only current native observations within this synchronous batch are shared; the returned digests do not authorize reuse after another asynchronous boundary.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The native observation map is call-local and the digest map transfers to its immediate proof caller; no handle or historical registry is acquired.
   */
  export function cachedAll(
    directories: Iterable<string>,
    scope: Scope = process,
    projectRoot?: string,
  ): ReadonlyMap<string, string | undefined> {
    let batch: Map<string, Reading> | undefined;
    const current = new Map<string, string>();
    const result = new Map<string, string | undefined>();
    for (const directory of directories) {
      if (result.has(directory)) continue;
      const anchored = anchorDirectory(directory, scope);
      if (result.size === 0) {
        batch = readings.get(key(scope.env));
        if (projectRoot !== undefined)
          projectRoot = anchorDirectory(projectRoot, scope);
      }
      result.set(directory, lookup(batch, anchored, projectRoot, current));
    }
    return result;
  }

  /**
   * Read synchronously for clients whose API owns synchronous native work.
   * Starting a fresh read retires both the previous answer and any older
   * worker's right to publish for this directory and environment.
   *
   * WARNING (#1725): the map above ends with the process, and every consumer
   * that proves a plugin-source state starts a new one: a bundler worker, a
   * capability host, the language server. Without the project's record store
   * each of them walked and hashed the whole GOROOT (1.7 s for the bundled
   * toolchain) on its first proof. A caller that names its project lets a miss
   * prove the SDK and executables from the plugin cache's records.
   *
   * @param directory Plugin source directory whose build environment is read.
   * @param refresh Bypass a cached reading.
   * @param projectRoot Project supplying the stored flags and plugin records.
   * @param scope Variables and working directory of the request.
   * @param clock Mints device evidence when the project has no store. Bare
   *   references prove files only.
   * @evidence contracts/common.md#principled-implementation The same native reader constructs a digest and pre-read witness. The synchronous owner retries a moved observation once with a fresh witness, refuses repeated drift and leaves unproved readings ineligible for reuse.
   * @evidence contracts/common.md#clear-and-simple-design The synchronous boundary shares cached authority and delegates fresh observation to its owning reader.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A requested refresh actually probes the selected native toolchain.
   * @evidence contracts/common.md#meaningful-documentation Native prose identifies the synchronous execution owner and explicit refresh meaning.
   * @evidence contracts/portability.md#os-neutral-implementation Native Go selection and filesystem witnesses remain delegated to the shared reader.
   * @evidence contracts/performance.md#efficient-algorithms Hits index all variables and validate the witness. A miss or refresh makes at most two native attempts. Each attempt shares fresh device evidence across file and directory checks. Settled listings need one final stat after validation.
   * @evidence contracts/performance.md#reuse-equivalent-work Synchronous and asynchronous clients share the same qualified readings; a miss of a caller naming its project takes SDK and executable digests from the record store across processes.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retention belongs to the namespace; this call publishes one replacement record.
   */
  export function read(
    directory: string,
    refresh = false,
    projectRoot?: string,
    scope: Scope = process,
    clock: typeof projectClockReferences | typeof mintClock = mintClock,
  ): string {
    directory = anchorDirectory(directory, scope);
    if (projectRoot !== undefined)
      projectRoot = anchorDirectory(projectRoot, scope);
    const env = SidecarEnvironment.merge(scope.env);
    const variables = snapshotKey(env);
    const batch = readings.get(variables);
    const known = refresh ? undefined : lookup(batch, directory, projectRoot);
    if (known !== undefined) return known;
    batch?.delete(directory);
    const scoped = projectKey(directory, projectRoot);
    batch?.delete(scoped);
    pending.delete(`${directory}\0${variables}`);
    pending.delete(`${scoped}\0${variables}`);
    const identities =
      projectRoot === undefined
        ? undefined
        : PluginContentIdentities.open({
            projectRoot,
            env,
            sources: [directory],
          });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const witness: PluginBuildEnvironmentWitness.Record = new Map();
      const flags = CompilerTarget.batchFlags(env, witness);
      const environment = pluginBuildEnvironment(
        directory,
        env,
        witness,
        identities,
        undefined,
        projectRoot,
        flags,
      );
      const proof = promote(witness, directory, projectRoot, env, scope, clock);
      if (PluginBuildEnvironmentWitness.hasChanged(witness)) continue;
      publish(
        variables,
        flags === "" ? scoped : directory,
        { environment, witness },
        proof,
      );
      return environment;
    }
    throw new Error(
      `ttsc: the Go build environment changed while reading ${directory}`,
    );
  }

  /**
   * Prepare native authority off the host thread, sharing equivalent concurrent
   * requests. A changed environment refuses that caller's result. A moved
   * witness invalidates the shared reading. The caller owns a fresh attempt.
   * Worker errors/exits retire and reject; a native-reader error returned in a
   * normal message rejects the request while retaining that live worker. Later
   * requests can create a worker after retirement. A refresh withdraws the
   * previous answer, so ordinary callers join the replacement and a failed
   * refresh leaves no answer for cache-only validation (#3102).
   *
   * A caller that names its project lets the worker prove the SDK and
   * executables from the plugin cache's records (#1722). The worker is its own
   * isolate, so without them it reads the whole GOROOT once per process, which
   * a bundler or runtime restarting on every edit pays every time.
   *
   * @param directory Plugin source directory whose build environment is read.
   * @param refresh Bypass a cached reading.
   * @param projectRoot Project supplying the stored flags and plugin records.
   * @param scope Variables and working directory of the request.
   * @param start Starts the worker when none is alive.
   * @param clock Mints device evidence when the project has no store. Bare
   *   references prove files only.
   * @evidence contracts/common.md#principled-implementation Worker results publish only under their exact current variable identity and still-current native pre-read witness; changed or unwitnessable transfer windows reject instead of publishing authority or retrying indefinitely.
   * @evidence contracts/common.md#clear-and-simple-design Equivalent misses share one worker reading. Each mutable scope owns one qualification of that reading.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Go/environment/SDK preparation occurs in the worker rather than blocking the async host or fabricating a digest from compiler output.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains equivalent sharing, freshness refusal and failed-worker recovery.
   * @evidence contracts/portability.md#os-neutral-implementation Explicit complete environment snapshots and native worker paths preserve host identity and avoid shell commands.
   * @evidence contracts/performance.md#efficient-algorithms Hits index variables and validate the witness. Misses transfer the environment to one serial worker. Equivalent requests share the worker reading and any fresh device probes. Each scope rechecks variables and witnesses, including fallback bytes and sorted entries. Settled listings need one final stat apiece.
   * @evidence contracts/performance.md#reuse-equivalent-work Pending work shares the directory and complete variables. The project joins this key only for a stored flag query. The worker receives that selection and publication validates the compiler directory alongside the worker's observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Pending identity entries are removed in finally at settlement and per-request worker listeners are removed by the terminal path. Idle worker remains unreferenced with lifetime retirement listeners; worker failure initiates termination without awaiting completion. Distinct queued contexts retain environment/witness/promise data without a population bound or timeout, and a stalled producer blocks later queued work.
   */
  export async function prepare(
    directory: string,
    refresh = false,
    projectRoot?: string,
    scope: Scope = process,
    start: () => Worker = startWorker,
    clock: typeof projectClockReferences | typeof mintClock = mintClock,
  ): Promise<string> {
    directory = anchorDirectory(directory, scope);
    if (projectRoot !== undefined)
      projectRoot = anchorDirectory(projectRoot, scope);
    const env = SidecarEnvironment.merge(scope.env);
    const variables = snapshotKey(env);
    const batch = readings.get(variables);
    const known = refresh ? undefined : lookup(batch, directory, projectRoot);
    if (known !== undefined) return known;
    const selection: PluginBuildEnvironmentWitness.Record = new Map();
    const flags = CompilerTarget.batchFlags(env, selection);
    const scoped = projectKey(directory, projectRoot);
    const address = flags === "" ? scoped : directory;
    const identity = `${address}\0${variables}`;
    let work = pending.get(identity);
    if (work === undefined) {
      batch?.delete(directory);
      batch?.delete(scoped);
      const request = observe(directory, env, projectRoot, flags, start);
      const reading = request.then((value) => {
        PluginBuildEnvironmentWitness.join(value.witness, selection);
        return {
          value,
          proof: promote(
            value.witness,
            directory,
            projectRoot,
            env,
            scope,
            clock,
          ),
        };
      });
      work = { reading, results: new Map() };
      pending.set(identity, work);
    }
    // Equal initial variables do not imply that two callers still have
    // equal variables when the worker answers (#3095).
    const existing = work.results.get(scope);
    if (existing !== undefined) return existing;
    const result = work.reading.then(({ value: reading, proof }) => {
      if (
        variables !== key(scope.env) ||
        !PluginBuildEnvironmentWitness.holds(reading.witness) ||
        pending.get(identity) !== work
      )
        throw new Error(
          `ttsc: plugin build environment could not be qualified for ${directory}`,
        );
      publish(variables, address, reading, proof);
      return reading.environment;
    });
    work.results.set(scope, result);
    try {
      return await result;
    } finally {
      if (pending.get(identity) === work) pending.delete(identity);
    }
  }

  function mintClock(cwd: string) {
    return PluginContentIdentities.temporaryReference(cwd, new Map());
  }

  // A worker or Go command can outlive the tick that forced content
  // checks. One fresh probe covers both files and listings (#3400).
  function promote(
    witness: PluginBuildEnvironmentWitness.Record,
    directory: string,
    projectRoot: string | undefined,
    env: NodeJS.ProcessEnv,
    scope: Scope,
    clock: typeof projectClockReferences | typeof mintClock,
  ): ReturnType<typeof mintClock> | undefined {
    // Without a later lookup, validating the original bytes once is enough.
    if (!PluginBuildEnvironmentWitness.hasToolchainProof(witness)) return;
    let store: PluginContentIdentities.Store | undefined;
    let evidence: ReturnType<typeof mintClock> | undefined;
    const mint = () => {
      if (evidence) return evidence;
      store =
        projectRoot === undefined
          ? undefined
          : PluginContentIdentities.open({
              projectRoot,
              env,
              sources: [directory],
            });
      const fresh = store ?? clock(scope.cwd());
      evidence =
        "references" in fresh
          ? fresh
          : { references: fresh, listings: new Set<bigint>() };
      return evidence;
    };
    const listings = PluginBuildEnvironmentWitness.promoteExecutables(
      witness,
      () => mint().references,
    );
    if (!listings) return;
    const proof = mint();
    // A store can defer probes on other devices. Mint them before
    // checking membership, never after the directory was read.
    PluginContentIdentities.ensureTemporaryReference(store);
    return proof;
  }

  /**
   * Anchor before queuing while preserving native POSIX traversal through
   * links.
   */
  function anchorDirectory(directory: string, scope: Scope): string {
    if (process.platform === "win32") {
      const root = path.parse(directory).root;
      // Win32 resolution supplies the drive for rooted and drive-relative names.
      return path.isAbsolute(directory) && root.length > 1
        ? directory
        : path.resolve(scope.cwd(), directory);
    }
    return path.isAbsolute(directory)
      ? directory
      : `${scope.cwd()}${path.sep}${directory}`;
  }

  function publish(
    variables: string,
    address: string,
    reading: Reading,
    listings: ReturnType<typeof promote>,
  ): void {
    // A lookup must always repeat an unproved dispatch. Retaining its SDK
    // witness would displace a variable set that still serves requests (#3280).
    if (!PluginBuildEnvironmentWitness.hasToolchainProof(reading.witness))
      return;
    // Both callers checked every listing under the new reference. Only
    // now can a matching stamp replace that directory's names and kinds.
    if (listings)
      PluginBuildEnvironmentWitness.promoteListings(reading.witness, listings);
    // Other requests can retire a set while the worker is reading. Publish
    // into the current set without bringing its retired siblings back.
    let batch = readings.get(variables);
    if (batch === undefined) {
      batch = new Map();
      readings.set(variables, batch);
    }
    batch.set(address, reading);
  }

  // With no project, the plugin directory itself supplies the stored flags.
  function projectKey(
    directory: string,
    projectRoot: string | undefined,
  ): string {
    return `${directory}\0${projectRoot ?? directory}`;
  }

  function lookup(
    batch: Map<string, Reading> | undefined,
    directory: string,
    projectRoot: string | undefined,
    current?: Map<string, string>,
  ): string | undefined {
    // The compiler directory observation proves whether the original
    // selection needed a project, including when the hook was absent.
    if (batch === undefined) return undefined;
    const shared = batch.get(directory);
    if (
      shared !== undefined &&
      PluginBuildEnvironmentWitness.reusable(shared.witness, current)
    )
      return shared.environment;
    const scoped = batch.get(projectKey(directory, projectRoot));
    return scoped !== undefined &&
      PluginBuildEnvironmentWitness.reusable(scoped.witness, current)
      ? scoped.environment
      : undefined;
  }

  function key(env: NodeJS.ProcessEnv): string {
    return snapshotKey(SidecarEnvironment.merge(env));
  }

  // On a miss the lookup and the native query use the same snapshot (#3096).
  function snapshotKey(env: NodeJS.ProcessEnv): string {
    const variables = crypto.createHash("sha256");
    for (const [name, value] of Object.entries(env).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    ))
      if (value !== undefined)
        variables.update(`${name.length}:${name}${value.length}:${value}\0`);
    return variables.digest("hex");
  }

  function observe(
    directory: string,
    env: NodeJS.ProcessEnv,
    projectRoot: string | undefined,
    batchFlags: string | null,
    start: () => Worker,
  ): Promise<Reading> {
    const request = queue.then(
      () =>
        new Promise<Reading>((resolve, reject) => {
          const current = acquireWorker(start);
          current.ref();
          let settled = false;
          const release = (reusable: boolean) => {
            if (settled) return false;
            settled = true;
            current.off("message", onMessage);
            current.off("error", onError);
            current.off("exit", onExit);
            if (reusable) current.unref();
            else {
              if (worker === current) worker = undefined;
              void current.terminate();
            }
            return true;
          };
          const onMessage = (reply: Reading | { thrown: unknown }) => {
            if (!release(true)) return;
            if ("thrown" in reply) reject(reply.thrown);
            else resolve(reply);
          };
          const onError = (error: Error) => {
            if (release(false)) reject(error);
          };
          const onExit = (code: number) => {
            if (release(false))
              reject(
                new Error(
                  `ttsc: build environment worker exited with code ${code} before answering`,
                ),
              );
          };
          current.on("message", onMessage);
          current.on("error", onError);
          current.on("exit", onExit);
          try {
            current.postMessage({ directory, env, projectRoot, batchFlags });
          } catch (error) {
            release(false);
            reject(error);
          }
        }),
    );
    queue = request.then(
      () => undefined,
      () => undefined,
    );
    return request;
  }

  function startWorker(): Worker {
    return new Worker(
      workerModuleUrl(
        path.join(
          __dirname,
          `pluginBuildEnvironmentWorker${path.extname(__filename)}`,
        ),
      ),
      { env: SHARE_ENV, workerData: HostProcessStart.handOn({}) },
    );
  }

  function acquireWorker(start: () => Worker): Worker {
    if (worker !== undefined) return worker;
    const created = start();
    worker = created;
    const retire = () => {
      if (worker === created) worker = undefined;
    };
    // Idle death must retire the cached thread without an unhandled error;
    // active requests additionally own their terminal rejection listeners.
    created.on("error", retire);
    created.on("exit", retire);
    return created;
  }
}
