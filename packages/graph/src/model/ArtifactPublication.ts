import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type CapabilityPluginResolver,
  type ITtscCapabilityPlugin,
  type ITtscCapabilityPluginResolution,
} from "ttsc";
import { OwnedTempDirectory } from "ttsc/internal/owned-temp";
import { HeldTerminationSignals } from "ttsc/internal/process";

import { GraphHost } from "../internal/GraphHost";
import type { IGraphHost } from "../internal/IGraphHost";
import { ArtifactInputs } from "./ArtifactInputs";
import type { IArtifactInputs } from "./IArtifactInputs";
import type { IPublishedArtifacts } from "./IPublishedArtifacts";
import type { IPublishedArtifactsResident } from "./IPublishedArtifactsResident";
import type { ITtscLintDaemonAnswer } from "./ITtscLintDaemonAnswer";
import { TtscGraphNativeArguments } from "./TtscGraphNativeArguments";
import type { TtscLintDaemon } from "./TtscLintDaemon";

/**
 * Asks a project's publishers for the artifacts a citation can name, and writes
 * them where the native producer reads them.
 *
 * @evidence contracts/common.md#principled-implementation Every artifact comes from a configured publisher, and its inputs are stated before it is asked.
 * @evidence contracts/common.md#clear-and-simple-design One owner asks and writes; ArtifactInputs states the inputs and ArtifactFreshness judges a set later.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A publisher that gives no answer adds nothing, and nothing is made up for it. Only the files it names itself are watched for its repair.
 * @evidence contracts/common.md#meaningful-documentation The two operations state which caller each one serves.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace groups its operations; each answers for its processes and paths.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each operation owns its work; the namespace groups them.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each operation states what it shares; the namespace groups them.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Each operation owns what it acquires; the namespace groups them.
 */
export namespace ArtifactPublication {
  /**
   * Discover configured publishers and synchronously publish their artifact
   * set. Input identity is captured before the graph-nodes verbs to avoid
   * accepting a concurrent document edit as already represented by an older
   * answer. Both verbs use one captured compiler environment; exchange paths
   * distinguish compiler argument and permission contexts for the same
   * project.
   *
   * @evidence contracts/common.md#principled-implementation Capability discovery and each sidecar's project-inputs/graph-nodes verbs remain the authorities for plugin selection and artifact meaning.
   * @evidence contracts/common.md#clear-and-simple-design The one-shot path composes discovery, input capture and publication through helpers also used by resident requests.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unavailable sidecars do not produce fabricated artifacts; no evidence-rule-specific parser or private compiler mutation substitutes for the publisher.
   * @evidence contracts/common.md#meaningful-documentation Native prose documents synchronous ownership and the freshness snapshot's required ordering.
   * @evidence contracts/performance.md#efficient-algorithms Discovery runs once per publication, distinct input paths are merged and fingerprinted once, and publisher JSON is concatenated in one pass.
   * @evidence contracts/performance.md#reuse-equivalent-work This one-shot caller has no resident sidecar owner; resident consumers use publishResident and session freshness reuse instead of repeatedly spawning this path.
   * @evidence contracts/performance.md#bound-retention-and-release-resources SpawnSync owns each child through completion; one exchange file per project and compiler context is overwritten in a directory the process removes at exit, and a later process collects that of a killed one.
   * @evidence contracts/portability.md#os-neutral-implementation Native paths and temporary storage use Node path/os APIs; sidecars receive argument arrays and hidden Windows child windows without shell composition.
   */
  export function publish(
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
    const inputs = ArtifactInputs.read(
      plugins.map((plugin) =>
        runVerb(plugin, "project-inputs", invocation, host),
      ),
      options,
    );
    const fingerprint = ArtifactInputs.fingerprint(inputs);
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
   * so `publish` stays a spawn per verb and stays synchronous, which is what
   * its three CLI callers are. A resident session asks both verbs again every
   * time a document moves, and that is where a process, a plugin load and a
   * Program per question stopped being affordable.
   *
   * A daemon that cannot answer falls back to the direct command for that
   * plugin, so the answer is the same one either way and only its cost differs.
   * The fallback matters more here than most: a daemon that quietly answered
   * nothing would be indistinguishable from a project that publishes nothing.
   *
   * Compiler environment capture precedes asynchronous discovery. The optional
   * environment supplies inherited invocation context; explicit permission is
   * applied once, and the daemon and fallback receive that same captured
   * value.
   *
   * Once every publisher answered, each daemon is told to drop its Program,
   * which no later publication reads (samchon/ttsc#2518).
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
  export async function publishResident(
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
      {
        capability: "graphNodes",
        cwd: options.cwd,
        tsconfig: options.tsconfig,
      },
      { signal: options.signal },
    );
    try {
      options.signal?.throwIfAborted();
      const plugins = discovery.plugins;
      if (plugins.length === 0)
        return { ...unpublished(options, discovery), broken: [] };
      const since = Date.now() - FILE_TIME_SLACK;
      // The first request of a republish drops the daemon's warm Program. The
      // artifacts depend on which sources exist and what they declare — that is
      // what activates a claim — and between two republishes the developer has
      // been editing code as well as documents. Reusing a Program from before
      // those edits would deactivate a claim whose files now exist, which is a
      // stale answer of exactly the kind this whole mechanism removes. What the
      // daemon still saves is the process, the plugin load, and the configuration
      // evaluation, which is most of the cost.
      const described = await joinedPublications(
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
      );
      const snapshots = described.map((answer) => answer?.result ?? null);
      const inputs = ArtifactInputs.read(snapshots, options);
      // The states recorded here spare the next request a second reading.
      const fingerprint = ArtifactInputs.fingerprint(
        inputs,
        ArtifactInputs.statesOf(inputs),
      );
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
      const published = {
        ...assemble(
          invocation,
          inputs,
          fingerprint,
          outputs.map((answer) => answer?.result ?? null),
          discovery,
        ),
        broken: plugins
          .filter((_, index) => described[index]?.broken === true)
          .map((plugin) => plugin.binary),
      };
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
}

/** Coarsest file time in use, FAT's, by which a new file can look older. */
const FILE_TIME_SLACK = 2_000;

/** One verb's answer, from a resident sidecar or from the direct command. */
interface IVerbAnswer extends ITtscLintDaemonAnswer {
  /** The configuration cannot be read; the result names what can repair it. */
  broken?: true;
}

/** Join every publisher before releasing a failed publication's proof. */
async function joinedPublications(
  outputs: Promise<IVerbAnswer | null>[],
): Promise<(IVerbAnswer | null)[]> {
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
    (result) => (result as PromiseFulfilledResult<IVerbAnswer | null>).value,
  );
}

/**
 * What one run of a verb's own command answered, or `null`.
 *
 * A plugin that cannot answer is not a broken graph. A plugin built from an
 * older source rejects a verb outright, and a project whose config does not
 * parse has already failed somewhere the user can see. Either way the graph is
 * the one without these artifacts, and the absent capability claim is what says
 * the producer got no answer.
 *
 * One failure still says something: a sidecar that cannot read its
 * configuration prints under `recovery` the files whose change can repair it.
 * They are the inputs of the empty set.
 */
function verbAnswer(
  verb: string,
  result: { error?: Error; status: number | null; stdout: unknown },
): IVerbAnswer | null {
  if (result.error || typeof result.stdout !== "string") return null;
  if (result.status === 0) return { result: result.stdout };
  if (verb !== "project-inputs") return null;
  try {
    const { recovery } = (JSON.parse(result.stdout) ?? {}) as {
      recovery?: unknown;
    };
    return typeof recovery === "object" && recovery !== null
      ? { result: JSON.stringify(recovery), broken: true }
      : null;
  } catch {
    return null;
  }
}

/** Run one verb as its own process, returning its answer's text or `null`. */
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
  return verbAnswer(verb, result)?.result ?? null;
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
): Promise<IVerbAnswer | null> {
  options.signal?.throwIfAborted();
  let closing: Promise<void> | undefined;
  const abort = () => {
    closing = daemon?.close();
    void closing?.catch(() => undefined);
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  // A daemon that is lost or closed answers null; its questions never reject.
  const served = await daemon?.ask(verb, invalidate);
  options.signal?.removeEventListener("abort", abort);
  try {
    await closing;
  } catch (cleanup) {
    throw new AggregateError(
      [options.signal!.reason, cleanup],
      "@ttsc/graph: cancelled daemon cleanup failed",
    );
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
  return verbAnswer(verb, result);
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
 * from the configuration files. A sidecar names those as reload files, and
 * among all files as well.
 */
function readsDocuments(output: string | null): boolean {
  if (output === null) return false;
  try {
    const snapshot = JSON.parse(output) as {
      files?: string[];
      globs?: string[];
      reloadFiles?: string[];
    };
    const configuration = new Set(snapshot.reloadFiles);
    return (
      (snapshot.files ?? []).some((file) => !configuration.has(file)) ||
      (snapshot.globs ?? []).length > 0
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
  const directory = exchangeDirectory(
    options.host.temporary(options.cwd),
    options.host,
  );
  const file = path.join(directory, `${projectKey(options)}.json`);
  const staging = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(staging, JSON.stringify(published));
    fs.renameSync(staging, file);
  } catch (error) {
    try {
      fs.rmSync(staging, { force: true });
    } catch {
      // Best-effort cleanup of failed staging write.
    }
    throw error;
  }
  return { file, fingerprint, inputs, discovery };
}

/** Maximum live exchange directories retained per host before evicting oldest. */
const MAX_EXCHANGE_DIRECTORIES = 32;

interface IExchangePool {
  readonly directories: Map<string, string>;
  readonly created: Set<string>;
}

/**
 * Per-host bounded exchange directories; released by one atExit listener per
 * host.
 */
const EXCHANGE_POOLS = new WeakMap<Pick<IGraphHost, "atExit">, IExchangePool>();

/**
 * The directory this host publishes into, removed when the process exits. Its
 * name holds the owner, so a later process collects what a killed one left. A
 * sweep of the temporary directory can take it during a session, so it is made
 * again when it is gone. One `atExit` listener is registered per host.
 */
function exchangeDirectory(
  temporary: string,
  host: Pick<IGraphHost, "atExit">,
): string {
  let pool = EXCHANGE_POOLS.get(host);
  if (pool === undefined) {
    const createdPool: IExchangePool = {
      directories: new Map(),
      created: new Set(),
    };
    pool = createdPool;
    EXCHANGE_POOLS.set(host, createdPool);
    host.atExit(() => {
      for (const directory of createdPool.created) {
        try {
          fs.rmSync(directory, { force: true, recursive: true });
        } catch {
          // A producer may still read it; a later process collects it.
        }
      }
      createdPool.directories.clear();
      createdPool.created.clear();
    });
  }
  const known = pool.directories.get(temporary);
  if (known !== undefined && fs.existsSync(known)) {
    pool.directories.delete(temporary);
    pool.directories.set(temporary, known);
    return known;
  }
  if (known !== undefined) {
    pool.directories.delete(temporary);
    pool.created.delete(known);
  }
  if (pool.directories.size >= MAX_EXCHANGE_DIRECTORIES) {
    const oldest = pool.directories.keys().next().value;
    if (oldest !== undefined) pool.directories.delete(oldest);
  }
  const directory = OwnedTempDirectory.create(
    `ttsc-graph-artifacts-${String(process.pid)}-`,
    temporary,
  );
  pool.directories.set(temporary, directory);
  pool.created.add(directory);
  return directory;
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
    fingerprint: ArtifactInputs.fingerprint(inputs),
    inputs,
    discovery,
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
