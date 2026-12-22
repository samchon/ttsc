import type {
  ChildProcessWithoutNullStreams,
  SpawnOptions,
  SpawnSyncOptions,
  SpawnSyncReturns,
} from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type {
  CapabilityPluginResolver,
  resolveCapabilityPluginResolution,
} from "ttsc";

/**
 * Everything the graph launchers, loader and sessions ask of the machine they
 * run on. `GraphHost.NATIVE` answers with this process; a caller that supplies
 * another host decides every program's answer, the platform and the clock.
 *
 * @internal
 * @evidence contracts/common.md#principled-implementation Each member is one outside effect an entry point performs, so no decision about its result is made here.
 * @evidence contracts/common.md#clear-and-simple-design One value carries the whole edge from an entry point to the owners that use it.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The members have the native operations' own request and result shapes; none reports a simplified success.
 * @evidence contracts/common.md#meaningful-documentation Each member states what it stands for and who owns its failure.
 * @evidence contracts/portability.md#os-neutral-implementation Platform and architecture are values, so a platform's branch is decided the same on every machine.
 * @evidenceExclude contracts/performance.md#efficient-algorithms data shape only: it contains no loop or algorithm.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work data shape only: it computes nothing another request could share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources data shape only: the caller of each member owns what it returns.
 */
export interface IGraphHost {
  /** The environment programs inherit and overrides are read from. */
  readonly env: NodeJS.ProcessEnv;

  /** The platform whose executable names, permissions and opener apply. */
  readonly platform: NodeJS.Platform;

  /** The processor architecture of the installed platform package. */
  readonly arch: string;

  /** The directory of the bundled viewer page. */
  readonly viewer: string;

  /** Start a program whose streams the caller reads and closes. */
  readonly spawn: (
    binary: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcessWithoutNullStreams;

  /** Run a program to its end. A failed start is the result's `error`. */
  readonly spawnSync: (
    binary: string,
    args: readonly string[],
    options: SpawnSyncOptions,
  ) => Pick<SpawnSyncReturns<string | Buffer>, "error" | "status" | "stdout">;

  /** Find the project's artifact publishers, blocking until they are built. */
  readonly discover: typeof resolveCapabilityPluginResolution;

  /** Open the resident owner of publisher discovery and direct commands. */
  readonly resolver: () => Pick<
    CapabilityPluginResolver,
    "resolve" | "runCommand" | "close"
  >;

  /** The temporary directory for files of a project, outside its repository. */
  readonly temporary: (projectRoot: string) => string;

  /** Run a synchronous task when this process exits. A kill skips it. */
  readonly atExit: (task: () => void) => void;

  /** Run a task later, and return how to withdraw it. */
  readonly schedule: (task: () => void, milliseconds: number) => () => void;

  /** The input an MCP client writes its requests to. */
  readonly stdin: Readable;

  /** The output an MCP client reads its answers from. */
  readonly stdout: Writable;

  /** Write to the launcher's own standard output or error. */
  readonly write: (stream: "stdout" | "stderr", text: string) => void;

  /** Record the status the launcher's process ends with. */
  readonly complete: (code: number) => void;

  /** End the launcher's process at once, whatever still keeps it alive. */
  readonly exit: (code: number) => void;
}
