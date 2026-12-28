import type { digestFile } from "../../../internal/digestFile";
import type { resolveNodeBinary } from "../../../internal/resolveNodeBinary";
import type { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
import type { processPluginBuildEnvironment } from "../../../plugin/internal/source/processPluginBuildEnvironment";
import type { ResidentCheckProcessOptions } from "../ResidentCheckProcessOptions";
import type { ResidentCheckProcessPool } from "../ResidentCheckProcessPool";
import type { buildNativeCompiler } from "../buildNativeCompiler";
import type { spawnNative } from "../spawnNative";
import type { CompilerInputs } from "./CompilerInputs";

/**
 * Where a build leaves this process: the programs it runs, the hosts it keeps
 * and the plugins it builds.
 *
 * Each absent member is the real one. A caller that supplies a member answers
 * in its place, so every request a build sends and its reaction to every answer
 * can be decided without starting a program.
 *
 * @evidence contracts/common.md#principled-implementation The members are the only places a build or a watch cycle starts a program, so one supplied object controls every answer from outside.
 * @evidence contracts/common.md#clear-and-simple-design Each member has the type of the operation it stands for, and absence selects that operation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No member changes a decision; a supplied answer takes the path the real one takes.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the members are and what absence means.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation A type declaration starts no process and builds no path.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds no runtime resource.
 */
export interface BuildEdges {
  /** Run one native command to its end: the compiler or a plugin's verb. */
  readonly spawn?: typeof spawnNative;

  /** Start a resident host of its own. */
  readonly resident?: StartResident;

  /** Select the Node executable a plugin runs its JavaScript with. */
  readonly node?: typeof resolveNodeBinary;

  /** Load the project's plugins, building the ones without a binary. */
  readonly plugins?: typeof loadProjectPlugins.steps;

  /** Ask Go for the environment a plugin source is built in. */
  readonly goEnvironment?: typeof processPluginBuildEnvironment;

  /** Build ttsc's own compiler host, or find the built one. */
  readonly compiler?: typeof buildNativeCompiler;

  /**
   * Stamp one file that decided which compiler a watch selected. The unchanged
   * ones are all that a warm cycle asks the filesystem about its compiler.
   */
  readonly stamp?: typeof CompilerInputs.stamp;

  /**
   * Read the content of the compiler a watch selected. A warm cycle asks for it
   * only behind a moved stamp.
   */
  readonly digest?: typeof digestFile;

  /**
   * Remove the private output directory of an in-memory compile or of a
   * single-file emit.
   *
   * @evidence contracts/common.md#principled-implementation The removal is the last effect of both operations, so its refusal can be answered from outside like every other effect.
   * @evidence contracts/common.md#clear-and-simple-design One effect on one directory; which directory it is stays with the operation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A substitute throws the refusal instead of reporting a removal that did not happen.
   * @evidence contracts/common.md#meaningful-documentation The comment names the directory and its owner.
   * @evidence contracts/portability.md#os-neutral-implementation The directory is a native path, and a refusal by any system arrives as a thrown error.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   */
  readonly remove?: (directory: string) => void;
}

type StartResident = (
  options: ResidentCheckProcessOptions,
) => ResidentCheckProcessPool.Process;
