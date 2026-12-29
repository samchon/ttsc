import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { appendItems } from "../../../internal/appendItems";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { keepDrive } from "../../../internal/pathIdentity/keepDrive";
import { realPath } from "../../../internal/pathIdentity/realPath";
import { RuntimeProjectOwnership } from "../../../launcher/internal/runtime/RuntimeProjectOwnership";
import { LocalEntryTimes } from "../../../launcher/internal/watch/LocalEntryTimes";
import { WatchFileSnapshot } from "../../../launcher/internal/watch/WatchFileSnapshot";
import { changedBeforeRead } from "../../../launcher/internal/watch/planCompilerDirectoryWatchEvent";
import type { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
import { touchPluginCacheEntryInUse } from "../../../plugin/internal/source/touchPluginCacheEntryInUse";
import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import { SourceImports } from "../input/SourceImports";
import { isDeclarationFile } from "../isDeclarationFile";
import { isOutsideRelativePath } from "../isOutsideRelativePath";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";
import { isLinkedTransform } from "../sharedHost/isLinkedTransform";
import type { BuildExecution } from "./BuildExecution";
import type { RunBuildOptions } from "./RunBuildOptions";
import type { WatchInputPublication } from "./WatchInputPublication";
import { createPhysicalPathReader } from "./createPhysicalPathReader";
import { joinWorkspaceInput } from "./joinWorkspaceInput";
import { loadNativeHostPath } from "./loadNativeHostPath";
import { observeWorkspaceInput } from "./observeWorkspaceInput";
import { recordHostInputs } from "./recordHostInputs";
import { workspaceInputsChanged } from "./workspaceInputsChanged";

/**
 * Select workspace transform chains before invoking the emitter. A checked
 * Program already supplies its source list. Otherwise, only a project whose
 * source root can reach another package needs a compiler listing. The invoking
 * project's tsconfig governs compiler options and Program membership; each
 * sibling workspace package contributes only its file-scoped emit hooks on that
 * one Program. Unsupported owners (such as whole-Program or preamble hooks)
 * keep the entry chain. In a watch, one resident host serves the combined
 * chain, and its last Program names the files of the next plan. Where the
 * upstream compiler emits instead, its own report does. If a package of those
 * files cannot be prepared, a listing decides whether it is still used. An edit
 * of known sources moves no package, so a watch keeps which package owns each
 * source until anything else changes.
 *
 * @evidence contracts/common.md#principled-implementation Physical pnpm membership and the nearest config select each owner's plugin chain while the invoking project owns compiler options and Program membership. The driver validates hook kinds and source coverage before any write.
 * @evidence contracts/common.md#clear-and-simple-design One plan serves watch and one-shot emit. The loader resolves each project's plugins in its own context and links the union once.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Compiler membership and registered hook kinds govern eligibility independently of plugin names.
 * @evidence contracts/common.md#meaningful-documentation The prose identifies discovery, admission and fallback.
 * @evidence contracts/portability.md#os-neutral-implementation Absolute native paths preserve the compiler spelling alongside physical package identity.
 * @evidence contracts/performance.md#efficient-algorithms One directory cache, owner map and registration map serve each invocation. An unrestricted root can reach the workspace root from a child package without listing candidates. At the workspace root, bounded discovery can rule out a compiler listing even with forwarded options.
 * @evidence contracts/performance.md#reuse-equivalent-work A frozen report shares its normalized paths with the joining scan. Each certified edit still checks the edited files on disk. One registration can serve owners with distinct entry options.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A watched execution holds its latest report and one classification with a snapshot for mutable inputs. Withdrawal clears both. Only a live frozen list retains its normalized index.
 */
export namespace WorkspaceTransformPlan {
  type Execution = ReturnType<typeof BuildExecution.resolveExecutionContext>;
  type Load = ReturnType<typeof loadProjectPlugins>;
  type Workspace = NonNullable<
    ReturnType<typeof RuntimeProjectOwnership.workspaceBuild>
  >;

  type Publish = NonNullable<RunBuildOptions["onWorkspaceSources"]>;
  type Owner = Pick<
    Load,
    | "workspace"
    | "hostInputs"
    | "hostInputHashes"
    | "hostInputRealpaths"
    | "compilerTarget"
    | "project"
    | "descriptorReadsDeclared"
    | "discoveryInputsComplete"
    | "observationsComplete"
    | "workspaceReplayRequired"
  >;

  interface Operations {
    files?: readonly string[];
    sources(): readonly string[];
    build(
      options: RunBuildOptions,
      execution: Execution,
      compilers: readonly ITtscLoadedNativePlugin[],
    ): TtscBuildResult;
    load(
      tsconfig: string,
      publish?: Publish,
      describe?: RunBuildOptions["onDescriptorInputs"],
    ): WatchInputPublication.Sequence<Owner>;
  }

  interface Admission {
    compilers: readonly ITtscLoadedNativePlugin[];
    configs: string[];
    roots: (string | undefined)[];
    entries: number[];
    registrations: number[];
    transforms: ITtscLoadedNativePlugin[];
    inputs: Record<string, string>;
    aliases: Record<string, string>;
    directories: readonly string[];
  }

  // Keep only the latest validated chain.
  const admissions = new WeakMap<Execution, Admission>();

  // The files of the Program a watched execution's resident host last held.
  const programs = new WeakMap<Execution, readonly string[]>();

  /** Which package's config owns each source, and what decided it. */
  interface Ownership {
    /** The Program's files, once a listing or a compile named them. */
    files: readonly string[] | undefined;
    /** Whether the project can hold another package's source at all. */
    reachable: boolean;
    owners: ReadonlyMap<string, readonly string[]>;
    unowned: readonly string[];
    inputs: Readonly<Record<string, string>>;
  }

  // The last answer of a watched execution. Everything that decided it is
  // watched, so it stands while the watch certifies that only sources changed.
  const ownerships = new WeakMap<Execution, Ownership>();

  /**
   * Return undefined when the ordinary upstream emitter owns this build.
   *
   * @evidence contracts/common.md#principled-implementation Uses the actual owner descriptors before invoking the compiler. The driver can reject an incomplete plan before writing.
   * @evidence contracts/common.md#clear-and-simple-design Every bypass delegates to the same original build or upstream fallthrough.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A disabled plugin load cannot acquire an owner or start another compiler.
   * @evidence contracts/common.md#meaningful-documentation The result distinguishes upstream fallthrough from a completed compiler action.
   * @evidence contracts/portability.md#os-neutral-implementation Temporary paths are selected outside the project and removed on success and failure.
   * @evidence contracts/performance.md#efficient-algorithms Each participating owner loads once. Repeated source registrations are indexed by physical source.
   * @evidence contracts/performance.md#reuse-equivalent-work The existing utility binary serves all covered sources. Only new libraries require one combined link.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A watch joins a displaced writer before handing off emit. A one-shot build's plan file is deleted on exit, and a resident host's belongs to the watch that named it. One validated admission per watched execution survives until its replacement or release.
   */
  export function* emit(
    options: RunBuildOptions,
    execution: Execution,
    compilers: readonly ITtscLoadedNativePlugin[],
    operations: Operations,
  ): WatchInputPublication.Sequence<TtscBuildResult | undefined> {
    const inputs: Record<string, string> | undefined =
      options.onWorkspaceInputs === undefined ? undefined : {};
    try {
      return yield* select(options, execution, compilers, operations, inputs);
    } finally {
      if (inputs) options.onWorkspaceInputs!(inputs);
    }
  }

  /**
   * Compare the files the upstream compiler reported after an emit with those
   * its plan knew, and keep them for the next plan (samchon/ttsc#2470).
   *
   * @param members The files the compile reported. An absent or withdrawn
   *   report leaves the next plan to list the Program.
   * @returns True when a source joined that the plan did not know. It may
   *   belong to another package, so the caller plans again over `members`.
   * @evidence contracts/common.md#principled-implementation The compiler's own report judges the plan that let it emit.
   * @evidence contracts/common.md#clear-and-simple-design The plan's one memory is read and replaced in one step.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a report nothing is remembered, and no joined source is taken for the project's own.
   * @evidence contracts/common.md#meaningful-documentation The parameter and the result say what each outcome asks of the caller.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Both lists carry the compiler's own spelling.
   * @evidence contracts/performance.md#efficient-algorithms An unchanged frozen list costs no traversal. Other reports need at most one ordered comparison and a set difference for joined sources.
   * @evidence contracts/performance.md#reuse-equivalent-work The report spares the next plan a second load. Equal files in the same order transfer the classification to the new report.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A replacement or withdrawal releases the prior report. A watch keeps at most one classification and its list.
   */
  export function confirm(
    execution: Execution,
    members: readonly string[] | undefined,
  ): boolean {
    const known = programs.get(execution);
    const planned = ownerships.get(execution)?.files;
    nameFiles(execution, members);
    if (known === undefined || !members?.length) return false;
    programs.set(execution, members);
    return joined(planned ?? known, members);
  }

  /** A plan names the exact paths the compiler reported. */
  function joined(
    known: readonly string[],
    members: readonly string[],
  ): boolean {
    if (known === members) return false;
    const named = new Set(known);
    return members.some((file) => !named.has(file) && !isDeclarationFile(file));
  }

  /**
   * A project that reaches no other package first learns its files here.
   * Otherwise the classification follows an equal report, so later edits no
   * longer compare it with the original listing (#3530).
   */
  function nameFiles(
    execution: Execution,
    files: readonly string[] | undefined,
  ): void {
    if (!files?.length) {
      programs.delete(execution);
      ownerships.delete(execution);
      return;
    }
    const held = ownerships.get(execution);
    if (held === undefined || held.files === files) return;
    if (!held.reachable) held.files = files;
    else if (!same(held.files!, files)) ownerships.delete(execution);
    else if (Object.isFrozen(files)) held.files = files;
  }

  /**
   * The last answer, if every change since is an edit of a source it knew. The
   * text of a source decides no owner, but a link or a directory put in its
   * place does.
   */
  function standingOwnership(
    execution: Execution,
    edited: readonly string[] | undefined,
  ): Ownership | undefined {
    const held = ownerships.get(execution);
    if (edited === undefined || held?.files === undefined) return undefined;
    if (edited.length === 0) return held;
    const sources = SourceImports.program(held.files).members;
    return edited.every(
      (file) =>
        sources.has(file) &&
        fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() === true,
    )
      ? held
      : undefined;
  }

  function* select(
    options: RunBuildOptions,
    execution: Execution,
    compilers: readonly ITtscLoadedNativePlugin[],
    operations: Operations,
    inputs: Record<string, string> | undefined,
  ): WatchInputPublication.Sequence<TtscBuildResult | undefined> {
    // A watch's resident host may answer an emit; a runtime build keeps the one
    // run its proof belongs to. A host that did not answer is not asked again.
    let resident =
      options.residentBuild !== undefined &&
      options.forceEmitProvenance !== true &&
      options.runtimeCacheDir === undefined;
    function* ask(
      selected: RunBuildOptions,
      context: Execution,
    ): WatchInputPublication.Sequence<TtscBuildResult | undefined> {
      if (!resident) return undefined;
      const answer: { result?: TtscBuildResult } = {};
      yield options.residentBuild!(selected, context).then((result) => {
        answer.result = result;
      });
      resident = answer.result !== undefined;
      return answer.result;
    }
    // The invoking project's own chain.
    function* ordinary(): WatchInputPublication.Sequence<
      TtscBuildResult | undefined
    > {
      let result: TtscBuildResult | undefined;
      if (compilers.length !== 0) result = yield* ask(options, execution);
      if (result === undefined) {
        const retiring = options.retireTransformHost?.();
        if (retiring) yield retiring;
        if (compilers.length === 0) return undefined;
        result = operations.build(options, execution, compilers);
      }
      nameFiles(execution, result.programFiles);
      if (inputs) recordHostInputs(inputs, result);
      return result;
    }
    if (
      options.emit === false ||
      options.plugins === false ||
      options.forceEmitProvenance ||
      execution.pluginConfigDir !== undefined ||
      SidecarEnvironment.read(options.env, "TTSC_PLUGIN_CONFIG_DIR") !==
        undefined ||
      !compilers.every(isLinkedTransform) ||
      (compilers.length !== 0 &&
        compilers[0]!.capabilities?.fileTransformProjects !== true) ||
      SidecarEnvironment.read(options.env, "TTSC_LINKED_TRANSFORM_PROJECTS") !==
        undefined
    )
      return yield* ordinary();

    const consulted: Record<string, string> = {};
    const observe =
      inputs === undefined
        ? undefined
        : (paths: readonly string[], observed?: string) => {
            for (const file of paths) {
              if (observed !== undefined)
                joinWorkspaceInput(inputs, file, observed);
              else inputs[file] ??= observeWorkspaceInput(file, "");
              consulted[file] = inputs[file]!;
            }
          };
    // Both walk the workspace, so neither runs while the last answer stands.
    let discovered:
      | { scope: ReturnType<typeof RuntimeProjectOwnership.workspaceBuild> }
      | undefined;
    const workspace = () =>
      (discovered ??= {
        scope: RuntimeProjectOwnership.workspaceBuild(
          execution.tsconfig,
          observe,
        ),
      }).scope;
    const last =
      inputs === undefined
        ? undefined
        : standingOwnership(execution, options.editedFiles);
    // The files a check reports are asked about even where none seemed in reach.
    const standing =
      last?.reachable === false && operations.files !== undefined
        ? undefined
        : last;
    if (standing)
      for (const [file, seen] of Object.entries(standing.inputs))
        observe!([file], seen);
    const reaches = (): boolean => {
      const scope = workspace();
      return (
        scope !== undefined &&
        (operations.files !== undefined ||
          canReachOwner(options, execution, scope))
      );
    };
    const reachable = standing?.reachable ?? reaches();
    // The resident host of a watch reads one plan file again for every emit and
    // refuses to write a source the plan does not name. Its own last answer can
    // therefore stand for a listing, which loads the Program a second time
    // (samchon/ttsc#2427).
    let plans = resident && options.residentPlanFile !== undefined;
    let files = reachable
      ? (operations.files ?? (plans ? programs.get(execution) : undefined))
      : [];
    let current = operations.files !== undefined || !reachable;
    // The upstream compiler tells what joined only after it wrote the outputs,
    // so a remembered list is confirmed before it emits if anything may have
    // (samchon/ttsc#2585).
    const unproved = (): boolean =>
      !current &&
      (compilers.length !== 0 || options.sourcesMayJoin?.(files!) === true);
    const physical = createPhysicalPathReader();
    const assign = (
      sources: readonly string[],
    ): Pick<Ownership, "owners" | "unowned"> => {
      const owners = new Map<string, string[]>();
      const unowned: string[] = [];
      for (const file of sources) {
        if (isDeclarationFile(file)) continue;
        const real = physical(file);
        if (real !== file) observe?.([file], "realpath:" + real);
        const owner = workspace()?.owner(real) ?? null;
        if (owner === null) unowned.push(file);
        else {
          let owned = owners.get(owner);
          if (owned === undefined) owners.set(owner, (owned = []));
          owned.push(file);
        }
      }
      return { owners, unowned };
    };
    for (;;) {
      if (files === undefined) {
        files = operations.sources();
        current = true;
        // The upstream compiler checks no plan, but its own report follows, and
        // `confirm` compares the two (samchon/ttsc#2470).
        if (plans && compilers.length === 0) programs.set(execution, files);
      }
      const answer: Pick<Ownership, "owners" | "unowned"> =
        standing !== undefined && (!reachable || same(standing.files!, files))
          ? standing
          : assign(files);
      const { owners } = answer;
      if (inputs !== undefined && answer !== standing)
        ownerships.set(execution, {
          // An alias can change a caller's array after we assign the owners.
          files: reachable
            ? Object.isFrozen(files)
              ? files
              : Object.freeze(files.slice())
            : operations.files,
          reachable,
          owners,
          unowned: answer.unowned,
          inputs: consulted,
        });
      // The invoking project's chain alone takes a plan too while a resident
      // host can check it, since the edit may have reached a sibling's source.
      const alone =
        plans &&
        reachable &&
        compilers[0]?.capabilities?.residentBuild === true;
      if (owners.size === 0) {
        if (!alone && unproved()) {
          files = undefined;
          continue;
        }
        admissions.delete(execution);
        if (options.onWorkspaceSources) yield options.onWorkspaceSources([]);
        if (!alone) return yield* ordinary();
      }

      let admission: Pick<
        Admission,
        "configs" | "entries" | "registrations" | "roots" | "transforms"
      >;
      const handoff = { refused: false };
      try {
        admission =
          owners.size === 0
            ? {
                configs: [],
                roots: [],
                entries: compilers.map(() => 0),
                registrations: compilers.map((_, index) => index),
                transforms: [...compilers],
              }
            : yield* prepare(
                witnessRefusal(options, handoff),
                execution,
                compilers,
                [...owners.keys()],
                operations,
                inputs,
              );
      } catch (error) {
        // The package may have broken in the save that ended its use, and only
        // a listing tells whether the Program still holds its sources
        // (samchon/ttsc#2510). A watch that refused has ended or fails alike.
        if (current || handoff.refused) throw error;
        files = undefined;
        continue;
      }
      const { entries, registrations, transforms } = admission;
      if (
        transforms.length === 0 ||
        (!alone && admission.roots.every((root) => root === undefined))
      ) {
        if (!unproved()) return yield* ordinary();
        files = undefined;
        continue;
      }
      const unowned = [...answer.unowned];
      const projects = [
        {
          cwd: execution.projectRoot,
          tsconfig: execution.tsconfig,
          sources: [] as readonly string[],
        },
      ];
      for (const [index, tsconfig] of admission.configs.entries()) {
        const cwd = admission.roots[index];
        const sources = owners.get(tsconfig)!;
        if (cwd === undefined) appendItems(unowned, sources);
        else projects.push({ cwd, tsconfig, sources });
      }
      const plan = JSON.stringify({
        projects,
        entries,
        registrations,
        default: 0,
        unowned,
      });
      const through = (planFile: string): [RunBuildOptions, Execution] => [
        {
          ...options,
          env: SidecarEnvironment.merge(options.env, {
            TTSC_LINKED_TRANSFORM_PROJECTS: planFile,
          }),
        },
        { ...execution, nativePlugins: transforms },
      ];
      if (compilers.length === 0) {
        const retiring = options.retireCompilerState?.();
        if (retiring) yield retiring;
      }
      const kept = plans
        ? options.residentPlanFile!(planName(entries, registrations))
        : undefined;
      if (kept !== undefined) {
        fs.writeFileSync(kept, plan);
        const result: TtscBuildResult | undefined = yield* ask(
          ...through(kept),
        );
        if (result !== undefined) {
          const members = result.programFiles;
          if (members !== undefined) {
            const planned = ownerships.get(execution)?.files;
            nameFiles(execution, members);
            if (members.length !== 0) programs.set(execution, members);
            // The host refused a source that joined its Program. It keeps that
            // Program, so asking with the completed plan only emits.
            if (
              result.status !== 0 &&
              members.length !== 0 &&
              joined(planned ?? files, members)
            ) {
              files = members;
              current = true;
              continue;
            }
          }
          if (inputs) recordHostInputs(inputs, result);
          return result;
        }
      }
      if (plans) {
        // No host reads a plan now, so nothing checks a remembered list.
        plans = false;
        if (!current) {
          files = undefined;
          continue;
        }
        if (projects.length === 1) return yield* ordinary();
      }
      const retiring = options.retireTransformHost?.();
      if (retiring) yield retiring;
      // The directory's name tells its owner, so a later process removes what a
      // killed build left.
      const directory = createProjectTempDirectory(
        "ttsc-transform-plan-",
        execution.projectRoot,
        [path.dirname(execution.tsconfig)],
      );
      try {
        const planFile = path.join(directory, "plan.json");
        fs.writeFileSync(planFile, plan);
        const result = operations.build(...through(planFile), transforms);
        if (inputs) recordHostInputs(inputs, result);
        return result;
      } finally {
        OwnedTempDirectory.forget(directory);
        fs.rmSync(directory, { force: true, recursive: true });
      }
    }
  }

  /** Tell a watch that refuses a registration from a package that fails. */
  function witnessRefusal(
    options: RunBuildOptions,
    handoff: { refused: boolean },
  ): RunBuildOptions {
    // One signature for the synchronous and the asynchronous handler, since the
    // arguments of a union of functions cannot be spread into it.
    const publish:
      | ((...args: Parameters<Publish>) => void | Promise<void>)
      | undefined = options.onWorkspaceSources;
    if (publish === undefined) return options;
    return {
      ...options,
      onWorkspaceSources: (...args: Parameters<Publish>) => {
        const done = publish(...args);
        return done instanceof Promise
          ? done.catch((error: unknown) => {
              handoff.refused = true;
              throw error;
            })
          : done;
      },
    };
  }

  function same(left: readonly string[], right: readonly string[]): boolean {
    return (
      left === right ||
      (left.length === right.length &&
        left.every((file, index) => file === right[index]))
    );
  }

  /**
   * One name per chain. The host keeps the environment it started with, so
   * another chain names another file and thereby selects another host.
   */
  function planName(
    entries: readonly number[],
    registrations: readonly number[],
  ): `plan-${string}.json` {
    const shape = createHash("sha256")
      .update(JSON.stringify([entries, registrations]))
      .digest("hex");
    return `plan-${shape.slice(0, 16)}.json`;
  }

  function* prepare(
    options: RunBuildOptions,
    execution: Execution,
    compilers: readonly ITtscLoadedNativePlugin[],
    configs: string[],
    operations: Operations,
    inputs?: Record<string, string>,
  ): WatchInputPublication.Sequence<Admission> {
    const cached = admissions.get(execution);
    if (
      inputs &&
      options.onWorkspaceSources &&
      cached &&
      cached.compilers.length === compilers.length &&
      compilers.every((plugin, index) => plugin === cached.compilers[index]) &&
      cached.configs.length === configs.length &&
      configs.every((config, index) => config === cached.configs[index]) &&
      !workspaceInputsChanged(cached.inputs) &&
      !workspaceInputsChanged(cached.aliases) &&
      (cached.transforms.length === 0 ||
        fs.existsSync(cached.transforms[0]!.binary))
    ) {
      for (const [file, seen] of Object.entries(cached.inputs))
        joinWorkspaceInput(inputs, file, seen);
      yield options.onWorkspaceSources(cached.directories);
      if (
        cached.transforms.length !== 0 &&
        cached.transforms[0]!.binary !== compilers[0]?.binary
      )
        touchPluginCacheEntryInUse(cached.transforms[0]!.binary);
      return cached;
    }
    admissions.delete(execution);
    const roots: (string | undefined)[] = [];
    const entries = compilers.map(() => 0);
    const registrations = compilers.map((_, index) => index);
    const positions = new Map(
      compilers.map((plugin, index) => [plugin.source, index]),
    );
    const sources = compilers.map((plugin) => plugin.source);
    const dependencies: Omit<ITtscLoadedNativePlugin, "binary">[] = [];
    const observed: Record<string, string> = {};
    const aliases: Record<string, string> = {};
    const watched = new Set<string>();
    let reusable =
      inputs !== undefined && options.onWorkspaceSources !== undefined;
    let linker: Load["workspace"];
    const environment: NonNullable<Load["workspaceInputs"]> = {};
    const publish = options.onWorkspaceSources;
    let target = execution.pluginLoad?.compilerTarget;
    let project = 0;
    for (const tsconfig of configs) {
      let owner: Owner;
      let described: readonly string[] = [];
      let selected: readonly string[] = [];
      const since = Date.now();
      try {
        owner = yield* operations.load(
          tsconfig,
          publish === undefined
            ? undefined
            : (...args: Parameters<Publish>) => {
                const [directories, identities, workspace, repaired] = args;
                selected = directories;
                if (workspace !== undefined)
                  Object.assign(environment, workspace);
                return publish(
                  watched.size === 0
                    ? directories
                    : [
                        ...watched,
                        ...directories.filter((dir) => !watched.has(dir)),
                      ],
                  identities,
                  workspace === undefined ? undefined : { ...environment },
                  repaired,
                );
              },
          inputs === undefined
            ? undefined
            : (files) => {
                described = files;
              },
        );
      } catch (error) {
        if (inputs) {
          // `recordHostInputs` names them after a load that succeeds. This one
          // tells no content it read, so the time of a file decides whether it
          // still holds that.
          const times = LocalEntryTimes.ofProject(path.dirname(tsconfig));
          for (const file of [tsconfig, ...described]) {
            const observed = observeWorkspaceInput(file, "sha256:");
            joinWorkspaceInput(
              inputs,
              file,
              movedSince(file, since, times) ? undefined : observed,
            );
          }
        }
        throw error;
      }
      if (inputs) {
        // A later owner can fail before the plan is complete. Keep the
        // watch current without caching a partially loaded chain.
        reusable = recordHostInputs(observed, owner, inputs) && reusable;
        for (const [file, physical] of Object.entries(
          owner.hostInputRealpaths,
        )) {
          if (typeof physical === "string") {
            const witness = "realpath:" + keepDrive(file, physical);
            if (aliases[file] !== undefined && aliases[file] !== witness)
              reusable = false;
            aliases[file] = witness;
          }
        }
        for (const directory of selected) watched.add(directory);
      }
      reusable &&=
        owner.descriptorReadsDeclared &&
        owner.discoveryInputsComplete &&
        owner.observationsComplete !== false &&
        !owner.workspaceReplayRequired;
      if (owner.compilerTarget !== undefined)
        target ??= loadNativeHostPath().CompilerTarget.resolve(
          execution.projectRoot,
          options.env ?? process.env,
          execution.identities,
        );
      if (
        owner.compilerTarget !== undefined &&
        (!owner.workspace || owner.compilerTarget !== target)
      ) {
        roots.push(undefined);
        continue;
      }
      roots.push(owner.project.root);
      ++project;
      for (const plugin of owner.workspace?.plugins ?? []) {
        let position = positions.get(plugin.source);
        if (position === undefined) {
          position = sources.length;
          positions.set(plugin.source, position);
          sources.push(plugin.source);
          linker ??= owner.workspace;
        }
        registrations.push(position);
        entries.push(project);
        dependencies.push(plugin);
      }
    }
    const directories = [...watched];
    let binary = compilers[0]?.binary;
    if (linker) {
      try {
        binary = linker.link(sources);
      } finally {
        const linked = linker.environment();
        if (linked) {
          reusable = false;
          if (publish)
            yield publish(directories, undefined, {
              ...environment,
              ...linked,
            });
        }
      }
    }
    const transforms =
      linker === undefined
        ? [...compilers]
        : compilers.map((plugin) => ({ ...plugin, binary: binary! }));
    for (const plugin of dependencies)
      transforms.push({ ...plugin, binary: binary! });
    const admission = {
      compilers,
      configs,
      roots,
      entries,
      registrations,
      transforms,
      inputs: observed,
      aliases,
      directories,
    };
    if (reusable) admissions.set(execution, admission);
    return admission;
  }

  /**
   * Whether a file or link changed after `since`. A folder counts as standing,
   * since only its presence is observed.
   */
  function movedSince(
    file: string,
    since: number,
    times: LocalEntryTimes,
  ): boolean {
    try {
      const stats = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      return (
        stats !== undefined &&
        !stats.isDirectory() &&
        !changedBeforeRead(
          times.changedAt(file, WatchFileSnapshot.changedAt(stats)),
          since,
        )
      );
    } catch {
      return false;
    }
  }

  /** TypeScript-Go defaults rootDir to the selected config's directory. */
  function canReachOwner(
    options: RunBuildOptions,
    execution: Execution,
    scope: Workspace,
  ): boolean {
    const compiler = execution.project.compilerOptions;
    const root =
      options.passthrough?.length || compiler.preserveSymlinks === true
        ? undefined
        : typeof compiler.rootDir === "string"
          ? realPath(
              path.resolve(path.dirname(execution.tsconfig), compiler.rootDir),
            )
          : scope.directory;
    // A wider root can admit any member, but it cannot create a member.
    const unrestricted =
      root === undefined ||
      isOutsideRelativePath(path.relative(scope.root, root));
    if (unrestricted && scope.root !== scope.workspaceRoot) return true;
    const candidates = scope.candidates();
    if (candidates === null) return true;
    for (const member of candidates) {
      if (member === scope.root) continue;
      if (unrestricted) return true;
      if (isOutsideRelativePath(path.relative(scope.root, member))) continue;
      if (
        !isOutsideRelativePath(path.relative(root, member)) ||
        !isOutsideRelativePath(path.relative(member, root))
      )
        return true;
    }
    return false;
  }
}
