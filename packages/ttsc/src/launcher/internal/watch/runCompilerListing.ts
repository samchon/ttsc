import path from "node:path";

import { outputText } from "../../../compiler/internal/outputText";
import { resolveTsgo } from "../../../compiler/internal/resolveTsgo";
import { SidecarEnvironment } from "../../../compiler/internal/sharedHost/SidecarEnvironment";
import { spawnNative } from "../../../compiler/internal/spawnNative";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import type { TtscBuildOptions } from "../../../structures/internal/TtscBuildOptions";

/**
 * Run the native compiler's `--listFilesOnly` over one project, with the
 * arguments and the directory a build uses.
 *
 * The call blocks its thread until the compiler exits.
 *
 * @param extra Arguments that follow every other one and so win over them.
 * @returns The lines printed and the absolute paths among them. A run that
 *   failed without listing any file throws.
 * @evidence contracts/common.md#principled-implementation The compiler's own `--listFilesOnly` report is the authority for membership, and a failed report without any file throws.
 * @evidence contracts/common.md#clear-and-simple-design One native invocation and one line parser serve every question a watch asks the compiler.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Predicted outputs are never subtracted from the compiler's answer.
 * @evidence contracts/common.md#meaningful-documentation The prose states which thread a call occupies, what the extra arguments override and when it throws.
 * @evidence contracts/portability.md#os-neutral-implementation Native path resolution and explicit argv and env reach the compiler without a shell; both line endings are accepted.
 * @evidence contracts/performance.md#efficient-algorithms One compiler process per call, then one pass over its lines.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Callers decide when an earlier answer still stands.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The captured output belongs to the caller; the process has exited.
 */
export function runCompilerListing(
  project: ITtscParsedProjectConfig,
  options: CompilerListingOptions,
  extra: readonly string[] = [],
): { files: string[]; lines: string[] } {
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
      ...extra,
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
  const lines = outputText(result.stdout)
    .split(/\r?\n/)
    .map((line) => line.trim());
  // `--listFilesOnly` is the authority for compiler inputs. A path may also be
  // a predicted product of another input, but that collision does not revoke
  // its Program membership—especially while the compiler is reporting an
  // overwrite diagnostic. Product inference is used only to classify future
  // filesystem events, never to subtract from the compiler's answer.
  const files = lines
    .filter((line) => path.isAbsolute(line))
    .map((line) => path.resolve(line));
  if (result.status !== 0 && files.length === 0) {
    throw new Error(
      `ttsc: failed to list compiler inputs:\n${outputText(result.stderr) || outputText(result.stdout)}`,
    );
  }
  return { files, lines };
}

/** What one listing is asked with beside its project; all of it is data. */
type CompilerListingOptions = Pick<
  TtscBuildOptions,
  "binary" | "compilerArgsCwd" | "env" | "passthrough"
> & { pinCompilerProject?: boolean };
