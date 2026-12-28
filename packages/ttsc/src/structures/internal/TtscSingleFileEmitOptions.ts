import type { BuildEdges } from "../../compiler/internal/build/BuildEdges";
import type { CompilerInputs } from "../../compiler/internal/build/CompilerInputs";
import type { ResidentCheckWatchChange } from "../../compiler/internal/build/ResidentCheckWatchChange";
import type { PluginContentIdentities } from "../../plugin/internal/source/PluginContentIdentities";
import type { ITtscCompilerTransformation } from "../ITtscCompilerTransformation";
import type { ITtscParsedProjectConfig } from "./ITtscParsedProjectConfig";
import type { ITtscProjectInputSnapshot } from "./ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "./TtscBuildResult";
import type { TtscCommonOptions } from "./TtscCommonOptions";

/**
 * Internal options for emitting one source file through the file-argument path.
 *
 * @evidence contracts/common.md#principled-implementation The required source file selects a single-file operation; optional config/output controls preserve discovery and destination defaults, while callbacks publish distinct source and project-rule watch inputs.
 * @evidence contracts/common.md#clear-and-simple-design Source, descriptor, project and Program callbacks publish distinct inputs. Only a whole report carries the selection that can certify a later failure.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Watch notifications are caller hooks receiving actual discovered inputs, not foreign watcher replacements or synthetic paths for tests.
 * @evidence contracts/common.md#meaningful-documentation Native comments identify path bases, config discovery, quiet behavior and callback payloads; member and tag separation follow the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Native file/config/output paths retain their documented resolution bases, and watch inputs are structured path populations; no command string or POSIX-only parsing is encoded in the input shape.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface TtscSingleFileEmitOptions extends TtscCommonOptions {
  /** Source file to emit. Absolute paths and `cwd`-relative paths work. */
  file: string;

  /** Project config resolved from `cwd`; discovered from `file` when omitted. */
  tsconfig?: string;

  /** Optional output file, absolute or resolved from the invocation `cwd`. */
  out?: string;

  /** Answers in place of the programs and the cleanup of this emit. */
  edges?: BuildEdges;

  /** Suppress summary banners from ttsc/native sidecars. Defaults to `true`. */
  quiet?: boolean;

  /** Receive native-plugin source roots when a watch owns this invocation. */
  onWatchInputs?: TtscPluginSourceInputsHandler;

  /** Receive what decided the plugin descriptors when a watch owns this. */
  onDescriptorInputs?: TtscDescriptorInputsHandler;

  /** Receive project-rule filesystem inputs when a watch owns this invocation. */
  onProjectInputs?: TtscProjectInputsHandler;

  /**
   * Receive the files of the Program the project build loaded, when it reported
   * them, before the build's status decides the emission; a watch owner reads
   * them as the project's membership. Supplying it asks the build to report.
   *
   * The build's diagnostics come along, since a failing build throws and its
   * watch still has to learn which imports stayed unresolved
   * (samchon/ttsc#2397).
   *
   * @evidence contracts/common.md#principled-implementation The files are the Program the emitting build itself loaded, so the watch follows what the output depends on.
   * @evidence contracts/common.md#clear-and-simple-design One optional hook both requests the report and receives it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a build's own report reaches it; nothing is inferred from imports or filenames.
   * @evidence contracts/common.md#meaningful-documentation The comment states when it is called and what supplying it requests.
   * @evidence contracts/portability.md#os-neutral-implementation It receives absolute native paths the compiler reported.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A callback type chooses no processing strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A callback type computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The array transfers to the caller's handler.
   */
  onProgramFiles?: (
    files: readonly string[],
    diagnostics: TtscBuildResult["diagnostics"],
  ) => void;

  /**
   * Keep one object per watch across serialized builds. The emitter replaces
   * its contents with the whole Program and its selection, even on diagnostics.
   * Without a report it drops the previous proof (#2461, #3540).
   */
  lastProgramFile?: {
    previous?: {
      files: readonly string[];
      compiler: CompilerInputs;
      selection: {
        binary?: string;
        compilerArgsCwd: string;
        observations?: ReadonlyMap<string, string>;
        passthrough?: readonly string[];
        project: ITtscParsedProjectConfig;
      };
    };
  };

  /**
   * Changes since the last build. A watch supplies every batch, even an
   * uncertified one. A direct caller sharing memory without a batch must keep
   * the inputs of the selected project stable.
   */
  watchChange?: ResidentCheckWatchChange;
}

/**
 * Receive selected plugin build-source roots for the invocation's watch owner.
 *
 * Executable modules, linked source roots, contributors and external local
 * module replacements can be reported. ttsc's own package sources are omitted;
 * this notification is not the complete compiler or project-rule input graph.
 * The reporting load also hands over its record store, if it opened one, so the
 * owner proves each root's state from the plugin cache's records instead of
 * reading the sources the load is about to prove (#1728). Asynchronous build
 * entries await a returned promise before reading or building those sources;
 * synchronous entries require a synchronous handler. Separate function
 * alternatives preserve TypeScript's void-handler assignability, including
 * ignored non-promise return values. A final publication can also carry the
 * native evidence from the generated Go workspace. An empty workspace payload
 * retires the previous workspace while a source-only publication leaves it
 * under observation. Repair anchors report a concrete change between a failed
 * native read and its recovery baseline.
 *
 * @evidence contracts/common.md#principled-implementation Readonly roots describe the actual native-plugin sources whose later edits need observation; separate void and Promise function alternatives preserve existing ignored-return callback assignability while exposing asynchronous completion.
 * @evidence contracts/common.md#clear-and-simple-design The handoff leaves watcher construction and lifetime with the invocation owner, while its completion determines when the producer may continue.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The supported callback neither replaces foreign watchers nor fabricates fixture-specific roots.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the source population and owner before acknowledgment tags.
 * @evidence contracts/portability.md#os-neutral-implementation Native source paths pass through without separator rewriting, alias collapse or an encoded OS-specific watcher.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export type TtscPluginSourceInputsHandler =
  | ((
      inputs: readonly string[],
      identities?: PluginContentIdentities.Store,
      workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"],
      repairedWorkspaceAnchors?: readonly string[],
    ) => void)
  | ((
      inputs: readonly string[],
      identities?: PluginContentIdentities.Store,
      workspace?: ITtscCompilerTransformation.ISuccess["workspaceInputs"],
      repairedWorkspaceAnchors?: readonly string[],
    ) => Promise<void>);

/**
 * Receive the files that decided the plugin descriptors, for the watch owner.
 *
 * They are what the lookups and evaluations read, what a descriptor lists in
 * `hostInputs`, and the paths that lead there (`followedHostInputs`). An absent
 * file is among them, since its arrival can decide otherwise. They are names to
 * watch and prove nothing. A change of one asks for a build that loads the
 * plugins again.
 *
 * Each load reports once: before it reads the plugins' sources, or before it
 * throws when a descriptor failed. The names of a failed load are those that
 * can repair it. A load without plugins reports none. Asynchronous build
 * entries await a returned promise before they read on; synchronous entries
 * require a synchronous handler.
 *
 * The files were read before anybody was told to watch them. `since` is when
 * the load began, in epoch milliseconds, so a file that changed after it may
 * have been read as it was before (samchon/ttsc#3903).
 *
 * @evidence contracts/common.md#principled-implementation The names come from the recorded lookups and evaluations of the load, and the report precedes the reads and builds that follow it. The start of the load is a time no read of it precedes.
 * @evidence contracts/common.md#clear-and-simple-design One callback serves a good and a failed load, apart from the sources of plugins and the inputs of project rules.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The names carry no digest that a consumer could take for a proof.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the names are, when a load reports them, what a change means and what the time is for.
 * @evidence contracts/portability.md#os-neutral-implementation The paths are absolute native spellings.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A callback type chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A callback type computes nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The array transfers to the caller's handler.
 */
export type TtscDescriptorInputsHandler =
  | ((files: readonly string[], since: number) => void)
  | ((files: readonly string[], since: number) => Promise<void>);

/**
 * Receive the discovered project-rule filesystem topology for the watch owner.
 * Asynchronous build entries await a returned promise before compilation;
 * synchronous entries require a synchronous handler.
 *
 * @evidence contracts/common.md#principled-implementation The snapshot retains exact, glob and reload dependencies rather than reducing them to plugin-source roots.
 * @evidence contracts/common.md#clear-and-simple-design A separate completion-bearing notification transfers topology without assigning watcher lifetime to the emit options.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A discovered rule snapshot crosses a supported boundary without replacing watcher internals or inventing passing inputs.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the project-rule payload and watch owner before the separated tags.
 * @evidence contracts/portability.md#os-neutral-implementation The snapshot retains native paths, explicit glob grammar and declared versus physical identities without blanket case folding.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export type TtscProjectInputsHandler =
  | ((inputs: ITtscProjectInputSnapshot) => void)
  | ((inputs: ITtscProjectInputSnapshot) => Promise<void>);
