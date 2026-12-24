import {
  type SpawnSyncOptionsWithStringEncoding,
  type SpawnSyncReturns,
  type StdioOptions,
  spawnSync,
} from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import util from "node:util";

import { captureProcessOutput } from "../../../compiler/internal/captureProcessOutput";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { E2ETrace } from "../../../internal/E2ETrace";
import { HeldTerminationSignals } from "../../../internal/HeldTerminationSignals";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { spawnSyncResilient } from "../../../internal/spawnSyncResilient";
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
  options: SpawnSyncOptionsWithStringEncoding & {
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
  const {
    onStdoutBytes,
    platform = process.platform,
    ...nativeOptions
  } = options;
  const spawnOptions = {
    ...nativeOptions,
    // The relay may supervise a Go command with a neutral system-temp cwd.
    // Its receipt still uses the actual project boundary.
    projectRoot,
    // The caller's values never reach the tool, so recorded readings are not
    // keyed on them (`goToolVariables`).
    env: SidecarEnvironment.merge(
      options.env ?? process.env,
      Object.fromEntries(
        GO_TOOL_SCRATCH_VARIABLES.map((name) => [name, temporary]),
      ),
    ),
    stdio: ["ignore", capture.stdoutFd, capture.stderrFd] as StdioOptions,
  };
  try {
    const result = spawnGoToolProcess(platform, goBinary, args, spawnOptions, {
      stderr: capture.stderrPath,
      stdout: capture.stdoutPath,
    });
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

/**
 * Launch the Go tool, routing through cmd.exe only where Windows needs a
 * wrapper. Output routing is the caller's concern; this owns process
 * selection.
 */
function spawnGoToolProcess(
  platform: NodeJS.Platform,
  goBinary: string,
  args: readonly string[],
  options: SpawnSyncOptionsWithStringEncoding,
  output: { stderr: string; stdout: string },
): ReturnType<typeof spawnSync> {
  if (platform !== "win32") {
    return spawnSyncResilient(goBinary, args, options, output);
  }
  const inheritedEnv = options.env ?? process.env;
  const resolved = GoToolResolution.resolveWindowsGoTool(
    goBinary,
    inheritedEnv,
    spawnWorkingDirectory(options.cwd),
  );
  if (!resolved.wrapper) {
    const nativeArgs = [...args];
    return E2ETrace.synchronous(
      goBinary,
      nativeArgs,
      options,
      "windows-go-tool",
      // A child wait keeps a launcher's termination listeners: an interrupt
      // ends the build, and then the listeners clean up.
      () =>
        HeldTerminationSignals.whileChildRuns(
          () =>
            OwnedSynchronousProcess.launch(goBinary, nativeArgs, options) ??
            spawnSync(goBinary, nativeArgs, options),
        ),
    );
  }
  // Supply the install-guidance ENOENT result when no regular wrapper candidate
  // was selected, before cmd.exe becomes the actual child. Candidate stat
  // failures do not distinguish every absence/permission cause. Node refuses to
  // launch a `.cmd` or `.bat` without a shell (CVE-2024-27980) and answers
  // EINVAL, which would hide that the file does not exist.
  if (resolved.location === null) {
    return missingGoTool(goBinary, args);
  }
  const shim = createWindowsGoCommandShim([resolved.location, ...args]);
  const command =
    GoToolResolution.readWindowsEnvironmentValue(inheritedEnv, "COMSPEC") ??
    GoToolResolution.readWindowsEnvironmentValue(process.env, "COMSPEC") ??
    "cmd.exe";
  const commandArgs = windowsGoCommandArgs(shim.payload);
  const trace = E2ETrace.begin(
    command,
    commandArgs,
    options,
    "windows-go-wrapper",
  );
  const wrapperOptions = {
    ...options,
    env: { ...inheritedEnv, ...shim.environment },
    shell: false,
    // The /c payload is already one fully quoted Windows command line.
    windowsVerbatimArguments: true,
  };
  const result = HeldTerminationSignals.whileChildRuns(
    () =>
      OwnedSynchronousProcess.launch(command, commandArgs, wrapperOptions) ??
      spawnSync(command, commandArgs, wrapperOptions),
  );
  E2ETrace.result(trace, result);
  return result;
}

/**
 * Construct a no-process ENOENT-shaped result for unavailable wrapper
 * selection. Errno comes from Node's system-error map; this is not a recorded
 * native spawn failure proving the wrapper's exact absence/permission cause.
 */
function missingGoTool(
  goBinary: string,
  args: readonly string[],
): ReturnType<typeof spawnSync> {
  const error = Object.assign(new Error(`spawnSync ${goBinary} ENOENT`), {
    code: "ENOENT",
    errno: systemErrno("ENOENT"),
    path: goBinary,
    spawnargs: [...args],
    syscall: `spawnSync ${goBinary}`,
  });
  return {
    error,
    output: [null, "", ""],
    pid: 0,
    signal: null,
    status: null,
    stderr: "",
    stdout: "",
  };
}

/** The platform errno Node reports for the named system error. */
function systemErrno(name: string): number | undefined {
  for (const [errno, [errorName]] of util.getSystemErrorMap()) {
    if (errorName === name) return errno;
  }
  return undefined;
}

function spawnWorkingDirectory(
  cwd: SpawnSyncOptionsWithStringEncoding["cwd"],
): string {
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
