import fs from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";

import { ResidentTransformServeHost } from "./ResidentTransformServeHost";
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
 * compilation-snapshot document) travel with its request, and the answer is the
 * one-shot run's. The binary is identified by its path and its file identity,
 * so a rebuilt binary gets a new host.
 *
 * A host that declares `residentTransformProjects` is keyed without the working
 * directory: one process serves every project with the same binary and
 * environment, each request names its project and directory, and the projects'
 * Programs share the files they parse (samchon/ttsc#2087). A workspace whose
 * packages each select their own tsconfig then parses a shared source once per
 * host instead of once per project. Such a key may have several hosts, so
 * concurrent generations keep their parallelism: a generation goes to the host
 * that keeps its project's Program when that host is free, after any release it
 * is sending, and otherwise to the free host of the key keeping the most
 * projects, or to a new host. A project that moves releases its Program from
 * the host it left.
 *
 * {@link run} resolves `undefined` instead of an answer when the host for the
 * key is answering another generation, or dies, and when a shared host's
 * project directory is missing, which would end that host; the caller then runs
 * the one-shot command, so concurrent generations keep their parallelism and a
 * crash costs one cold run. At most {@link MAX_HOSTS} Programs are kept across
 * all hosts, the least recently used project's released first, and at most
 * {@link MAX_HOSTS} hosts are alive, busy ones included: a key without a free
 * host retires the least recently used idle host to make room, and when every
 * host is busy it starts none and runs one-shot. A host idle for {@link IDLE_MS}
 * retires; hosts never keep the process alive and end with it.
 *
 * @evidence contracts/common.md#principled-implementation The key holds every input that can change a host's answer other than the request-scoped arguments, variables and, for a host that serves several projects, the working directory the request carries, so a host only answers for invocations it reproduces; busy or dead hosts give way to another host of the key or to the one-shot command.
 * @evidence contracts/common.md#clear-and-simple-design One registry owns keying, selection and retirement; the host client owns its process and protocol.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No answer is cached; each generation runs in a host. Batch tuning, which belongs to a process that ends with its batch, is withheld from resident hosts rather than started in them.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs state the key, the request-scoped variables, the shared projects, fallback, bounds and lifetime.
 * @evidence contracts/portability.md#os-neutral-implementation Environment names are compared under the platform's own name identity through SidecarEnvironment, the variables libuv's Windows spawn supplies from the parent are named as that spawn would supply them, and the binary's identity comes from a native stat.
 * @evidence contracts/performance.md#efficient-algorithms A call stats the binary once, and a shared project's directory once, sorts the environment once to form its key and looks the key up in one map.
 * @evidence contracts/performance.md#reuse-equivalent-work A matching invocation reuses the host process and, through it, its project's previous generation's parsed files and per-file diagnostics and the files other projects of the host parsed.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most MAX_HOSTS hosts live, busy ones included, because a host starts only after admission makes room for it, and at most MAX_HOSTS Programs are kept across them, the bound one Program per host gave; each idle one lives at most IDLE_MS behind an unreferenced timer, and none keeps the process alive.
 */
export namespace ResidentTransformServeHosts {
  /** Variables each invocation allocates for itself, sent with its request. */
  export const REQUEST_SCOPED = [
    "TEMP",
    "TMP",
    "TMPDIR",
    "TTSC_COMPILATION_SNAPSHOT",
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

    /** The `transform` command's arguments after the verb. */
    args: string[];

    /** The command's working directory. */
    cwd: string;

    /** The command's complete environment. */
    env: NodeJS.ProcessEnv;

    /**
     * Whether the host declares `residentTransformProjects`: one process may
     * then serve the generations of several projects.
     */
    projects?: boolean;
  }

  /**
   * Answer one generation from a resident host, or resolve `undefined` for the
   * caller to run the one-shot command.
   *
   * @evidence contracts/common.md#principled-implementation A host is selected only by the invocation key, and a project's generation goes to the host that keeps its Program while that host is free; a busy, dead or unstartable host yields to another host of the key or to the one-shot command.
   * @evidence contracts/common.md#clear-and-simple-design Selection, the run and retirement scheduling follow in one function; ownership and release bookkeeping live in helpers beside it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure to start or to answer never fabricates an answer, and a project is never run in two hosts at once from one call.
   * @evidence contracts/common.md#meaningful-documentation The namespace paragraphs state the policy this function applies.
   * @evidence contracts/portability.md#os-neutral-implementation The environment split uses native name identity.
   * @evidence contracts/performance.md#efficient-algorithms One stat of the binary, one of a shared project's directory, one sorted key and one map lookup per call, plus scans over at most MAX_HOSTS hosts for a free one and for admission, and over at most MAX_HOSTS kept projects for the bound.
   * @evidence contracts/performance.md#reuse-equivalent-work A free host that keeps the project's Program answers the generation; otherwise a free host of the key answers it over the files its other projects parsed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Admission before a start and idle timers keep the population within MAX_HOSTS and IDLE_MS; no host starts only to be retired. At most MAX_HOSTS project Programs are kept across all hosts, the bound one Program per host gave, and a project moved to another host is released from the first.
   */
  export async function run(
    call: ICall,
  ): Promise<ResidentTransformServeHost.IAnswer | undefined> {
    const env: NodeJS.ProcessEnv = { ...call.env };
    if (process.platform === "win32")
      // The one-shot spawn would receive these from this process when its
      // environment omits them; name them so the host and each request see
      // the same values. This thread's environment is the process's own.
      for (const name of WINDOWS_SPAWN_INHERITED)
        if (SidecarEnvironment.read(env, name) === undefined)
          SidecarEnvironment.write(env, name, process.env[name]);
    const environment: Record<string, string | null> = {};
    for (const name of REQUEST_SCOPED) {
      environment[name] = SidecarEnvironment.read(env, name) ?? null;
      SidecarEnvironment.write(env, name, undefined);
    }
    SidecarEnvironment.write(env, BATCH_ENV, undefined);
    const projects = call.projects === true;
    let key: string;
    try {
      key = invocationKey(call.binary, projects ? undefined : call.cwd, env);
    } catch {
      return undefined;
    }
    const project = projects ? path.resolve(call.cwd) : "";
    // A host that cannot enter a request's directory ends, and with it the
    // Programs it keeps for other projects; the one-shot command reports it.
    if (
      projects &&
      fs.statSync(project, { throwIfNoEntry: false })?.isDirectory() !== true
    )
      return undefined;
    for (const entry of [...ENTRIES])
      if (entry.key === key && !entry.host.alive) retire(entry);
    let entry: IEntry | undefined;
    if (projects) {
      const owned = `${key}\0${project}`;
      let owner = OWNERS.get(owned);
      // A host sending a release is busy only for that release. Wait for it
      // rather than move the project off the Program the host keeps for it.
      while (owner?.flushing !== undefined) {
        await owner.flushing;
        owner = OWNERS.get(owned);
      }
      entry = owner !== undefined && !owner.host.busy ? owner : free(key);
      if (entry === undefined) {
        if (!admit()) return undefined;
        entry = start(call, env, key, true);
        if (entry === undefined) return undefined;
      }
      if (owner !== undefined && owner !== entry) {
        // The project's next Program is this generation's, in another host.
        owner.projects.delete(project);
        owner.release.add(project);
      }
      OWNERS.delete(owned);
      OWNERS.set(owned, entry);
      entry.projects.add(project);
      entry.release.delete(project);
    } else {
      // One host answers an unshared key, one generation at a time.
      entry = [...ENTRIES].find((candidate) => candidate.key === key);
      if (entry?.host.busy) return undefined;
      if (entry === undefined) {
        if (!admit()) return undefined;
        entry = start(call, env, key, false);
        if (entry === undefined) return undefined;
      }
    }
    // Set order is recency: the most recently used host is last.
    ENTRIES.delete(entry);
    ENTRIES.add(entry);
    bound(entry);
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = undefined;
    const release = [...entry.release];
    entry.release.clear();
    const answer = await entry.host.run(
      call.args,
      environment,
      projects ? { project, cwd: path.resolve(call.cwd), release } : undefined,
    );
    if (!entry.host.alive) {
      retire(entry);
      return undefined;
    }
    settle(entry);
    return answer;
  }

  /**
   * Retire every host. A pending generation resolves `undefined` and runs
   * one-shot.
   *
   * @evidence contracts/common.md#principled-implementation Disposal goes through each host's own shutdown.
   * @evidence contracts/common.md#clear-and-simple-design One loop over the registry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A pending generation falls back rather than failing.
   * @evidence contracts/common.md#meaningful-documentation The summary states the effect on pending generations.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Process termination belongs to the host client.
   * @evidence contracts/performance.md#efficient-algorithms One pass over at most MAX_HOSTS entries.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Disposal shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Every host, idle timer and project ownership is released.
   */
  export function dispose(): void {
    for (const entry of [...ENTRIES]) retire(entry);
  }

  /**
   * The free host of `key` keeping the most projects, so a project joins the
   * host whose parsed files it is likeliest to share.
   */
  function free(key: string): IEntry | undefined {
    let best: IEntry | undefined;
    for (const entry of ENTRIES)
      if (
        entry.key === key &&
        !entry.host.busy &&
        (best === undefined || entry.projects.size >= best.projects.size)
      )
        best = entry;
    return best;
  }

  /** Start a host for `key`; undefined when it cannot start. */
  function start(
    call: ICall,
    env: NodeJS.ProcessEnv,
    key: string,
    shared: boolean,
  ): IEntry | undefined {
    try {
      return {
        host: new ResidentTransformServeHost({
          binary: call.binary,
          cwd: call.cwd,
          env,
        }),
        flushing: undefined,
        idle: undefined,
        key,
        projects: new Set(),
        release: new Set(),
        shared,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Keep at most {@link MAX_HOSTS} Programs across all hosts, the bound one
   * Program per host gives, by releasing the least recently used projects of
   * shared hosts. `current`, which is about to run, takes its releases with its
   * request.
   */
  function bound(current: IEntry): void {
    let kept = OWNERS.size;
    for (const entry of ENTRIES) if (!entry.shared) ++kept;
    for (const [owned, entry] of OWNERS) {
      if (kept <= MAX_HOSTS) break;
      OWNERS.delete(owned);
      --kept;
      const project = owned.slice(owned.indexOf("\0") + 1);
      entry.projects.delete(project);
      entry.release.add(project);
      if (entry !== current && !entry.host.busy) flush(entry);
    }
  }

  /**
   * After a generation: send the host its pending releases and start its idle
   * timer.
   */
  function settle(entry: IEntry): void {
    if (!ENTRIES.has(entry)) return;
    flush(entry);
    entry.idle = setTimeout(() => retire(entry), IDLE_MS);
    entry.idle.unref();
  }

  /** Send a free host the releases waiting for it. */
  function flush(entry: IEntry): void {
    if (entry.release.size === 0) return;
    const release = [...entry.release];
    entry.release.clear();
    const flushing = entry.host.release(release).then((released) => {
      if (entry.flushing === flushing) entry.flushing = undefined;
      if (!entry.host.alive) retire(entry);
      else if (!released)
        for (const project of release) entry.release.add(project);
    });
    entry.flushing = flushing;
  }

  /**
   * Make room for one more host by retiring least recently used idle hosts.
   * Returns whether there is room; when every live host is busy there is none,
   * and no host is started.
   */
  function admit(): boolean {
    for (const entry of [...ENTRIES]) {
      if (ENTRIES.size < MAX_HOSTS) break;
      if (!entry.host.busy) retire(entry);
    }
    return ENTRIES.size < MAX_HOSTS;
  }

  function retire(entry: IEntry): void {
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = undefined;
    ENTRIES.delete(entry);
    for (const [owned, owner] of [...OWNERS])
      if (owner === entry) OWNERS.delete(owned);
    entry.host.dispose();
  }

  /**
   * The invocation key: binary identity, working directory unless the host
   * serves several projects, and environment.
   */
  function invocationKey(
    binary: string,
    cwd: string | undefined,
    env: NodeJS.ProcessEnv,
  ): string {
    const stat = fs.statSync(binary, { bigint: true });
    return JSON.stringify([
      path.resolve(binary),
      `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`,
      cwd === undefined ? null : path.resolve(cwd),
      Object.entries(env)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .map(([name, value]): [string, string] => [
          process.platform === "win32" ? name.toUpperCase() : name,
          value,
        ])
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
    /** The release the host is answering, while it answers one. */
    flushing: Promise<void> | undefined;
    host: ResidentTransformServeHost;
    idle: NodeJS.Timeout | undefined;
    /** The invocation key the host answers. */
    key: string;
    /** Projects whose Programs the host keeps. */
    projects: Set<string>;
    /** Projects the host must release at its next request. */
    release: Set<string>;
    /** Whether the host serves several projects. */
    shared: boolean;
  }

  /** Live hosts, least recently used first. */
  const ENTRIES = new Set<IEntry>();

  /**
   * The host keeping each project's Program, by key and project, least recently
   * used first.
   */
  const OWNERS = new Map<string, IEntry>();
}
