import type { SpawnSyncReturns, StdioOptions } from "node:child_process";

import { E2ETrace } from "../../internal/E2ETrace";
import { isSpawnSyncFdExhaustion } from "../../internal/isSpawnSyncFdExhaustion";
import { spawnSyncPiped } from "../../internal/spawnSyncPiped";
import { spawnSyncResilient } from "../../internal/spawnSyncResilient";
import { HostProcessStart } from "./HostProcessStart";
import { captureProcessOutput } from "./captureProcessOutput";
import { ensureExecutable } from "./ensureExecutable";

/**
 * Spawn a native binary (or a Node.js script when the path has a JS/TS
 * extension) and return its result with decoded or raw-buffer output streams.
 *
 * Streams go to private files and are materialized after exit, avoiding the
 * piped maxBuffer ceiling while retaining filesystem and runtime allocation
 * limits. Filesystem read failures propagate after capture cleanup. A caller
 * whose command starts no process of its own may capture through pipes without
 * a buffer ceiling instead, which is much cheaper for a command that writes its
 * report one line per system call; a pipe that cannot be created falls back to
 * the files.
 *
 * File placement excludes the working directory and any additional project
 * roots. A projectless child uses the system temp marker checks without
 * treating its private working directory as a project.
 *
 * When `options.encoding` is omitted it defaults to `"utf8"`. Pass `"buffer"`
 * when the caller needs raw bytes.
 *
 * @param binary The program or script.
 * @param args Its arguments.
 * @param options Working directory, environment and capture of the command.
 * @param held The lock of the host starts, which tells whether other threads
 *   start any.
 *
 * @evidence contracts/common.md#principled-implementation Executable plus argv are passed directly to Node spawning; script candidates instead pass their path to process.execPath, and file-backed or unbounded piped output reconstructs the normal stdout/stderr/output result fields. Pipes are used only when the caller states the command starts no descendant that could hold them open and no other thread can start a host that would (samchon/ttsc#2880).
 * @evidence contracts/common.md#clear-and-simple-design This operation owns synchronous execution and capture lifetime; permission preparation, low-descriptor recovery and byte decoding remain explicit delegated boundaries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No shell parses argv or foreign process API is replaced. Descriptor recovery is selected by the real resource-exhaustion contract in spawnSyncResilient rather than a fixture outcome.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain executable routing, capture limits, read errors and encoding ownership following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Node receives native executable and argument arrays, Windows hiding is an explicit process option, and POSIX permission preparation remains in ensureExecutable rather than shell-specific commands.
 * @evidence contracts/performance.md#efficient-algorithms Argument-reference copying costs O(A); native argv/environment launch work, permission checks, capture acquisition and any broker retry/report costs are delegated but remain part of this call. Reads/decoding allocate complete output proportional to B child bytes. Each stream is read once after synchronous completion; neither output size nor child duration is capped here.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A child execution may have effects and depend on arbitrary filesystem state; this wrapper has no equivalence or invalidation contract permitting reuse of a previous process result.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources An acquired capture reaches finally on spawn, recovery and read failures; acquisition has its own rollback attempts. Disposal attempts closure/removal with suppressed failures, so native release is not certified. Materialized output transfers to the caller, and capture/returned bytes grow without a configured ceiling; no timeout or descendant-join policy is supplied here.
 */
export function spawnNative(
  binary: string,
  args: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    encoding?: BufferEncoding | "buffer";
    /** Selected configuration roots distinct from the child cwd. */
    additionalProjectRoots?: readonly string[];

    /** The child reads no project and runs in a private working directory. */
    projectless?: boolean;

    /**
     * Capture through pipes instead of files. Only for a command that starts no
     * process of its own, such as the upstream compiler: a descendant that
     * inherits a pipe keeps the call waiting until it exits. Files are used all
     * the same where another thread can start a host that inherits one.
     */
    pipe?: boolean;
  },
  held: Int32Array = HostProcessStart.lock,
): SpawnSyncReturns<string | Buffer> {
  const viaNode = /\.(?:[cm]?js|ts)$/i.test(binary);
  const spawnOptions = {
    additionalProjectRoots: options.additionalProjectRoots,
    cwd: options.cwd,
    env: options.env,
    projectRoot: options.projectless === true ? null : undefined,
    windowsHide: true,
  };
  if (!viaNode) {
    ensureExecutable(binary);
  }
  const command = viaNode ? process.execPath : binary;
  const commandArgs = viaNode ? [binary, ...args] : [...args];
  if (options.pipe === true && !HostProcessStart.shared(held)) {
    // The compiler writes each line of a report with its own system call. On
    // Windows a write to a file pays the filesystem filter stack every time,
    // and a module-resolution trace took three times as long captured to a
    // file as through a pipe (samchon/ttsc#1859).
    const pipedOptions = {
      ...spawnOptions,
      stdio: ["ignore", "pipe", "pipe"] as StdioOptions,
      maxBuffer: Infinity,
      // A build takes the time it needs, and no host start waits for it.
      timeout: undefined,
    };
    const result = E2ETrace.synchronous(
      command,
      commandArgs,
      pipedOptions,
      "spawnNative",
      () => spawnSyncPiped(command, commandArgs, pipedOptions),
    );
    // A pipe that cannot be created leaves the file capture, whose
    // descriptor-exhaustion recovery the pipe lane does not have.
    if (!isSpawnSyncFdExhaustion(result.error)) {
      const decode = (bytes: Buffer | null): string | Buffer => {
        const buffer = bytes ?? Buffer.alloc(0);
        return options.encoding === "buffer"
          ? buffer
          : buffer.toString(options.encoding ?? "utf8");
      };
      const stdout = decode(result.stdout);
      const stderr = decode(result.stderr);
      return {
        ...result,
        output: [null, stdout, stderr],
        stderr,
        stdout,
      } as SpawnSyncReturns<string | Buffer>;
    }
  }
  const capture = captureProcessOutput(
    process.env,
    undefined,
    options.projectless === true ? null : options.cwd,
    options.additionalProjectRoots,
  );
  try {
    const result = spawnSyncResilient(
      command,
      commandArgs,
      {
        ...spawnOptions,
        stdio: ["ignore", capture.stdoutFd, capture.stderrFd],
      },
      { stderr: capture.stderrPath, stdout: capture.stdoutPath },
    );
    const stdout = capture.read("stdout", options.encoding);
    const stderr = capture.read("stderr", options.encoding);
    return {
      ...result,
      output: [null, stdout, stderr],
      stderr,
      stdout,
    } as SpawnSyncReturns<string | Buffer>;
  } finally {
    capture.dispose();
  }
}
