/**
 * Project fingerprint and delivered-project snapshot for `@ttsc/metro`.
 *
 * Metro's transform cache keys each file on its own content plus one static
 * transformer key computed once per run (`getCacheKey`, called on the main
 * process at `Transformer` construction). A ttsc transform's output can depend
 * on inputs Metro never keys: other project sources reached through type-only
 * edges, `node_modules` declarations, monorepo sibling sources, recorded
 * external files and environment reads, and the tsconfig `extends` ancestry.
 *
 * Two owners cover them (samchon/ttsc#2138):
 *
 * - **The static key** hashes what can affect every module: the effective config
 *   sources, the root-file membership and identities of the routed project
 *   walks, and the snapshot epoch. The walks use the exact universe the
 *   `@ttsc/unplugin` transform core validates its own cache against. Adding or
 *   removing an included root file or editing a config source re-keys every
 *   module.
 * - **The evidence of each result** (`core/transformEvidence.ts`) carries the
 *   derived inputs, environment value digests and volatility of one module. The
 *   wrapped Metro cache stores verify it on every read, so the static key reads
 *   no source content and no recorded input.
 *
 * The snapshot under `node_modules/.cache/ttsc/metro/snapshot` holds only what
 * neither can know. A worker compiles every delivered file under its nearest
 * config, wherever that lies, so a run can deliver projects its key did not
 * walk. The recorder writes their configs, and the next key walks them
 * (samchon/ttsc#2144, samchon/ttsc#2680).
 *
 * Snapshot layout: one main file carrying a random epoch id plus per-worker
 * files with unique names, so concurrent workers never race a shared write.
 * `withTtsc` compacts worker files into the main file before its workers exist,
 * under a process-shared lock for builds using the same project cache. Readers
 * take the union of every file, reading the worker files strictly before the
 * main file. The compactor renames each worker file to a claimed name first,
 * renames the merged main into place next, and deletes the claimed files last.
 * A name that vanishes between a reader's listing and its read may therefore be
 * a claim whose merge is not published yet, so the reader lists again until a
 * pass reads every name it saw, and degrades to a nonce when the directory does
 * not settle. A claimed file deleted after the merge is already inside the main
 * the reader loads afterwards. A worker file the compactor could not delete
 * stays, and the main names it as compacted, so no reader or later compaction
 * merges it twice.
 *
 * Sound degradations, by design:
 *
 * - No readable snapshot (first run, wiped cache dir, unwritable filesystem)
 *   folds a random nonce: that run shares no cache entries with any other run.
 * - A failed snapshot write persists the pending observation beside the snapshot
 *   directory. While any such recovery document exists, readers fold a nonce;
 *   successful compaction merges it and mints a fresh epoch.
 * - A recreated snapshot carries a fresh epoch id, so it can never alias a key
 *   from an older epoch whose recorded set is unknown. A document of another
 *   format version is such a set: the next start replaces it with an empty one
 *   (samchon/ttsc#3627).
 * - A config base that does not resolve is keyed as absent, and a config that
 *   does not parse by its text, so repairing either moves the key. A config
 *   that exists and cannot be read folds a nonce.
 */
import {
  ProcessOwner,
  TsconfigReadTransaction,
  captureWatchInputBaseline,
  captureWatchInputFileBaseline,
  createWatchInputObservation,
  discoverNearestProjectTsconfig,
  findNearestProjectTsconfig,
  findProjectTsconfigs,
  mergeMembershipPolicyOverlay,
  readProjectMembershipPolicy,
  readProjectSelectionEntry,
  readTsconfigReferences,
  readTsconfigSourceSnapshot,
  searchedReferencedProjects,
  selectReferencedProject,
  walkProjectInputs,
} from "@ttsc/unplugin/api";
import type {
  TtscProjectDiscoveryFilesystem,
  TtscProjectTreeDiscoveryFilesystem,
  TtscTransformFilesystemOperations,
  TtscWatchInput,
  TtscWatchInputFileBaseline,
} from "@ttsc/unplugin/api";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { filesystemPathIdentityKey } from "ttsc/path-identity";

import type { SnapshotReadOperations } from "./SnapshotReadOperations";
import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import type { TtscMetroProjectView } from "./TtscMetroProjectView";

/** Bumped when the snapshot JSON shape changes; mismatches read as corrupt. */
const SNAPSHOT_VERSION = 8;

/**
 * Snapshot directory segments under the fingerprint base directory. `ttsc
 * clean` removes the parent, `metro`, with the recovery documents in it.
 */
const SNAPSHOT_DIRECTORY = [
  "node_modules",
  ".cache",
  "ttsc",
  "metro",
  "snapshot",
];

/** Recovery-document prefix in the parent of the snapshot directory. */
const UNHEALTHY_SNAPSHOT_PREFIX = "unhealthy-";

/** Main snapshot file name (epoch id + compacted recorded projects). */
const MAIN_SNAPSHOT = "graph-inputs.json";

/** Worker snapshot file prefix; each worker appends a unique suffix. */
const WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-";

/** Prefix used after a compactor atomically claims an immutable worker file. */
const CLAIMED_WORKER_SNAPSHOT_PREFIX = "graph-inputs.worker-claimed-";

/**
 * Listing passes a reader repeats while a listed snapshot name keeps vanishing
 * before it can be read. Each repeat needs another compactor to rename or
 * remove a file, so exhausting the bound means the directory is not settling
 * and the state cannot be proven.
 */
const SNAPSHOT_LISTING_ATTEMPTS = 8;

/** The wait between two passes, in which a compaction elsewhere can finish. */
const SNAPSHOT_PAUSE_MS = 5;

const HOST_SNAPSHOT_READ_OPERATIONS: SnapshotReadOperations = {
  existsSync: (file) => fs.existsSync(file),
  readFileSync: (file, encoding) => fs.readFileSync(file, encoding),
  readdirSync: (directory) => fs.readdirSync(directory),
  pause: (milliseconds) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
  },
};

/** Directory lock serializing the one mutable main-snapshot rewrite. */
const SNAPSHOT_COMPACTION_LOCK = "snapshot-compaction.lock";

/** Prefix of a lock directory before it is published and after it is retired. */
const SNAPSHOT_COMPACTION_PREFIX = ".snapshot-compaction-";

/**
 * The age at which a lock or a temp file belongs to nobody. A compaction takes
 * seconds, and one that wakes up later finds its lock lost.
 */
const SNAPSHOT_LEFTOVER_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * How many recorded projects without a config the main snapshot keeps. Below
 * it, a project that returns with its branch finds its results again.
 */
const ABSENT_PROJECT_LIMIT = 32;

/** Complete owner record stored inside an atomically published lock. */
const SNAPSHOT_COMPACTION_OWNER = "owner.json";

/** Cache-key baseline file prefix, one immutable identity per Metro run. */
const KEY_BASELINE_PREFIX = "key-baseline-";

/** Run-token prefix that forces every transformer key to be non-reusable. */
const NON_REUSABLE_RUN_PREFIX = "nonce:";

/** Union of the snapshot state readable on disk. */
interface SnapshotState {
  /** Random epoch id minted when the main snapshot was created. */
  id: string;

  /**
   * Selected tsconfigs of delivered projects that their run's static key did
   * not walk. The next key walks each under its own policy, so a file that
   * joins such a program by root selection alone, such as a global declaration,
   * moves the key (samchon/ttsc#2144).
   */
  projects: string[];
}

/** Serialized shape of the main and worker snapshot files. */
interface SnapshotDocument {
  /**
   * The claimed worker files this main snapshot already holds, by name. A
   * compaction removes each claimed file after merging it, and a removal can
   * fail (a Windows process holding the file); what stays behind is merged
   * again by no one. Present only on the main snapshot.
   */
  compacted?: string[];

  /** The epoch id. Present only on the main snapshot. */
  id?: string;

  /** Unwalked delivered project configs, as in {@link SnapshotState}. */
  projects: string[];

  version: number;
}

/** What one Metro run's workers need to know of its key. */
interface KeyBaselineDocument {
  /** Snapshot keys of the tsconfigs whose projects the static key walked. */
  projects: string[];

  runId: string;
  version: number;
}

/** Snapshot documents discovered during one directory scan. */
interface SnapshotDocuments {
  corruptPaths: string[];
  entries: SnapshotDocument[];
  paths: string[];
  readable: boolean;
}

/** Bases whose latest observation is not yet durable in the main snapshot. */
const unhealthySnapshots = new Set<string>();

/**
 * Resolve the base directory both fingerprint sides agree on: Metro's
 * `projectRoot` when known (`withTtsc` reads it from the config, `getCacheKey`
 * from Metro's cache-key options, the transformer from each file's transform
 * options — all the same value in a real Metro run), else the working directory
 * Metro was launched from.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Node path.resolve provides one agreed base for config preparation, static
 *   keying and worker recording. A nonempty projectRoot wins; absent or empty
 *   input uses cwd.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One helper defines the shared base fallback for preparation, keying and
 *   worker recording instead of giving each boundary its own anchor policy.
 *
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   This operation delegates one path resolution and chooses a fallback; it
 *   owns no collection-processing strategy.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   The base depends on caller input and current cwd; this pure mapping
 *   coordinates no shared computation.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   It returns a directory string and owns no retained state or handle.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   It computes a directory value without changing the filesystem, foreign
 *   APIs or consumer-specific behavior.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node path.resolve and process.cwd handle native path roots and separators
 *   on supported OSes. No URL conversion or process spawning occurs.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains shared base ownership and the absent/empty
 *   projectRoot fallback. Checked against the documentation skill: separate
 *   paragraphs state the contract and why its nonobvious boundary matters;
 *   field comments retain their own useful facts.
 */
export function resolveFingerprintBase(
  projectRoot: string | undefined,
): string {
  return path.resolve(
    typeof projectRoot === "string" && projectRoot.length !== 0
      ? projectRoot
      : process.cwd(),
  );
}

/**
 * Roots covered by one selected project's static walk.
 *
 * A config at the base uses the base walk, and one above it replaces that walk
 * with its own directory, which contains the base. An explicit project inside
 * the base uses the base walk; one elsewhere adds its directory. A nested
 * config selected implicitly for one file walks its own directory.
 */
function projectViewRoots(
  base: string,
  tsconfig: string,
  explicitProject: string | undefined,
): string[] {
  // Containment, not walk membership. The question here is whether the
  // tsconfig's directory already sits inside the subtree the base walk covers,
  // so that adding it would repeat the same walk. `isProjectWalkPath` answers a
  // different question, whether the walk *hashes* that path, and once the walk
  // stopped hashing files that cannot enter the program it began answering
  // `false` for every `tsconfig.json`, which returned the base twice and hashed
  // the whole project twice on every cache key (samchon/ttsc#1307).
  const resolvedBase = path.resolve(base);
  const directory = path.dirname(path.resolve(tsconfig));
  const inside = pathIsWithin(directory, resolvedBase);
  if (explicitProject === undefined && inside && directory !== resolvedBase) {
    return [directory];
  }
  if (inside) return [resolvedBase];
  // A config above the base owns a walk that already contains the base
  // subtree under the same membership policy, so walking the base as well would
  // hash every file below it twice on each key. A config beside or elsewhere
  // does not contain the base, so both roots stay.
  return pathIsWithin(resolvedBase, directory)
    ? [directory]
    : [resolvedBase, directory];
}

/** One project view and the config graph that produced it. */
interface TtscMetroFingerprintProjectView extends TtscMetroProjectView {
  readonly configSources: ReturnType<typeof readTsconfigSourceSnapshot>;
}

/** Routed projects plus every config candidate the map observed. */
interface TtscMetroFingerprintProjectMap {
  readonly discoveryInputs: readonly string[];
  readonly projects: readonly TtscMetroFingerprintProjectView[];
}

/**
 * Resolve one transform's project view, once, for every watch input it reports.
 *
 * Discovery, referenced-project selection and membership policy are resolved
 * once per delivered module and shared by its recorder batch. The policy is
 * read from source rather than trusting a cached mtime/size observation, which
 * could miss same-stamp edits.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Shared project discovery, reference selection and membership-policy APIs
 *   select the same config as the transform core, retaining positive and
 *   negative discovery predicates. Consulted routing configs retain current
 *   content, since their references or admission rules can change the owner.
 *   Compiler-option overlays are merged through that owner.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Selection records the predicates that chose the project, then one
 *   createProjectView helper assembles its policy and roots for every input
 *   in the module's recorder batch.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Discovery follows the ancestor candidates and reference graph; the
 *   resulting policy and roots are assembled once for the delivered module.
 *   Candidate predicates and consulted config content are captured once for
 *   this view, with a lexical-key map merging their overlapping paths in
 *   linear map operations. Capturing content performs the shared baseline's
 *   two observations and scales with the consulted config bytes.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The returned view is reused by the module's recorder batch; its selected
 *   tsconfig is passed to the transform options. Config sources are reread for
 *   a later module because matching mtime and size cannot establish continued
 *   equivalence.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Returned project data transfers to the caller. This operation retains no
 *   process-wide state or handle after discovery completes.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The view is resolved once per module and shared with its batch, avoiding
 *   independent recorder discovery without hardcoded project or test names.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node absolute paths and host discovery predicates retain native
 *   filesystem identity. The injected discovery filesystem is an explicit
 *   observation boundary, and path-relative helpers respect native roots; no
 *   shell command or global filesystem patch is used.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains selection inputs, returned coupled view,
 *   discovery evidence and per-module reuse. Checked against the
 *   documentation skill: separate paragraphs state the contract and why its
 *   nonobvious boundary matters; field comments retain their own useful
 *   facts.
 */
export function resolveProjectView(props: {
  compilerOptions?: Record<string, unknown>;
  explicitProject?: string;
  filename?: string;
  projectDiscoveryFilesystem?: TtscProjectDiscoveryFilesystem;
  projectRoot?: string;

  /** Reads one searched config; omission reads it from the disk. */
  readConfig?: typeof readProjectSelectionEntry;

  /** Config readings of the caller's observation; omission reads afresh. */
  configs?: TsconfigReadTransaction;
}): TtscMetroProjectView {
  const base = resolveFingerprintBase(props.projectRoot);
  const explicitProject = normalizedExplicitProject(props.explicitProject);
  const start =
    explicitProject === undefined && props.filename !== undefined
      ? path.dirname(path.resolve(props.filename))
      : base;
  const discovery =
    explicitProject === undefined
      ? discoverNearestProjectTsconfig(start, props.projectDiscoveryFilesystem)
      : undefined;
  const nearest =
    discovery === undefined
      ? resolveProjectTsconfig(start, explicitProject)
      : (discovery.file ?? path.resolve(process.cwd(), "tsconfig.json"));
  // The view takes the policy its project was selected by, not another reading
  // of the same configs (samchon/ttsc#2438).
  const policies = new Map<
    string,
    ReturnType<typeof readProjectMembershipPolicy>
  >();
  const readConfig = props.readConfig ?? readProjectSelectionEntry;
  const selection =
    explicitProject === undefined && props.filename !== undefined
      ? selectReferencedProject(path.resolve(props.filename), nearest, {
          readEntry: (config) => {
            const entry = readConfig(config);
            policies.set(config, entry.policy);
            return entry;
          },
        })
      : { consulted: [], tsconfig: nearest };
  const tsconfig = selection.tsconfig;
  const discoveryInputs =
    discovery === undefined
      ? [captureProjectDiscoveryInput(tsconfig)]
      : discovery.candidates.map((candidate) =>
          captureProjectDiscoveryInput(candidate.file, candidate.fileExists),
        );
  if (!discoveryInputs.some((input) => samePath(input.file, tsconfig))) {
    discoveryInputs.push(captureProjectDiscoveryInput(tsconfig));
  }
  const discoveryIndexes = new Map(
    discoveryInputs.map((input, index) => [snapshotPathKey(input.file), index]),
  );
  for (const config of selection.consulted) {
    const baseline = captureWatchInputBaseline(config);
    const input: TtscWatchInput =
      baseline === undefined
        ? { file: config }
        : {
            evidence: {
              identity: baseline.identity,
              missing: !baseline.fileExists,
              state: { codec: "host", hash: baseline.hostHash },
              ...(!baseline.fileExists
                ? { unavailable: "missing" as const }
                : {}),
            },
            file: config,
          };
    const key = snapshotPathKey(config);
    const index = discoveryIndexes.get(key);
    if (index === undefined) {
      discoveryIndexes.set(key, discoveryInputs.length);
      discoveryInputs.push(input);
    } else discoveryInputs[index] = input;
  }
  return createProjectView({
    base,
    compilerOptions: props.compilerOptions,
    discoveryInputs,
    explicitProject,
    policy:
      policies.get(tsconfig) ??
      readProjectMembershipPolicy(tsconfig, props.configs),
    tsconfig,
  });
}

/** Create one cache view from an already selected project config. */
function createProjectView(props: {
  base: string;
  compilerOptions?: Record<string, unknown>;
  discoveryInputs?: readonly TtscWatchInput[];
  explicitProject: string | undefined;

  /**
   * The config's policy, read from source. A long-lived worker cannot validate
   * config contents from mtime and size, because a same-stamp rewrite is legal
   * on coarse or restored filesystems.
   */
  policy: ReturnType<typeof readProjectMembershipPolicy>;
  tsconfig: string;
}): TtscMetroProjectView {
  // The caller overlay wins here exactly as it does for the compile.
  const policy = mergeMembershipPolicyOverlay(
    props.policy,
    props.compilerOptions ?? {},
    path.dirname(path.resolve(props.tsconfig)),
  );
  return {
    base: props.base,
    discoveryInputs: props.discoveryInputs ?? [],
    explicitProject: props.explicitProject,
    policy,
    roots: projectViewRoots(props.base, props.tsconfig, props.explicitProject),
    tsconfig: props.tsconfig,
    walkPolicy: policy,
  };
}

/** Attach identity to the exact file predicate that selected a worker project. */
function captureProjectDiscoveryInput(
  file: string,
  selectedFileExists?: boolean,
): TtscWatchInput {
  const baseline = captureWatchInputFileBaseline(file);
  if (baseline === undefined) {
    return { file };
  }
  const fileExists = selectedFileExists ?? baseline.fileExists;
  return {
    evidence: {
      identity: baseline.identity,
      missing: !fileExists,
      state: {
        codec: "predicates",
        observation: { fileExists },
      },
      unavailable: fileExists ? undefined : "not-file",
    },
    file,
  };
}

/**
 * Locate the tsconfig governing the project, mirroring the transform core's
 * discovery: an explicit `project` resolves against the working directory;
 * otherwise ancestor directories starting at `base` are searched for a
 * `tsconfig.json` file, falling back to `<cwd>/tsconfig.json` like the shared
 * transform core.
 */
function resolveProjectTsconfig(
  base: string,
  explicitProject: string | undefined,
): string {
  if (explicitProject !== undefined) {
    return path.isAbsolute(explicitProject)
      ? explicitProject
      : path.resolve(process.cwd(), explicitProject);
  }
  const discovered = findNearestProjectTsconfig(base);
  if (discovered !== undefined) {
    return discovered;
  }
  return path.resolve(process.cwd(), "tsconfig.json");
}

/** Empty project strings carry the same implicit meaning as omission. */
function normalizedExplicitProject(
  explicitProject: string | undefined,
): string | undefined {
  return explicitProject === undefined || explicitProject.length === 0
    ? undefined
    : explicitProject;
}

/**
 * Resolve every implicit project whose files can be delivered below base.
 *
 * One pass, because it proves nothing alone. The candidates, their existence,
 * the config texts and the selected projects all enter the observation, and
 * {@link computeProjectFingerprint} requires two equal ones. Policies,
 * references and config texts come from one reading of each config
 * (samchon/ttsc#2558).
 */
function fingerprintProjectViews(props: {
  compilerOptions?: Record<string, unknown>;
  explicitProject?: string;
  projectDiscoveryFilesystem?: TtscProjectTreeDiscoveryFilesystem;
  projectRoot?: string;
  readConfigText?: (file: string) => string;

  /** Delivered project configs an earlier static key did not walk. */
  recordedProjects: readonly string[];
}): TtscMetroFingerprintProjectMap {
  const readText =
    props.readConfigText ?? ((file: string) => fs.readFileSync(file, "utf8"));
  const configs = new TsconfigReadTransaction(undefined, readText);
  const primary = resolveProjectView({ ...props, configs });
  if (primary.explicitProject !== undefined) {
    return {
      discoveryInputs: [primary.tsconfig],
      projects: [withConfigSources(primary, configs, readText)],
    };
  }
  const map = findProjectTsconfigs(
    primary.base,
    props.projectDiscoveryFilesystem,
  );
  if (!map.complete) {
    throw new Error(
      "Unable to enumerate Metro's implicit TypeScript projects.",
    );
  }
  const view = (tsconfig: string): TtscMetroFingerprintProjectView =>
    withConfigSources(
      createProjectView({
        base: primary.base,
        compilerOptions: props.compilerOptions,
        explicitProject: undefined,
        policy: readProjectMembershipPolicy(tsconfig, configs),
        tsconfig,
      }),
      configs,
      readText,
    );
  const projects = [withConfigSources(primary, configs, readText)];
  const seenProjects = new Set<string>([snapshotPathKey(primary.tsconfig)]);
  for (const tsconfig of map.files) {
    const resolved = path.resolve(tsconfig);
    const key = snapshotPathKey(resolved);
    if (seenProjects.has(key)) {
      continue;
    }
    seenProjects.add(key);
    projects.push(view(resolved));
  }
  // A solution config routes its files to the projects it references, and the
  // worker compiles those (samchon/ttsc#1397), so their configs and inputs
  // key the cache as well. The solution's own snapshot covers its list.
  for (const referenced of searchedReferencedProjects(
    projects.map((project) => project.tsconfig),
    (config) => ({ references: readTsconfigReferences(config, configs) }),
  )) {
    const key = snapshotPathKey(referenced);
    if (!fs.existsSync(referenced) || seenProjects.has(key)) {
      continue;
    }
    seenProjects.add(key);
    projects.push(view(referenced));
  }
  // A worker compiles every delivered file under its nearest config, wherever
  // that lies, and the compiler does not report the include expansion that
  // selects root files. A config recorded that way is walked here like one
  // below the base; a missing one keys only its absence (samchon/ttsc#2144).
  for (const recorded of props.recordedProjects) {
    const key = snapshotPathKey(recorded);
    if (seenProjects.has(key) || !fs.existsSync(recorded)) {
      continue;
    }
    seenProjects.add(key);
    projects.push(view(recorded));
  }
  const routedRoots = projects.map((project) => project.roots[0]!);
  // A project beside the base, referenced or recorded, also walks the base
  // under its own policy, so its first root is the base. It routes no file
  // below the base, so it must not carve the base out of an enclosing
  // project's walk, as it did out of an ancestor primary's (samchon/ttsc#2144).
  const routing = projects.map(
    (project, index) =>
      index === 0 ||
      pathIsWithin(path.dirname(path.resolve(project.tsconfig)), primary.base),
  );
  return {
    // `findProjectTsconfigs` covers candidates at and below Metro's base. The
    // primary nearest-config search can also cross above that base to a
    // monorepo config, and every rejected candidate on that ancestor path is
    // just as capable of changing the selected project. The two observations
    // of a key compare both sets, so a config that comes or goes between them
    // withdraws the key.
    discoveryInputs: [
      ...new Set([
        ...primary.discoveryInputs.map((input) => input.file),
        ...map.candidates,
        ...props.recordedProjects,
      ]),
    ].sort(),
    projects: projects.map((project, index) => {
      const root = routedRoots[index]!;
      const nestedRoots = routedRoots.filter(
        (candidate, candidateIndex) =>
          candidateIndex !== index &&
          routing[candidateIndex] === true &&
          !samePath(candidate, root) &&
          pathIsWithin(candidate, root),
      );
      return nestedRoots.length === 0
        ? project
        : {
            ...project,
            walkPolicy: {
              ...project.policy,
              excludedDirectories: [
                ...project.policy.excludedDirectories,
                ...nestedRoots,
              ],
            },
          };
    }),
  };
}

/**
 * Attach the complete config graph behind one project's policy.
 *
 * The reading gives no text for a base that no `extends` candidate resolves to,
 * or for a config that does not parse. Both are states of the project like any
 * other, so the key names them: one by its absence, the other by its text. One
 * broken config below the root would otherwise cost every module its cache at
 * every start (samchon/ttsc#2922).
 */
function withConfigSources(
  project: TtscMetroProjectView,
  configs: TsconfigReadTransaction,
  readConfigText: (file: string) => string,
): TtscMetroFingerprintProjectView {
  return {
    ...project,
    configSources: readTsconfigSourceSnapshot(project.tsconfig, configs).map(
      (source) =>
        source.contents === null
          ? { ...source, contents: textOrAbsence(source.path, readConfigText) }
          : source,
    ),
  };
}

/** A path's text, or `null` when no file lies there. Any other failure throws. */
function textOrAbsence(
  file: string,
  readConfigText: (file: string) => string,
): string | null {
  try {
    return readConfigText(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // A directory can hold the name of a candidate and is no config.
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR")
      return null;
    throw error;
  }
}

/** Equality of resolved lexical spellings, preserving distinct native names. */
function samePath(left: string, right: string): boolean {
  return snapshotPathKey(left) === snapshotPathKey(right);
}

/** Whether one resolved path lies at or below another. */
function pathIsWithin(child: string, parent: string): boolean {
  const childKey = snapshotPathKey(child);
  const parentKey = snapshotPathKey(parent);
  return (
    childKey === parentKey ||
    childKey.startsWith(
      parentKey.endsWith(path.sep) ? parentKey : `${parentKey}${path.sep}`,
    )
  );
}

/**
 * Compute the fingerprint `getCacheKey` folds into Metro's static transformer
 * key. Never throws: any failure degrades to a nonce, which soundly disables
 * cross-run cache reuse for this run instead of serving stale output.
 *
 * A successful call makes two equal observations of everything the key hashes,
 * once per Metro run and not once per delivered module. An observation reads
 * config text, names and native identities only; the contents of the sources
 * and the recorded inputs of a module belong to the evidence of its result. The
 * run baseline names the projects the key walked, which is all a worker asks of
 * it.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The shared project walker and policy APIs supply real config, membership
 *   and identity observations. Two complete observations must agree before Node
 *   sha256 publishes the key and immutable run baseline. Missing, incomplete or
 *   changing state yields randomBytes nonce, a required withdrawal of reuse
 *   rather than a successful stale fallback. Injected discovery changes
 *   observation only, not production results.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entry point compares two observations and publishes their baseline;
 *   observeProjectFingerprint owns collecting the complete input universe.
 *   Nonreusable state has one nonce exit rather than partial-success keys.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Two observations follow the directory walk and config graph: one identity
 *   per admitted file and no source or recorded input read. Overlapping lexical
 *   project walks are excluded by routed roots. An observation reads each
 *   config once, whatever the number of projects that extend or reference it.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The key shares the project-wide prefix for equal config contents, root
 *   membership, identities and snapshot epoch; per-result evidence later
 *   validates each module's source, recorded input, environment and volatility
 *   facts. Unstable observations take a fresh nonce. A run baseline must be
 *   immutable before workers can claim its coverage.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Observation maps are local to key computation and are released on return.
 *   The persisted run baseline is owned by snapshot preparation, which sweeps
 *   old baselines. It holds one path per walked project and no open handle.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Decision values come from the documented inputs and product protocol
 *   rather than expected test answers. No compensating path is introduced to
 *   make a known example pass.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node paths/fs preserve native roots and physical identities, including
 *   symlink-aware discovery. Sorted key representation is deterministic; file
 *   bytes and host predicates remain inputs. Filesystem failure withdraws
 *   reuse consistently instead of becoming an OS-specific successful key.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains hex digest versus nonce, repeated observation,
 *   private baseline publication and failure policy. Checked against the
 *   documentation skill: separate paragraphs state the contract and why its
 *   nonobvious boundary matters; field comments retain their own useful
 *   facts.
 */
export function computeProjectFingerprint(props: {
  compilerOptions?: Record<string, unknown>;
  explicitProject?: string;

  /** Test seam for proving that incomplete implicit enumeration fails closed. */
  projectDiscoveryFilesystem?: TtscProjectTreeDiscoveryFilesystem;

  projectRoot?: string;
  inputFilesystem?: TtscTransformFilesystemOperations;

  /** Reads one config's UTF-8 text, or throws; the disk when omitted. */
  readConfigText?: (file: string) => string;

  /** Private identity transported from `withTtsc` to this Metro run. */
  runId?: string;
}): string {
  try {
    const base = resolveFingerprintBase(props.projectRoot);
    const before = observeProjectFingerprint(props);
    const after = observeProjectFingerprint(props);
    if (stableStringify(before) !== stableStringify(after)) {
      throw new Error("Metro's project fingerprint changed while observed.");
    }
    if (props.runId !== undefined) {
      writeKeyBaseline(base, props.runId, after.projects);
    }
    const hash = createHash("sha256");
    hash.update(stableStringify(after.fingerprint));
    return hash.digest("hex");
  } catch {
    return nonce();
  }
}

/** One coherent static-key observation and the paths it proves. */
interface ProjectFingerprintObservation {
  fingerprint: unknown;
  inputs: Record<string, TtscWatchInputFileBaseline>;
  projects: string[];
}

/** Build the complete value hashed by one static key. */
function observeProjectFingerprint(props: {
  compilerOptions?: Record<string, unknown>;
  explicitProject?: string;
  projectDiscoveryFilesystem?: TtscProjectTreeDiscoveryFilesystem;
  projectRoot?: string;
  inputFilesystem?: TtscTransformFilesystemOperations;
  readConfigText?: (file: string) => string;
}): ProjectFingerprintObservation {
  const base = resolveFingerprintBase(props.projectRoot);
  const snapshot = readSnapshotState(base);
  if (snapshot === undefined) {
    throw new Error("Metro's delivered-project snapshot is not reusable.");
  }
  // Judge the fingerprint's walk by the same configuration the compile does.
  // The caller overlay reaches this walk and the worker through the same
  // serialized options, so neither side can silently describe another program.
  const projectMap = fingerprintProjectViews({
    ...props,
    recordedProjects: snapshot.projects,
  });
  const observation = createWatchInputObservation(props.inputFilesystem);
  const inputs: Record<string, TtscWatchInputFileBaseline> = {};
  const configSources = new Map<
    string,
    { contents: string | null; identity: string }
  >();
  // Only the projection this key consumes. stableStringify sorts its keys, and
  // the two observations compare it together with `inputs` (#2187).
  const projectFingerprints: Array<{
    root: string;
    tsconfig: string;
    membership: Record<string, string>;
  }> = [];
  for (const candidate of projectMap.discoveryInputs) {
    addFilePredicateInput(inputs, candidate, observation.candidate(candidate));
  }
  for (const project of projectMap.projects) {
    for (const source of project.configSources) {
      // Projects that share a config also share its one reading.
      if (configSources.has(source.path)) continue;
      const baseline = addFilePredicateInput(
        inputs,
        source.path,
        observation.candidate(source.path),
      );
      configSources.set(source.path, {
        contents: source.contents,
        identity: baseline.identity,
      });
    }
    for (const root of project.roots) {
      const walked = walkProjectInputs(
        root,
        observation.filesystem,
        project.walkPolicy,
      );
      if (!walked.complete) {
        throw new Error("Unable to read a complete Metro project walk.");
      }
      const membership: Record<string, string> = Object.create(null);
      for (const file of walked.files) {
        // The listing itself proved a regular file, so its name and native
        // identity are all the key needs of it.
        membership[path.relative(root, file)] = addFilePredicateInput(
          inputs,
          file,
          {
            fileExists: true,
            identity: observation.identities.resolve(file).key,
          },
        ).identity;
      }
      projectFingerprints.push({
        root,
        tsconfig: project.tsconfig,
        membership,
      });
    }
  }
  const sortedConfigSources = [...configSources].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    fingerprint: {
      configSources: sortedConfigSources,
      projects: projectFingerprints,
      snapshot: { id: snapshot.id },
    },
    inputs,
    projects: [
      ...new Set(
        projectMap.projects.map((project) => snapshotPathKey(project.tsconfig)),
      ),
    ].sort(),
  };
}

/**
 * True iff `values` is strictly sorted in UTF-16 code-unit order (unique &
 * sorted).
 */
function isStrictlySortedStrings(values: readonly string[]): boolean {
  for (let i = 1; i < values.length; i++) {
    if (!(values[i - 1]! < values[i]!)) return false;
  }
  return true;
}

/**
 * Add a path the key covers by name: a candidate of the project-map traversal,
 * a config source or an admitted project file. Two owners of one path must have
 * seen the same state of it.
 */
function addFilePredicateInput(
  inputs: Record<string, TtscWatchInputFileBaseline>,
  file: string,
  observed: TtscWatchInputFileBaseline,
): TtscWatchInputFileBaseline {
  const key = snapshotPathKey(file);
  const existing = inputs[key];
  if (
    existing !== undefined &&
    (existing.identity !== observed.identity ||
      existing.fileExists !== observed.fileExists)
  ) {
    throw new Error("A Metro project candidate changed while observed.");
  }
  return (inputs[key] = existing ?? observed);
}

/**
 * A value no other run can reproduce. Folding it means this run's cache entries
 * are written but never reused by later runs, and this run reuses nothing from
 * earlier ones — the sound fallback whenever the observed state is unknown or
 * incomplete.
 */
function nonce(): string {
  return `nonce:${randomBytes(32).toString("hex")}`;
}

/**
 * Prepare the snapshot for a new run. Called from `withTtsc` before any worker
 * exists: creates the main snapshot (fresh epoch id) when missing or corrupt,
 * compacts leftover worker files into it, and sweeps unparseable worker files
 * plus crash-leftover temp files. Concurrent config processes are serialized; a
 * contender takes a non-reusable run token instead of racing the mutable main
 * rewrite. An unparseable worker file's recordings are unrecoverable, so its
 * removal mints a fresh epoch id — every key that might have depended on the
 * lost recordings is soundly orphaned, and later runs stabilize instead of
 * degrading to a nonce forever. A failed rewrite leaves a recovery document
 * outside the snapshot directory and returns a non-reusable run token. The
 * token crosses bundle and process boundaries, so `getCacheKey` degrades to a
 * nonce even when neither snapshot location can persist the failure and an old
 * main later reappears.
 *
 * Compaction reads the accumulated worker and recovery documents and unions
 * their recorded paths. Workers have unique names; completed observations are
 * published before removal. Locked claimed files remain until a later retry.
 * Old temporary files, run baselines and dead-owner election directories are
 * swept by age. The main snapshot of a Metro run holds the delivered projects
 * outside its walk: every one whose config exists, because dropping it would
 * move the key of an unchanged project, and at most {@link ABSENT_PROJECT_LIMIT}
 * whose config is gone. More absent ones are all dropped under a new epoch, so
 * one that returns with other root files reaches no result stored before
 * (samchon/ttsc#2680). A main file of another format version is replaced by an
 * empty one under a new epoch, so a list that an earlier version kept leaves
 * the disk at the first start (samchon/ttsc#3627).
 *
 * `operations` is the write boundary of the compaction; the default writes
 * through `node:fs`, and a test passes its own to record the directory after
 * each change a concurrent reader could meet.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Node filesystem APIs atomically publish complete snapshot documents and a
 *   token-owned compaction lock. Worker claims are merged before deletion;
 *   retained claims are identified in the main document to prevent replay.
 *   Definite dead-PID recovery preserves an election record; contention or
 *   failed persistence returns a private nonreusable token.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Preparation owns one lock-protected main rewrite. Helpers separate worker
 *   claims, document parsing, atomic publication and recovery storage, so
 *   concurrent readers can use the same persisted protocol.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Sets union recorded paths in time proportional to document paths, then
 *   sorting gives deterministic output. Each claimed worker is merged once;
 *   readdir and document parsing remain necessary to find pending publishers.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The main document records claimed worker names before removal, preventing
 *   locked files from replaying completed compaction. The epoch survives only
 *   trusted observations; corrupt or lost evidence rotates it.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Preparation owns its compaction lock and retires it in finally. Claimed
 *   workers and recovery files are removed after publication; failed removals
 *   stay represented for retry. Temporary files, unpublished, retired and
 *   recovered lock directories and baselines have age sweeps. Recorded projects
 *   are bounded by the configs that exist and a fixed number of absent ones;
 *   dropping those rotates the epoch, so no evidence is erased under a key.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Retries serve locked-file/recovery contracts rather than masking an
 *   uncorrected successful-state assumption.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node join, mkdir, rename and rm implement native cache paths.
 *   Windows-locked files remain represented for a later removal attempt; only
 *   a definite process-query absence or a day permits lock recovery. No shell
 *   process checks or patched fs methods are used.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains new-run preparation, contention, epoch
 *   rotation, recovery storage and nonreusable tokens. Checked against the
 *   documentation skill: separate paragraphs state the contract and why its
 *   nonobvious boundary matters; field comments retain their own useful
 *   facts.
 */
export function prepareSnapshot(
  projectRoot: string | undefined,
  operations: SnapshotWriteOperations = fs,
): string {
  const base = resolveFingerprintBase(projectRoot);
  const runId = randomBytes(16).toString("hex");
  let reusable = true;
  let pending: SnapshotDocument = { projects: [], version: SNAPSHOT_VERSION };
  let compactionLock: SnapshotCompactionLock | undefined;
  try {
    // A nonexistent base can never be a working Metro setup (Metro verifies
    // the project root exists), so preparing a snapshot there would only
    // materialize directory trees at arbitrary paths.
    if (!fs.existsSync(base)) {
      return runId;
    }
    const directory = snapshotDirectory(base);
    operations.mkdirSync(directory, { recursive: true });
    const held = acquireSnapshotCompactionLock(directory, operations);
    compactionLock = held;
    if (held === undefined) {
      // Another Metro config process is already rewriting the mutable main
      // snapshot. It owns all pending worker documents, while this run takes a
      // private nonce and therefore cannot reuse or publish under a stale key.
      return `${NON_REUSABLE_RUN_PREFIX}${runId}`;
    }
    // Read the worker files strictly before the main file (see the module doc
    // comment). The lock keeps another compactor from claiming or deleting a
    // file during these reads, and a vanished name still forces a fresh listing.
    claimWorkerFiles(directory, operations);
    const recovery = readUnhealthySnapshots(base);
    const workers = readWorkerFiles(directory);
    if (!recovery.readable || !workers.readable) {
      throw new Error("Unable to enumerate Metro snapshot state.");
    }
    const main = readMainDocument(directory);
    const projects = new Set(main?.projects ?? []);
    for (const entry of [
      ...recovery.entries,
      ...uncompactedWorkerEntries(workers, main),
    ]) {
      for (const project of entry.projects) projects.add(project);
    }
    // Every claimed file present is recorded before any is removed, so one
    // whose removal fails, or a compactor that stops between the two, leaves a
    // file the next compaction knows it already merged.
    const compacted = workers.paths
      .filter(isClaimedWorkerSnapshot)
      .map((file) => path.basename(file))
      .sort();
    // A key walks a recorded project only while its config exists, so an absent
    // one adds nothing to a key. It may still return with other root files, and
    // a result stored before that names none of them. Forgetting it therefore
    // takes a new epoch. That costs this start nothing: more absent ones than
    // last time means a project left the key, which moved anyway.
    const absent = [...projects].filter((project) => !fs.existsSync(project));
    const forgetting = absent.length > ABSENT_PROJECT_LIMIT;
    if (forgetting) for (const project of absent) projects.delete(project);
    const recovering =
      forgetting ||
      unhealthySnapshots.has(base) ||
      recovery.paths.length !== 0 ||
      recovery.corruptPaths.length !== 0;
    pending = {
      ...(compacted.length !== 0 ? { compacted } : {}),
      id:
        !recovering && workers.corruptPaths.length === 0
          ? (main?.id ?? randomBytes(16).toString("hex"))
          : randomBytes(16).toString("hex"),
      projects: [...projects].sort(),
      version: SNAPSHOT_VERSION,
    };
    held.publish(path.join(directory, MAIN_SNAPSHOT), pending);
    for (const file of [
      ...workers.paths.filter(isClaimedWorkerSnapshot),
      ...workers.corruptPaths.filter(isClaimedWorkerSnapshot),
      ...recovery.paths,
      ...recovery.corruptPaths,
      ...listSnapshotLeftovers(directory),
      ...listExpiredKeyBaselines(directory),
    ]) {
      held.assert();
      try {
        operations.rmSync(file, { force: true, recursive: true });
      } catch {
        // A locked file stays for a later compaction. The main snapshot names
        // claimed workers it merged, so readers do not replay them.
      }
    }
    const remainingRecovery = readUnhealthySnapshots(base);
    if (
      remainingRecovery.readable &&
      remainingRecovery.paths.length === 0 &&
      remainingRecovery.corruptPaths.length === 0
    ) {
      unhealthySnapshots.delete(base);
    }
  } catch {
    reusable = false;
    try {
      persistUnhealthySnapshot(base, pending);
    } catch {
      // The returned token carries the failure when neither on-disk location
      // can. No consumer may turn that token into a reusable cache key.
    }
  } finally {
    if (compactionLock !== undefined) {
      try {
        compactionLock.release();
      } catch {
        reusable = false;
        try {
          persistUnhealthySnapshot(base, pending);
        } catch {
          // The returned non-reusable token remains the final safety boundary.
        }
      }
    }
  }
  return reusable ? runId : `${NON_REUSABLE_RUN_PREFIX}${runId}`;
}

/** The compaction lock while its holder rewrites the main snapshot. */
interface SnapshotCompactionLock {
  /**
   * Throw once another process took the lock. A holder that slept calls it
   * directly before each file it removes. A takeover between the call and that
   * one removal does no harm: the names of merged files are unique, and what
   * they recorded is in the successor's document or in what this holder keeps.
   */
  assert: () => void;

  /**
   * Replace `file` with `document`, or throw when the lock is no longer this
   * holder's. The document is written inside the lock directory and renamed
   * from there. Losing the lock moves that directory away, so a holder that
   * slept until then has nothing left to rename.
   */
  publish: (file: string, document: SnapshotDocument) => void;

  /** Retire the lock, or throw when it is no longer this holder's. */
  release: () => void;
}

/**
 * Acquire the process-shared lock for the mutable main snapshot.
 *
 * A complete owner directory is published atomically, and no process waits
 * while holding a reusable run identity. A contending process therefore
 * degrades immediately to a nonce. The owner retires the directory atomically
 * after every success or failure path has persisted its verdict.
 *
 * A lock is reaped as soon as its recorded owner is gone (`ProcessOwner.gone`),
 * and otherwise once it is a day old, long after any compaction. Three owners
 * cannot be judged by asking: one whose process table lies elsewhere, because
 * two containers can share the volume (samchon/ttsc#2521), one whose process id
 * now belongs to a live process, where the system does not tell when a process
 * started, and one whose record a power loss damaged (samchon/ttsc#2645). An
 * owner that still wakes up after a day finds its lock lost before it replaces
 * the main snapshot or removes a file, keeps what it merged in a recovery
 * document and reports its run as non-reusable.
 *
 * Until a lock is reaped, every run that meets it takes a nonce key, and
 * readers treat it as unsettled state.
 */
function acquireSnapshotCompactionLock(
  directory: string,
  operations: SnapshotWriteOperations,
): SnapshotCompactionLock | undefined {
  const lock = path.join(directory, SNAPSHOT_COMPACTION_LOCK);
  const token = randomBytes(16).toString("hex");
  const candidate = path.join(
    directory,
    `${SNAPSHOT_COMPACTION_PREFIX}${process.pid.toString(36)}-${token}`,
  );
  let candidateCreated = false;
  try {
    operations.mkdirSync(candidate);
    candidateCreated = true;
    operations.writeFileSync(
      path.join(candidate, SNAPSHOT_COMPACTION_OWNER),
      JSON.stringify({ owner: ProcessOwner.name(), token }),
      "utf8",
    );
    if (fs.existsSync(lock)) {
      reapDeadSnapshotCompactionLock(lock);
      return undefined;
    }
    operations.renameSync(candidate, lock);
    candidateCreated = false;
  } catch (error) {
    if (fs.existsSync(lock)) {
      reapDeadSnapshotCompactionLock(lock);
      return undefined;
    }
    throw error;
  } finally {
    if (candidateCreated) {
      operations.rmSync(candidate, { force: true, recursive: true });
    }
  }
  const assert = (): void => {
    if (readSnapshotCompactionOwner(lock)?.token !== token) {
      throw new Error("Metro snapshot compaction lock ownership changed.");
    }
  };
  return {
    assert,
    publish: (file, document) =>
      writeSnapshotDocument(file, document, operations, {
        temp: path.join(lock, pendingSnapshotName(token)),
        // A lock lost before the write leaves the document in the directory of
        // the successor, where only this check stops the rename.
        permit: assert,
      }),
    release: () => {
      assert();
      const retired = path.join(
        directory,
        `${SNAPSHOT_COMPACTION_PREFIX}released-${token}`,
      );
      operations.renameSync(lock, retired);
      try {
        operations.rmSync(retired, { force: true, recursive: true });
      } catch {
        // A retired owner cannot block or be confused with the fixed lock name.
      }
    },
  };
}

/** The name of a holder's unpublished document inside its lock directory. */
function pendingSnapshotName(token: string): string {
  return `main-${token}.json`;
}

/**
 * Read a complete lock owner; malformed state remains a conservative lock. An
 * earlier version recorded the pid alone, which is a valid owner name too.
 */
function readSnapshotCompactionOwner(
  lock: string,
): { owner: string; token: string } | undefined {
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(path.join(lock, SNAPSHOT_COMPACTION_OWNER), "utf8"),
    );
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return undefined;
    }
    const record = value as Record<string, unknown>;
    const owner =
      typeof record.pid === "number" ? String(record.pid) : record.owner;
    return typeof owner === "string" &&
      typeof record.token === "string" &&
      /^[a-f0-9]{32}$/.test(record.token)
      ? { owner, token: record.token }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Remove a lock whose recorded owner is gone, or that is a day old.
 *
 * The dead owner's random token also names its quarantine, and the lock's own
 * identity does where no owner can be read. At most one contender can move the
 * fixed lock there. The quarantine remains for a day as a tiny election record,
 * so a delayed contender cannot move a newer owner's lock after the first
 * contender has recovered the fixed name. A document the owner left unpublished
 * is removed from it.
 */
function reapDeadSnapshotCompactionLock(lock: string): void {
  try {
    const record = readSnapshotCompactionOwner(lock);
    const stats = fs.lstatSync(lock, { bigint: true });
    if (
      Number(stats.mtimeMs) >= Date.now() - SNAPSHOT_LEFTOVER_AGE_MS &&
      (record === undefined || !ProcessOwner.gone(record.owner))
    )
      return;
    const quarantine = path.join(
      path.dirname(lock),
      `${SNAPSHOT_COMPACTION_PREFIX}stale-${record?.token ?? `${stats.ino}-${stats.mtimeNs}`}`,
    );
    fs.renameSync(lock, quarantine);
    // The rename keeps the lock's own time, and the record's day starts now.
    const now = new Date();
    fs.utimesSync(quarantine, now, now);
    if (record !== undefined)
      fs.rmSync(path.join(quarantine, pendingSnapshotName(record.token)), {
        force: true,
      });
  } catch {
    // Another contender recovered this lock, it changed after the read, or the
    // document is locked and stays in the quarantine.
  }
}

/**
 * What killed processes left, swept at compaction: temp files of the atomic
 * writer, those of recovery documents in the parent directory, and lock
 * directories that were never published, already retired or recovered. Only
 * entries older than a day qualify: a young one may belong to a live process in
 * a concurrently running Metro instance, and deleting its temp file mid-write
 * would silently drop its recordings.
 */
function listSnapshotLeftovers(directory: string): string[] {
  const horizon = Date.now() - SNAPSHOT_LEFTOVER_AGE_MS;
  const list = (
    parent: string,
    selects: (name: string) => boolean,
  ): string[] => {
    let names: string[];
    try {
      names = fs.readdirSync(parent);
    } catch {
      return [];
    }
    return names
      .filter(selects)
      .map((name) => path.join(parent, name))
      .filter((file) => {
        try {
          return fs.lstatSync(file).mtimeMs < horizon;
        } catch {
          return false;
        }
      });
  };
  return [
    ...list(
      directory,
      (name) =>
        name.endsWith(".tmp") || name.startsWith(SNAPSHOT_COMPACTION_PREFIX),
    ),
    ...list(
      path.dirname(directory),
      (name) =>
        name.startsWith(UNHEALTHY_SNAPSHOT_PREFIX) && name.endsWith(".tmp"),
    ),
  ];
}

/** Old run baselines that cannot belong to an ordinary live Metro session. */
function listExpiredKeyBaselines(directory: string): string[] {
  const horizon = Date.now() - 7 * 24 * 60 * 60 * 1000;
  try {
    return fs
      .readdirSync(directory)
      .filter(
        (name) =>
          name.startsWith(KEY_BASELINE_PREFIX) && name.endsWith(".json"),
      )
      .map((name) => path.join(directory, name))
      .filter((file) => {
        try {
          return fs.statSync(file).mtimeMs < horizon;
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

/**
 * Read the unioned snapshot state, or `undefined` when the main snapshot is
 * missing, any snapshot file is corrupt (a torn or foreign write means the
 * recorded set cannot be trusted, so the caller degrades to a nonce), or a
 * concurrent compaction keeps renaming worker files so the listing never
 * settles or a compaction lock stays held.
 *
 * `operations` is the read boundary (existence, listing, file text and the
 * pause between passes); the default reads the real filesystem, and a test
 * passes its own to interleave a compaction with a listing. A pass is retried
 * at most {@link SNAPSHOT_LISTING_ATTEMPTS} (8) times with a 5 ms pause between
 * passes, so a held lock costs a call at most about 40 ms before the state is
 * reported untrusted; the retry is bounded and holds no resource between
 * passes.
 *
 * The result contains the epoch identity and the sorted absolute paths of the
 * recorded projects. It does not look at the projects themselves; the
 * fingerprint operation walks them. Reading costs the number and size of
 * outstanding documents plus their unioned paths.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Strict snapshot parsing and Set union read worker documents before the
 *   main publication, retaining every recorded project without replaying
 *   already compacted claims. This is the owned persisted protocol, not a
 *   separate compiler dependency model.
 *   A pass is accepted only when no compaction lock existed before or after
 *   it and the main file is unchanged, because a listing concurrent with a
 *   rename can return the renamed entry under neither name.
 *   The read boundary is an optional parameter, so the interleaving can be
 *   driven deterministically while production reads the real filesystem.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This reader validates persisted documents and unions their paths without
 *   walking a project. The fingerprint owner handles live validation;
 *   both reader and compactor share uncompacted-worker classification.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Reading costs document bytes plus Set insertion and final path sorting.
 *   The compacted-name Set avoids replay and avoids a linear search per worker.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This read must observe new worker publications; it coordinates no cache
 *   between calls. Cross-run reuse belongs to computeProjectFingerprint.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   Returned snapshot data transfers to the caller. This reader retains no
 *   state or handle after synchronous reads finish.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Unknown, corrupt or recovery-pending state returns undefined, never an
 *   invented complete empty set.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node path and fs read native snapshot locations. Locked or unreadable
 *   directory/documents invalidate the proof on all supported OSes; sorted
 *   lexical paths remain values, not shell arguments.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains unioned snapshot fields, read ordering and the
 *   undefined result for untrusted state. Checked against the documentation
 *   skill: separate paragraphs state the contract and why its nonobvious
 *   boundary matters; field comments retain their own useful facts.
 */
export function readSnapshotState(
  base: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotState | undefined {
  const directory = snapshotDirectory(base);
  const lock = path.join(directory, SNAPSHOT_COMPACTION_LOCK);
  // A directory listing taken while another process renames entries of that
  // same directory is not guaranteed to return each renamed entry once: POSIX
  // leaves it unspecified and NTFS orders entries by name, so a claimed worker
  // file can appear under neither name, with its projects not yet in the main
  // file. A compaction holds the lock from its first claim until after it
  // publishes the main file, so a pass counts only when no lock existed before
  // or after it and the main file read the same on both sides. A compaction
  // wholly inside the pass still changes the main file it publishes.
  for (let attempt = 0; attempt < SNAPSHOT_LISTING_ATTEMPTS; ++attempt) {
    if (!operations.existsSync(lock)) {
      const before = readMainText(directory, operations);
      const state = readSnapshotStateOnce(base, operations);
      if (
        !operations.existsSync(lock) &&
        readMainText(directory, operations) === before
      ) {
        return state;
      }
    }
    operations.pause(SNAPSHOT_PAUSE_MS);
  }
  return undefined;
}

/** The main snapshot's text, or `undefined` when it cannot be read. */
function readMainText(
  directory: string,
  operations: SnapshotReadOperations,
): string | undefined {
  try {
    return operations.readFileSync(path.join(directory, MAIN_SNAPSHOT), "utf8");
  } catch {
    return undefined;
  }
}

function readSnapshotStateOnce(
  base: string,
  operations: SnapshotReadOperations,
): SnapshotState | undefined {
  if (unhealthySnapshots.has(base)) {
    return undefined;
  }
  const recovery = readUnhealthySnapshots(base, operations);
  if (
    !recovery.readable ||
    recovery.paths.length !== 0 ||
    recovery.corruptPaths.length !== 0
  ) {
    return undefined;
  }
  const directory = snapshotDirectory(base);
  // Worker files strictly before the main file — see the module doc comment.
  const workers = readWorkerFiles(directory, operations);
  if (!workers.readable || workers.corruptPaths.length !== 0) {
    return undefined;
  }
  const main = readMainDocument(directory, operations);
  if (main === undefined || typeof main.id !== "string") {
    return undefined;
  }
  const projects = new Set(main.projects);
  for (const entry of uncompactedWorkerEntries(workers, main)) {
    for (const project of entry.projects) projects.add(project);
  }
  return { id: main.id, projects: [...projects].sort() };
}

/**
 * Recorder held by each Metro worker. It persists the delivered projects its
 * run's key did not walk, so the next key walks them (samchon/ttsc#2680).
 * Everything else a delivery depends on stays with its result: the inputs, the
 * environment reads and the volatility travel in the evidence that the wrapped
 * cache stores verify (samchon/ttsc#2138).
 *
 * `runId` selects the baseline that names the walked projects. Without a run
 * identity, or with a baseline that cannot be read, no walk is proven and every
 * delivered project is recorded.
 *
 * The recorder keeps one path per project it delivers for the lifetime of its
 * worker. A new project publishes the whole set once and a known one writes
 * nothing. A failed write remains dirty for retry and tries recovery storage.
 * If both stores fail, a reusable run throws rather than publishing output
 * backed by a lost record.
 *
 * `operations` is the write boundary of both stores; the default writes through
 * `node:fs`.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The immutable run baseline of the main process says which projects the key
 *   walked, and the recorder persists the others. One cumulative atomic
 *   document holds them, with recovery storage and AggregateError when a
 *   reusable run cannot persist either record.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One worker closure owns one set of projects per base. flush owns
 *   durability, so the first write and its retry share one failure policy.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   A delivery costs two Set lookups. A new project serializes the recorded
 *   set, whose size is the number of unwalked projects.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Each base loads its immutable run baseline once and shares it across
 *   deliveries. A delivery of a known project writes nothing.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The worker owns the maps until termination, one path per project it
 *   delivers. Persisted files transfer to the next preparation's compactor. No
 *   native handle remains open.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   An unproven walk records the project instead of assuming that the key
 *   covers it.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node resolve/join and atomic rename use native paths; unique PID/random
 *   worker names separate publishers. Windows-locked claims remain readable
 *   until later compaction, and persistence failures follow the same reuse
 *   withdrawal contract. No foreign filesystem or process method is replaced.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains what is recorded and what is not, the role of the
 *   run baseline, the lifetime of the state and failure ownership.
 */
export function createSnapshotRecorder(
  runId?: string,
  operations: SnapshotWriteOperations = fs,
): {
  /**
   * Record the project of one delivery, resolved once per transform through
   * {@link resolveProjectView}.
   */
  record: (props: { project: TtscMetroProjectView }) => void;
} {
  const suffix = `${process.pid.toString(36)}-${randomBytes(6).toString("hex")}`;
  interface BaseState {
    /** Whether `projects` holds a path no store has accepted yet. */
    dirty: boolean;

    /** Delivered projects outside the key's walk, by absolute config path. */
    projects: Set<string>;

    /** Snapshot keys of the projects the run's key walked. */
    walked: ReadonlySet<string>;
  }
  const states = new Map<string, BaseState>();

  function stateFor(base: string): BaseState {
    let state = states.get(base);
    if (state === undefined) {
      state = {
        dirty: false,
        projects: new Set(),
        walked: new Set(
          runId === undefined ? [] : readKeyBaseline(base, runId)?.projects,
        ),
      };
      states.set(base, state);
    }
    return state;
  }

  function flush(base: string, state: BaseState): void {
    if (!state.dirty) {
      return;
    }
    const document: SnapshotDocument = {
      projects: [...state.projects].sort(),
      version: SNAPSHOT_VERSION,
    };
    try {
      const directory = snapshotDirectory(base);
      operations.mkdirSync(directory, { recursive: true });
      writeSnapshotDocument(
        path.join(directory, `${WORKER_SNAPSHOT_PREFIX}${suffix}.json`),
        document,
        operations,
      );
      // Cleared only on success so a transient write failure retries on the
      // next recording instead of silently dropping the observed state.
      state.dirty = false;
    } catch (snapshotError) {
      try {
        persistUnhealthySnapshot(base, document, operations);
      } catch (recoveryError) {
        // A reusable run id proves that the main process authorized a cache
        // key. The explicit nonce token is different: it guarantees that this
        // run's output cannot be reused, so losing its observation is safe.
        if (
          isReusableSnapshotRunId(runId) ||
          (runId === undefined && hasReadableMainSnapshot(base))
        ) {
          throw new AggregateError(
            [snapshotError, recoveryError],
            "Unable to persist a Metro snapshot observation or its recovery record.",
          );
        }
      }
    }
  }

  return {
    record({ project }) {
      const state = stateFor(project.base);
      const tsconfig = path.resolve(project.tsconfig);
      if (
        !state.projects.has(tsconfig) &&
        !state.walked.has(snapshotPathKey(tsconfig))
      ) {
        state.projects.add(tsconfig);
        state.dirty = true;
      }
      flush(project.base, state);
    },
  };
}

/**
 * Lexical spelling used by main and worker processes. Native name case stays
 * exact because an OS name cannot establish directory case sensitivity. A
 * differently spelled alias is recorded beside the project it names, but cannot
 * hide another one. Only the Windows volume root is case-normalized.
 */
function snapshotPathKey(file: string): string {
  return filesystemPathIdentityKey(path.resolve(file));
}

/** Persist which projects one run's static key walked. */
function writeKeyBaseline(
  base: string,
  runId: string,
  projects: string[],
): void {
  if (!isReusableSnapshotRunId(runId)) {
    throw new Error("Invalid Metro snapshot run identity.");
  }
  const file = path.join(
    snapshotDirectory(base),
    `${KEY_BASELINE_PREFIX}${runId}.json`,
  );
  if (fs.existsSync(file)) {
    const existing = readKeyBaseline(base, runId);
    if (
      existing === undefined ||
      stableStringify(existing.projects) !== stableStringify(projects)
    ) {
      throw new Error("A Metro run attempted to replace its key baseline.");
    }
    return;
  }
  writeSnapshotDocument(file, { projects, runId, version: SNAPSHOT_VERSION });
}

/** Read only the immutable baseline belonging to this worker's run. */
function readKeyBaseline(
  base: string,
  runId: string,
): KeyBaselineDocument | undefined {
  if (!isReusableSnapshotRunId(runId)) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(
      fs.readFileSync(
        path.join(
          snapshotDirectory(base),
          `${KEY_BASELINE_PREFIX}${runId}.json`,
        ),
        "utf8",
      ),
    );
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return undefined;
    }
    const document = value as Record<string, unknown>;
    // A list that is none throws here, and the catch refuses it as it refuses a
    // file that is no JSON.
    if (
      document.version !== SNAPSHOT_VERSION ||
      document.runId !== runId ||
      (document.projects as unknown[]).some(
        (entry) => typeof entry !== "string",
      ) ||
      !isStrictlySortedStrings(document.projects as string[])
    ) {
      return undefined;
    }
    return value as KeyBaselineDocument;
  } catch {
    return undefined;
  }
}

/** Whether a run token is allowed to authorize a reusable static key. */
function isReusableSnapshotRunId(runId: string | undefined): runId is string {
  return runId !== undefined && /^[a-f0-9]{32}$/.test(runId);
}

function snapshotDirectory(base: string): string {
  return path.join(base, ...SNAPSHOT_DIRECTORY);
}

function snapshotCacheDirectory(base: string): string {
  return path.dirname(snapshotDirectory(base));
}

function hasReadableMainSnapshot(base: string): boolean {
  const main = readMainDocument(snapshotDirectory(base));
  return main !== undefined && typeof main.id === "string";
}

/**
 * Persist a failed observation where a read-only snapshot directory cannot hide
 * it.
 */
function persistUnhealthySnapshot(
  base: string,
  document: SnapshotDocument,
  operations: SnapshotWriteOperations = fs,
): void {
  unhealthySnapshots.add(base);
  const directory = snapshotCacheDirectory(base);
  operations.mkdirSync(directory, { recursive: true });
  writeSnapshotDocument(
    path.join(
      directory,
      `${UNHEALTHY_SNAPSHOT_PREFIX}${process.pid.toString(36)}-${randomBytes(8).toString("hex")}.json`,
    ),
    document,
    operations,
  );
}

function readUnhealthySnapshots(
  base: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotDocuments {
  return readSnapshotFiles(
    snapshotCacheDirectory(base),
    UNHEALTHY_SNAPSHOT_PREFIX,
    operations,
  );
}

/**
 * Move each live worker document to a unique immutable name before reading it.
 * A concurrent worker publishes its next cumulative document at the original
 * name, so deleting the claimed copy after the main write can never erase a
 * newer observation. Claimed names still match the reader prefix, keeping the
 * worker-before-main visibility invariant during compaction.
 */
function claimWorkerFiles(
  directory: string,
  operations: SnapshotWriteOperations,
): void {
  let names: string[];
  try {
    names = fs.readdirSync(directory);
  } catch (error) {
    if (isMissingFileError(error)) {
      return;
    }
    throw error;
  }
  const claim = `${process.pid.toString(36)}-${randomBytes(6).toString("hex")}`;
  for (const name of names) {
    if (
      !name.startsWith(WORKER_SNAPSHOT_PREFIX) ||
      name.startsWith(CLAIMED_WORKER_SNAPSHOT_PREFIX) ||
      !name.endsWith(".json")
    ) {
      continue;
    }
    try {
      operations.renameSync(
        path.join(directory, name),
        path.join(
          directory,
          `${CLAIMED_WORKER_SNAPSHOT_PREFIX}${claim}-${name.slice(WORKER_SNAPSHOT_PREFIX.length)}`,
        ),
      );
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
  }
}

function isClaimedWorkerSnapshot(file: string): boolean {
  return path.basename(file).startsWith(CLAIMED_WORKER_SNAPSHOT_PREFIX);
}

/**
 * The worker observations the main snapshot does not hold yet: every worker
 * file except a claimed one it names as compacted, which a removal left
 * behind.
 */
function uncompactedWorkerEntries(
  workers: SnapshotDocuments,
  main: SnapshotDocument | undefined,
): SnapshotDocument[] {
  const compacted = new Set(main?.compacted ?? []);
  return workers.entries.filter(
    (_entry, index) => !compacted.has(path.basename(workers.paths[index]!)),
  );
}

/**
 * Read every worker snapshot file in `directory`. A file that disappears
 * mid-read was renamed by a compactor, so the directory is listed again and the
 * claimed copy is read under its new name; `readable` is false when the listing
 * never settles. A file that exists but does not parse is reported in
 * `corruptPaths` so readers can degrade to a nonce and the compactor can sweep
 * it.
 */
function readWorkerFiles(
  directory: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): {
  corruptPaths: string[];
  entries: SnapshotDocument[];
  paths: string[];
  readable: boolean;
} {
  return readSnapshotFiles(directory, WORKER_SNAPSHOT_PREFIX, operations);
}

function readSnapshotFiles(
  directory: string,
  prefix: string,
  operations: SnapshotReadOperations,
): SnapshotDocuments {
  // A name that vanishes between the listing and the read was renamed, not
  // necessarily merged: compaction claims a worker file under a new name well
  // before the merged main replaces the old one, so skipping the vanished name
  // would leave its projects in neither place the reader looks. List again until
  // one pass reads every name it listed. The claimed copy then appears under
  // its own name, and once the merged main is published and the claimed copy
  // removed the main read that follows holds its content.
  for (let attempt = 0; attempt < SNAPSHOT_LISTING_ATTEMPTS; ++attempt) {
    const documents = readSnapshotListing(directory, prefix, operations);
    if (documents !== undefined) {
      return documents;
    }
  }
  return { corruptPaths: [], entries: [], paths: [], readable: false };
}

/** One listing pass, or `undefined` when a listed name vanished before its read. */
function readSnapshotListing(
  directory: string,
  prefix: string,
  operations: SnapshotReadOperations,
): SnapshotDocuments | undefined {
  let names: string[];
  try {
    names = operations.readdirSync(directory);
  } catch (error) {
    return {
      corruptPaths: [],
      entries: [],
      paths: [],
      readable: isMissingFileError(error),
    };
  }
  const entries: SnapshotDocument[] = [];
  const paths: string[] = [];
  const corruptPaths: string[] = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) {
      continue;
    }
    const file = path.join(directory, name);
    let text: string;
    try {
      text = operations.readFileSync(file, "utf8");
    } catch (error) {
      if (isMissingFileError(error)) {
        return undefined;
      }
      corruptPaths.push(file);
      continue;
    }
    const parsed = parseSnapshotDocument(text);
    if (parsed === undefined) {
      corruptPaths.push(file);
      continue;
    }
    entries.push(parsed);
    paths.push(file);
  }
  return { corruptPaths, entries, paths, readable: true };
}

function isMissingFileError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function readMainDocument(
  directory: string,
  operations: SnapshotReadOperations = HOST_SNAPSHOT_READ_OPERATIONS,
): SnapshotDocument | undefined {
  let text: string;
  try {
    text = operations.readFileSync(path.join(directory, MAIN_SNAPSHOT), "utf8");
  } catch {
    return undefined;
  }
  return parseSnapshotDocument(text);
}

function parseSnapshotDocument(text: string): SnapshotDocument | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const document = value as Record<string, unknown>;
  const keys = Object.keys(document).sort();
  const expectedKeys = ["projects", "version"];
  for (const optional of ["compacted", "id"]) {
    if (Object.prototype.hasOwnProperty.call(document, optional)) {
      expectedKeys.push(optional);
    }
  }
  expectedKeys.sort();
  if (
    stableStringify(keys) !== stableStringify(expectedKeys) ||
    document.version !== SNAPSHOT_VERSION ||
    !Array.isArray(document.projects) ||
    document.projects.some(
      (entry) =>
        typeof entry !== "string" ||
        !(path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)),
    ) ||
    !isStrictlySortedStrings(document.projects as string[]) ||
    (document.id !== undefined &&
      (typeof document.id !== "string" ||
        !/^[a-f0-9]{32}$/.test(document.id))) ||
    (document.compacted !== undefined &&
      (!Array.isArray(document.compacted) ||
        document.compacted.length === 0 ||
        document.compacted.some(
          (entry) =>
            typeof entry !== "string" ||
            path.basename(entry) !== entry ||
            !isClaimedWorkerSnapshot(entry),
        ) ||
        new Set(document.compacted).size !== document.compacted.length))
  ) {
    return undefined;
  }
  return {
    ...(Array.isArray(document.compacted)
      ? { compacted: document.compacted as string[] }
      : {}),
    ...(typeof document.id === "string" ? { id: document.id } : {}),
    projects: document.projects as string[],
    version: SNAPSHOT_VERSION,
  };
}

/**
 * Write a snapshot document atomically (temp file, then rename). The temp file
 * has a unique name beside `file` unless `via` names another. `via.permit` runs
 * between the two steps and throws to keep the present document.
 */
function writeSnapshotDocument(
  file: string,
  document: SnapshotDocument | KeyBaselineDocument,
  operations: SnapshotWriteOperations = fs,
  via?: { temp: string; permit: () => void },
): void {
  const temp = via?.temp ?? `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    operations.writeFileSync(temp, JSON.stringify(document), "utf8");
    via?.permit();
    operations.renameSync(temp, file);
  } catch (error) {
    operations.rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Represent acyclic JSON-like records with recursively sorted keys for hashing.
 * Arrays preserve order and JSON primitives use JSON escaping. This is an
 * internal key representation, not JSON for interchange.
 *
 * Undefined uses an unquoted marker and sparse array slots use a separate
 * unquoted hole marker, preserving cardinality and the distinction from null
 * and literal strings. Non-finite numbers, functions, symbols, BigInt and
 * cyclic structures are unsupported and throw rather than supplying a key.
 * Shared with the transformer's option digest.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Recursive Object.entries sorting and JSON primitive escaping provide a
 *   stable internal key representation, not another transport parser. The
 *   undefined and hole markers cannot collide with quoted string values.
 *   Array.from visits each slot, preserving length and explicit absence.
 *   Unsupported primitive values fail instead of aliasing null or absence.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One recursive encoder owns array, record and primitive representations;
 *   sorted record entries keep ordering policy in that one boundary.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Each visited value is encoded once. Each record sorts its own keys in
 *   O(k log k), and encoding space follows output bytes plus recursion depth.
 *   Sorting is necessary for insertion-order-independent record keys.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   This encoder accepts potentially mutable caller records and coordinates
 *   no cross-call computation; consumers own whether encoded values can recur.
 *
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   The encoder returns its owned string and retains no caller data or handle
 *   after return; temporary recursion state is computation space.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Absence is represented at its owning serializer rather than patched in
 *   individual key consumers. Unsupported primitives fail explicitly.
 *
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   This operation sorts and encodes caller values for a key; it has no
 *   native path, filesystem or process boundary.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains sorted keys, the acyclic value domain,
 *   unsupported JSON interchange and explicit absence markers. Checked
 *   against the documentation skill: separate paragraphs state the contract
 *   and why its nonobvious boundary matters; field comments retain their own
 *   useful facts.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item, index) =>
      Object.prototype.hasOwnProperty.call(value, index)
        ? stableStringify(item)
        : "hole",
    ).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
      .join(",")}}`;
  }
  if (value === undefined) return "undefined";
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("Cannot fingerprint a non-finite number.");
  }
  const encoded = JSON.stringify(value);
  if (encoded === undefined) {
    throw new TypeError("Cannot fingerprint an unsupported primitive value.");
  }
  return encoded;
}
