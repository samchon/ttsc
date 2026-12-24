import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

import type { ensureExecutable } from "../../../compiler/internal/ensureExecutable";
import type { resolveBinary } from "../../../compiler/internal/resolveBinary";
import type { resolveTsgo } from "../../../compiler/internal/resolveTsgo";
import type { spawnNative } from "../../../compiler/internal/spawnNative";
import type { resolveNodeBinary } from "../../../internal/resolveNodeBinary";
import type { loadProjectPlugins } from "../../../plugin/internal/load/loadProjectPlugins";
import type { pluginSourceStateHolds } from "../../../plugin/internal/source/pluginSourceStateHolds";

/**
 * Where a language-server launch leaves this process: the programs it finds and
 * starts, the plugins it loads, and the environment and streams it inherits.
 *
 * The launch itself supplies the real ones. A caller that supplies others
 * answers in their place, so every request of a launch and its reaction to
 * every answer can be decided without starting a program.
 *
 * @evidence contracts/common.md#principled-implementation Each member is one outside answer a launch depends on, typed by the operation that gives it in production.
 * @evidence contracts/common.md#clear-and-simple-design One value names every way out of the launcher, so no decision beneath it reaches a process or a global on its own.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The launcher has no branch for supplied answers: the installed programs come through the same members.
 * @evidence contracts/common.md#meaningful-documentation The prose states what the members stand for, and each member what it answers.
 * @evidence contracts/portability.md#os-neutral-implementation The members carry native paths, argument arrays and environments, never a shell command.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration does no work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration holds no result.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration owns no resource.
 */
export interface LSPLaunchEdges {
  /** Find the native server, or null when none is installed. */
  readonly binary: FindServer;

  /** What the server and its sidecars inherit. */
  readonly env: NodeJS.ProcessEnv;

  /** Find the native helper that loads plugins. */
  readonly helper: typeof resolveBinary;

  /** Select the Node executable a sidecar runs its JavaScript with. */
  readonly node: typeof resolveNodeBinary;

  /** Load the project's plugins, building the ones without a binary. */
  readonly plugins: LoadPlugins;

  /** Let the server's file be executed. */
  readonly prepare: typeof ensureExecutable;

  /** Whether a plugin's sources keep their state, which asks the Go tool. */
  readonly sourceHolds: typeof pluginSourceStateHolds;

  /** Ask a plugin sidecar one question. */
  readonly spawn: typeof spawnNative;

  /** Run the server to its end: once for its options, once as the session. */
  readonly start: StartServer;

  readonly stderr: Output;
  readonly stdout: Output;

  /** Find the project's compiler. */
  readonly tsgo: FindCompiler;
}

type FindServer = () => string | null;

type FindCompiler = (
  options?: Parameters<typeof resolveTsgo>[0],
) => ReturnType<typeof resolveTsgo>;

type LoadPlugins = (
  ...request: Parameters<typeof loadProjectPlugins>
) => ReturnType<typeof loadProjectPlugins>;

type StartServer = (
  binary: string,
  args: readonly string[],
  options: SpawnSyncOptions,
) => SpawnSyncReturns<string | Buffer>;

type Output = { write(text: string | Buffer): unknown };
