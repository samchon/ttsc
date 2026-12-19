import path from "node:path";

import { outputText } from "../../../compiler/internal/outputText";
import { resolveTsgo } from "../../../compiler/internal/resolveTsgo";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { spawnNative } from "../../../compiler/internal/spawnNative";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { TtscBuildOptions } from "../../../structures/internal/TtscBuildOptions";

/**
 * Ask the native compiler which files one project's Program holds.
 *
 * The compiler loads the whole Program to answer, so a watch asks only where no
 * build's report and no resident host can. The call blocks its thread until the
 * compiler exits; `listCompilerInputsInWorker` runs it on a thread of its own.
 *
 * @evidence contracts/common.md#principled-implementation The compiler's own `--listFilesOnly` report is the authority for membership, and a failed report without any file throws.
 * @evidence contracts/common.md#clear-and-simple-design One native invocation and one line parser serve the synchronous and the background listing.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Predicted outputs are never subtracted from the compiler's answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states the cost of one call and which thread it occupies.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and explicit argv and env reach the compiler without a shell; both line endings are accepted.
 * @evidence contracts/performance.md#efficient-algorithms One compiler process per call, then one pass over its lines.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier listing still stands.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The captured output is dropped once its paths are returned.
 */
export function listCompilerInputs(
  project: ITtscParsedProjectConfig,
  options: CompilerListingOptions,
): string[] {
  const env = SidecarEnvironment.merge(process.env, options.env);
  const tsgo = resolveTsgo({
    binary: options.binary,
    cwd: project.root,
    env,
  });
  const result = spawnNative(
    tsgo.binary,
    [
      "-p",
      project.path,
      "--listFilesOnly",
      "--pretty",
      "false",
      ...(options.passthrough ?? []),
      ...(options.pinCompilerProject === true ? ["-p", project.path] : []),
    ],
    {
      cwd: options.compilerArgsCwd ?? project.root,
      additionalProjectRoots: [project.root, path.dirname(project.path)],
      env,
      encoding: "utf8",
    },
  );
  if (result.error) {
    throw new Error(
      `ttsc: failed to list compiler inputs: ${result.error.message}`,
    );
  }
  // `--listFilesOnly` is the authority for compiler inputs. A path may also be
  // a predicted product of another input, but that collision does not revoke
  // its Program membership—especially while the compiler is reporting an
  // overwrite diagnostic. Product inference is used only to classify future
  // filesystem events, never to subtract from the compiler's answer.
  const inputs = outputText(result.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => path.isAbsolute(line))
    .map((line) => path.resolve(line));
  if (result.status !== 0 && inputs.length === 0) {
    throw new Error(
      `ttsc: failed to list compiler inputs:\n${outputText(result.stderr) || outputText(result.stdout)}`,
    );
  }
  return inputs;
}

/** What one listing is asked with beside its project; all of it is data. */
type CompilerListingOptions = Pick<
  TtscBuildOptions,
  "binary" | "compilerArgsCwd" | "env" | "passthrough"
> & { pinCompilerProject?: boolean };
