import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { availableParallelism } from "node:os";
import path from "node:path";

import { OwnedTempDirectory } from "../../internal/OwnedTempDirectory";
import { runtimeExecutableIdentity } from "../../internal/runtimeExecutableIdentity";
import { systemTempOutsideProject } from "../../internal/systemTempOutsideProject";
import { HostProcessStart } from "../../system/process/HostProcessStart";
import type { StartHostProcess } from "../../system/process/StartHostProcess";
import { attemptEach } from "../../system/process/attemptEach";
import { ResidentTransformServeHost } from "./ResidentTransformServeHost";
import { windowsEnvironmentNames } from "./input/windowsEnvironmentNames";
import { BATCH_ENV } from "./sharedHost/BATCH_ENV";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";

/**
 * The resident `transform-serve` hosts of this process, keyed by the invocation
 * each one can stand in for.
 *
 * A transform generation runs a plugin host's `transform` command once. When
 * the host binary, its working directory and every environment variable except
 * the per-invocation ones match an earlier generation, a resident host answers
 * instead, as `tsc --watch` keeps one compiler across changes: the generation's
 * own arguments and per-invocation variables (the temporary directories and the
 * compilation snapshot) travel with its request. Generated utility hosts also
 * receive the linked manifest in argv and semantic config with each request.
 * The binary's identity includes its target and bytes. A rewrite can keep both
 * the file size and the modification time.
 *
 * {@link run} resolves `undefined` instead of an answer when the host for the
 * key is answering another generation, or dies; the caller then runs the
 * one-shot command, so concurrent generations keep their parallelism and a
 * crash costs one cold run. Each host retains at most one Program. A new
 * unleased invocation needs room among {@link MAX_HOSTS} unleased hosts. Held
 * hosts use no slot until their last release. If all slots are busy, an
 * additional busy host finishing its lease may complete its answer before
 * retirement. Idle unleased hosts retire after {@link IDLE_MS} or earlier under
 * pressure, least recently used first.
 *
 * @evidence contracts/common.md#principled-implementation The key holds every input that can change a host's answer other than the request-scoped arguments and variables, so a host only answers for invocations it reproduces; busy or dead hosts give way to the one-shot command.
 * @evidence contracts/common.md#clear-and-simple-design One registry owns keying, selection and retirement; the host client owns its process and protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is cached; each generation runs in a host. Batch tuning, which belongs to a process that ends with its batch, is withheld from resident hosts rather than started in them.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the key, the request-scoped variables, fallback, bounds and lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment handles native names and Windows spawn inheritance. The executable identity includes physical path and file metadata.
 * @evidence contracts/performance.md#efficient-algorithms One executable fingerprint, one environment sort and one registry lookup serve a call. The worker uses the plugin load's digest store.
 * @evidence contracts/performance.md#reuse-equivalent-work A matching invocation reuses the host process and, through it, the previous generation's parsed files and per-file diagnostics.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Unleased starts stay within MAX_HOSTS. A release can exceed it only until a busy host finishes. Idle timers are unreferenced.
 */
export namespace ResidentTransformServeHosts {
  /** Variables each invocation allocates for itself, sent with its request. */
  export const REQUEST_SCOPED = [
    "TEMP",
    "TMP",
    "TMPDIR",
    "TTSC_COMPILATION_SNAPSHOT",
  ] as const;

  const LINKED_REQUEST_SCOPED = [
    ...REQUEST_SCOPED,
    "TTSC_SEMANTIC_CONFIG_PATH",
  ] as const;

  /** Most hosts alive at once, the bound the transform worker pool keeps. */
  export const MAX_HOSTS = availableParallelism();

  /** How long an idle host waits for its next generation. */
  export const IDLE_MS = 5 * 60 * 1000;

  /**
   * One generation, as the one-shot command would be started for it.
   *
   * @evidence contracts/common.md#principled-implementation The fields are the one-shot spawn's binary, argv, cwd and environment.
   * @evidence contracts/common.md#clear-and-simple-design A plain record crosses the worker boundary by structured clone.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No field is derived from a plugin name or fixture.
   * @evidence contracts/common.md#meaningful-documentation Members state their meaning.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the values.
   */
  export interface ICall {
    /** The plugin host executable. */
    binary: string;

    /** This request's executable fingerprint when supplied by the worker. */
    binaryIdentity?: string;

    /** The `transform` command's arguments after the verb. */
    args: string[];

    /** The command's working directory. */
    cwd: string;

    /** The command's complete environment. */
    env: NodeJS.ProcessEnv;

    /** Generated utility hosts install the linked manifest from each command. */
    linkedProjects?: boolean;

    /** Generation the caller still holds. Empty loads the project fresh. */
    generation?: string;
    /** Certified Program base when the caller needs all output. */
    programGeneration?: string;

    /** Certified filesystem transitions since `generation`. */
    changed?: readonly string[];
    external?: readonly string[];
    invalidate?: boolean;
    complete?: boolean;

    /** Keep the graph section complete in an answer of differences. */
    wholeGraph?: boolean;

    /**
     * When false, the host keeps the compilation snapshot in memory. Absent
     * publishes, as a one-shot stage does.
     */
    publishSnapshot?: boolean;
  }

  /**
   * Split one command into the reusable process identity and the request's
   * environment. Generated utility hosts install their manifest from argv.
   *
   * @param call The generation.
   * @param platform The system whose spawn rules apply.
   * @param spawner Environment of the process that would spawn the command.
   * @evidence contracts/common.md#principled-implementation Every process input except the explicit request fields participates in the invocation key.
   * @evidence contracts/common.md#clear-and-simple-design The same preparation returns the key and both environment layers to the dispatcher.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only generated utility commands omit the duplicated manifest. An unidentifiable executable falls back to one-shot dispatch.
   * @evidence contracts/common.md#meaningful-documentation The comment describes what crosses the request boundary.
   * @evidence contracts/portability.md#os-neutral-implementation The native environment helper handles Windows aliases and the spawn-inherited Windows variables.
   * @evidence contracts/performance.md#efficient-algorithms Only direct calls without a worker fingerprint stream the executable here. Environment sorting costs O(n log n) comparisons.
   * @evidence contracts/performance.md#reuse-equivalent-work Request-local fields can vary without forcing another equivalent compiler process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the returned strings and copied environment. No process starts during preparation.
   */
  export function prepare(
    call: ICall,
    platform: NodeJS.Platform = process.platform,
    spawner: NodeJS.ProcessEnv = process.env,
  ) {
    const identity =
      call.binaryIdentity ?? runtimeExecutableIdentity(call.binary);
    if (identity === undefined) return undefined;
    // All channel names below are uppercase. Select native spellings once
    // before separating the request from the process that will serve it.
    const env =
      platform === "win32"
        ? SidecarEnvironment.mergeOn(platform, call.env)
        : { ...call.env };
    delete env[POOL];
    if (platform === "win32") {
      let inherited: ReadonlyMap<string, string> | undefined;
      for (const name of WINDOWS_SPAWN_INHERITED) {
        if (env[name] !== undefined) continue;
        inherited ??= windowsEnvironmentNames(spawner);
        const key = inherited.get(name);
        if (key !== undefined) env[name] = spawner[key];
      }
    }
    const environment: Record<string, string | null> = {};
    if (call.linkedProjects) delete env.TTSC_LINKED_PLUGINS_JSON;
    for (const name of call.linkedProjects
      ? LINKED_REQUEST_SCOPED
      : REQUEST_SCOPED) {
      environment[name] = env[name] ?? null;
      delete env[name];
    }
    delete env[BATCH_ENV];
    try {
      return {
        key: invocationKey(call.binary, identity, call.cwd, env),
        env,
        environment,
      };
    } catch {
      return undefined;
    }
  }
  /**
   * Answer one generation from a resident host, or resolve `undefined` for the
   * caller to run the one-shot command.
   *
   * @param call The generation.
   * @param start Starts a host this process owns.
   * @param pool Address of the session that owns the hosts, when it is another
   *   process. One that cannot answer leaves the generation to this process.
   * @param owner Optional holder of this invocation across requests.
   * @evidence contracts/common.md#principled-implementation A host is selected only by the invocation key; a busy, dead or unstartable host yields to the one-shot command.
   * @evidence contracts/common.md#clear-and-simple-design Selection, the run and retirement scheduling follow in one function.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure to start or to answer never fabricates an answer.
   * @evidence contracts/common.md#meaningful-documentation The namespace paragraphs state the policy this function applies.
   * @evidence contracts/portability.md#os-neutral-implementation The environment split uses native name identity.
   * @evidence contracts/performance.md#efficient-algorithms Preparation supplies one key for one map lookup. With no free slot, admission scans the registry at most once.
   * @evidence contracts/performance.md#reuse-equivalent-work A matching idle host answers the generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Admission limits unleased starts. If a lease ends during a reply, retirement resumes as soon as a host is idle.
   */
  export function run(
    call: ICall,
    start?: StartHostProcess,
    pool?: string,
    owner?: object,
  ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
    return dispatch(owner)(call, start, pool);
  }

  /**
   * Bind a request before handing it to a worker. A later request or release
   * revokes its right to hold a host, even if its messages arrive last (#3462).
   * Its calls can still finish through ordinary unleased admission.
   *
   * @evidence contracts/common.md#principled-implementation Only the latest dispatch of a live owner can move its lease. Both local fallback and a pooled reply check ownership after awaiting the socket.
   * @evidence contracts/common.md#clear-and-simple-design The worker channel and direct calls share one dispatch policy.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A late message still runs the requested transform.
   * @evidence contracts/common.md#meaningful-documentation The summary states when to bind and when the right ends.
   * @evidence contracts/portability.md#os-neutral-implementation The owner stays local. A pool holds the remote lease through the request socket on either transport.
   * @evidence contracts/performance.md#efficient-algorithms One weak lookup checks the request. Only the registry serving it prepares the invocation.
   * @evidence contracts/performance.md#reuse-equivalent-work Every stage of the worker request shares the same authority.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each owner keeps one weakly indexed dispatch and at most one settled lease. An unfinished exchange owns its socket until settlement.
   */
  export function dispatch(owner?: object) {
    const current = () =>
      owner !== undefined && requests.get(owner) === send ? owner : undefined;
    async function send(
      call: ICall,
      start: StartHostProcess = HostProcessStart.alone(HostProcessStart.lock),
      pool: string | undefined = foreignPool(),
    ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
      if (pool !== undefined) {
        try {
          return await requestOwner(pool, call, current);
        } catch {
          // An unavailable session owner leaves the normal local path intact.
        }
      }
      const holder = current();
      const prepared =
        holder === undefined ? prepare(call) : hold(call, holder);
      return runLocal(call, start, prepared);
    }
    if (owner !== undefined) requests.set(owner, send);
    return send;
  }

  /** The pool this process was given, unless it is the one it opened. */
  function foreignPool(): string | undefined {
    const channel = process.env[POOL];
    return channel === owner?.channel ? undefined : channel;
  }

  async function runLocal(
    call: ICall,
    start: StartHostProcess,
    prepared: ReturnType<typeof prepare>,
  ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
    if (!prepared) return undefined;
    const { key, env, environment } = prepared;
    let entry = HOSTS.get(key);
    if (entry !== undefined && !entry.host.alive) {
      retire(key, entry);
      entry = undefined;
    }
    if (entry?.host.busy) return undefined;
    if (entry === undefined) {
      if (!LEASED.has(key) && !trim(MAX_HOSTS - 1)) return undefined;
      let host: ResidentTransformServeHost;
      try {
        host = new ResidentTransformServeHost(
          { binary: call.binary, cwd: call.cwd, env },
          start,
        );
      } catch {
        return undefined;
      }
      entry = { host, idle: undefined };
      if (!LEASED.has(key)) UNLEASED.add(entry);
    }
    // Map order is recency: the most recently used host is last.
    HOSTS.delete(key);
    HOSTS.set(key, entry);
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = undefined;
    const answer = await entry.host.run(call.args, environment, {
      generation: call.generation,
      programGeneration: call.programGeneration,
      changed: call.changed,
      external: call.external,
      invalidate: call.invalidate,
      complete: call.complete,
      wholeGraph: call.wholeGraph,
      publishSnapshot: call.publishSnapshot,
    });
    // A fully framed final reply survives retirement of its host (#3232).
    if (!entry.host.alive) retire(key, entry);
    else if (HOSTS.get(key) === entry && !LEASED.has(key)) settle(key, entry);
    return answer;
  }

  /**
   * Have `owner` hold the host that answers `call` until {@link release}. A held
   * host is not retired by the idle timer and does not count toward
   * {@link MAX_HOSTS}, so the next edit of a long pause still finds its Program
   * (samchon/ttsc#2168). Several owners can hold one host; it waits for the
   * last of them. An owner holds one host: leasing another invocation, such as
   * the project's after a rebuilt plugin or a changed environment, releases the
   * one it held before.
   *
   * @param call The invocation whose host is held, before or after it starts.
   * @param owner The holder, such as one project of a bundler session.
   * @returns The prepared invocation for dispatch, if the host can serve it.
   * @evidence contracts/common.md#principled-implementation A host is held by its invocation key, and an owner's new key replaces its old one, so a host no current invocation names loses the lease.
   * @evidence contracts/common.md#clear-and-simple-design One set of owners per key and one key per owner.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Owners are counted, so one owner's move or release never ends another's lease.
   * @evidence contracts/common.md#meaningful-documentation The summary states what a lease exempts the host from and when it ends.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The key is prepared by the shared invocation preparation.
   * @evidence contracts/performance.md#efficient-algorithms After preparation, only a change of key under pressure can require one recency scan.
   * @evidence contracts/performance.md#reuse-equivalent-work The held host keeps its Program across pauses.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each owner holds at most one host, and only until it leases another or calls release.
   */
  export function lease(
    call: ICall,
    owner: object,
  ): ReturnType<typeof prepare> {
    requests.delete(owner);
    return hold(call, owner);
  }

  function hold(call: ICall, owner: object): ReturnType<typeof prepare> {
    const prepared = prepare(call);
    dropRemote(owner);
    // An invocation no resident host can answer reaches none, so the owner
    // stops holding the one it reached before.
    if (!prepared) {
      dropLocal(owner);
      return undefined;
    }
    const held = HELD.get(owner);
    if (held === prepared.key) return prepared;
    HELD.set(owner, prepared.key);
    const owners = LEASED.get(prepared.key) ?? new Set<object>();
    owners.add(owner);
    LEASED.set(prepared.key, owners);
    const entry = HOSTS.get(prepared.key);
    if (entry !== undefined) UNLEASED.delete(entry);
    // Protect the destination before returning the previous host to the limit.
    if (held !== undefined) unhold(owner, held);
    if (entry?.idle !== undefined) {
      clearTimeout(entry.idle);
      entry.idle = undefined;
    }
    return prepared;
  }

  /**
   * End the lease `owner` holds and revoke earlier dispatches. A foreign host
   * loses this owner when the serving registry observes the socket close. A
   * host without a remaining owner returns to the unleased population. Busy
   * hosts finish their answer before retirement.
   *
   * @param owner The holder given to {@link lease}.
   * @evidence contracts/common.md#principled-implementation Only the owner's own lease ends.
   * @evidence contracts/common.md#clear-and-simple-design The registry forgets the current dispatch and releases its local key or remote socket.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Idle hosts compete for the available slots by recency. A busy host always completes its answer.
   * @evidence contracts/common.md#meaningful-documentation The summary states what happens to the released host.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No process or path operation happens here.
   * @evidence contracts/performance.md#efficient-algorithms Only a final release under pressure can require a scan of the registry.
   * @evidence contracts/performance.md#reuse-equivalent-work A released host can still answer an unleased caller during its idle time.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Empty owner sets are removed. An idle host retires under pressure or receives an unreferenced timer.
   */
  export function release(owner: object): void {
    requests.delete(owner);
    dropRemote(owner);
    dropLocal(owner);
  }

  function dropRemote(owner: object): void {
    const socket = REMOTE.get(owner);
    if (socket === undefined) return;
    REMOTE.delete(owner);
    socket.destroy();
  }

  function dropLocal(owner: object): void {
    const held = HELD.get(owner);
    if (held === undefined) return;
    HELD.delete(owner);
    unhold(owner, held);
  }

  /** Remove `owner` from the holders of `key`, idling the host it leaves. */
  function unhold(owner: object, key: string): void {
    const owners = LEASED.get(key);
    if (owners === undefined || !owners.delete(owner) || owners.size !== 0)
      return;
    LEASED.delete(key);
    const entry = HOSTS.get(key);
    if (entry !== undefined) {
      UNLEASED.add(entry);
      settle(key, entry);
    }
  }

  /** Retire idle overflow now. Busy overflow is reconsidered after its reply. */
  function settle(key: string, entry: IEntry): void {
    trim(MAX_HOSTS);
    if (!entry.host.busy && HOSTS.get(key) === entry) idle(key, entry);
  }

  /**
   * Run the idle retirement the timer would run. A leased host stays. Tests
   * call it instead of waiting out {@link IDLE_MS}.
   *
   * @evidence contracts/common.md#principled-implementation It retires exactly the hosts the idle timer would: not leased and not busy.
   * @evidence contracts/common.md#clear-and-simple-design One loop over the registry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A busy or leased host is never retired early.
   * @evidence contracts/common.md#meaningful-documentation The summary states its purpose for tests.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Process termination belongs to the host client.
   * @evidence contracts/performance.md#efficient-algorithms One pass over at most MAX_HOSTS entries plus leased ones.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Retirement shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every retired host and its timer are released.
   */
  export function retireIdle(): void {
    for (const [key, entry] of [...HOSTS]) {
      if (LEASED.has(key)) continue;
      if (entry.host.busy) continue;
      retire(key, entry);
    }
  }

  /** Start the timer that retires an idle host. */
  function idle(key: string, entry: IEntry): void {
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = setTimeout(() => retire(key, entry), IDLE_MS);
    entry.idle.unref();
  }

  /**
   * Retire every host and disconnect the pool. Pending local generations
   * resolve `undefined` and can run one-shot.
   *
   * @evidence contracts/common.md#principled-implementation Disposal goes through each host's own shutdown.
   * @evidence contracts/common.md#clear-and-simple-design Close the pool connections and retire each registered host.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A pending generation falls back rather than failing.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect on pending generations.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Process termination belongs to the host client.
   * @evidence contracts/performance.md#efficient-algorithms One pass over all live entries, including held ones, and over the pool connections.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every host and idle timer is released.
   */
  export function dispose(): void {
    const server = owner?.server;
    const remotes = [...REMOTE.values()];
    const connections = [...CONNECTIONS];
    const entries = [...HOSTS];
    requests = new WeakMap();
    REMOTE.clear();
    CONNECTIONS.clear();
    LEASED.clear();
    HELD.clear();
    attemptEach(
      [
        () => server?.close(),
        () => clearOwner(),
        ...remotes.map((socket) => () => socket.destroy()),
        ...connections.map((socket) => () => socket.destroy()),
        ...entries.map(
          ([key, entry]) =>
            () =>
              retire(key, entry),
        ),
      ],
      (step) => step(),
    );
  }

  /** One recency scan removes only idle, unleased entries under pressure. */
  function trim(limit: number): boolean {
    if (UNLEASED.size <= limit) return true;
    for (const [key, entry] of HOSTS) {
      if (!UNLEASED.has(entry) || entry.host.busy) continue;
      retire(key, entry);
      if (UNLEASED.size <= limit) return true;
    }
    return false;
  }

  function retire(key: string, entry: IEntry): void {
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = undefined;
    UNLEASED.delete(entry);
    if (HOSTS.get(key) === entry) HOSTS.delete(key);
    entry.host.dispose();
  }

  /** The invocation key: binary identity, working directory and environment. */
  function invocationKey(
    binary: string,
    identity: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
  ): string {
    return JSON.stringify([
      path.resolve(binary),
      identity,
      path.resolve(cwd),
      Object.entries(env)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ]);
  }

  /**
   * Variables libuv's Windows process spawn copies from the spawning process
   * when the supplied environment omits them (`required_vars` in
   * `src/win/process.c`).
   */
  const WINDOWS_SPAWN_INHERITED = [
    "HOMEDRIVE",
    "HOMEPATH",
    "LOGONSERVER",
    "PATH",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "USERDOMAIN",
    "USERNAME",
    "USERPROFILE",
    "WINDIR",
  ] as const;

  interface IEntry {
    host: ResidentTransformServeHost;
    idle: NodeJS.Timeout | undefined;
  }

  const POOL = "TTSC_TRANSFORM_POOL";
  let owner:
    | {
        server: net.Server;
        channel: string;
        /** A private directory this process made for the socket. */
        scratch: string | undefined;
      }
    | undefined;

  /**
   * The longest Unix socket path in bytes: `sun_path` holds 108 on Linux and
   * 104 on macOS and the BSDs, the terminator included. A lower limit would
   * send paths that fit to a directory of their own, which costs an opening
   * about 2 ms (samchon/ttsc#2899).
   */
  const SOCKET_PATH_LIMIT = process.platform === "linux" ? 107 : 103;

  function clearOwner(): void {
    if (owner === undefined) return;
    if (process.env[POOL] === owner.channel) delete process.env[POOL];
    process.removeListener("exit", closePool);
    removeScratch(owner.scratch);
    owner = undefined;
  }

  function closePool(): void {
    owner?.server.close();
    removeScratch(owner?.scratch);
  }

  function removeScratch(scratch: string | undefined): void {
    if (scratch === undefined) return;
    OwnedTempDirectory.release(scratch);
  }

  /**
   * Where the Unix socket goes: below `directory`, or, when that path is longer
   * than a socket path may be, as below a deep macOS temporary directory, in a
   * private directory this process makes below a system temporary directory
   * outside every project (`systemTempOutsideProject`). `mkdtemp` creates that
   * directory for this user alone, as the supplied directory is. It names this
   * process, so a later one collects what a killed session owner left
   * (`OwnedTempDirectory`).
   */
  function socketAddress(
    directory: string,
    id: string,
  ): { address: string; scratch: string | undefined } | undefined {
    const preferred = path.join(directory, id);
    if (Buffer.byteLength(preferred) <= SOCKET_PATH_LIMIT)
      return { address: preferred, scratch: undefined };
    const cwd = process.cwd();
    // The session serves several projects and names none of them.
    for (const { directory: base } of systemTempOutsideProject.systemCandidates(
      path.parse(cwd).root,
      systemTempOutsideProject.invocationRoot(cwd),
    )) {
      const prefix = "ttsc-pool-";
      // The shortest name the directory can get rules out a base for nothing.
      if (
        Buffer.byteLength(path.join(base, `${prefix}XXXXXX`, id)) >
        SOCKET_PATH_LIMIT
      )
        continue;
      try {
        // The name also holds the owner.
        const scratch = OwnedTempDirectory.create(prefix, base);
        const address = path.join(scratch, id);
        if (Buffer.byteLength(address) <= SOCKET_PATH_LIMIT)
          return { address, scratch };
        removeScratch(scratch);
      } catch {
        // Try the next base.
      }
    }
    return undefined;
  }

  /**
   * Let workers forked by this process use its native transform hosts. The
   * session address and key travel together through the child environment.
   *
   * @evidence contracts/common.md#principled-implementation Each worker submits its exact invocation to the same admission and host registry as the owner. Socket failure leaves local execution available.
   * @evidence contracts/common.md#clear-and-simple-design One connection carries one request and one answer. Busy hosts decline through the existing registry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The session shares live hosts only. Each request retains its compiler identity, generation certificate and environment.
   * @evidence contracts/common.md#meaningful-documentation The caller opens the session before starting its pool of workers.
   * @evidence contracts/portability.md#os-neutral-implementation Windows uses a named pipe. Unix uses a short socket name below the caller's private directory, or, when that path exceeds the socket path limit, below a private directory made under a system temporary directory outside every project; without one no session opens. Disposal and exit remove that directory.
   * @evidence contracts/performance.md#efficient-algorithms One framed request and answer cost linear work in their encoded bytes. The host registry still bounds admission.
   * @evidence contracts/performance.md#reuse-equivalent-work Repeated initialization keeps the inherited session and each worker reaches the same compiler registry.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The listener and accepted sockets are unreferenced. An ordinary exchange ends after one answer. A leased connection stays open until replacement, release, disconnect or disposal.
   */
  export function openPool(
    directory: string,
    start: StartHostProcess = HostProcessStart.alone(HostProcessStart.lock),
  ): void {
    if (process.env[POOL] !== undefined || owner !== undefined) return;
    const id = randomBytes(9).toString("base64url");
    const placed =
      process.platform === "win32"
        ? {
            address: path.win32.join("\\\\.\\pipe\\", "ttsc-" + id),
            scratch: undefined,
          }
        : socketAddress(directory, id);
    if (placed === undefined) return;
    const { address, scratch } = placed;
    const key = randomBytes(32);
    const channel = JSON.stringify([address, key.toString("hex")]);
    const server = net.createServer((socket) => {
      socket.unref();
      CONNECTIONS.add(socket);
      socket.once("close", () => {
        CONNECTIONS.delete(socket);
        dropLocal(socket);
      });
      socket.on("error", () => socket.destroy());
      void serve(socket, key, start).catch(() => socket.destroy());
    });
    server.on("error", () => {
      try {
        server.close();
      } catch {
        // Already closed or never bound.
      }
      if (owner?.server === server) clearOwner();
    });
    try {
      server.listen(address);
      server.unref();
      owner = { server, channel, scratch };
      process.env[POOL] = channel;
      process.once("exit", closePool);
    } catch {
      server.close();
      removeScratch(scratch);
    }
  }

  // The request contains the compiler environment. Authenticate and encrypt
  // both directions with fresh IVs and bind each to this connection's challenge.
  function encode(key: Buffer, challenge: Buffer, value: unknown): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(challenge);
    const data = cipher.update(JSON.stringify(value), "utf8");
    const tail = cipher.final();
    const size = Buffer.alloc(4);
    size.writeUInt32BE(28 + data.length + tail.length);
    return Buffer.concat([
      size,
      authenticateSize(key, challenge, size),
      iv,
      cipher.getAuthTag(),
      data,
      tail,
    ]);
  }

  // Named pipes do not support Unix half-close. Frame each message by
  // length and keep the connection open until the answer has arrived.
  function receive(socket: net.Socket, length: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let remaining = length;
      function cleanup() {
        socket.off("readable", ready);
        socket.off("close", failed);
        socket.off("end", failed);
        socket.off("error", failed);
      }
      function failed() {
        cleanup();
        reject(new Error("Transform session ended before the response"));
      }
      function ready() {
        while (remaining > 0 && socket.readableLength > 0) {
          const chunk = socket.read(Math.min(remaining, socket.readableLength));
          if (chunk === null) break;
          chunks.push(chunk);
          remaining -= chunk.length;
        }
        if (remaining === 0) {
          cleanup();
          resolve(
            chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, length),
          );
        } else if (socket.destroyed || socket.readableEnded) failed();
      }
      socket.on("readable", ready);
      socket.once("close", failed);
      socket.once("end", failed);
      socket.once("error", failed);
      ready();
    });
  }

  // Verify the advertised size before buffering a payload from a local peer.
  function authenticateSize(
    key: Buffer,
    challenge: Buffer,
    size: Buffer,
  ): Buffer {
    return createHmac("sha256", key).update(challenge).update(size).digest();
  }

  async function decode(
    socket: net.Socket,
    key: Buffer,
    challenge: Buffer,
  ): Promise<unknown> {
    const header = await receive(socket, 36);
    const size = header.subarray(0, 4);
    if (
      !timingSafeEqual(
        header.subarray(4),
        authenticateSize(key, challenge, size),
      )
    )
      throw new Error("Invalid transform frame");
    const bytes = await receive(socket, size.readUInt32BE());
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(challenge);
    cipher.setAuthTag(bytes.subarray(12, 28));
    const data = cipher.update(bytes.subarray(28));
    return JSON.parse(Buffer.concat([data, cipher.final()]).toString("utf8"));
  }

  async function serve(
    socket: net.Socket,
    key: Buffer,
    start: StartHostProcess,
  ): Promise<void> {
    const challenge = randomBytes(32);
    socket.write(challenge);
    const call = (await decode(socket, key, challenge)) as ICall & {
      leased?: boolean;
    };
    if (socket.destroyed) return;
    // The socket is the remote owner. A worker exit releases its host even
    // when the worker never got to call release (#3462).
    const prepared = call.leased === true ? hold(call, socket) : prepare(call);
    socket.resume();
    const result = await runLocal(call, start, prepared);
    if (socket.destroyed) return;
    const reply = encode(
      key,
      Buffer.concat([challenge, Buffer.from("reply")]),
      result ?? null,
    );
    if (HELD.has(socket)) socket.write(reply);
    else socket.end(reply);
  }

  async function requestOwner(
    channel: string,
    call: ICall,
    current: () => object | undefined,
  ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
    const [address, secret] = JSON.parse(channel);
    if (
      typeof address !== "string" ||
      typeof secret !== "string" ||
      !/^[a-f0-9]{64}$/.test(secret)
    )
      throw new Error("Invalid transform session");
    const key = Buffer.from(secret, "hex");
    const socket = net.createConnection({ path: address });
    socket.on("error", () => socket.destroy());
    let retained = false;
    try {
      const challenge = await receive(socket, 32);
      const leased = current() !== undefined;
      socket.write(encode(key, challenge, leased ? { ...call, leased } : call));
      const answer = await decode(
        socket,
        key,
        Buffer.concat([challenge, Buffer.from("reply")]),
      );
      const holder = current();
      if (leased && holder !== undefined) {
        dropLocal(holder);
        dropRemote(holder);
        if (!socket.destroyed && !socket.readableEnded) {
          retained = true;
          REMOTE.set(holder, socket);
          socket.once("close", () => {
            if (REMOTE.get(holder) === socket) REMOTE.delete(holder);
          });
          socket.unref();
          socket.resume();
        }
      }
      return (answer ?? undefined) as
        | ResidentTransformServeHost.IAnswer
        | undefined;
    } finally {
      if (!retained) socket.destroy();
    }
  }

  const HOSTS = new Map<string, IEntry>();
  /** The latest request started for each owner, forgotten on release. */
  let requests = new WeakMap<object, object>();
  /** Client connections holding a lease at the registry that answered. */
  const REMOTE = new Map<object, net.Socket>();
  /** Accepted connections, including exchanges still waiting for a request. */
  const CONNECTIONS = new Set<net.Socket>();
  /** Live entries counted against the limit, including busy requests. */
  const UNLEASED = new Set<IEntry>();
  /** The owners holding each invocation key's host. */
  const LEASED = new Map<string, Set<object>>();
  /** The invocation key each owner holds. */
  const HELD = new Map<object, string>();
}
