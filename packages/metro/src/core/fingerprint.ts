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
 * Persisted snapshot storage, compaction, locking, and worker recording live in
 * `core/snapshotStore.ts`; canonical key encoding lives in
 * `core/stableStringify.ts`. Both are re-exported here for callers.
 */
import {
  TsconfigReadTransaction,
  captureWatchInputBaseline,
  captureWatchInputFileBaseline,
  createWatchInputObservation,
  discoverNearestProjectTsconfig,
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

import type { TtscMetroProjectView } from "./TtscMetroProjectView";
import { hasErrorCode } from "./hasErrorCode";
import {
  readSnapshotState,
  resolveFingerprintBase,
  snapshotPathKey,
  writeKeyBaseline,
} from "./snapshotStore";
import { stableStringify } from "./stableStringify";

export {
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveFingerprintBase,
} from "./snapshotStore";
export { stableStringify } from "./stableStringify";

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
  inputFilesystem?: TtscTransformFilesystemOperations;
  projectDiscoveryFilesystem?: TtscProjectDiscoveryFilesystem;
  projectRoot?: string;

  /**
   * Whether to capture per-file watch-input baselines for discovery candidates
   * and consulted configs. Worker deliveries keep the default (`true`); static
   * fingerprint passes set `false` because they observe candidate identities
   * themselves.
   */
  captureDiscoveryEvidence?: boolean;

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
    discovery?.file ?? fromWorkingDirectory(explicitProject ?? "tsconfig.json");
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
  const captureEvidence = props.captureDiscoveryEvidence !== false;
  const discoveryInputs: TtscWatchInput[] = captureEvidence
    ? discovery === undefined
      ? [
          captureProjectDiscoveryInput(
            tsconfig,
            undefined,
            props.inputFilesystem,
          ),
        ]
      : discovery.candidates.map((candidate) =>
          captureProjectDiscoveryInput(
            candidate.file,
            candidate.fileExists,
            props.inputFilesystem,
          ),
        )
    : discovery === undefined
      ? [{ file: tsconfig }]
      : discovery.candidates.map((candidate) => ({ file: candidate.file }));
  if (!discoveryInputs.some((input) => samePath(input.file, tsconfig))) {
    discoveryInputs.push(
      captureEvidence
        ? captureProjectDiscoveryInput(
            tsconfig,
            undefined,
            props.inputFilesystem,
          )
        : { file: tsconfig },
    );
  }
  const discoveryIndexes = new Map(
    discoveryInputs.map((input, index) => [snapshotPathKey(input.file), index]),
  );
  for (const config of selection.consulted) {
    const input: TtscWatchInput = (() => {
      if (!captureEvidence) return { file: config };
      const baseline = captureWatchInputBaseline(config, props.inputFilesystem);
      return baseline === undefined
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
    })();
    const key = snapshotPathKey(config);
    const index = discoveryIndexes.get(key);
    if (index === undefined) {
      discoveryIndexes.set(key, discoveryInputs.length);
      discoveryInputs.push(input);
    } else discoveryInputs[index] = input;
  }
  const configs = props.configs ?? new TsconfigReadTransaction();
  return createProjectView({
    base,
    compilerOptions: props.compilerOptions,
    discoveryInputs,
    explicitProject,
    policy:
      policies.get(tsconfig) ?? readProjectMembershipPolicy(tsconfig, configs),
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
  filesystem?: TtscTransformFilesystemOperations,
): TtscWatchInput {
  const baseline = captureWatchInputFileBaseline(file, filesystem);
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
 * Name a config that no discovery found, as the shared transform core does: an
 * explicit `project`, or the fallback `tsconfig.json`. An absolute path keeps
 * its spelling.
 */
function fromWorkingDirectory(config: string): string {
  return path.isAbsolute(config) ? config : path.resolve(process.cwd(), config);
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
  inputFilesystem?: TtscTransformFilesystemOperations;
  projectDiscoveryFilesystem?: TtscProjectTreeDiscoveryFilesystem;
  projectRoot?: string;
  readConfigText?: (file: string) => string;

  /** Delivered project configs an earlier static key did not walk. */
  recordedProjects: readonly string[];
}): TtscMetroFingerprintProjectMap {
  const exists = (file: string): boolean =>
    props.inputFilesystem !== undefined
      ? props.inputFilesystem.exists(file)
      : fs.existsSync(file);
  const readText =
    props.readConfigText ?? ((file: string) => fs.readFileSync(file, "utf8"));
  const configs = new TsconfigReadTransaction(undefined, readText);
  const primary = resolveProjectView({
    ...props,
    captureDiscoveryEvidence: false,
    configs,
  });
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
    if (!exists(referenced) || seenProjects.has(key)) {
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
    if (seenProjects.has(key) || !exists(recorded)) {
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
    // A directory can hold the name of a candidate and is no config.
    if (hasErrorCode(error, "ENOENT", "ENOTDIR", "EISDIR")) return null;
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
 *   nonobvious boundary matters; field comments retain their own useful facts.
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
