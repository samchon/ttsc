import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";

/**
 * The error of a dependency build that no build of a single file can repair.
 *
 * A dependency build without any JavaScript is usually a project that selects
 * no file. Each reached file is then compiled alone under the same config
 * (`OwnedProjectSource.serve`). That cannot help where the project itself was
 * refused: a failed check stays failed, and plugins that could not be loaded
 * are loaded once more to fail again. Compiling a file alone would hide the
 * diagnostic and repeat the failed work.
 *
 * WARNING (samchon/ttsc#2905): a plugin load can fail after ten minutes of
 * waiting for another build of the same plugin. Repeating it doubled the wait.
 *
 * @param tsconfig The config of the dependency.
 * @param result What its project build returned.
 * @returns The error to throw, or undefined where the build was not refused.
 * @evidence contracts/common.md#principled-implementation The two refusals are the build's own statements; an empty output alone stays recoverable.
 * @evidence contracts/common.md#clear-and-simple-design One pure decision serves the dependency build, which throws the answer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No error text or elapsed time is interpreted; the producer marks each refusal.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a build of one file cannot help and names the measured cost.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The config path is only printed.
 * @evidence contracts/performance.md#efficient-algorithms Two member reads and one join of the captured streams.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the thrown error for every later file of the project.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The error belongs to the caller; nothing else is kept.
 */
export function dependencyBuildRejection(
  tsconfig: string,
  result: TtscBuildResult,
): Error | undefined {
  const reason =
    result.checkFailed === true
      ? "check failed"
      : result.pluginSetupFailed === true
        ? "could not load its plugins"
        : undefined;
  if (reason === undefined) return undefined;
  return new Error(
    [`ttsx: dependency ${reason} for ${tsconfig}`, result.stdout, result.stderr]
      .filter((line) => line.trim().length !== 0)
      .join("\n"),
    { cause: result },
  );
}
