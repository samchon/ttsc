import type { SpawnSyncReturns } from "node:child_process";

/**
 * What a Go command that started and failed has to say.
 *
 * Go explains a refusal in its output. A command that a signal ended, such as a
 * `go build` the system stopped for want of memory, often printed nothing, and
 * its caller would report a failure without a cause. The signal, or the exit
 * status of a silent command, then says how it ended.
 *
 * @evidence contracts/common.md#principled-implementation The text is the command's own error output, else its output, joined with the native signal or status only where the output cannot explain the end.
 * @evidence contracts/common.md#clear-and-simple-design One function serves every Go command of a source plugin load.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts It describes a result its caller already refused and never decides success.
 * @evidence contracts/common.md#meaningful-documentation The prose names the silent end and why the output alone is not enough.
 * @evidence contracts/portability.md#os-neutral-implementation Signal and status come from Node; Windows reports a status only.
 * @evidence contracts/performance.md#efficient-algorithms Reads two captured strings once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A failure is described once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It retains nothing.
 */
export function goCommandFailure(
  result: Pick<
    SpawnSyncReturns<string>,
    "signal" | "status" | "stderr" | "stdout"
  >,
): string {
  const output = (result.stderr || result.stdout).trimEnd();
  if (output !== "" && !result.signal) return output;
  const ended = result.signal
    ? `go was ended by ${result.signal}`
    : `go exited with status ${result.status} and printed nothing`;
  return output === "" ? ended : `${output}\n${ended}`;
}
