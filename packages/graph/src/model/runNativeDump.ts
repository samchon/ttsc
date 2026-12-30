import { HeldTerminationSignals } from "ttsc/internal/process";

import type { IGraphHost } from "../internal/IGraphHost";
import { captureProcessOutput, ensureExecutable } from "../nativeExecutable";
import { ArtifactPublication } from "./ArtifactPublication";
import { TtscGraphNativeArguments } from "./TtscGraphNativeArguments";

/**
 * Run `ttscgraph dump` for a project once and return what it printed.
 *
 * The project's artifact publishers are asked first, so the producer can
 * resolve a documentation target into a relation. That can wait for another
 * process's plugin build, and a termination signal ends the process at once
 * during such a wait. So nothing temporary exists before it.
 *
 * The producer then runs with the held termination listeners back, because the
 * wait may have set them aside. A signal ends the producer, and the listeners
 * clean up afterwards.
 *
 * The caller judges the answer. A producer that failed is a result, not an
 * exception.
 *
 * @param project The project, its compiler permission and the producer.
 * @param host The machine to run on.
 * @evidence contracts/common.md#principled-implementation The artifacts are published before the capture is opened, and the producer is a child wait under the shared rule for held termination listeners.
 * @evidence contracts/common.md#clear-and-simple-design The loader and the viewer share one request and one order of steps, and each keeps its own reading of the answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Start error, status and both streams are returned as they are, so no failure looks like an empty graph.
 * @evidence contracts/common.md#meaningful-documentation The prose states the order of the steps with its reason and who judges the answer.
 * @evidence contracts/portability.md#os-neutral-implementation The arguments reach the producer without a shell, and its console window is hidden on Windows.
 * @evidence contracts/performance.md#efficient-algorithms One producer run writes to files, and each stream is read once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call states the project as it is now. A resident session owns the reuse of a producer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The capture exists only around the producer and is released in finally.
 */
export function runNativeDump(
  project: {
    binary: string;
    cwd: string;
    tsconfig: string;
    runExternalCode?: boolean;
  },
  host: IGraphHost,
): {
  error?: Error;
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const { binary, cwd, tsconfig, runExternalCode } = project;
  const permission = TtscGraphNativeArguments.permission(runExternalCode);
  ensureExecutable(binary, host.platform);
  const artifacts = ArtifactPublication.publish(
    { cwd, tsconfig, runExternalCode },
    host,
  );
  // The dump goes to a file rather than a pipe, so no output ceiling applies:
  // a graph is as large as the repository is, and any limit named here would
  // be a guess about someone else's monorepo. See `captureProcessOutput`.
  const capture = captureProcessOutput(cwd, host.temporary);
  try {
    const { error, status } = HeldTerminationSignals.whileChildRuns(() =>
      host.spawnSync(
        binary,
        [
          "dump",
          "--cwd",
          cwd,
          "--tsconfig",
          tsconfig,
          ...(artifacts.file === null ? [] : ["--artifacts", artifacts.file]),
          ...permission,
        ],
        {
          stdio: ["ignore", capture.stdoutFd, capture.stderrFd],
          windowsHide: true,
        },
      ),
    );
    return {
      error,
      status,
      stdout: capture.read("stdout"),
      stderr: capture.read("stderr"),
    };
  } finally {
    capture.dispose();
  }
}
