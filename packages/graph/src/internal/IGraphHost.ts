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

  /**
   * Start a program whose streams the caller reads and closes.
   *
   * @evidence contracts/common.md#principled-implementation The start is the native one, so the caller decides from the child's own events.
   * @evidence contracts/common.md#clear-and-simple-design One operation with the native argument list.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed start arrives as the child's error event, never as a child that seems to run.
   * @evidence contracts/common.md#meaningful-documentation The comment names the owner of the streams.
   * @evidence contracts/portability.md#os-neutral-implementation Program and arguments stay separate, so no shell of any system parses them.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The sessions own the reuse of a started program.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the child it receives.
   */
  readonly spawn: (
    binary: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcessWithoutNullStreams;

  /**
   * Run a program to its end. A failed start is the result's `error`.
   *
   * @evidence contracts/common.md#principled-implementation Error, status and output are separate facts of the result, so a failed start and a failed program stay distinct.
   * @evidence contracts/common.md#clear-and-simple-design The result holds only the three facts a caller reads.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A program that could not start has an error and no invented status.
   * @evidence contracts/common.md#meaningful-documentation The comment states how a failed start is told.
   * @evidence contracts/portability.md#os-neutral-implementation Program and arguments stay separate, so no shell of any system parses them.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The program has ended when the result exists.
   */
  readonly spawnSync: (
    binary: string,
    args: readonly string[],
    options: SpawnSyncOptions,
  ) => Pick<SpawnSyncReturns<string | Buffer>, "error" | "status" | "stdout">;

  /** Find the project's artifact publishers, blocking until they are built. */
  readonly discover: typeof resolveCapabilityPluginResolution;

  /**
   * Open the resident owner of publisher discovery and direct commands.
   *
   * @evidence contracts/common.md#principled-implementation Discovery and direct commands belong to one resident owner, which this opens.
   * @evidence contracts/common.md#clear-and-simple-design The result has only the three operations a session uses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The result keeps the resolver's own signatures, its failures included.
   * @evidence contracts/common.md#meaningful-documentation The comment states what the opened owner is for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only and performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The opened resolver owns the reuse of its discoveries.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result carries `close`, so its opener can release it.
   */
  readonly resolver: () => Pick<
    CapabilityPluginResolver,
    "resolve" | "runCommand" | "close"
  >;

  /**
   * The temporary directory for files of a project, outside its repository.
   *
   * @evidence contracts/common.md#principled-implementation The project decides the place, because a system directory can lie inside its repository.
   * @evidence contracts/common.md#clear-and-simple-design One question with one path as its answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The project root is never the answer.
   * @evidence contracts/common.md#meaningful-documentation The comment states the purpose and the condition on the place.
   * @evidence contracts/portability.md#os-neutral-implementation Root and answer are native paths of the host's system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns the files it creates there.
   */
  readonly temporary: (projectRoot: string) => string;

  /**
   * Run a synchronous task when this process exits. A kill skips it.
   *
   * @evidence contracts/common.md#principled-implementation Only synchronous work can still run at an exit, and the task's type says so.
   * @evidence contracts/common.md#clear-and-simple-design One registration with nothing to report back.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The kill that skips the task is stated, so no owner may rely on it alone.
   * @evidence contracts/common.md#meaningful-documentation The comment states when the task runs and when it does not.
   * @evidence contracts/portability.md#os-neutral-implementation The exit event is Node's own and is the same on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The caller owns what its task holds until the exit.
   */
  readonly atExit: (task: () => void) => void;

  /**
   * Run a task later, and return how to withdraw it.
   *
   * @evidence contracts/common.md#principled-implementation Every limit of a session is a scheduled task, so one clock decides all of them.
   * @evidence contracts/common.md#clear-and-simple-design The withdrawal is the result itself, so no timer type crosses the edge.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The delay is the caller's and is passed on unchanged.
   * @evidence contracts/common.md#meaningful-documentation The comment states the effect and the meaning of the result.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation A delay in milliseconds has no form of a platform.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The result withdraws the task, so its owner can release it before it runs.
   */
  readonly schedule: (task: () => void, milliseconds: number) => () => void;

  /** The input an MCP client writes its requests to. */
  readonly stdin: Readable;

  /** The output an MCP client reads its answers from. */
  readonly stdout: Writable;

  /**
   * Write to the launcher's own standard output or error.
   *
   * @evidence contracts/common.md#principled-implementation The stream is named with the text, so an answer and a message about it stay apart.
   * @evidence contracts/common.md#clear-and-simple-design One effect serves both streams.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The text is written as given.
   * @evidence contracts/common.md#meaningful-documentation The comment states whose streams are written.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The text carries its own line endings, and no path or program is involved.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The process owns both streams.
   */
  readonly write: (stream: "stdout" | "stderr", text: string) => void;

  /**
   * Record the status the launcher's process ends with.
   *
   * @evidence contracts/common.md#principled-implementation The status is recorded and the process ends by itself, so output still being written is not cut.
   * @evidence contracts/common.md#clear-and-simple-design One number, apart from the operation that ends the process.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The launcher's own status is recorded, a failure included.
   * @evidence contracts/common.md#meaningful-documentation The comment separates recording a status from ending the process.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An exit status is one number on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The member declares a signature only and holds no resource.
   */
  readonly complete: (code: number) => void;

  /**
   * End the launcher's process at once, whatever still keeps it alive.
   *
   * @evidence contracts/common.md#principled-implementation An open input would keep the process alive, so its end needs an operation of its own.
   * @evidence contracts/common.md#clear-and-simple-design One effect with the status it ends with.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts It returns nothing rather than `never`, because a supplied host only records the end.
   * @evidence contracts/common.md#meaningful-documentation The comment states how it differs from recording a status.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation An exit status is one number on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The member declares a signature only and shares no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The end of the process releases what it held.
   */
  readonly exit: (code: number) => void;
}
