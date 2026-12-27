/**
 * Project fingerprint and reference-graph snapshot for `@ttsc/metro`.
 *
 * Metro's transform cache keys each file on its own content plus one static
 * transformer key computed once per run (`getCacheKey`, called on the main
 * process at `Transformer` construction). A ttsc transform's output can depend
 * on inputs Metro never keys: other project sources reached through type-only
 * edges, `node_modules` declarations, monorepo sibling sources, recorded
 * external files and environment reads, and the tsconfig `extends` ancestry.
 *
 * Production `getCacheKey` requests `staticKey: true` (samchon/ttsc#2138): the
 * hash covers effective config sources, the routed project walks' root-file
 * membership and identities, and the snapshot epoch, while each transform
 * result carries its own derived inputs and environment value digests for
 * validation by wrapped Metro cache stores (`core/transformEvidence.ts`).
 * Adding or removing an included root file or editing a config source still
 * re-keys every module; source contents and per-module recorded inputs are
 * validated per result, so the static key reads neither. The default
 * full-fingerprint mode used by direct callers and snapshot/diagnostic tests
 * still hashes the complete observation:
 *
 * - **Project walk.** Every input file under the fingerprint roots (Metro's
 *   `projectRoot` plus the resolved tsconfig's directory when it lies outside),
 *   observed with the exact walk universe the `@ttsc/unplugin` transform core
 *   validates its own cache against.
 * - **Recorded transform inputs.** The host-owned reference graph
 *   (samchon/ttsc#718) reports each transform's derived inputs. A full-mode
 *   recorder retains them under `node_modules/.cache/ttsc/metro/snapshot`,
 *   compares their generation state with the exact main-process key baseline,
 *   and batches one durable write per delivered module. A Metro worker records
 *   none of them, only the delivered projects its key did not walk and a
 *   volatile mark (samchon/ttsc#2680). Directory-listing predicates retain
 *   their paths separately so the next full fingerprint captures the exact
 *   compiler-accessible files and directories, rather than reconstructing an
 *   earlier baseline after workers have run.
 *
 * Native contributor codecs retain separate per-path kind requests; their raw
 * byte, entry and directory facts are captured anew for the next observation.
 * Schema four snapshots cannot establish those requests and restart with a
 * fresh epoch. Schema six also records environment names. A full fingerprint
 * hashes their current values and its private baseline retains those digests;
 * production per-result evidence stores environment value digests only with the
 * module that recorded the read.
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
 *   from an older epoch whose recorded set is unknown.
 * - A config base that does not resolve is keyed as absent, and a config that
 *   does not parse by its text, so repairing either moves the key. A config
 *   that exists and cannot be read folds a nonce.
 * - A plugin-declared volatile output (non-file inputs; unrepresentable in any
 *   file fingerprint) marks the snapshot volatile, which folds a nonce into the
 *   full fingerprint until a later run records the volatile declaration gone.
 *   The static key ignores the mark: the result's own evidence carries it, and
 *   the wrapped cache stores neither write nor serve such a result, so the
 *   other modules keep their entries.
 * - A recorded input that disappears hashes as a stable `missing` marker, so
 *   deletion and reappearance both move the key.
 * - In the default full-fingerprint mode a worker state that differs from the
 *   static key's run baseline taints the observation; compaction rotates the
 *   epoch so even A -> B -> A cannot reuse output stored under the earlier A
 *   key. An evidence-key recorder leaves the snapshot untainted because the
 *   per-result evidence records the exact generation state and cache stores
 *   revalidate it against current facts on every read.
 */
import {
  ProcessOwner,
  TsconfigReadTransaction,
  captureWatchInputBaseline,
  captureWatchInputFileBaseline,
  collectProjectInputHashSnapshot,
  createWatchInputObservation,
  discoverNearestProjectTsconfig,
  findNearestProjectTsconfig,
  findProjectTsconfigs,
  isWatchInputKeyBaseline,
  mergeMembershipPolicyOverlay,
  readProjectMembershipPolicy,
  readProjectSelectionEntry,
  readTsconfigReferences,
  readTsconfigSourceSnapshot,
  searchedReferencedProjects,
  selectReferencedProject,
  walkProjectInputs,
  watchInputEvidenceMatchesBaseline,
} from "@ttsc/unplugin/api";
import type {
  TtscProjectDiscoveryFilesystem,
  TtscProjectTreeDiscoveryFilesystem,
  TtscTransformFilesystemOperations,
  TtscWatchInput,
  TtscWatchInputBaseline,
  TtscWatchInputFileBaseline,
  TtscWatchInputKeyBaseline,
} from "@ttsc/unplugin/api";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { filesystemPathIdentityKey } from "ttsc/path-identity";

import type { SnapshotReadOperations } from "./SnapshotReadOperations";
import type { SnapshotWriteOperations } from "./SnapshotWriteOperations";
import type { TtscMetroProjectView } from "./TtscMetroProjectView";

/** Bumped when the snapshot JSON shape changes; mismatches read as corrupt. */
const SNAPSHOT_VERSION = 7;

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

/** Main snapshot file name (epoch id + compacted recorded inputs). */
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

/** Requested native codecs, separate from compiler-accessible entry listings. */
type NativeInputKind = keyof NonNullable<
  TtscWatchInputBaseline["nativePredicates"]
>;

/** Union of the snapshot state readable on disk. */
interface SnapshotState {
  /** Native environment names a full-mode recorder saw generations read. */
  environment: string[];

  /** Native version-one kinds to observe again for each recorded path. */
  nativePredicates: Record<string, NativeInputKind[]>;
  /** Paths whose compiler-visible immediate entry listings affect output. */
  accessibleEntries: string[];

  /** Random epoch id minted when the main snapshot was created. */
  id: string;

  /** Absolute paths of the inputs a full-mode recorder retained. */
  files: string[];

  /**
   * Selected tsconfigs of delivered projects that their run's static key did
   * not walk. The next key walks each under its own policy, so a file that
   * joins such a program by root selection alone, such as a global declaration,
   * moves the key (samchon/ttsc#2144).
   */
  projects: string[];

  /**
   * The recorded inputs that are plugin source directories, each also in
   * `files`, whose state a full fingerprint or per-result tree evidence carries
   * (samchon/ttsc#1487).
   */
  trees: string[];

  /** Whether any recorded transform declared volatile output. */
  volatile: boolean;

  /**
   * Whether a full-key transform observed state different from its run
   * baseline.
   */
  tainted: boolean;
}

/** Serialized shape of the main and worker snapshot files. */
interface SnapshotDocument {
  /** Names only; secret environment values are never serialized here. */
  environment: string[];

  /** Native kind requests, each path also retained in files. */
  nativePredicates: Record<string, NativeInputKind[]>;
  /** Recorded listing predicates, each also present in files. */
  accessibleEntries: string[];

  /**
   * The claimed worker files this main snapshot already holds, by name. A
   * compaction removes each claimed file after merging it, and a removal can
   * fail (a Windows process holding the file); what stays behind is merged
   * again by no one. Present only on the main snapshot.
   */
  compacted?: string[];

  files: string[];
  id?: string;

  /** Unwalked delivered project configs, as in {@link SnapshotState}. */
  projects: string[];

  tainted: boolean;
  trees: string[];
  version: number;
  volatile: boolean;
}

/**
 * What one Metro run's key observed in the main process. The static key leaves
 * `inputs` and `staticInputs` empty, because no worker compares them.
 */
interface KeyBaselineDocument {
  /** Digests of the environment values the static key observed. */
  environment: Record<string, string>;

  inputs: Record<string, TtscWatchInputKeyBaseline>;

  /** Snapshot keys of the tsconfigs whose projects the static key walked. */
  projects: string[];

  runId: string;
  staticInputs: string[];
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
    // just as capable of changing the selected project. Keep both sets in the
    // main-process baseline so a worker does not taint every unchanged run for
    // reporting a candidate the static key itself used.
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
 * `staticKey: true` hashes the project-wide static shape (config sources, root
 * membership and snapshot epoch) that production Metro uses, leaving module
 * source dependencies to per-result evidence. The default full mode hashes the
 * complete observation of routed projects, config sources and recorded inputs,
 * and retains the full baseline consumed by full-key snapshot comparisons.
 *
 * A successful call makes two equal observations of everything the selected
 * mode hashes, at Metro's static-key boundary and not once per delivered
 * module. A full observation reads the bytes of every project file and recorded
 * input, and its run baseline retains their hashes so a worker can prove that
 * its generation matches the state keyed here. A static observation reads
 * config text, names and native identities only. Its baseline names the
 * projects the key walked, which is all a worker asks of it.
 *
 * @evidence contracts/common.md#principled-implementation
 *   The shared project walker/policy and input-state APIs supply real file,
 *   config, identity and recorded-input observations. Two complete
 *   observations must agree before Node sha256 publishes the key and immutable
 *   run baseline. Missing, tainted, incomplete or changing state yields
 *   randomBytes nonce, a required withdrawal of reuse rather than a successful
 *   stale fallback. A volatile record withdraws the full key alone, because
 *   per-result evidence refuses exactly the volatile results under the static
 *   one. Injected discovery changes observation only, not production results.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entry point compares two observations and publishes their baseline;
 *   observeProjectFingerprint owns collecting the complete input universe.
 *   Nonreusable state has one nonce exit rather than partial-success keys.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Two static observations follow the directory walk and config graph: one
 *   identity per admitted file and no source or recorded input read. Two full
 *   observations also read project files and recorded inputs, with time driven
 *   by their bytes; exact content is necessary there because timestamps do not
 *   prove state. Overlapping lexical project walks are excluded by routed
 *   roots. An observation reads each config once, whatever the number of
 *   projects that extend or reference it.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   The full fingerprint shares transforms only for equal options, config
 *   contents, file hashes, identities, recorded generation state and requested
 *   exact compiler-accessible entry listings. The static-key mode shares the
 *   project-wide prefix for equal config contents, root membership, identities
 *   and snapshot epoch; per-result evidence later validates each module's
 *   source, recorded input, environment and volatility facts. Tainted or
 *   unstable observations take a fresh nonce, as volatile ones do in full mode;
 *   a run baseline must be immutable before workers can claim its coverage.
 *   Recorded environment names contribute digests of their current values in
 *   full mode; the first and second observations sort native environment keys
 *   when names exist.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Observation maps are local to key computation and are released on return.
 *   The persisted run baseline is owned by snapshot preparation, which sweeps
 *   old baselines. A long-running worker can retain its loaded baseline until
 *   worker termination; it owns no open handle here.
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
  /** Compiler environment used by this run's workers; defaults to process.env. */
  environment?: NodeJS.ProcessEnv;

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

  /**
   * Hash only project-wide inputs (config sources, root membership, snapshot
   * epoch) for Metro's static transformer key. Per-file source contents,
   * recorded module inputs and volatile outputs are left, unread, to result
   * evidence validation in cache stores.
   */
  staticKey?: boolean;
}): string {
  try {
    const base = resolveFingerprintBase(props.projectRoot);
    const before = observeProjectFingerprint(props);
    const after = observeProjectFingerprint(props);
    if (stableStringify(before) !== stableStringify(after)) {
      throw new Error("Metro's project fingerprint changed while observed.");
    }
    if (props.runId !== undefined) {
      // A worker under the static key asks only which projects it walked, so
      // each worker need not parse a list of every project file.
      writeKeyBaseline(
        base,
        props.runId,
        props.staticKey === true ? {} : after.inputs,
        props.staticKey === true ? [] : after.staticInputs,
        after.environment,
        after.projects,
      );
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
  environment: Record<string, string>;
  fingerprint: unknown;
  inputs: Record<string, TtscWatchInputKeyBaseline>;
  projects: string[];
  staticInputs: string[];
}

/** Build the complete value hashed by one static key. */
function observeProjectFingerprint(props: {
  environment?: NodeJS.ProcessEnv;
  compilerOptions?: Record<string, unknown>;
  explicitProject?: string;
  projectDiscoveryFilesystem?: TtscProjectTreeDiscoveryFilesystem;
  projectRoot?: string;
  inputFilesystem?: TtscTransformFilesystemOperations;
  readConfigText?: (file: string) => string;
  staticKey?: boolean;
}): ProjectFingerprintObservation {
  const base = resolveFingerprintBase(props.projectRoot);
  const staticKey = props.staticKey === true;
  const snapshot = readSnapshotState(base);
  if (
    snapshot === undefined ||
    snapshot.tainted ||
    // Under the static key a volatile result's own evidence keeps it out of
    // the cache stores, so it withdraws no other module's reuse.
    (snapshot.volatile && !staticKey)
  ) {
    throw new Error("Metro's recorded transform snapshot is not reusable.");
  }
  // Judge the fingerprint's walk by the same configuration the compile does.
  // The caller overlay reaches this walk and the worker through the same
  // serialized options, so neither side can silently describe another program.
  const projectMap = fingerprintProjectViews({
    ...props,
    recordedProjects: snapshot.projects,
  });
  const observation = createWatchInputObservation(props.inputFilesystem);
  const trees = new Set(snapshot.trees);
  const accessibleEntries = new Set(snapshot.accessibleEntries);
  const observed = new Map<string, TtscWatchInputBaseline>();
  const baselineFor = (file: string, bytes?: Buffer) => {
    const prior = observed.get(file);
    if (prior !== undefined) return prior;
    const baseline = observation.baseline(
      file,
      {
        tree: trees.has(file),
        accessibleEntries: accessibleEntries.has(file),
        nativePredicates: snapshot.nativePredicates[file],
        projectRoot: base,
      },
      bytes,
    );
    observed.set(file, baseline);
    return baseline;
  };
  const walkFilesystem = {
    ...observation.filesystem,
    readFile(file: string) {
      const bytes = observation.filesystem.readFile(file);
      baselineFor(file, bytes);
      return bytes;
    },
  };
  const inputs: Record<string, TtscWatchInputKeyBaseline> = {};
  const staticInputs = new Set<string>();
  const configSources = new Map<
    string,
    { contents: string | null; identity: string }
  >();
  // Only the projection this key consumes. stableStringify sorts its keys, and
  // the two observations compare it together with `inputs` (#2187).
  const projectFingerprints: Array<
    {
      root: string;
      tsconfig: string;
    } & (
      | { membership: Record<string, string> }
      | { inputs: Record<string, { hash: string; identity: string }> }
    )
  > = [];
  const observedFiles =
    projectMap.projects.length > 1
      ? new Map<string, { signature: string; hash: string }>()
      : undefined;
  for (const candidate of projectMap.discoveryInputs) {
    addFilePredicateInput(
      inputs,
      candidate,
      staticInputs,
      observation.candidate(candidate),
    );
  }
  for (const project of projectMap.projects) {
    for (const source of project.configSources) {
      // Projects that share a config also share its one reading.
      if (configSources.has(source.path)) continue;
      const baseline = staticKey
        ? addFilePredicateInput(
            inputs,
            source.path,
            staticInputs,
            observation.candidate(source.path),
          )
        : addBaselineInput(
            inputs,
            source.path,
            baselineFor(source.path),
            staticInputs,
          );
      configSources.set(source.path, {
        contents: source.contents,
        identity: baseline.identity,
      });
    }
    for (const root of project.roots) {
      if (staticKey) {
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
            staticInputs,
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
        continue;
      }
      const snapshot = collectProjectInputHashSnapshot(
        root,
        observation.identities,
        walkFilesystem,
        project.walkPolicy,
        observedFiles,
      );
      if (!snapshot.complete) {
        throw new Error("Unable to read a complete Metro project walk.");
      }
      const hashes: Record<string, { hash: string; identity: string }> =
        Object.create(null);
      for (const [key, expected] of Object.entries(snapshot.hashes)) {
        const file = path.resolve(root, key);
        const baseline = addBaselineInput(
          inputs,
          file,
          baselineFor(file),
          staticInputs,
        );
        if (baseline.hostHash !== expected) {
          throw new Error("A Metro project input changed while fingerprinted.");
        }
        hashes[key] = { hash: expected, identity: baseline.identity };
      }
      projectFingerprints.push({
        root,
        tsconfig: project.tsconfig,
        inputs: hashes,
      });
    }
  }
  const environment = captureEnvironmentDigests(
    snapshot.environment,
    props.environment ?? process.env,
  );
  // A plugin's Go source is a recorded input like any other, but no one
  // path's state stands for the files below it, so the key carries its state
  // (samchon/ttsc#1487). The static key carries no recorded input: each
  // result's evidence proves its own.
  const recorded: Record<
    string,
    {
      hash: string;
      identity: string;
      tree?: string | null;
      accessibleEntries?: TtscWatchInputBaseline["accessibleEntries"];
      nativePredicates?: TtscWatchInputBaseline["nativePredicates"];
    }
  > = {};
  for (const file of staticKey ? [] : snapshot.files) {
    // The project's plugin cache records prove a plugin tree, so a Metro
    // worker does not read its sources and the SDK again (samchon/ttsc#1725).
    const baseline = addBaselineInput(inputs, file, baselineFor(file));
    recorded[snapshotPathKey(file)] = {
      hash: baseline.hostHash,
      identity: baseline.identity,
      ...(baseline.tree === undefined ? {} : { tree: baseline.tree }),
      ...(baseline.accessibleEntries === undefined
        ? {}
        : { accessibleEntries: baseline.accessibleEntries }),
      ...(baseline.nativePredicates === undefined
        ? {}
        : { nativePredicates: baseline.nativePredicates }),
    };
  }
  const sortedConfigSources = [...configSources].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    fingerprint: {
      configSources: sortedConfigSources,
      projects: projectFingerprints,
      snapshot: staticKey
        ? { id: snapshot.id }
        : { id: snapshot.id, inputs: recorded, environment },
    },
    environment,
    inputs,
    projects: [
      ...new Set(
        projectMap.projects.map((project) => snapshotPathKey(project.tsconfig)),
      ),
    ].sort(),
    staticInputs: [...staticInputs].sort(),
  };
}

/** Native environment names are case-insensitive on Windows only. */
function nativeEnvironmentName(name: string): string {
  return process.platform === "win32" ? name.toUpperCase() : name;
}

/** Hash a value separately from absence without persisting its plaintext. */
function environmentValueDigest(value: string | null): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/** Capture only recorded names, using Node spawn's native alias selection. */
function captureEnvironmentDigests(
  names: readonly string[],
  environment: NodeJS.ProcessEnv,
): Record<string, string> {
  if (names.length === 0) return {};
  const native = new Map<string, string | undefined>();
  for (const key of Object.keys(environment).sort()) {
    const identity = nativeEnvironmentName(key);
    if (!native.has(identity)) native.set(identity, environment[key]);
  }
  return Object.fromEntries(
    names.map((name) => [
      name,
      environmentValueDigest(native.get(name) ?? null),
    ]),
  );
}

/** Serialized names are valid, unique, sorted native identities. */
function isEnvironmentNames(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every(
      (name) =>
        typeof name === "string" &&
        name.length !== 0 &&
        !/[=\x00]/u.test(name) &&
        nativeEnvironmentName(name) === name,
    ) &&
    isStrictlySortedStrings(value)
  );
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

/** A run baseline contains a digest for every recorded native name. */
function isEnvironmentDigests(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    isEnvironmentNames(Object.keys(value).sort()) &&
    Object.values(value).every(
      (digest) => typeof digest === "string" && /^[a-f0-9]{64}$/u.test(digest),
    )
  );
}

/**
 * Add one lexical path's stable broad state to a key baseline, with its plugin
 * source state when it was recorded as a plugin source directory (`tree`).
 * Recorded listing predicates request exact immediate accessible entries; these
 * optional payloads merge only after their shared broad state agrees. Native
 * kind requests capture the raw producer codec independently of those listings.
 * The returned state includes every payload already observed at the same key,
 * so a later alias cannot erase an earlier payload from the fingerprint.
 */
function addBaselineInput(
  inputs: Record<string, TtscWatchInputKeyBaseline>,
  file: string,
  observed: TtscWatchInputBaseline,
  staticInputs?: Set<string>,
): TtscWatchInputBaseline {
  const key = snapshotPathKey(file);
  const existing = inputs[key];
  let baseline = observed;
  if (existing !== undefined) {
    // One path observed as a plugin source and as a plain input compares on
    // what both observations carry.
    const {
      tree: existingTree,
      accessibleEntries: existingEntries,
      nativePredicates: existingNative,
      ...existingState
    } = existing as TtscWatchInputBaseline;
    const {
      tree: observedTree,
      accessibleEntries: observedEntries,
      nativePredicates: observedNative,
      ...observedState
    } = observed;
    if (
      Object.entries(existingNative ?? {}).some(
        ([kind, state]) =>
          observedNative?.[kind as NativeInputKind] !== undefined &&
          stableStringify(state) !==
            stableStringify(observedNative[kind as NativeInputKind]),
      ) ||
      existing.identity !== observed.identity ||
      existing.fileExists !== observed.fileExists ||
      ("hostHash" in existing &&
        stableStringify(existingState) !== stableStringify(observedState)) ||
      (existingTree !== undefined &&
        observedTree !== undefined &&
        existingTree !== observedTree) ||
      (existingEntries !== undefined &&
        observedEntries !== undefined &&
        (stableStringify(existingEntries.files) !==
          stableStringify(observedEntries.files) ||
          stableStringify(existingEntries.directories) !==
            stableStringify(observedEntries.directories)))
    ) {
      throw new Error("A Metro input changed between baseline observations.");
    }
    baseline = {
      ...existing,
      ...observed,
      ...(existingNative === undefined && observedNative === undefined
        ? {}
        : { nativePredicates: { ...existingNative, ...observedNative } }),
    };
  }
  inputs[key] = baseline;
  staticInputs?.add(key);
  return baseline;
}

/**
 * Add a path the key covers by name: a candidate of the project-map traversal,
 * and under the static key also a config source or an admitted project file.
 */
function addFilePredicateInput(
  inputs: Record<string, TtscWatchInputKeyBaseline>,
  file: string,
  staticInputs: Set<string>,
  observed: TtscWatchInputFileBaseline,
): TtscWatchInputKeyBaseline {
  const key = snapshotPathKey(file);
  const existing = inputs[key];
  if (
    existing !== undefined &&
    (existing.identity !== observed.identity ||
      existing.fileExists !== observed.fileExists)
  ) {
    throw new Error("A Metro project candidate changed while observed.");
  }
  staticInputs.add(key);
  return (inputs[key] = existing ?? observed);
}

/**
 * A value no other run can reproduce. Folding it means this run's cache entries
 * are written but never reused by later runs, and this run reuses nothing from
 * earlier ones — the sound fallback whenever the recorded transform input set
 * is unknown or unrepresentable.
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
 * (samchon/ttsc#2680). The inputs a full-mode recorder retains are kept, since
 * that mode's key reads them.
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
 *   trusted, untainted observations; corrupt or lost evidence rotates it.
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
  let pending: SnapshotDocument = {
    environment: [],
    nativePredicates: {},
    accessibleEntries: [],
    files: [],
    projects: [],
    tainted: false,
    trees: [],
    version: SNAPSHOT_VERSION,
    volatile: false,
  };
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
    const environment = new Set(main?.environment ?? []);
    const files = new Set(main?.files ?? []);
    const projects = new Set(main?.projects ?? []);
    const trees = new Set(main?.trees ?? []);
    const accessibleEntries = new Set(main?.accessibleEntries ?? []);
    const nativePredicates = mergeNativePredicateRequests(
      {},
      main?.nativePredicates ?? {},
    );
    const observations = [
      ...recovery.entries,
      ...uncompactedWorkerEntries(workers, main),
    ];
    // Every claimed file present is recorded before any is removed, so one
    // whose removal fails, or a compactor that stops between the two, leaves a
    // file the next compaction knows it already merged.
    const compacted = workers.paths
      .filter(isClaimedWorkerSnapshot)
      .map((file) => path.basename(file))
      .sort();
    const tainted = observations.some((entry) => entry.tainted);
    const volatile =
      observations.length === 0
        ? (main?.volatile ?? false)
        : // Worker files carry the previous run's fresh observations, so they
          // own the volatile verdict: a removed volatile declaration must be
          // able to clear the sticky flag.
          observations.some((entry) => entry.volatile);
    for (const entry of observations) {
      for (const name of entry.environment) environment.add(name);
      mergeNativePredicateRequests(nativePredicates, entry.nativePredicates);
      for (const file of entry.files) {
        files.add(file);
      }
      for (const project of entry.projects) {
        projects.add(project);
      }
      for (const tree of entry.trees) {
        trees.add(tree);
      }
      for (const file of entry.accessibleEntries) {
        accessibleEntries.add(file);
      }
    }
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
      environment: [...environment].sort(),
      nativePredicates,
      accessibleEntries: [...accessibleEntries].sort(),
      ...(compacted.length !== 0 ? { compacted } : {}),
      files: [...files].sort(),
      id:
        !recovering && workers.corruptPaths.length === 0 && !tainted
          ? (main?.id ?? randomBytes(16).toString("hex"))
          : randomBytes(16).toString("hex"),
      projects: [...projects].sort(),
      tainted: false,
      trees: [...trees].sort(),
      version: SNAPSHOT_VERSION,
      volatile,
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
 * The result contains sorted absolute file and tree paths, the epoch identity,
 * and tainted/volatile flags. It reads persisted evidence without revalidating
 * current file bytes; the fingerprint operation owns that validation. Reading
 * costs the number and size of outstanding documents plus their unioned paths.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Strict snapshot parsing and Set union read worker documents before the
 *   main publication, retaining file/tree/volatile/tainted state without
 *   replaying already compacted claims. This is the owned persisted-input
 *   protocol, not a separate compiler dependency model.
 *   A pass is accepted only when no compaction lock existed before or after
 *   it and the main file is unchanged, because a listing concurrent with a
 *   rename can return the renamed entry under neither name.
 *   The read boundary is an optional parameter, so the interleaving can be
 *   driven deterministically while production reads the real filesystem.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   This reader validates persisted documents and unions their paths without
 *   recomputing file state. The fingerprint owner handles live validation;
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
  // file can appear under neither name, with its inputs not yet in the main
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
  const files = new Set(main.files);
  const projects = new Set(main.projects);
  const environment = new Set(main.environment);
  const trees = new Set(main.trees);
  const accessibleEntries = new Set(main.accessibleEntries);
  const nativePredicates = mergeNativePredicateRequests(
    {},
    main.nativePredicates,
  );
  let volatile = main.volatile;
  let tainted = main.tainted;
  for (const entry of uncompactedWorkerEntries(workers, main)) {
    for (const name of entry.environment) environment.add(name);
    mergeNativePredicateRequests(nativePredicates, entry.nativePredicates);
    for (const file of entry.files) {
      files.add(file);
    }
    for (const project of entry.projects) {
      projects.add(project);
    }
    for (const tree of entry.trees) {
      trees.add(tree);
    }
    for (const file of entry.accessibleEntries) {
      accessibleEntries.add(file);
    }
    volatile ||= entry.volatile;
    tainted ||= entry.tainted;
  }
  return {
    environment: [...environment].sort(),
    nativePredicates,
    accessibleEntries: [...accessibleEntries].sort(),
    files: [...files].sort(),
    id: main.id,
    projects: [...projects].sort(),
    tainted,
    trees: [...trees].sort(),
    volatile,
  };
}

/**
 * Recorder held by each Metro worker. It persists the delivered projects its
 * key did not walk and any volatile declaration. In the default full mode it
 * also persists every derived watch input, compares compiler-generation
 * evidence with the matching main-process run baseline, and marks any mismatch
 * tainted. A clean transform also writes a document so it can clear a volatile
 * declaration from an earlier run. The first mismatch seals that document.
 * Later observations use a second file so they cannot erase or republish the
 * taint when the next run compacts the first file.
 *
 * `record` accepts one lexical path without generation evidence; `recordMany`
 * accepts a module's generation evidence and recorded environment reads;
 * `recordVolatile` withdraws the file proof for non-file inputs. Without a run
 * identity every input is retained; production passes the identity whose
 * immutable baseline was keyed in the main process. In the default full-key
 * mode an unknown or mismatching baseline marks the snapshot tainted, and since
 * `record` carries no evidence, a run identity always reads it as a mismatch.
 * With `evidenceKey: true` (Metro's per-result evidence mode,
 * samchon/ttsc#2138) neither inputs nor environment names are recorded, and
 * nothing taints the run: each result carries its own exact evidence, which the
 * cache stores verify, and the static key reads only the delivered projects it
 * did not walk (samchon/ttsc#2680). In the full mode, listing predicates retain
 * their paths for the next full-key observation; native kind requests survive
 * the same persistence path without becoming compiler listings or gaining watch
 * scope. The worker never adds a new disk read to its earlier immutable
 * baseline. Recorded environment names also survive compaction. Their value
 * digests must match the run baseline; a new name or a changed value taints
 * that run. Worker documents retain names only, and private baselines retain
 * digests rather than plaintext values.
 *
 * Sets and baseline maps live for the recorder's worker lifetime and grow with
 * observed projects and distinct inputs. A flushing delivery serializes the
 * cumulative recorded set once. Unchanged deliveries skip publication. A failed
 * write remains dirty for retry and tries recovery storage. If both stores
 * fail, a reusable run throws rather than publishing output backed by lost
 * evidence.
 *
 * @evidence contracts/common.md#principled-implementation
 *   One worker closure retains derived inputs and compares their
 *   compiler-generation evidence and environment-value digests with its
 *   immutable run baseline. In the default full-key mode a statically covered
 *   path is omitted only after a matching content proof, and unknown/volatile
 *   inputs persist taint. In evidence-key mode the results own that proof, so
 *   only unwalked projects and the volatile mark persist, and nothing taints.
 *   Listing and plugin-tree paths stay in the retained file universe even
 *   when a static proof already covers them, so optional payloads survive
 *   subsequent compaction and key capture.
 *   A first or changed module batch publishes one cumulative atomic document,
 *   with recovery storage and AggregateError when a reusable generation cannot
 *   persist either record.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   One worker closure owns recorder state; shared recordMany owns evidence
 *   comparison and batch publication for single and multiple inputs. flush
 *   owns durability, so volatile observations use the same failure policy.
 *
 * @evidence contracts/performance.md#efficient-algorithms
 *   Sets insert distinct inputs and a cached static-input Set checks coverage
 *   without searching the whole baseline. A flushing module serializes the
 *   cumulative paths once, costing their count and encoded bytes rather than
 *   one cumulative serialization for every input. Only the first mismatch
 *   needs publication unless the write fails or new observations arrive.
 *   Environment reads add one value hash and a baseline lookup per name;
 *   recorded native names join the cumulative serialized population.
 *
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Each base loads its immutable run baseline once and shares it across
 *   module batches. Only matching generation evidence authorizes omission of
 *   static paths in the default mode; missing or differing evidence records
 *   taint there. Evidence-key mode does no work per input, and a delivery of a
 *   known project writes nothing.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The worker owns maps of bases, baseline bytes and recorded paths until
 *   termination. A Metro worker records one path per project it delivers; the
 *   full mode grows with the inputs observed. Persisted files transfer to the
 *   next preparation's compactor. No native handle remains open.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The legacy no-run handshake records all paths without claiming static
 *   coverage.
 *
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Node resolve/join and atomic rename use native paths; unique PID/random
 *   worker names separate publishers. Windows-locked claims remain readable
 *   until later compaction, and persistence failures follow the same reuse
 *   withdrawal contract. No foreign filesystem or process method is replaced.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   The native JSDoc explains record, batch, volatile and evidence-key
 *   operations, run-baseline matching, cumulative persistence and failure
 *   ownership. Checked against the documentation skill: separate paragraphs
 *   state the contract and why its nonobvious boundary matters; field comments
 *   retain their own useful facts.
 */
export function createSnapshotRecorder(
  runId?: string,
  compare = watchInputEvidenceMatchesBaseline,
  options?: {
    /**
     * Leave module inputs and environment reads to per-result evidence. The
     * recorder then persists what the static key reads, which is the delivered
     * projects it did not walk, and the volatile mark.
     */
    evidenceKey?: boolean;

    /** Write boundary of both stores; the default writes through `node:fs`. */
    operations?: SnapshotWriteOperations;
  },
): {
  /** Record one lexical input without claiming compiler-generation evidence. */
  record: (props: {
    input: string;

    /**
     * The project this input belongs to, with the policy its walk uses,
     * resolved once per transform through {@link resolveProjectView}.
     *
     * One value rather than a root and a policy side by side, because the
     * recorder is wrong precisely when those two describe different projects.
     * Deriving the policy here instead would be the same fault in a quieter
     * form: a recorder that resolved its own could describe a different program
     * than the walk hashed, which is what happened when the caller's
     * compiler-options overlay reached one half and not the other, and the
     * input was then covered by neither (samchon/ttsc#1316).
     *
     * Resolving it once per transform also keeps every entry in the module's
     * batch attached to the exact same config graph and policy.
     */
    project: TtscMetroProjectView;
  }) => void;

  /** Record one module's input evidence and publish its cumulative snapshot. */
  recordMany: (props: {
    /** Environment reads that influenced this delivered module. */
    environmentInputs?: Readonly<Record<string, string | null>>;

    inputs: readonly TtscWatchInput[];
    project: TtscMetroProjectView;
  }) => void;

  /** Persist that a project's output depends on inputs a file key cannot prove. */
  recordVolatile: (props: { project: TtscMetroProjectView }) => void;
} {
  const suffix = `${process.pid.toString(36)}-${randomBytes(6).toString("hex")}`;
  interface BaseState {
    compared: WeakSet<TtscWatchInput>;
    environment: Set<string>;
    nativePredicates: Record<string, NativeInputKind[]>;
    accessibleEntries: Set<string>;
    dirty: boolean;
    files: Set<string>;
    observed: boolean;
    projects: Set<string>;
    taint: "clean" | "pending" | "published";
    trees: Set<string>;
    volatile: boolean;
  }
  const states = new Map<string, BaseState>();
  const baselines = new Map<string, KeyBaselineDocument | null>();
  const baselineStaticInputs = new Map<string, Set<string>>();

  /** Load one immutable run baseline for this recorder's project. */
  function baselineFor(base: string): KeyBaselineDocument | null {
    let baseline = baselines.get(base);
    if (baseline === undefined) {
      baseline =
        (runId === undefined ? undefined : readKeyBaseline(base, runId)) ??
        null;
      baselines.set(base, baseline);
      baselineStaticInputs.set(base, new Set(baseline?.staticInputs ?? []));
    }
    return baseline;
  }

  function keyBaselineCoverage(
    input: TtscWatchInput,
    base: string,
  ): { matches: boolean; static: boolean } {
    // A direct recorder without the private run handshake cannot prove that
    // any input belongs to the main process's static key. Retain every path
    // without claiming a temporal mismatch. Production always receives a run
    // id from `withTtsc`; an absent or unreadable matching baseline then fails
    // closed.
    if (runId === undefined) {
      return { matches: true, static: false };
    }
    const baseline = baselineFor(base);
    const key = snapshotPathKey(input.file);
    const expected = baseline?.inputs[key];
    try {
      const matches =
        expected !== undefined &&
        input.evidence !== undefined &&
        compare(input.evidence, expected);
      return {
        matches,
        static:
          matches &&
          baseline !== null &&
          baselineStaticInputs.get(base)?.has(key) === true,
      };
    } catch {
      return { matches: false, static: false };
    }
  }

  function stateFor(project: TtscMetroProjectView): BaseState {
    const base = project.base;
    let state = states.get(base);
    if (state === undefined) {
      state = {
        compared: new WeakSet(),
        environment: new Set(),
        nativePredicates: {},
        accessibleEntries: new Set(),
        dirty: false,
        files: new Set(),
        observed: false,
        projects: new Set(),
        taint: "clean",
        trees: new Set(),
        volatile: false,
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
      environment: [...state.environment].sort(),
      nativePredicates: state.nativePredicates,
      accessibleEntries: [...state.accessibleEntries].sort(),
      files: [...state.files].sort(),
      projects: [...state.projects].sort(),
      tainted: state.taint === "pending",
      trees: [...state.trees].sort(),
      version: SNAPSHOT_VERSION,
      volatile: state.volatile,
    };
    const operations = options?.operations ?? fs;
    try {
      const directory = snapshotDirectory(base);
      operations.mkdirSync(directory, { recursive: true });
      writeSnapshotDocument(
        // Leave the first tainted document intact until compaction claims it.
        // Later paths must neither erase that verdict nor replay it after a
        // claim. Each base owns at most two worker files (samchon/ttsc#2141).
        path.join(
          directory,
          `${WORKER_SNAPSHOT_PREFIX}${suffix}${state.taint === "published" ? "-later" : ""}.json`,
        ),
        document,
        operations,
      );
      // Cleared only on success so a transient write failure retries on the
      // next recording instead of silently dropping the observed state.
      state.dirty = false;
      if (state.taint === "pending") state.taint = "published";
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

  function recordMany(props: {
    environmentInputs?: Readonly<Record<string, string | null>>;
    inputs: readonly TtscWatchInput[];
    project: TtscMetroProjectView;
  }): void {
    const base = props.project.base;
    const state = stateFor(props.project);
    const firstObservation = !state.observed;
    state.observed = true;
    // A project the static key did not walk keys its membership on the next
    // run. Without a run identity no walk is proven, so every project stays.
    const tsconfig = path.resolve(props.project.tsconfig);
    if (
      !state.projects.has(tsconfig) &&
      (runId === undefined ||
        baselineFor(base)?.projects.includes(snapshotPathKey(tsconfig)) !==
          true)
    ) {
      state.projects.add(tsconfig);
      state.dirty = true;
    }
    // Per-result evidence carries this module's inputs and environment reads,
    // and no static key reads them from here. Recording them would only make
    // the snapshot grow with every path a project ever resolved.
    if (options?.evidenceKey === true) {
      state.dirty ||= firstObservation;
      flush(base, state);
      return;
    }
    for (const [name, value] of Object.entries(props.environmentInputs ?? {})) {
      const identity = nativeEnvironmentName(name);
      if (!state.environment.has(identity)) {
        state.environment.add(identity);
        state.dirty = true;
      }
      // An unknown read was absent from the main process's baseline. Refute it
      // as well as a read whose value changed before delivery.
      if (
        state.taint === "clean" &&
        baselineFor(base)?.environment[identity] !==
          environmentValueDigest(value)
      )
        state.taint = "pending";
    }
    for (const input of props.inputs) {
      // The generation owns frozen inputs. A later generation supplies new
      // records even for unchanged paths, and each base has its own key.
      if (Object.isFrozen(input)) {
        if (state.compared.has(input)) continue;
        state.compared.add(input);
      }
      const file = path.resolve(input.file);
      const coverage = keyBaselineCoverage({ ...input, file }, base);
      if (!coverage.matches && state.taint === "clean") state.taint = "pending";
      if (!coverage.static && !state.files.has(file)) {
        state.files.add(file);
        state.dirty = true;
      }
      // A plugin source directory is recorded as one, so the next run's key
      // carries its state (samchon/ttsc#1487).
      if (input.evidence?.state?.codec === "tree" && !state.trees.has(file)) {
        state.files.add(file);
        state.trees.add(file);
        state.dirty = true;
      }
      if (
        input.evidence?.state?.codec === "predicates" &&
        (input.evidence.state.observation.accessibleEntries !== undefined ||
          input.evidence.state.observation.directoryLinks !== undefined) &&
        !state.accessibleEntries.has(file)
      ) {
        state.files.add(file);
        state.accessibleEntries.add(file);
        state.dirty = true;
      }
      if (input.evidence?.state?.codec === "predicates") {
        const predicates = input.evidence.state.observation.nativePredicates;
        if (predicates !== undefined && predicates.length !== 0) {
          const previous = state.nativePredicates[file] ?? [];
          const kinds = [
            ...new Set([
              ...previous,
              ...predicates.map((predicate) => predicate.kind),
            ]),
          ].sort();
          if (kinds.length !== previous.length) {
            state.files.add(file);
            state.nativePredicates[file] = kinds;
            state.dirty = true;
          }
        }
      }
    }
    // A clean empty delivery must still clear a volatile verdict from the
    // preceding run. Persist once for the whole module, not once per input.
    if (firstObservation || state.taint === "pending") {
      state.dirty = true;
    }
    flush(base, state);
  }

  return {
    record(props) {
      recordMany({
        inputs: [{ file: props.input }],
        project: props.project,
      });
    },
    recordMany,
    recordVolatile(props) {
      const base = props.project.base;
      const state = stateFor(props.project);
      if (state.volatile) {
        flush(base, state);
        return;
      }
      state.volatile = true;
      state.dirty = true;
      flush(base, state);
    },
  };
}

/**
 * Lexical spelling used by main and worker processes. Native name case stays
 * exact because an OS name cannot establish directory case sensitivity. A
 * differently spelled alias can miss coverage and taint a run, but cannot erase
 * a distinct input. Only the Windows volume root is case-normalized.
 */
function snapshotPathKey(file: string): string {
  return filesystemPathIdentityKey(path.resolve(file));
}

/** Persist the exact filesystem state one run's static key observed. */
function writeKeyBaseline(
  base: string,
  runId: string,
  inputs: Record<string, TtscWatchInputKeyBaseline>,
  staticInputs: string[],
  environment: Record<string, string>,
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
      stableStringify(existing.environment) !== stableStringify(environment) ||
      stableStringify(existing.inputs) !== stableStringify(inputs) ||
      stableStringify(existing.projects) !== stableStringify(projects) ||
      stableStringify(existing.staticInputs) !== stableStringify(staticInputs)
    ) {
      throw new Error("A Metro run attempted to replace its key baseline.");
    }
    return;
  }
  writeSnapshotDocument(file, {
    environment,
    inputs,
    projects,
    runId,
    staticInputs,
    version: SNAPSHOT_VERSION,
  });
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
    // `inputs` of null and a list that is none throw here, and the catch
    // refuses them as it refuses a file that is no JSON.
    if (
      document.version !== SNAPSHOT_VERSION ||
      !isEnvironmentDigests(document.environment) ||
      document.runId !== runId ||
      typeof document.inputs !== "object" ||
      Array.isArray(document.inputs) ||
      Object.values(document.inputs as object).some(
        (entry) => !isWatchInputKeyBaseline(entry),
      ) ||
      (document.projects as unknown[]).some(
        (entry) => typeof entry !== "string",
      ) ||
      !isStrictlySortedStrings(document.projects as string[]) ||
      (document.staticInputs as unknown[]).some(
        (entry) =>
          typeof entry !== "string" ||
          !Object.prototype.hasOwnProperty.call(document.inputs, entry),
      )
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
  // would leave its inputs in neither place the reader looks. List again until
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
  const fileSet = new Set(Array.isArray(document.files) ? document.files : []);
  const keys = Object.keys(document).sort();
  const expectedKeys = [
    "environment",
    "nativePredicates",
    "accessibleEntries",
    "files",
    "projects",
    "tainted",
    "trees",
    "version",
    "volatile",
  ];
  for (const optional of ["compacted", "id"]) {
    if (Object.prototype.hasOwnProperty.call(document, optional)) {
      expectedKeys.push(optional);
    }
  }
  expectedKeys.sort();
  if (
    stableStringify(keys) !== stableStringify(expectedKeys) ||
    document.version !== SNAPSHOT_VERSION ||
    !isEnvironmentNames(document.environment) ||
    !isNativePredicateRequests(document.nativePredicates, fileSet) ||
    !Array.isArray(document.files) ||
    document.files.some(
      (entry) =>
        typeof entry !== "string" ||
        !(path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)),
    ) ||
    !isStrictlySortedStrings(document.files as string[]) ||
    !Array.isArray(document.projects) ||
    document.projects.some(
      (entry) =>
        typeof entry !== "string" ||
        !(path.posix.isAbsolute(entry) || path.win32.isAbsolute(entry)),
    ) ||
    !isStrictlySortedStrings(document.projects as string[]) ||
    !Array.isArray(document.trees) ||
    document.trees.some(
      (entry) => typeof entry !== "string" || !fileSet.has(entry),
    ) ||
    !isStrictlySortedStrings(document.trees as string[]) ||
    !Array.isArray(document.accessibleEntries) ||
    document.accessibleEntries.some(
      (entry) => typeof entry !== "string" || !fileSet.has(entry),
    ) ||
    !isStrictlySortedStrings(document.accessibleEntries as string[]) ||
    typeof document.tainted !== "boolean" ||
    typeof document.volatile !== "boolean" ||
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
    environment: document.environment as string[],
    nativePredicates: document.nativePredicates as Record<
      string,
      NativeInputKind[]
    >,
    accessibleEntries: document.accessibleEntries as string[],
    ...(Array.isArray(document.compacted)
      ? { compacted: document.compacted as string[] }
      : {}),
    files: document.files as string[],
    ...(typeof document.id === "string" ? { id: document.id } : {}),
    projects: document.projects as string[],
    tainted: document.tainted,
    trees: document.trees as string[],
    version: SNAPSHOT_VERSION,
    volatile: document.volatile,
  };
}

/** Union supported per-path codec requests without retaining producer digests. */
function mergeNativePredicateRequests(
  target: Record<string, NativeInputKind[]>,
  source: Record<string, NativeInputKind[]>,
): Record<string, NativeInputKind[]> {
  for (const [file, kinds] of Object.entries(source)) {
    target[file] = [...new Set([...(target[file] ?? []), ...kinds])].sort();
  }
  return target;
}

/** Validate persisted native requests against their retained file universe. */
function isNativePredicateRequests(
  value: unknown,
  files: Set<unknown>,
): boolean {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  for (const [file, kinds] of Object.entries(value)) {
    if (
      !files.has(file) ||
      !Array.isArray(kinds) ||
      kinds.length === 0 ||
      kinds.length > 4 ||
      kinds.some(
        (kind) =>
          !["directory", "entry", "file", "optional-file"].includes(kind),
      ) ||
      !isStrictlySortedStrings(kinds as string[])
    ) {
      return false;
    }
  }
  return true;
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
