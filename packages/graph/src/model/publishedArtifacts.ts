import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type CapabilityPluginResolver,
  type ITtscCapabilityPlugin,
  type ITtscCapabilityPluginResolution,
} from "ttsc";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { HeldTerminationSignals } from "ttsc/internal/termination-signals";
import { nativeRealpath } from "ttsc/path-identity";

import { GraphHost } from "../internal/GraphHost";
import type { IGraphHost } from "../internal/IGraphHost";
import { ArtifactFileStates } from "./ArtifactFileStates";
import type { IArtifactDirectory } from "./IArtifactDirectory";
import type { IArtifactInputs } from "./IArtifactInputs";
import type { IPublishedArtifacts } from "./IPublishedArtifacts";
import type { IPublishedArtifactsResident } from "./IPublishedArtifactsResident";
import type { ITtscLintDaemonAnswer } from "./ITtscLintDaemonAnswer";
import { TtscGraphNativeArguments } from "./TtscGraphNativeArguments";
import type { TtscGraphSessionState } from "./TtscGraphSessionState";
import { TtscLintDaemon } from "./TtscLintDaemon";

/**
 * Discover configured publishers and synchronously publish their artifact set.
 * Input identity is captured before the graph-nodes verbs to avoid accepting a
 * concurrent document edit as already represented by an older answer. Both
 * verbs use one captured compiler environment; exchange paths distinguish
 * compiler argument and permission contexts for the same project.
 *
 * @evidence contracts/common.md#principled-implementation Capability discovery and each sidecar's project-inputs/graph-nodes verbs remain the authorities for plugin selection and artifact meaning.
 * @evidence contracts/common.md#clear-and-simple-design The one-shot path composes discovery, input capture and publication through helpers also used by resident requests.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable sidecars do not produce fabricated artifacts; no evidence-rule-specific parser or private compiler mutation substitutes for the publisher.
 * @evidence contracts/common.md#meaningful-documentation Native prose documents synchronous ownership and the freshness snapshot's required ordering.
 * @evidence contracts/performance.md#efficient-algorithms Discovery runs once per publication, distinct input paths are merged and fingerprinted once, and publisher JSON is concatenated in one pass.
 * @evidence contracts/performance.md#reuse-equivalent-work This one-shot caller has no resident sidecar owner; resident consumers use publishArtifactsResident and session freshness reuse instead of repeatedly spawning this path.
 * @evidence contracts/performance.md#bound-retention-and-release-resources SpawnSync owns each child through completion; one exchange file per project and compiler context is overwritten in a directory the process removes at exit, and a later process collects that of a killed one.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths and temporary storage use Node path/os APIs; sidecars receive argument arrays and hidden Windows child windows without shell composition.
 */
export function publishArtifacts(
  options: {
    cwd: string;
    tsconfig: string;
    runExternalCode?: boolean;
  },
  host: Pick<
    IGraphHost,
    "env" | "discover" | "spawnSync" | "temporary" | "atExit"
  > = GraphHost.NATIVE,
): IPublishedArtifacts {
  const invocation = {
    ...options,
    environment: TtscGraphNativeArguments.environment(
      options.runExternalCode,
      host.env,
    ),
    host,
  };
  const discovery = host.discover({
    capability: "graphNodes",
    cwd: options.cwd,
    tsconfig: options.tsconfig,
  });
  const plugins = discovery.plugins;
  if (plugins.length === 0) return unpublished(options, discovery);
  // The inputs are stated before the set is asked for, never after. A document
  // edited between the two calls has to read as a change next time, and only
  // this order gives that: a fingerprint taken first describes a state at least
  // as old as the set it labels, so the worst it can cost is one republish that
  // finds nothing new. Taken afterwards it would describe a state newer than
  // the set, and the edit that landed in the gap would read as already
  // accounted for — the exact staleness this exists to remove.
  const inputs = readInputs(
    plugins.map((plugin) =>
      runVerb(plugin, "project-inputs", invocation, host),
    ),
    options,
  );
  const fingerprint = fingerprintInputs(inputs);
  return assemble(
    invocation,
    inputs,
    fingerprint,
    plugins.map((plugin) => runVerb(plugin, "graph-nodes", invocation, host)),
    discovery,
  );
}

/**
 * The same answer, asked of sidecars this caller keeps open.
 *
 * A one-shot has nothing to amortize — its process exits after one question —
 * so `publishArtifacts` stays a spawn per verb and stays synchronous, which is
 * what its three CLI callers are. A resident session asks both verbs again
 * every time a document moves, and that is where a process, a plugin load and a
 * Program per question stopped being affordable.
 *
 * A daemon that cannot answer falls back to the direct command for that plugin,
 * so the answer is the same one either way and only its cost differs. The
 * fallback matters more here than most: a daemon that quietly answered nothing
 * would be indistinguishable from a project that publishes nothing.
 *
 * Compiler environment capture precedes asynchronous discovery. The optional
 * environment supplies inherited invocation context; explicit permission is
 * applied once, and the daemon and fallback receive that same captured value.
 *
 * Once every publisher answered, each daemon is told to drop its Program, which
 * no later publication reads (samchon/ttsc#2518).
 *
 * A session names its own exchange. Its server reads the file while other
 * sessions of the process run, so no other publication may write it.
 *
 * @evidence contracts/common.md#principled-implementation Both paths ask the same configured sidecar verbs; input identity is captured before publication and invalidation clears the daemon's stale Program first.
 * @evidence contracts/common.md#clear-and-simple-design The caller supplies daemon and asynchronous resolver ownership while this function owns ordered input and artifact phases and the shared result assembly.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed daemon falls back to the public direct verb, not an invented empty-success result or a reimplementation of its parser.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains resident reuse, direct-command fallback and the reason to invalidate the Program before input collection.
 * @evidence contracts/performance.md#efficient-algorithms Independent publishers run concurrently within each of two ordered phases; deduplication avoids repeatedly hashing the same declared file path.
 * @evidence contracts/performance.md#reuse-equivalent-work Session-owned daemons reuse process and plugin loading only while binary, manifest, project and compiler argument contexts match; changed inputs rebuild the publication. The hashes behind the fingerprint stay with the inputs, so the first freshness check reads only what moved or could not be proven.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The session owns the resolver and daemons. Failed publication joins every selected verb and releases its proof; successful publication transfers proof release to the session. Cancellation closes and joins an active daemon or supervised direct command. The session removes its exchange file; the process removes what is left at exit.
 * @evidence contracts/portability.md#os-neutral-implementation The fallback preserves native argument-vector invocation and Node path resolution; daemon ownership uses the same cross-platform process boundary.
 */
export async function publishArtifactsResident(
  options: {
    cwd: string;
    tsconfig: string;
    runExternalCode?: boolean;
    environment?: NodeJS.ProcessEnv;
    exchange?: string;
    signal?: AbortSignal;
  },
  daemon: (
    plugin: ITtscCapabilityPlugin,
    environment: NodeJS.ProcessEnv,
  ) =>
    | Pick<TtscLintDaemon, "ask" | "release" | "close">
    | undefined
    | Promise<Pick<TtscLintDaemon, "ask" | "release" | "close"> | undefined>,
  resolver: Pick<CapabilityPluginResolver, "resolve" | "runCommand">,
  host: Pick<IGraphHost, "env" | "temporary" | "atExit"> = GraphHost.NATIVE,
): Promise<IPublishedArtifactsResident> {
  options.signal?.throwIfAborted();
  const invocation = {
    ...options,
    environment: TtscGraphNativeArguments.environment(
      options.runExternalCode,
      options.environment ?? host.env,
    ),
    host,
  };
  const discovery = await resolver.resolve(
    { capability: "graphNodes", cwd: options.cwd, tsconfig: options.tsconfig },
    { signal: options.signal },
  );
  try {
    options.signal?.throwIfAborted();
    const plugins = discovery.plugins;
    if (plugins.length === 0) return unpublished(options, discovery);
    const since = Date.now() - FILE_TIME_SLACK;
    // The first request of a republish drops the daemon's warm Program. The
    // artifacts depend on which sources exist and what they declare — that is
    // what activates a claim — and between two republishes the developer has
    // been editing code as well as documents. Reusing a Program from before
    // those edits would deactivate a claim whose files now exist, which is a
    // stale answer of exactly the kind this whole mechanism removes. What the
    // daemon still saves is the process, the plugin load, and the configuration
    // evaluation, which is most of the cost.
    const snapshots = (
      await joinedPublications(
        plugins.map(async (plugin) =>
          askVerb(
            plugin,
            "project-inputs",
            invocation,
            await daemon(plugin, invocation.environment),
            true,
            resolver,
          ),
        ),
      )
    ).map((answer) => answer?.result ?? null);
    const inputs = readInputs(snapshots, options);
    // The states recorded here spare the next request a second reading.
    const fingerprint = fingerprintInputs(inputs, statesOf(inputs));
    const sidecars = new Set<Pick<TtscLintDaemon, "release">>();
    const outputs = await joinedPublications(
      plugins.map(async (plugin) => {
        const sidecar = await daemon(plugin, invocation.environment);
        if (sidecar !== undefined) sidecars.add(sidecar);
        return askVerb(
          plugin,
          "graph-nodes",
          invocation,
          sidecar,
          false,
          resolver,
        );
      }),
    );
    options.signal?.throwIfAborted();
    // The next publication drops the Program unread, as this one did. The
    // answer does not wait for its release.
    for (const sidecar of sidecars) void sidecar.release();
    const published = assemble(
      invocation,
      inputs,
      fingerprint,
      outputs.map((answer) => answer?.result ?? null),
      discovery,
    );
    const sources = pendingSources(snapshots, outputs);
    return sources === undefined
      ? published
      : { ...published, pending: { sources, since } };
  } catch (error) {
    try {
      await discovery.release();
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        "@ttsc/graph: discovery release failed",
      );
    }
    throw error;
  }
}

/** Join every publisher before releasing a failed publication's proof. */
async function joinedPublications(
  outputs: Promise<ITtscLintDaemonAnswer | null>[],
): Promise<(ITtscLintDaemonAnswer | null)[]> {
  const results = await Promise.allSettled(outputs);
  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failures.length > 0)
    throw new AggregateError(
      failures.map((result) => result.reason),
      "@ttsc/graph: artifact publication failed",
    );
  return results.map(
    (result) =>
      (result as PromiseFulfilledResult<ITtscLintDaemonAnswer | null>).value,
  );
}

/** Run one verb as its own process, returning its stdout or `null`. */
function runVerb(
  plugin: ITtscCapabilityPlugin,
  verb: string,
  options: { cwd: string; tsconfig: string; environment: NodeJS.ProcessEnv },
  host: Pick<IGraphHost, "spawnSync">,
): string | null {
  // A plugin build wait before it may have set a caller's held termination
  // listeners aside; the verb runs with them back, as every child wait does.
  const result = HeldTerminationSignals.whileChildRuns(() =>
    host.spawnSync(
      plugin.binary,
      [
        verb,
        "--cwd",
        options.cwd,
        "--tsconfig",
        options.tsconfig,
        // The sidecar finds its own configured entry in this manifest. Without
        // it, it loads an empty rule configuration and answers as though the
        // project declared nothing — an empty answer indistinguishable from a
        // project that genuinely publishes none.
        `--plugins-json=${plugin.manifest}`,
        ...projectContextArgs(plugin),
      ],
      {
        // The set is one entry per document section, model field, and
        // operation — bounded by the project's own documentation, not by its
        // source — so the default pipe ceiling is raised rather than removed.
        maxBuffer: 256 * 1024 * 1024,
        env: options.environment,
        encoding: "utf8",
        windowsHide: true,
      },
    ),
  );
  // A plugin that cannot answer is not a broken graph. The verb is new, so a
  // plugin built from an older source rejects the command outright, and a
  // project whose config does not parse has already failed somewhere the user
  // can see. Either way the graph is the one that existed before this, and the
  // absent capability claim is what says the producer got no answer.
  if (result.error || result.status !== 0 || typeof result.stdout !== "string")
    return null;
  return result.stdout;
}

/** Ask one verb through a daemon, or as a process when it cannot answer. */
async function askVerb(
  plugin: ITtscCapabilityPlugin,
  verb: string,
  options: {
    cwd: string;
    tsconfig: string;
    environment: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  },
  daemon: Pick<TtscLintDaemon, "ask" | "close"> | undefined,
  invalidate: boolean,
  resolver: Pick<CapabilityPluginResolver, "runCommand">,
): Promise<ITtscLintDaemonAnswer | null> {
  options.signal?.throwIfAborted();
  let closing: Promise<void> | undefined;
  const abort = () => {
    closing = daemon?.close();
    void closing?.catch(() => undefined);
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  let served: ITtscLintDaemonAnswer | null | undefined;
  let failure: unknown;
  try {
    served = await daemon?.ask(verb, invalidate);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", abort);
    try {
      await closing;
    } catch (cleanup) {
      throw new AggregateError(
        [
          ...(failure === undefined ? [] : [failure]),
          ...(options.signal?.aborted ? [options.signal.reason] : []),
          cleanup,
        ],
        "@ttsc/graph: cancelled daemon cleanup failed",
      );
    }
  }
  options.signal?.throwIfAborted();
  if (served !== undefined && served !== null) return served;
  const result = await resolver.runCommand(
    plugin.binary,
    [
      verb,
      "--cwd",
      options.cwd,
      "--tsconfig",
      options.tsconfig,
      `--plugins-json=${plugin.manifest}`,
      ...projectContextArgs(plugin),
    ],
    {
      maxBuffer: 256 * 1024 * 1024,
      encoding: "utf8",
      windowsHide: true,
      env: options.environment,
    },
    { signal: options.signal },
  );
  options.signal?.throwIfAborted();
  return result.error ||
    result.status !== 0 ||
    typeof result.stdout !== "string"
    ? null
    : { result: result.stdout };
}

/** The nodes one `graph-nodes` output carries; none when it is no answer. */
function publishedNodes(output: string | null): readonly unknown[] {
  if (output === null) return [];
  try {
    const parsed: unknown = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Whether a `project-inputs` snapshot names documents its rules read, apart
 * from the configuration files every sidecar names.
 */
function readsDocuments(output: string | null): boolean {
  if (output === null) return false;
  try {
    const snapshot = JSON.parse(output) as {
      files?: string[];
      globs?: string[];
    };
    return (
      (snapshot.files ?? []).length > 0 || (snapshot.globs ?? []).length > 0
    );
  } catch {
    return false;
  }
}

/**
 * The sources whose change can add to these answers: globs, an empty list for
 * any source, or undefined when every answer is complete.
 *
 * A complete answer states null. A sidecar too old to say, and one asked by the
 * direct command, state nothing: such an answer is taken as complete once it
 * published, and as open to any source when it reads documents and published
 * none.
 */
function pendingSources(
  snapshots: readonly (string | null)[],
  answers: readonly (ITtscLintDaemonAnswer | null)[],
): readonly string[] | undefined {
  const sources: string[] = [];
  for (const [index, answer] of answers.entries()) {
    const stated = answer?.pendingSources;
    if (stated === null) continue;
    if (stated === undefined) {
      if (
        readsDocuments(snapshots[index]!) &&
        publishedNodes(answer?.result ?? null).length === 0
      )
        return [];
      continue;
    }
    if (stated.length === 0) return [];
    for (const source of stated) sources.push(source);
  }
  return sources.length === 0 ? undefined : sources;
}

/** The artifact answer, from each sidecar's `graph-nodes` output. */
function assemble<
  Discovery extends
    | ITtscCapabilityPluginResolution
    | CapabilityPluginResolver.Resolution,
>(
  options: {
    cwd: string;
    tsconfig: string;
    environment: NodeJS.ProcessEnv;
    exchange?: string;
    host: Pick<IGraphHost, "temporary" | "atExit">;
  },
  inputs: IArtifactInputs,
  fingerprint: string,
  outputs: readonly (string | null)[],
  discovery: Discovery,
): Omit<IPublishedArtifacts, "discovery"> & { discovery: Discovery } {
  const published: unknown[] = [];
  for (const output of outputs)
    for (const entryToAppend of publishedNodes(output))
      published.push(entryToAppend);
  if (published.length === 0)
    return { file: null, fingerprint, inputs, discovery };

  // One file per process, project and compiler context, overwritten, rather than
  // one per call: the path outlives this function by design, since the native
  // producer reads it after we return, and `loadGraph` is a library entry a
  // caller may run in a loop.
  //
  // Per project as well as per process, because `TtscGraphSession` is exported
  // and a consumer holding one per workspace is an ordinary thing to do. Keyed
  // on the process alone, the second session's set would overwrite the first's
  // between the moment it was written and the moment the first session's child
  // reads the path it was handed — and a graph answering with another project's
  // artifacts is exactly the silently-wrong answer this channel exists to make
  // impossible. Two sessions of one project are kept apart by their exchange
  // names: a server may read its file while the other session writes (#2400).
  //
  // The parent is the temp directory the shared selector qualifies against the
  // project (#1888): a TEMP inside the user's repository would leave the file
  // there as an untracked change.
  const file = path.join(
    exchangeDirectory(options.host.temporary(options.cwd), options.host),
    `${projectKey(options)}.json`,
  );
  fs.writeFileSync(file, JSON.stringify(published));
  return { file, fingerprint, inputs, discovery };
}

/** This process's exchange directory below each temporary directory. */
const EXCHANGES = new Map<string, string>();

/**
 * The directory this process publishes into, removed when it exits. Its name
 * holds the owner, so a later process collects what a killed one left. A sweep
 * of the temporary directory can take it during a session, so it is made again
 * when it is gone.
 */
function exchangeDirectory(
  temporary: string,
  host: Pick<IGraphHost, "atExit">,
): string {
  const known = EXCHANGES.get(temporary);
  if (known !== undefined && fs.existsSync(known)) return known;
  const directory = OwnedTempDirectory.create(
    `ttsc-graph-artifacts-${String(process.pid)}-`,
    temporary,
  );
  EXCHANGES.set(temporary, directory);
  host.atExit(() => {
    try {
      fs.rmSync(directory, { force: true, recursive: true });
    } catch {
      // A producer may still read it; a later process collects it.
    }
  });
  return directory;
}

/**
 * Whether the inputs an answer was derived from have moved since.
 *
 * Published documents are compared by content identity. The owning resolver
 * separately qualifies discovery, including successful absence. Unavailable,
 * incomplete or changed discovery proof requires another lookup.
 *
 * @evidence contracts/common.md#principled-implementation The owning discovery query must still qualify this exact lookup, and exchange-file existence plus declared input identity must also hold before any publication or successful absence is reused.
 * @evidence contracts/common.md#clear-and-simple-design Discovery freshness stays with the resolver and downstream document identity stays with fingerprintInputs; this predicate combines their independent authority.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Equal size and modification time cannot substitute for file-content equivalence, and a partial no-plugin watch list cannot prove discovery stability.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain content-based publication freshness, successful absence and conservative relookup for incomplete discovery proof.
 * @evidence contracts/performance.md#efficient-algorithms Freshness hashes the distinct declared inputs and traverses watch roots once per inventory entry; its cost grows with watched bytes and entries rather than only stat count.
 * @evidence contracts/performance.md#reuse-equivalent-work The resolver's original complete discovery proof authorizes sharing populated or empty results; changed or unproved selection requires relookup, and document fingerprints separately qualify overlay reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows an inventory and returns a boolean; the publication and session own their storage and sidecars.
 * @evidence contracts/portability.md#os-neutral-implementation Existence and fingerprints use Node filesystem APIs and native absolute paths without assumptions about platform shell commands.
 */
export function artifactsAreStale(published: IPublishedArtifacts): boolean {
  // Discovery remains the loader's authority, including successful absence.
  // A downstream input list cannot replace an unavailable or incomplete proof.
  if (
    published.discovery?.status !== "resolved" ||
    !published.discovery.isCurrent()
  )
    return true;
  return artifactInputsAreStale(published);
}

/**
 * Check the exact resident discovery proof before reusing its overlay.
 * Discovery runs off the request thread; declared artifact bytes remain an
 * independent freshness premise after that authority has answered.
 *
 * @evidence contracts/common.md#principled-implementation The original asynchronous proof must authorize reuse before exchange existence and declared input fingerprints are compared.
 * @evidence contracts/common.md#clear-and-simple-design Resolver proof and artifact-input validation retain their separate owners in one ordered predicate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable or invalid proof requires relookup; no partial inventory substitutes for SDK authority.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes off-thread discovery from this consumer's independent artifact inputs.
 * @evidence contracts/performance.md#efficient-algorithms The owner validates discovery once and fingerprintInputs hashes each declared file and directory inventory, scaling with declared entries and bytes.
 * @evidence contracts/performance.md#reuse-equivalent-work Only this exact publication's current proof plus unchanged artifact inputs authorizes reuse, including resolved absence.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows the session-owned publication and acquires no lasting proof or process.
 * @evidence contracts/portability.md#os-neutral-implementation SDK process observation remains with its owner and artifact checks use Node native filesystem APIs.
 */
export async function artifactsAreStaleResident(
  published: IPublishedArtifactsResident,
  options: { signal?: AbortSignal } = {},
): Promise<boolean> {
  options.signal?.throwIfAborted();
  if (published.discovery.status !== "resolved") return true;
  const current = await published.discovery.isCurrent(options);
  options.signal?.throwIfAborted();
  if (!current) return true;
  return artifactInputsAreStale(published);
}

/**
 * Whether changed sources can add to a published set.
 *
 * A complete generation names every source without saying which of them moved,
 * so its sources count from the time the set was asked for. The first request
 * of a session therefore asks once, unless a source changed while it ran.
 *
 * A pattern is matched by its fixed ends alone. That can ask once too often,
 * and never misses a source the sidecar would match.
 *
 * @param realpath The native path lookup; the system's own by default.
 * @param platform The system the paths belong to; the running one by default.
 * @evidence contracts/common.md#principled-implementation The sidecar states which sources can add to its set, and the native generation states which changed; both are compared as physical paths, links resolved and a mapped drive kept, the spelling the sidecar publishes.
 * @evidence contracts/common.md#clear-and-simple-design One predicate joins the two statements; the session only acts on its answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The sidecar's glob dialect is not reimplemented; the comparison is a stated superset of it.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the complete generation's time bound and the direction in which matching errs.
 * @evidence contracts/performance.md#efficient-algorithms A complete set answers without a file access. Otherwise each changed source costs a path resolution and each source of a complete generation one stat, stopping at the first match.
 * @evidence contracts/performance.md#reuse-equivalent-work A change no pending pattern covers keeps the published set, which spares the sidecar a Program.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources This predicate borrows its operands and returns a boolean.
 * @evidence contracts/portability.md#os-neutral-implementation Paths compare with forward slashes and without case, so a case-insensitive file system cannot hide a change.
 */
export function artifactsMayGrow(
  published: Pick<IPublishedArtifactsResident, "pending">,
  changes: readonly TtscGraphSessionState.IChange[],
  realpath: (location: string) => string = fs.realpathSync.native,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pending = published.pending;
  if (pending === undefined) return false;
  const matchers = pending.sources.map(sourceMatcher);
  for (const change of changes)
    for (const source of change.sources) {
      const file = path.resolve(change.project, source);
      if (change.complete && !movedSince(file, pending.since)) continue;
      if (matchers.length === 0) return true;
      const physical = comparable(physicalPath(file, realpath, platform));
      if (matchers.some((matches) => matches(physical))) return true;
    }
  return false;
}

/** Coarsest file time in use, FAT's, by which a new file can look older. */
const FILE_TIME_SLACK = 2_000;

/** Whether an existing file was written, replaced or renamed since a time. */
function movedSince(file: string, since: number): boolean {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  return stat !== undefined && Math.max(stat.mtimeMs, stat.ctimeMs) >= since;
}

/** A file's physical path, or its own spelling once it is gone. */
function physicalPath(
  file: string,
  realpath: (location: string) => string,
  platform: NodeJS.Platform,
): string {
  try {
    return nativeRealpath(file, realpath, platform);
  } catch (error) {
    if (!missingPath(error)) throw error;
    return file;
  }
}

/**
 * A path with forward slashes and without case. Upper case, because the lower
 * case of a final sigma depends on its neighbors, and a part of a path has to
 * read as it does within the whole.
 */
function comparable(file: string): string {
  return file.replaceAll("\\", "/").toUpperCase();
}

/** Accept every path a pattern can match, by its text around the wildcards. */
function sourceMatcher(pattern: string): (file: string) => boolean {
  const text = comparable(pattern);
  const magic = text.search(GLOB_MAGIC);
  if (magic < 0) return (file) => file === text;
  const head = text.slice(0, magic);
  const end = fixedEnd(text);
  return (file) => file.startsWith(head) && file.endsWith(end);
}

/**
 * The upper-case text that the name of every path a wildcard pattern matches
 * ends with, empty when the pattern fixes none.
 *
 * Text beside a class or an alternative is no fixed end, and a backslash
 * separates or escapes. A folder after the last wildcard is left out, because a
 * pattern can spell it otherwise than the path.
 */
function fixedEnd(pattern: string): string {
  const tail = pattern.slice(
    Math.max(
      pattern.lastIndexOf("*"),
      pattern.lastIndexOf("?"),
      pattern.lastIndexOf("/"),
    ) + 1,
  );
  return /[[\]{}()|,\\]/u.test(tail) ? "" : comparable(tail);
}

/** The file states of each live publication, released with its inputs. */
const FILE_STATES = new WeakMap<IArtifactInputs, ArtifactFileStates>();

/** The file states of one publication's inputs, made by whoever asks first. */
function statesOf(inputs: IArtifactInputs): ArtifactFileStates | undefined {
  const known = FILE_STATES.get(inputs);
  if (known !== undefined) return known;
  // Without an input there is no device to mint a clock reference on.
  const first = inputs.files[0] ?? inputs.directories[0]?.path;
  if (first === undefined) return undefined;
  const states = new ArtifactFileStates(path.dirname(first));
  FILE_STATES.set(inputs, states);
  return states;
}

function artifactInputsAreStale(
  published: Omit<IPublishedArtifacts, "discovery">,
): boolean {
  // The written set is one of its own inputs, by existence alone. It lives in
  // the system temp directory, which is swept on a schedule this session has no
  // say in, and the server is handed the path on every request — so once it is
  // gone every later request fails as a broken exchange, and the only cure is
  // restarting the editor. That is the outcome `unpublished` exists to avoid,
  // and it would be odd to accept it here.
  //
  // Existence and nothing else. The file is written after this answer's
  // fingerprint was taken, so folding its size or time into that state would
  // report stale forever.
  if (published.file !== null && !fs.existsSync(published.file)) return true;
  return (
    fingerprintInputs(published.inputs, statesOf(published.inputs)) !==
    published.fingerprint
  );
}

/**
 * The answer for a project that publishes nothing, and what to watch so that
 * answer can change.
 *
 * The direct config and package manifest are useful provenance, but do not
 * cover inherited configuration or dependency installation. The attached owning
 * discovery proof supplies that independent authority; direct paths do not
 * stand in for it.
 */
function unpublished<
  Discovery extends
    | ITtscCapabilityPluginResolution
    | CapabilityPluginResolver.Resolution,
>(
  options: { cwd: string; tsconfig: string },
  discovery: Discovery,
): Omit<IPublishedArtifacts, "discovery"> & { discovery: Discovery } {
  const inputs: IArtifactInputs = {
    directories: [],
    files: [
      path.resolve(options.cwd, options.tsconfig),
      path.resolve(options.cwd, "package.json"),
    ],
  };
  return {
    file: null,
    fingerprint: fingerprintInputs(inputs),
    inputs,
    discovery,
  };
}

/**
 * What each sidecar said its rules read, as one watch list.
 *
 * The `project-inputs` verb exists for exactly this question: `@ttsc/lint`
 * publishes it so a host can learn that a rule depends on files the Program
 * never loads. Its snapshot carries both halves of what is needed here — the
 * plugin's own configuration files, and the globs the rules declared — so a
 * configuration edit and a document edit are noticed by the same state rather
 * than by two mechanisms that could disagree.
 *
 * @param outputs Each sidecar's printed snapshot, or null where it printed
 *   none.
 * @evidence contracts/common.md#principled-implementation The sidecars' own snapshots name every input; a reload directory counts by the entries its producer names, or whole when it names none.
 * @evidence contracts/common.md#clear-and-simple-design One pass turns every snapshot into exact paths and directories to walk.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An undecodable snapshot contributes nothing; no path is guessed for it.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains the snapshot's halves, its base and the recursion and entry rules.
 * @evidence contracts/portability.md#os-neutral-implementation Node path operations resolve declared paths against the snapshot's own root.
 * @evidence contracts/performance.md#efficient-algorithms Declared paths are visited once and the merged lists sorted once; nothing is read here.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each publication decodes the snapshots it was given.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned lists belong to the caller.
 */
export function readInputs(
  outputs: readonly (string | null)[],
  options: { cwd: string; tsconfig: string },
): IArtifactInputs {
  const files: string[] = [];
  const directories: IArtifactDirectory[] = [];
  for (const output of outputs) {
    if (output === null) continue;
    let snapshot: {
      root?: string;
      files?: string[];
      globs?: string[];
      reloadFiles?: string[];
      reloadDirectories?: string[];
      reloadDirectoryEntries?: Record<string, string[]>;
    } | null;
    try {
      snapshot = JSON.parse(output) as typeof snapshot;
    } catch {
      continue;
    }
    // A daemon's reply without a result reads as null: it named no input.
    if (snapshot === null) continue;
    // The snapshot names the base its own paths are relative to. It normalizes
    // them to absolute today, so this changes nothing now and is what keeps a
    // relative answer from being resolved against the wrong directory later —
    // silently, since a path that does not exist states itself absent and reads
    // as a project whose documents were all deleted.
    const base = snapshot.root ?? options.cwd;
    for (const file of [
      ...(snapshot.files ?? []),
      ...(snapshot.reloadFiles ?? []),
    ])
      files.push(absolute(file, base));
    for (const pattern of snapshot.globs ?? []) {
      const directory = watchedBy(pattern, base);
      if (directory === null) files.push(absolute(pattern, base));
      else directories.push(directory);
    }
    // A reload directory is a resolution anchor, not a content tree.
    // `@ttsc/lint` publishes the directories whose *immediate* topology decides
    // which rules load — a `node_modules` chain, a config directory — and the
    // LSP host watches exactly `<dir>/*` for that reason. Walking them
    // recursively both over-invalidates, restarting on any descendant edit, and
    // states the whole dependency tree before every graph request.
    // Where the sidecar names the entries a resolution tried, only those can
    // move it: a log file beside the config states nothing (#2146).
    for (const directory of snapshot.reloadDirectories ?? []) {
      const location = absolute(directory, base);
      const names = snapshot.reloadDirectoryEntries?.[directory];
      if (names === undefined)
        directories.push({ path: location, recursive: false });
      else files.push(...names.map((name) => path.join(location, name)));
    }
  }
  // A directory named twice is walked once, and a recursive claim wins: two
  // patterns over one tree, one descending and one not, must not leave the
  // descending one's files unwatched because the other was seen first. For the
  // same reason an entry counts when either claim counts it.
  const merged = new Map<string, IArtifactDirectory>();
  for (const directory of directories) {
    const known = merged.get(directory.path);
    merged.set(
      directory.path,
      known === undefined
        ? directory
        : {
            path: directory.path,
            recursive: known.recursive || directory.recursive,
            ...(known.ends === undefined || directory.ends === undefined
              ? {}
              : { ends: [...new Set([...known.ends, ...directory.ends])] }),
          },
    );
  }
  return {
    directories: [...merged.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    ),
    files: [...new Set(files)].sort(),
  };
}

/**
 * The directory a declared pattern makes worth walking, or `null` when the
 * pattern names one path and should simply be stated.
 *
 * Two readings have to be right here, and both are cheap to get wrong. A
 * pattern carrying no wildcard is a path, not a tree: watching its parent
 * instead would state every sibling on every request to learn about the one
 * file that was declared. A bare filename wildcard stays shallow; globstar or a
 * wildcard directory component requires descent from the fixed prefix.
 *
 * A pattern that ends in fixed text matches no path that ends otherwise, so the
 * files beside its documents do not count (samchon/ttsc#2797).
 *
 * @evidence contracts/common.md#principled-implementation Literal paths remain individual inputs; wildcard paths use their fixed directory prefix, descend when remaining path components can contain matched files, and count the paths that share their fixed end.
 * @evidence contracts/common.md#clear-and-simple-design A single fixed-prefix calculation, descent decision and fixed end produce the directory descriptor consumed by fingerprinting.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Descent is not inferred solely from globstar, which would miss wildcard directory components followed by a filename. The sidecar's glob dialect is not reimplemented; the fixed end selects a stated superset of it.
 * @evidence contracts/common.md#meaningful-documentation Native prose documents literal paths, bare wildcards, wildcard-directory descent and the fixed end.
 * @evidence contracts/performance.md#efficient-algorithms Pattern scanning is linear in pattern length and avoids directory traversal at selection time; a bare filename wildcard keeps the walk shallow.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This pure descriptor calculation has no cross-request producer or validation coordinator; publication owns reuse.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned descriptor transfers to its caller and owns no handle or retained task.
 * @evidence contracts/portability.md#os-neutral-implementation Both slash forms are recognized at the native-path boundary and relative roots resolve through Node path APIs.
 */
export function watchedBy(
  pattern: string,
  cwd: string,
): IArtifactDirectory | null {
  if (pattern.search(GLOB_MAGIC) < 0) return null;
  const magic = pattern.search(GLOB_MAGIC);
  const end = fixedEnd(pattern);
  return {
    path: globRoot(pattern, cwd),
    recursive: pattern.includes("**") || /[/\\]/u.test(pattern.slice(magic)),
    ...(end === "" ? {} : { ends: [end] }),
  };
}

/**
 * The project identity flag, for a plugin whose descriptor asks for one.
 *
 * A rule resolves its own inputs — the documents a claim reads, a schema, an
 * OpenAPI file — against the project root, and a sidecar is handed that root
 * rather than deriving it. Without the flag the rule has no base, and it
 * answers with an empty set rather than an error, because "this project
 * declares nothing" is a legitimate answer it cannot tell apart from "nobody
 * told me where the project is". That is why every verb here passes it and why
 * the case covering this drives a real project: an empty answer is exactly what
 * a synthetic fixture would also have produced.
 */
function projectContextArgs(plugin: {
  projectContext?: string;
}): readonly string[] {
  return plugin.projectContext === undefined
    ? []
    : [`--project-context-json=${plugin.projectContext}`];
}

/**
 * The project, compiler context and session a published set belongs to, as a
 * filename-safe tag.
 *
 * Short rather than the whole digest: it distinguishes the projects one process
 * drives, which is a handful, and the process id beside it already separates
 * two runs.
 */
function projectKey(options: {
  cwd: string;
  tsconfig: string;
  environment: NodeJS.ProcessEnv;
  exchange?: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        path.resolve(options.cwd),
        options.tsconfig,
        options.environment.TTSC_TSGO_ARGS,
        options.environment.TTSC_TSGO_ARGS_CWD,
        options.exchange,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/** Wildcards a pattern may use; a pattern with none of them names one path. */
const GLOB_MAGIC = /[*?[{]/u;

/** A declared path resolved against the project root. */
function absolute(target: string, cwd: string): string {
  return path.isAbsolute(target) ? target : path.join(cwd, target);
}

/**
 * The state of every input, as one comparable string.
 *
 * Files are hashed by content so same-size edits with restored modification
 * times remain observable; a caller that compares repeatedly passes the states
 * that keep a hash while the file's metadata stands for its bytes. Directory
 * membership is walked conservatively from declared roots, and leaves out only
 * the names that end as no declared pattern does; matching remains the
 * sidecar's responsibility.
 *
 * @evidence contracts/common.md#principled-implementation The fingerprint includes input paths and regular-file bytes; sorted records make enumeration order irrelevant while missing paths retain an explicit marker.
 * @evidence contracts/common.md#clear-and-simple-design File state and conservative directory traversal share one record representation before the final digest.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unqualified metadata equality, hidden-directory skipping and arbitrary depth limits do not stand in for declared input identity.
 * @evidence contracts/common.md#meaningful-documentation Native prose states content hashing, conservative membership and sidecar ownership of actual matching.
 * @evidence contracts/performance.md#efficient-algorithms Cost is linear in watched regular-file bytes, or in the watched files whose passed states no longer stand for them, plus one listing per walked directory and O(N log N) record sorting; a recursive glob without a fixed end conservatively over-reads and may invalidate unrelated edits.
 * @evidence contracts/performance.md#reuse-equivalent-work Passed states reuse a file's hash across comparisons; without them this computes one validation identity.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous reads close their descriptors internally, and the record array exists only for this computation; no historical fingerprint state is retained here.
 * @evidence contracts/portability.md#os-neutral-implementation Native stat, read and directory APIs handle platform paths; NUL-separated fields prevent filename ambiguity without shell serialization.
 */
export function fingerprintInputs(
  inputs: IArtifactInputs,
  hashes?: ArtifactFileStates,
): string {
  hashes?.begin();
  const parts: string[] = [];
  const states = new Map<string, string>();
  for (const file of inputs.files) parts.push(stateOf(file, states, hashes));
  for (const directory of inputs.directories)
    for (const entryToAppend of walkState(directory, states, hashes))
      parts.push(entryToAppend);
  parts.sort();
  return createHash("sha256").update(parts.join("\n")).digest("hex");
}

/**
 * A regular file's content identity, physical directory identity, or absence.
 *
 * The fields are joined on a character a path cannot contain. Separated by a
 * space, a file literally named `a 1 2` states the same string as a one-byte
 * file named `a`, and an edit to either would then read as no edit at all.
 */
function stateOf(
  file: string,
  states: Map<string, string>,
  hashes?: ArtifactFileStates,
): string {
  const existing = states.get(file);
  if (existing !== undefined) return existing;
  try {
    const stat = fs.statSync(file, { bigint: true });
    const identity = stat.isFile()
      ? (hashes?.hash(file, stat) ??
        createHash("sha256").update(fs.readFileSync(file)).digest("hex"))
      : stat.isDirectory()
        ? ["directory", fs.realpathSync.native(file)].join(SEPARATOR)
        : ["other", String(stat.size), String(stat.mtimeMs)].join(SEPARATOR);
    const state = [file, identity].join(SEPARATOR);
    states.set(file, state);
    return state;
  } catch (error) {
    if (!missingPath(error)) throw error;
    const state = [file, "absent"].join(SEPARATOR);
    states.set(file, state);
    return state;
  }
}

/** Missing paths are inputs; unreadable existing inputs are failures. */
function missingPath(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

/**
 * The character that joins fields a path could otherwise forge.
 *
 * Built rather than written literally: a source file carrying a raw NUL is one
 * Git classifies as binary, which exempts it from this repository's end-of-line
 * contract and leaves it with no textual diff for a reviewer.
 */
const SEPARATOR = String.fromCharCode(0);

/**
 * The fixed directory prefix of a glob, which is what there is to walk.
 *
 * A pattern with no directory part at all names the project root, which is the
 * one reading that keeps a bare `*.md` from being walked as though it were a
 * directory named `*.md`.
 */
function globRoot(pattern: string, cwd: string): string {
  const magic = pattern.search(GLOB_MAGIC);
  const head = magic < 0 ? pattern : pattern.slice(0, magic);
  const slash = Math.max(head.lastIndexOf("/"), head.lastIndexOf("\\"));
  const root =
    slash < 0
      ? ""
      : head.slice(0, Math.max(slash, path.parse(head).root.length));
  return root === "" ? cwd : absolute(root, cwd);
}

/**
 * Every entry below `watched` that counts, stated.
 *
 * Descent follows the declared pattern rather than a guessed maximum depth or
 * excluded directory name. Symlink directories are followed with a physical
 * ancestor set so their declared contents are watched without creating cycles.
 *
 * A directory that does not exist states itself absent, which is what notices
 * one being created.
 */
function walkState(
  watched: IArtifactDirectory,
  inputStates: Map<string, string>,
  hashes?: ArtifactFileStates,
  ancestors: ReadonlySet<string> = new Set(),
): string[] {
  const directory = watched.path;
  const counts = (file: string): boolean =>
    watched.ends === undefined ||
    watched.ends.some((end) => comparable(file).endsWith(end));
  let entries: fs.Dirent[];
  let physical: string;
  try {
    physical = fs.realpathSync.native(directory);
    if (ancestors.has(physical))
      return [stateOf(directory, inputStates, hashes)];
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (!missingPath(error)) throw error;
    return [stateOf(directory, inputStates, hashes)];
  }
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(physical);
  const states: string[] = [];
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    let directoryEntry = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        directoryEntry = fs.statSync(child).isDirectory();
      } catch (error) {
        if (!missingPath(error)) throw error;
      }
    }
    if (directoryEntry && watched.recursive) {
      for (const entryToAppend of walkState(
        { ...watched, path: child },
        inputStates,
        hashes,
        nextAncestors,
      ))
        states.push(entryToAppend);
      continue;
    }
    if (counts(child)) states.push(stateOf(child, inputStates, hashes));
  }
  return states;
}
