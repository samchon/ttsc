import type {
  SpawnSyncOptionsWithStringEncoding,
  SpawnSyncReturns,
} from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import util from "node:util";

import { captureProcessOutput } from "../../../compiler/internal/captureProcessOutput";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { runSynchronously } from "../../../system/process/runSynchronously";
import { GO_TOOL_SCRATCH_VARIABLES } from "./GO_TOOL_SCRATCH_VARIABLES";
import { GoToolResolution } from "./GoToolResolution";
import { GoToolRuns } from "./GoToolRuns";
import { windowsGoCommandArgs } from "./windowsGoCommandArgs";

/**
 * Run a Go tool command synchronously and return its complete output.
 *
 * Output is captured through files rather than pipes, so no buffer ceiling can
 * turn a verbose `go build` into a failure. On Windows a `.cmd` or `.bat`
 * wrapper is run through a generated shim with exact argument quoting; a
 * descriptor-exhaustion failure on POSIX is retried through the low-descriptor
 * broker. The lock-owning build can supply its capture location so waiters can
 * observe new compiler output. Go and its compiler children place transient
 * files in that same owned capture directory.
 *
 * @evidence contracts/common.md#principled-implementation Child streams are routed to owned files and then reconstructed as the normal SpawnSyncReturns shape; Windows wrappers receive one-pass environment expansion and native argv quoting rather than unsafe shell concatenation.
 * @evidence contracts/common.md#clear-and-simple-design Output capture lifetime is separate from process selection and wrapper quoting; finally covers spawn failures and output-read failures alike.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts POSIX broker retry handles actual descriptor exhaustion and Windows cmd handles supported batch wrappers; neither changes a failed build into an assumed success.
 * @evidence contracts/common.md#meaningful-documentation Native comments explain file capture, missing-wrapper ENOENT and the platform errno/quoting semantics; prose and tags remain distinct.
 * @evidence contracts/portability.md#os-neutral-implementation Windows cmd wrappers use verbatim arguments and case-insensitive environment lookup. Native binaries use Node spawning and the descriptor broker. An omitted project root retains POSIX cwd parent traversal for native capture-boundary checks.
 * @evidence contracts/performance.md#efficient-algorithms File capture avoids the pipe buffer ceiling but performs native acquisition/spawn/full output reads and decoding. Windows selection adds PATH/PATHEXT/native queries; wrapper environment/payload construction processes full argument/name bytes and regex quoting whose backtracking is not asserted linear here. Complete stdout/stderr strings and transient buffers/serialized argv data contribute memory beyond argument count.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Go commands can write build/module state and cannot share a result merely because executable and arguments match.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources The call delegates file/descriptor acquisition to the capture owner and disposes it in finally; cleanup can fail and replace an earlier result/error. Returned decoded output belongs to the caller with no independent byte ceiling. Synchronous completion concerns the selected command, not proof that arbitrary inherited-handle descendants have terminated.
 */
export function spawnGoTool(
  goBinary: string,
  args: readonly string[],
  options: Pick<
    SpawnSyncOptionsWithStringEncoding,
    "cwd" | "encoding" | "env" | "windowsHide"
  > & {
    projectRoot?: string;
    additionalProjectRoots?: readonly string[];
    onStdoutBytes?: (bytes: Buffer) => void;

    /** The system whose launch rules apply; the running one by default. */
    platform?: NodeJS.Platform;
  },
  captureDirectory?: string,
): SpawnSyncReturns<string> {
  GoToolRuns.begin();
  // The child's streams go to files rather than pipes, so no output ceiling
  // applies: `spawnSync` only bounds what it must hold in this process's
  // memory, and a `go build` that says a great deal is not a failure to invent
  // a limit for. See `captureProcessOutput`.
  const projectRoot = options.projectRoot ?? spawnWorkingDirectory(options.cwd);
  const capture = captureProcessOutput(
    process.env,
    captureDirectory,
    projectRoot,
    options.additionalProjectRoots,
  );
  const temporary = path.dirname(capture.stdoutPath);
  const { onStdoutBytes, platform = process.platform } = options;
  // The caller's values never reach the tool, so recorded readings are not
  // keyed on them (`goToolVariables`).
  const env = SidecarEnvironment.merge(
    options.env ?? process.env,
    Object.fromEntries(
      GO_TOOL_SCRATCH_VARIABLES.map((name) => [name, temporary]),
    ),
  );
  try {
    const selected = selectGoCommand(platform, goBinary, args, {
      cwd: options.cwd,
      env,
    });
    const result =
      selected === undefined
        ? missingGoTool(goBinary, args)
        : runSynchronously(
            selected.command,
            selected.args,
            {
              additionalProjectRoots: options.additionalProjectRoots,
              cwd: options.cwd,
              // A build takes the time it needs. With `GOTOOLCHAIN=auto` every
              // other command can first download a toolchain or modules.
              deadlineMs: "none",
              env: selected.env,
              origin: selected.origin,
              output: capture,
              // The relay may supervise a Go command with a neutral
              // system-temp cwd. Its receipt still uses the actual project
              // boundary.
              projectRoot,
              windowsHide: options.windowsHide,
              // The payload of cmd.exe is already one quoted command line.
              windowsVerbatimArguments:
                selected.origin === "windows-go-wrapper",
            },
            { platform },
          );
    const bytes =
      onStdoutBytes === undefined
        ? undefined
        : (capture.read("stdout", "buffer") as Buffer);
    if (bytes !== undefined) onStdoutBytes?.(bytes);
    const stdout =
      bytes?.toString("utf8") ?? (capture.read("stdout", "utf8") as string);
    const stderr = capture.read("stderr", "utf8") as string;
    return {
      ...result,
      output: [null, stdout, stderr],
      stderr,
      stdout,
    };
  } finally {
    capture.dispose();
  }
}

/** What starts for one Go command. */
interface ISelectedGoCommand {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  origin: "go-tool" | "windows-go-tool" | "windows-go-wrapper";
}

/**
 * Select the process of a Go command: the tool itself, or cmd.exe where Windows
 * has a batch wrapper. `undefined` means that the wrapper does not exist.
 */
function selectGoCommand(
  platform: NodeJS.Platform,
  goBinary: string,
  args: readonly string[],
  options: { cwd: string | URL | undefined; env: NodeJS.ProcessEnv },
): ISelectedGoCommand | undefined {
  const { env } = options;
  if (platform !== "win32")
    return { args, command: goBinary, env, origin: "go-tool" };
  const resolved = GoToolResolution.resolveWindowsGoTool(
    goBinary,
    env,
    spawnWorkingDirectory(options.cwd),
  );
  if (!resolved.wrapper)
    return { args, command: goBinary, env, origin: "windows-go-tool" };
  // Supply the install-guidance ENOENT result when no regular wrapper candidate
  // was selected, before cmd.exe becomes the actual child. Candidate stat
  // failures do not distinguish every absence/permission cause. Node refuses to
  // launch a `.cmd` or `.bat` without a shell (CVE-2024-27980) and answers
  // EINVAL, which would hide that the file does not exist.
  if (resolved.location === null) return undefined;
  const shim = createWindowsGoCommandShim([resolved.location, ...args]);
  return {
    args: windowsGoCommandArgs(shim.payload),
    command:
      GoToolResolution.readWindowsEnvironmentValue(env, "COMSPEC") ??
      GoToolResolution.readWindowsEnvironmentValue(process.env, "COMSPEC") ??
      "cmd.exe",
    env: { ...env, ...shim.environment },
    origin: "windows-go-wrapper",
  };
}

/**
 * Construct a no-process ENOENT-shaped result for unavailable wrapper
 * selection. Errno comes from Node's system-error map; this is not a recorded
 * native spawn failure proving the wrapper's exact absence/permission cause.
 */
function missingGoTool(
  goBinary: string,
  args: readonly string[],
): runSynchronously.Result {
  const error = Object.assign(new Error(`spawnSync ${goBinary} ENOENT`), {
    code: "ENOENT",
    errno: systemErrno("ENOENT"),
    path: goBinary,
    spawnargs: [...args],
    syscall: `spawnSync ${goBinary}`,
  });
  return { error, pid: 0, signal: null, status: null };
}

/** The platform errno Node reports for the named system error. */
function systemErrno(name: string): number | undefined {
  for (const [errno, [errorName]] of util.getSystemErrorMap()) {
    if (errorName === name) return errno;
  }
  return undefined;
}

function spawnWorkingDirectory(cwd: string | URL | undefined): string {
  return GoToolResolution.workingPath(
    cwd === undefined
      ? process.cwd()
      : typeof cwd === "string"
        ? cwd
        : fileURLToPath(cwd),
  );
}

/** Pass volatile cmd wrapper arguments through one-pass environment expansion. */
function createWindowsGoCommandShim(args: readonly string[]): {
  environment: NodeJS.ProcessEnv;
  payload: string;
} {
  const prefix = `TTSC_GO_COMMAND_SHIM_${crypto
    .randomBytes(8)
    .toString("hex")
    .toUpperCase()}_ARG_`;
  const environment = Object.fromEntries(
    args.map((arg, index) => [prefix + index, quoteWindowsCommandArg(arg)]),
  );
  return {
    environment,
    // cmd expands each placeholder exactly once. Percent-shaped text inside an
    // expanded value is not scanned as a second environment reference.
    payload: `"${args.map((_, index) => `%${prefix}${index}%`).join(" ")}"`,
  };
}

/** Quote one argv value for the Windows command-line parser used by cmd. */
function quoteWindowsCommandArg(arg: string): string {
  return `"${String(arg)
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\*)$/, "$1$1")}"`;
}
