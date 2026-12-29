import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { OwnedTempDirectory } from "../../../internal/OwnedTempDirectory";
import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { createProjectTempDirectory } from "../../../internal/createProjectTempDirectory";
import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { isMissingPathError } from "../../../system/path/isMissingPathError";
import { GoEnvironmentReading } from "./GoEnvironmentReading";
import { GoSourceInputs } from "./GoSourceInputs";
import { GoToolResolution } from "./GoToolResolution";
import { GoWorkspaceEnvironment } from "./GoWorkspaceEnvironment";
import { PluginBuildEnvironmentWitness } from "./PluginBuildEnvironmentWitness";
import { PluginContentIdentities } from "./PluginContentIdentities";
import { PluginLoadAnswers } from "./PluginLoadAnswers";
import { SourcePluginAdmission } from "./SourcePluginAdmission";
import { SourcePluginWorkspace } from "./SourcePluginWorkspace";
import { ensureExecutableGoToolchain } from "./ensureExecutableGoToolchain";
import { goCommandFailure } from "./goCommandFailure";
import { goToolchainVariables } from "./goToolchainVariables";
import { isPathWithin } from "./isPathWithin";
import { readPluginBuildEnvironment } from "./readPluginBuildEnvironment";
import { resolveGoCompiler } from "./resolveGoCompiler";
import { resolvePluginGoModule } from "./resolvePluginGoModule";
import { spawnGoTool } from "./spawnGoTool";

/**
 * Observe Go-selected packages under the native builder's workspace policy.
 *
 * Metadata does not compile dependencies or certify a later build. A cold build
 * admits its packages from a selection of the same content in its own load, and
 * otherwise observes them in its proven, materialized workspace.
 *
 * @evidence contracts/common.md#principled-implementation The selected Go tool, effective environment, shared workspace writer and actual copied package inputs determine package names and errors; Go remains the build-constraint and package-validity authority.
 * @evidence contracts/common.md#clear-and-simple-design One namespace separates contextual observation, metadata framing and ownership admission; source-only contributions are observed inside their selected host module.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No filename exception or partial tag parser classifies packages. Go Error and empty production-file selections are rejected rather than trusting Name from an erroneous package.
 * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes metadata selection from compilation and later materialized admission.
 * @evidence contracts/portability.md#os-neutral-implementation Native path/fs operations and the shared Go tool selector preserve environment-name and path identity without blanket case folding; Go itself applies target platform and cgo selection.
 * @evidence contracts/performance.md#efficient-algorithms One list command observes all distinct package entries in each prepared context. Context materialization traverses and copies admitted host/contributor files; workspace setup delegates manifest commands and list skips dependency loading. Framing and JSON parsing process complete output bytes, and retained results scale with selected packages/files.
 * @evidence contracts/performance.md#reuse-equivalent-work Entries are deduplicated within a contextual observation; callers group equivalent module contexts for one load. With a record store, a successful selection is answered across loads and processes under an identity built from the content of everything Go reads, so any source, overlay, contributor, manifest, Go variable or toolchain change observes Go again (#1721); erroneous selections are never recorded. Within a load a build takes the proven selection of equal content (#2779).
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each metadata scratch has finally-based cleanup, and capture resources belong to spawnGoTool. After a lost command the scratch stays until this process ends (SourceNativeRetirement); results and complete output remain caller-owned with no independent byte ceiling.
 */
export namespace NativeSourcePackages {
  /**
   * Go-selected package identity, production files and diagnostic.
   *
   * @evidence contracts/common.md#principled-implementation Go supplies these observations; Name alone is not valid ownership when Error exists or production files are absent.
   * @evidence contracts/common.md#clear-and-simple-design One record preserves the fields needed by admission without interpreting constraints.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A record is not proof of compilation or later input stability.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Dir preserves native spelling; other fields are Go-owned text.
   * @evidence contracts/performance.md#efficient-algorithms A type executes no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work The type establishes no result cache.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The type acquires no handles; its caller owns record lifetime.
   */
  export interface Package {
    /** Physical package directory reported by Go. */
    Dir?: string;

    /** Selected package name; an error does not make it authoritative. */
    Name?: string;

    /** Selected ordinary Go source basenames. */
    GoFiles?: string[];

    /** Selected cgo source basenames. */
    CgoFiles?: string[];

    /** Go-owned package diagnostic. */
    Error?: { Err: string };
  }

  /**
   * One plugin source to observe.
   *
   * @evidence contracts/common.md#principled-implementation The source names the package; a module given beside it is the caller's own resolution of the same source.
   * @evidence contracts/common.md#clear-and-simple-design Both batch selections take one input type.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without a resolved module the source is resolved here, never assumed to be a root.
   * @evidence contracts/common.md#meaningful-documentation Each member states its origin.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The resolver keeps native path semantics.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work A load that resolved its sources lends the result.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the record.
   */
  export interface SelectionInput {
    /** Absolute package directory or `go.mod`. */
    source: string;

    /** The plugin's name in an error. */
    label: string;

    /** What `resolvePluginGoModule` found for `source` in this load. */
    module?: { entry: string; moduleRoot: string };
  }

  /**
   * One load's readings, shared by its package selections and its builds:
   * source directory digests and module build-environment digests, each by
   * absolute directory. The builds fill and report the same maps, so a load
   * reads each directory and each module's toolchain once.
   *
   * @evidence contracts/common.md#principled-implementation The maps and the overlay list carry readings already taken in this load under its fixed effective environment and compiler line; builds still take their own environment reading with a witness.
   * @evidence contracts/common.md#clear-and-simple-design The readings already owned by the loader travel together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The maps never outlive the load; cross-process reuse belongs to the record store.
   * @evidence contracts/common.md#meaningful-documentation Members state their keys and values.
   * @evidence contracts/portability.md#os-neutral-implementation Keys are native absolute paths.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidence contracts/performance.md#reuse-equivalent-work Selections and builds of one load share one reading per directory and module.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The loader owns both maps for one load.
   */
  export interface SelectionReadings {
    /** `pluginSourceDigest` of each directory this load read. */
    sources?: Map<string, string>;

    /** Build-environment digest of each module root this load read. */
    environments?: Map<string, string>;

    /**
     * Witness of each reading in `environments`, so a build of the same
     * directory keys on that reading instead of probing Go again.
     */
    witnesses?: Map<string, PluginBuildEnvironmentWitness.Record>;

    /**
     * The ttsc overlay modules of this load's compiler line
     * (`SourcePluginWorkspace.findTtscOverlayDirs`), found once for the load.
     */
    overlays?: readonly string[];

    /**
     * Packages this load selected from proven inputs, by {@link selectionKey}. A
     * build of the same inputs admits its packages from here instead of running
     * the same `go list` again (samchon/ttsc#2779).
     */
    selections?: Map<string, Package>;

    /**
     * Current native witness observations shared only across one synchronous
     * batch of package selections; never reused across yields or builds. They
     * serve the checks that decide whether a recorded reading or answer
     * replaces a new one; a check that follows a new reading observes again.
     * `propose` and `ownPackages` open their own batch when it is absent; a
     * load that runs several selections in one step lends them one.
     */
    currentWitnessReadings?: Map<string, string>;
  }

  /**
   * Name one selected package by the content it was selected from.
   *
   * One load has one set of Go variables, so what Go reads for a package is its
   * module, the linked source copied to the entry, if any, and the toolchain
   * and settings of the workspace. Names, not paths, make the copy a selection
   * read and the copy a build compiles the same input.
   *
   * @param props.module Digest of the owning module.
   * @param props.entry Package path below the module.
   * @param props.linked Digest of the source copied to that path.
   * @param props.environment Environment digest of the generated workspace.
   * @evidence contracts/common.md#principled-implementation Equal digests of every contributing input give equal selections; a moved input changes the name.
   * @evidence contracts/common.md#clear-and-simple-design The selection that publishes and the build that looks up share one name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a path nor a plugin's name stands for content.
   * @evidence contracts/common.md#meaningful-documentation The comment lists what decides a selection and why paths stay out.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Entries carry Go's own separators.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One serialization of four short strings.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The load owns the map the name is used in.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function selectionKey(props: {
    module: string;
    entry: string;
    linked: string | null;
    environment: string;
  }): string {
    return JSON.stringify([
      props.module,
      props.entry,
      props.linked,
      props.environment,
    ]);
  }

  /**
   * Observe entries together in a private module layout for their context.
   *
   * @evidence contracts/common.md#principled-implementation The original source module pins the selected native Go tool before copying. Actual observations retain their owning manifests; prospective nested observations replace only scratch root manifests with the maintained generic host manifests. Source-only final admissions enter their selected host module.
   * @evidence contracts/common.md#clear-and-simple-design Copying, workspace construction and batched reading have separate owners.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Go interprets tags, suffixes, cgo and manifests; selected errors are returned for admission, not overwritten by guessed kinds.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native copy/path and selected tool/environment owners preserve platform identity; contribution target containment is checked.
   * @evidence contracts/performance.md#efficient-algorithms Copies admitted host/contributor bytes and enumerates entries; workspace setup reads manifests and one list command skips dependencies.
   * @evidence contracts/performance.md#reuse-equivalent-work All entries share one prepared context; optional readers are scoped to one load and the same selected tool/effective environment. A supplied record store answers an equal selection without copying or running Go, under the content identity of the module, contributors, overlays, proposal manifests, toolchain/environment digest, Go variables, entries and command; an answer is recorded only when the copies matched their keyed digests, no package reported an error and the overlays and proposal manifests still held their digests after Go ran.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Finally releases the owned scratch, unless a command was lost. Capture cleanup remains delegated. The source and workspace checks share one observation per distinct input from the end of Go list through publication.
   */
  export function inspect(opts: {
    source: string;
    pluginName: string;
    projectRoot?: string;
    env?: NodeJS.ProcessEnv;
    packages: readonly { entry: string; source?: string; name?: string }[];
    readers?: Map<string, SourcePluginWorkspace.GoModReader>;
    proposal?: boolean;

    /** Module root of `source`, when the caller resolved it already. */
    moduleRoot?: string;

    /**
     * Source of the generic host whose root manifests a proposal takes; the
     * installed utility host by default.
     */
    proposalHost?: string;

    /**
     * Record store under which an equal selection is answered without Go
     * (#1721); without it every load runs the full observation.
     */
    identities?: PluginContentIdentities.Store;

    /**
     * The load's source and environment readings, shared with its builds so one
     * load reads each directory and each module's toolchain once.
     */
    readings?: SelectionReadings;
  }): Package[] {
    const env = SidecarEnvironment.merge(opts.env ?? process.env);
    const moduleRoot =
      opts.moduleRoot ??
      resolvePluginGoModule(opts.source, opts.pluginName).moduleRoot;
    const compiler = resolveGoCompiler(env);
    const launcherWitness: PluginBuildEnvironmentWitness.Record = new Map();
    const goBinary = GoToolResolution.resolveGoToolForBuild(
      compiler.binary,
      env,
      moduleRoot,
      launcherWitness,
    );
    ensureExecutableGoToolchain(goBinary, compiler.bundled);
    if (path.isAbsolute(goBinary))
      PluginBuildEnvironmentWitness.add(launcherWitness, goBinary);
    GoEnvironmentReading.reportRecovery(launcherWitness, moduleRoot);
    const hostModule =
      opts.proposal === true
        ? resolvePluginGoModule(
            opts.proposalHost ?? genericHostSource(),
            opts.pluginName,
          ).moduleRoot
        : undefined;
    // WARNING (#1721): never drop this lookup or narrow its identity. Without
    // it every warm launch and every unplugin generation copied the module
    // twice and ran `go list` twice (6 s+ on Windows) to rediscover an answer
    // its unchanged inputs already determined.
    const selection =
      opts.identities === undefined
        ? undefined
        : selectionIdentity(
            opts,
            moduleRoot,
            hostModule,
            goBinary,
            env,
            opts.identities,
            launcherWitness,
          );
    GoEnvironmentReading.reportRecovery(selection?.witness, moduleRoot);
    const identity = selection?.identity;
    const useOrigin =
      selection !== undefined &&
      GoWorkspaceEnvironment.canUseOrigin(env, selection.witness);
    // The selection identity carries the module's Go reading, which keys the
    // whole environment; the workspace adds only what can make it select
    // another toolchain (samchon/ttsc#1951).
    const workspaceIdentity = [
      "package-selection",
      identity,
      goBinary,
      goToolchainVariables(env),
    ];
    let workspace =
      useOrigin || selection === undefined
        ? undefined
        : GoWorkspaceEnvironment.recall(
            opts.identities,
            workspaceIdentity,
            opts.readings?.currentWitnessReadings,
          );
    // A proposal reads its module under other manifests than its build does.
    const share = (observations: readonly Package[]): void => {
      if (selection === undefined || opts.proposal === true) return;
      for (const [
        index,
        [entry, , linked],
      ] of selection.identity.entries.entries())
        opts.readings?.selections?.set(
          selectionKey({
            module: selection.identity.module,
            entry,
            linked,
            environment: workspace?.value ?? selection.identity.environment,
          }),
          observations[index]!,
        );
    };
    if (selection !== undefined && (useOrigin || workspace !== undefined)) {
      const recalled = recallSelection(
        PluginLoadAnswers.read(opts.identities, SELECTION_ANSWER, [
          selection.identity,
          workspace?.value ?? null,
        ]),
        moduleRoot,
        opts.packages.length,
      );
      if (
        recalled !== undefined &&
        PluginBuildEnvironmentWitness.reusable(
          selection.witness,
          opts.readings?.currentWitnessReadings,
        )
      ) {
        share(recalled);
        return recalled;
      }
    }
    const overlays = opts.readings?.overlays ?? selectionOverlayDirs(env);
    const sourceRoots = [
      moduleRoot,
      ...overlays,
      ...opts.packages.flatMap(({ source }) =>
        source === undefined ? [] : [source],
      ),
    ];
    const scratch = createProjectTempDirectory(
      "ttsc-package-selection-",
      opts.projectRoot ?? moduleRoot,
      sourceRoots,
    );
    let taskFailure: { error: unknown } | undefined;
    try {
      const copied = SourcePluginWorkspace.materialize(moduleRoot, scratch);
      // An answer is recorded only for the copy its identity describes: a
      // module edited between the identity reading and the copy observed
      // other bytes than the key names.
      let copiesKeyed = copied === identity?.module;
      if (hostModule !== undefined) {
        // Only root manifests change. Relative Go inputs retain the source
        // module layout, while its irrelevant graph/toolchain stays inactive.
        for (const name of HOST_MANIFESTS) {
          const manifest = path.join(hostModule, name);
          const target = path.join(scratch, name);
          if (fs.existsSync(manifest)) fs.copyFileSync(manifest, target);
          else fs.rmSync(target, { force: true });
        }
      }
      for (const [index, input] of opts.packages.entries()) {
        if (input.source === undefined) continue;
        const contributor = { source: input.source, name: input.name! };
        SourcePluginAdmission.requireContributorPackage(
          opts.pluginName,
          contributor,
        );
        const entry = input.entry;
        const target = path.resolve(scratch, entry);
        if (!isPathWithin(target, scratch) || target === scratch)
          throw new Error("ttsc: invalid package selection target");
        if (fs.existsSync(target))
          throw new Error(
            `ttsc: package selection target already exists: ${target}`,
          );
        const digest = SourcePluginWorkspace.materialize(input.source, target);
        // The identity records every request in order, including the host.
        const keyed = identity?.entries[index];
        copiesKeyed &&= keyed?.[0] === entry && keyed[2] === digest;
      }
      const reader = SourcePluginWorkspace.createGoModReader(
        goBinary,
        opts.pluginName,
        env,
        opts.readers,
        opts.identities,
        opts.projectRoot,
      );
      SourcePluginWorkspace.writeGoWork(
        scratch,
        overlays,
        goBinary,
        opts.pluginName,
        env,
        reader,
        SourcePluginWorkspace.compilerSource(env),
        opts.projectRoot,
        sourceRoots,
      );
      let freshWorkspace:
        | ReturnType<typeof GoWorkspaceEnvironment.observe>
        | undefined;
      if (!useOrigin && workspace === undefined && selection !== undefined) {
        freshWorkspace = GoWorkspaceEnvironment.observe({
          directory: scratch,
          env,
          goBinary,
          identities: opts.identities,
          projectRoot: opts.projectRoot,
        });
        GoEnvironmentReading.reportRecovery(
          GoWorkspaceEnvironment.externalWitness(
            scratch,
            freshWorkspace.witness,
            opts.env,
          ),
          scratch,
        );
        if (freshWorkspace.qualified) workspace = freshWorkspace;
      }
      const observed = read({
        cwd: scratch,
        entries: opts.packages.map((input) => input.entry),
        env: GoSourceInputs.goBuildEnv(goBinary, undefined, env),
        goBinary,
        pluginName: opts.pluginName,
        projectRoot: opts.projectRoot,
        additionalProjectRoots: sourceRoots,
      });
      // Go can change the SDK. Start fresh and compare both witnesses with
      // the same native observations through workspace publication (#3264).
      const current =
        workspace === undefined ? undefined : new Map<string, string>();
      // Go read the overlays in place, unlike the copied module, so they are
      // observed once more. Copying them would cost more than this comparison.
      if (
        selection !== undefined &&
        copiesKeyed &&
        observed.every((input) => input.Error === undefined) &&
        JSON.stringify(overlayDigests(overlays, opts.identities)) ===
          JSON.stringify(selection.identity.overlays) &&
        JSON.stringify(manifestDigests(hostModule)) ===
          JSON.stringify(selection.identity.manifests) &&
        PluginBuildEnvironmentWitness.reusable(selection.witness, current) &&
        (useOrigin ||
          (workspace !== undefined &&
            PluginBuildEnvironmentWitness.reusable(workspace.witness, current)))
      ) {
        if (freshWorkspace !== undefined)
          GoWorkspaceEnvironment.remember(
            opts.identities,
            workspaceIdentity,
            scratch,
            freshWorkspace,
            current,
          );
        PluginLoadAnswers.write(
          opts.identities,
          SELECTION_ANSWER,
          [selection.identity, workspace?.value ?? null],
          observed.map((input) => ({
            ...input,
            Dir:
              input.Dir === undefined
                ? undefined
                : path.relative(scratch, input.Dir),
          })),
        );
        share(observed);
      }
      return observed;
    } catch (error) {
      taskFailure = { error };
      throw error;
    } finally {
      OwnedTempDirectory.forget(scratch);
      SourceNativeRetirement.release(
        () => fs.rmSync(scratch, { recursive: true, force: true }),
        taskFailure,
      );
    }
  }

  /**
   * Group one load's standalone candidates by their actual owning module.
   *
   * @evidence contracts/common.md#principled-implementation Bounded module resolution groups package entries under the module that a standalone build uses; selected errors remain terminal at ownership admission.
   * @evidence contracts/common.md#clear-and-simple-design A map groups input indices, one contextual observation serves each module, and ordered output preserves caller identity.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No selected tool or workspace error is converted to a fallback observation. Cancellation remains terminal through checkpoints.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation Native module roots retain their selected spelling, without blanket case folding.
   * @evidence contracts/performance.md#efficient-algorithms One grouping pass plus contextual copies and metadata work for each distinct module; output storage scales with input population.
   * @evidence contracts/performance.md#reuse-equivalent-work Equivalent entries in a module share one list; overlay module observations share the load's selected-tool readers, and the load's readings and record store reach each contextual observation so equal selections are answered from their content identity.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Grouping/maps/results live for this call/load; scratch and native captures remain with inspect/read.
   */
  export function ownPackages(
    inputs: readonly SelectionInput[],
    env: NodeJS.ProcessEnv,
    readers = new Map<string, SourcePluginWorkspace.GoModReader>(),
    identities?: PluginContentIdentities.Store,
    readings?: SelectionReadings,
    projectRoot?: string,
  ): Package[] {
    const groups = new Map<string, Array<{ index: number; entry: string }>>();
    inputs.forEach((input, index) => {
      const target =
        input.module ?? resolvePluginGoModule(input.source, input.label);
      const group = groups.get(target.moduleRoot) ?? [];
      group.push({ index, entry: target.entry });
      groups.set(target.moduleRoot, group);
    });
    const output: Package[] = new Array(inputs.length);
    const batchReadings: SelectionReadings | undefined =
      readings === undefined
        ? undefined
        : {
            ...readings,
            currentWitnessReadings:
              readings.currentWitnessReadings ?? new Map(),
          };
    for (const [moduleRoot, group] of groups) {
      const first = inputs[group[0]!.index]!;
      const observations = inspect({
        moduleRoot,
        source: first.source,
        pluginName: first.label,
        projectRoot,
        env,
        readers,
        identities,
        readings: batchReadings,
        packages: group.map(({ entry }) => ({ entry })),
      });
      group.forEach(({ index }, offset) => {
        output[index] = observations[offset]!;
      });
    }
    return output;
  }

  /**
   * Propose ownership with the candidate-selected tool before final admission.
   *
   * Nested transform sources retain their admitted source-module layout but use
   * unchanged generic host root manifests in scratch. Their outer module graph
   * and toolchain are not source-only build authority. Module-root and check
   * sources retain their actual owning module. Executable proposals must agree
   * in the actual own module; linked proposals in each chosen actual host.
   *
   * @evidence contracts/common.md#principled-implementation Candidate tool selection occurs at the original owning module and effective environment; only prospective nested source-only manifests change in owned scratch before Go interprets the normal generated workspace.
   * @evidence contracts/common.md#clear-and-simple-design One grouping pass shares each module/proposal context and returns whether actual own-module observation already occurred.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Errors propagate; no fixed-point retry, manual constraint parser or ignored outer toolchain command determines kind.
   * @evidence contracts/common.md#meaningful-documentation Native prose states deterministic proposal authority and mandatory final ownership confirmation.
   * @evidence contracts/portability.md#os-neutral-implementation Native module/tool/environment owners preserve candidate-relative tool and source layout identity.
   * @evidence contracts/performance.md#efficient-algorithms Groups inputs by module and actual/prospective mode, copies each admitted module once per context, and batches entries through Go metadata; retained work scales with source bytes and distinct contexts.
   * @evidence contracts/performance.md#reuse-equivalent-work Equivalent entries share one observation and per-load manifest readers; a result crosses loads only through the record store's content identity, so a changed context observes Go again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Group records live for this call; scratch/process cleanup remains with inspect and no independent output byte cap is imposed.
   */
  export function propose(
    inputs: readonly (SelectionInput & { ownModule?: boolean })[],
    env: NodeJS.ProcessEnv,
    readers = new Map<string, SourcePluginWorkspace.GoModReader>(),
    identities?: PluginContentIdentities.Store,
    readings?: SelectionReadings,
    projectRoot?: string,
  ): Array<{ observation: Package; ownModule: boolean }> {
    const groups = new Map<
      string,
      Array<{
        index: number;
        entry: string;
        moduleRoot: string;
        ownModule: boolean;
      }>
    >();
    inputs.forEach((input, index) => {
      const { entry, moduleRoot } =
        input.module ?? resolvePluginGoModule(input.source, input.label);
      const ownModule = input.ownModule === true || entry === ".";
      const key = JSON.stringify([moduleRoot, ownModule]);
      const group = groups.get(key) ?? [];
      group.push({ index, entry, moduleRoot, ownModule });
      groups.set(key, group);
    });
    const output: Array<{ observation: Package; ownModule: boolean }> =
      new Array(inputs.length);
    const batchReadings: SelectionReadings | undefined =
      readings === undefined
        ? undefined
        : {
            ...readings,
            currentWitnessReadings:
              readings.currentWitnessReadings ?? new Map(),
          };
    for (const group of groups.values()) {
      const first = inputs[group[0]!.index]!;
      const observations = inspect({
        moduleRoot: group[0]!.moduleRoot,
        source: first.source,
        pluginName: first.label,
        projectRoot,
        env,
        readers,
        identities,
        readings: batchReadings,
        proposal: !group[0]!.ownModule,
        packages: group.map(({ entry }) => ({ entry })),
      });
      group.forEach(({ index, ownModule }, offset) => {
        output[index] = { observation: observations[offset]!, ownModule };
      });
    }
    return output;
  }

  /**
   * Read metadata in an already prepared workspace, including cold builds. The
   * optional realpath reader must resolve directories synchronously like the
   * default `nativeRealpath` and propagate filesystem errors.
   *
   * @evidence contracts/common.md#principled-implementation Actual Go list uses the supplied pinned tool, effective build environment and builder flags; results are matched to requested physical directories.
   * @evidence contracts/common.md#clear-and-simple-design One command handles distinct entries, framing delegates to parse, and physical lookup restores requested order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nonzero status, launch failure and missing package records propagate; no dependency compilation or fabricated success replaces Go output.
   * @evidence contracts/common.md#meaningful-documentation The prose describes the prepared workspace and the default and supplied readers.
   * @evidence contracts/portability.md#os-neutral-implementation spawnGoTool receives an argument array. Native realpath determines physical identity without folding case or treating path separators as URL syntax.
   * @evidence contracts/performance.md#efficient-algorithms The matching pass scans the records and requests once each after framing the output. Each distinct directory spelling requires one physical lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work Records and requests share resolutions by exact path after Go exits. The prepared workspace must stay stable during matching. A later read resolves links again (#3380).
   * @evidence contracts/performance.md#bound-retention-and-release-resources spawnGoTool releases the capture. The two local indexes retain at most one entry per distinct spelling and physical directory respectively. Output bytes have no independent limit here.
   */
  export function read(opts: {
    cwd: string;
    entries: readonly string[];
    env: NodeJS.ProcessEnv;
    goBinary: string;
    pluginName: string;
    projectRoot?: string;
    additionalProjectRoots?: readonly string[];
    realpath?: (directory: string) => string;
  }): Package[] {
    const entries = [...new Set(opts.entries)];
    OwnedSynchronousProcess.checkpoint();
    const result = spawnGoTool(
      opts.goBinary,
      [
        "list",
        ...GoSourceInputs.BUILD_FLAGS,
        "-find",
        "-e",
        "-json=Dir,Name,GoFiles,CgoFiles,Error",
        ...entries,
      ],
      {
        cwd: opts.cwd,
        projectRoot: opts.projectRoot,
        additionalProjectRoots: opts.additionalProjectRoots,
        encoding: "utf8",
        env: opts.env,
        windowsHide: true,
      },
    );
    OwnedSynchronousProcess.checkpoint();
    if (result.error !== undefined)
      throw new Error(
        SourcePluginWorkspace.goSpawnFailureMessage(
          `selecting Go packages for plugin "${opts.pluginName}"`,
          opts.pluginName,
          opts.goBinary,
          opts.cwd,
          result.error,
        ),
      );
    if (result.status !== 0)
      throw new Error(
        `ttsc: selecting Go packages for plugin "${opts.pluginName}" failed:\n${goCommandFailure(result)}`,
      );
    const realpath: (directory: string) => string =
      opts.realpath ?? nativeRealpath;
    const resolved = new Map<string, string>();
    const physical = (directory: string): string => {
      const known = resolved.get(directory);
      if (known !== undefined) return known;
      const target = realpath(directory);
      resolved.set(directory, target);
      return target;
    };
    const selected = new Map<string, Package>();
    for (const input of parse(result.stdout))
      if (input.Dir !== undefined) selected.set(physical(input.Dir), input);
    return opts.entries.map((entry) => {
      const dir = physical(path.resolve(opts.cwd, entry));
      const input = selected.get(dir);
      if (input === undefined)
        throw new Error(`ttsc: Go returned no package metadata for ${dir}`);
      return input;
    });
  }

  /**
   * Require a valid production package and agreement with requested ownership.
   *
   * @evidence contracts/common.md#principled-implementation Go Error is terminal and Name is admitted only with ordinary or cgo production files; main means executable, and a requested kind must agree without reclassification.
   * @evidence contracts/common.md#clear-and-simple-design One admission function is shared by preliminary resolution, selected-host linking and cold build checks.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Test-only names and erroneous mixed-package names cannot claim ownership.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation This decision consumes Go text and counts without native path assumptions.
   * @evidence contracts/performance.md#efficient-algorithms A fixed number of field/count checks precedes one exact name comparison.
   * @evidence contracts/performance.md#reuse-equivalent-work Every current observation is checked directly; no kind cache is retained.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The function acquires no native resources and returns one kind string.
   */
  export function kind(
    input: Package,
    label: string,
    expected?: "executable" | "linked",
  ): "executable" | "linked" {
    if (input.Error !== undefined)
      throw new Error(
        `ttsc: plugin "${label}" Go package selection failed: ${input.Error.Err}`,
      );
    if (
      input.Name === undefined ||
      (input.GoFiles?.length ?? 0) + (input.CgoFiles?.length ?? 0) === 0
    )
      throw new Error(
        `ttsc: plugin "${label}" source has no Go-selected production files: ${input.Dir ?? "unknown package"}`,
      );
    const actual = input.Name === "main" ? "executable" : "linked";
    if (expected !== undefined && actual !== expected)
      throw new Error(
        `ttsc: plugin "${label}" Go package ownership disagrees with its proposal: selected ${actual}, expected ${expected} (${input.Dir ?? "unknown package"})`,
      );
    return actual;
  }

  /**
   * Frame Go's JSON object stream and validate the selected fields.
   *
   * @evidence contracts/common.md#principled-implementation A string/escape-aware brace state machine frames complete objects before standard JSON parsing; invalid framing and field shapes throw.
   * @evidence contracts/common.md#clear-and-simple-design Framing, JSON decoding and selected-field validation are explicit sequential steps.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Braces inside diagnostic strings cannot split records; no textual replacement fabricates a JSON array.
   * @evidence contracts/common.md#meaningful-documentation Native prose states this operation's authority and delegated boundaries; fields retain separate native comments.
   * @evidence contracts/portability.md#os-neutral-implementation JSON is a platform-neutral wire format and Dir bytes are preserved unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One character pass frames output, followed by JSON parsing and selected filename-array validation; complete object slices/records scale with output bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Each output stream is decoded once and retained only by the caller; no prior stream is reused.
   * @evidence contracts/performance.md#bound-retention-and-release-resources No handles are acquired; complete input/slices/decoded records can coexist without a separate byte cap.
   */
  export function parse(output: string): Package[] {
    const packages: Package[] = [];
    let start = -1;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let offset = 0; offset < output.length; offset += 1) {
      const token = output[offset]!;
      if (start < 0) {
        if (/\s/.test(token)) continue;
        if (token !== "{")
          throw new Error("ttsc: invalid Go package metadata stream");
        start = offset;
        depth = 1;
        continue;
      }
      if (quoted) {
        if (escaped) escaped = false;
        else if (token === "\\") escaped = true;
        else if (token === '"') quoted = false;
      } else if (token === '"') quoted = true;
      else if (token === "{") depth += 1;
      else if (token === "}" && --depth === 0) {
        const input: unknown = JSON.parse(output.slice(start, offset + 1));
        packages.push(packageRecord(input));
        start = -1;
      }
    }
    if (start >= 0)
      throw new Error("ttsc: incomplete Go package metadata stream");
    return packages;
  }
}

/** Check the same fields in a Go response and a decoded cache entry (#3053). */
function packageRecord(input: unknown): NativeSourcePackages.Package {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error("ttsc: invalid Go package metadata object");
  const record = input as NativeSourcePackages.Package;
  if (
    (record.Dir !== undefined && typeof record.Dir !== "string") ||
    (record.Name !== undefined && typeof record.Name !== "string") ||
    !validFiles(record.GoFiles) ||
    !validFiles(record.CgoFiles) ||
    (record.Error !== undefined &&
      (record.Error === null || typeof record.Error.Err !== "string"))
  )
    throw new Error("ttsc: invalid Go package metadata fields");
  return record;
}

/** Go can omit either list when it selects no files of that kind. */
function validFiles(files: unknown): boolean {
  return (
    files === undefined ||
    (Array.isArray(files) && files.every((file) => typeof file === "string"))
  );
}

/** The maintained generic host supplies source-only proposal manifests. */
function genericHostSource(): string {
  return path.resolve(__dirname, "../../../..", "cmd/utility-host");
}

/** The root manifests a proposal takes from the generic host. */
const HOST_MANIFESTS = ["go.mod", "go.sum"] as const;

/** Answer family of package selections (`PluginLoadAnswers`). */
const SELECTION_ANSWER = "go-package-selection";

/** Fields `read` asks Go for; part of the selection identity. */
const SELECTION_FIELDS = "-json=Dir,Name,GoFiles,CgoFiles,Error";

/**
 * Everything a package selection's answer depends on, by content: the copied
 * module, each contributor copied into it, every ttsc overlay the generated
 * workspace uses, the generic host manifests a proposal substitutes, the
 * toolchain and build environment Go reads, every `GO*`/`CGO_*` variable the
 * `go list` process receives, the entries and the fixed command. Paths stay
 * out, so equal content in another location shares the answer, as the binary
 * key does.
 */
interface ISelectionIdentity {
  format: 3;
  command: readonly string[];
  mode: "proposal" | "actual";
  module: string;
  environment: string;
  variables: [string, string][];
  manifests: (string | null)[] | null;
  overlays: string[];
  entries: [string, string | null, string | null][];
}

function selectionIdentity(
  opts: Parameters<typeof NativeSourcePackages.inspect>[0],
  moduleRoot: string,
  hostModule: string | undefined,
  goBinary: string,
  env: NodeJS.ProcessEnv,
  identities: PluginContentIdentities.Store,
  launcherWitness: PluginBuildEnvironmentWitness.Record,
):
  | {
      identity: ISelectionIdentity;
      witness: PluginBuildEnvironmentWitness.Record;
    }
  | undefined {
  try {
    const readings = opts.readings ?? {};
    const directory = (root: string): string => {
      const resolved = path.resolve(root);
      let digest = readings.sources?.get(resolved);
      if (digest === undefined) {
        digest = PluginContentIdentities.sourceDirectory(identities, resolved);
        readings.sources?.set(resolved, digest);
      }
      return digest;
    };
    const resolvedRoot = path.resolve(moduleRoot);
    let environment = readings.environments?.get(resolvedRoot);
    let witness = readings.witnesses?.get(resolvedRoot);
    if (
      environment === undefined ||
      witness === undefined ||
      !PluginBuildEnvironmentWitness.covers(witness, launcherWitness) ||
      !PluginBuildEnvironmentWitness.reusable(
        witness,
        readings.currentWitnessReadings,
      )
    ) {
      witness = new Map(launcherWitness);
      environment = readPluginBuildEnvironment(
        goBinary,
        moduleRoot,
        env,
        witness,
        identities,
        readings.currentWitnessReadings,
        opts.projectRoot,
      );
      readings.environments?.set(resolvedRoot, environment);
      readings.witnesses?.set(resolvedRoot, witness);
    }
    return {
      witness,
      identity: {
        format: 3,
        command: [
          "list",
          ...GoSourceInputs.BUILD_FLAGS,
          "-find",
          "-e",
          SELECTION_FIELDS,
        ],
        mode: opts.proposal === true ? "proposal" : "actual",
        module: directory(moduleRoot),
        environment,
        variables: GoSourceInputs.commandVariables(
          GoSourceInputs.goBuildEnv(goBinary, undefined, env),
          "command",
        ),
        manifests: manifestDigests(hostModule),
        overlays: (readings.overlays ?? selectionOverlayDirs(env)).map(
          directory,
        ),
        entries: opts.packages.map((input) => [
          input.entry,
          input.name ?? null,
          input.source === undefined ? null : directory(input.source),
        ]),
      },
    };
  } catch {
    // An identity that cannot be formed only costs the real observation.
    return undefined;
  }
}

/** The digest of every overlay module, in the generated workspace's order. */
function overlayDigests(
  overlays: readonly string[],
  identities: PluginContentIdentities.Store | undefined,
): string[] {
  return overlays.map((directory) =>
    PluginContentIdentities.sourceDirectory(identities, directory),
  );
}

/**
 * The overlay modules of a selection without a load's shared reading: the
 * line's ttsc and shim modules and the compiler source the project declares,
 * the same list the workspace, the identity and its proof read.
 */
function selectionOverlayDirs(env: NodeJS.ProcessEnv): readonly string[] {
  return SourcePluginWorkspace.withCompilerSource(
    SourcePluginWorkspace.findTtscOverlayDirs(),
    env,
  );
}

/** The digests of the manifests a proposal takes, or null for an actual one. */
function manifestDigests(
  hostModule: string | undefined,
): (string | null)[] | null {
  return hostModule === undefined
    ? null
    : HOST_MANIFESTS.map((name) => fileDigest(path.join(hostModule, name)));
}

/** A small manifest's content digest, or null when it does not exist. */
function fileDigest(file: string): string | null {
  try {
    return crypto
      .createHash("sha256")
      .update(fs.readFileSync(file))
      .digest("hex");
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

/**
 * A recorded selection rebased onto the module it now describes, or `undefined`
 * when the record does not have the shape `read` produces.
 */
function recallSelection(
  value: unknown,
  moduleRoot: string,
  count: number,
): NativeSourcePackages.Package[] | undefined {
  if (!Array.isArray(value) || value.length !== count) return undefined;
  try {
    const packages: NativeSourcePackages.Package[] = [];
    for (const item of value) {
      const input = packageRecord(item);
      // Only successful selections with a matching directory are recorded.
      if (input.Dir === undefined || input.Error !== undefined)
        return undefined;
      packages.push({ ...input, Dir: path.resolve(moduleRoot, input.Dir) });
    }
    return packages;
  } catch {
    return undefined;
  }
}
