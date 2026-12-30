import {
  runtimeBuildEnvironment,
  windowsEnvironmentNames,
} from "ttsc/internal/compiler-input";

import { hashText } from "../utils/hashText";

/**
 * What a compile that outlives its process says about the environment it ran
 * under (samchon/ttsc#2746).
 *
 * An environment is never compared as a whole when it can be avoided. A shell
 * exports its session and a package manager its script, so every start would
 * compile again. ttsc knows the variables that select a compile, and a plugin
 * reports the ones it read. Only a plugin that has not declared that it reports
 * all of them leaves no choice.
 *
 * @evidence contracts/common.md#principled-implementation ttsc's own projection of the variables a build reads decides what selects a compile, so this adapter and ttsc's run cache follow one rule.
 * @evidence contracts/common.md#clear-and-simple-design Three questions about one environment: what selects the compile, which compiler source is declared, and what the whole amounts to.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Only names that the adapters, ttsc and the host's worker pool set are left out, each for the stated reason.
 * @evidence contracts/common.md#meaningful-documentation The prose explains why the whole environment is the last resort.
 * @evidence contracts/portability.md#os-neutral-implementation Names compare without case on Windows only, where they are the same variable. The platform is a parameter of each question.
 * @evidence contracts/performance.md#efficient-algorithms Each question passes over the variables once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure projections of their argument coordinate no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export namespace compilerEnvironment {
  /**
   * The variables that select a compile, with their values, by name.
   *
   * How a diagnostic is colored is no part of it, because an adapter receives
   * diagnostics as data.
   *
   * @evidence contracts/common.md#principled-implementation The rows are those ttsc keys its own builds by, without the adapters' own names and the color of printed diagnostics.
   * @evidence contracts/common.md#clear-and-simple-design One filter over ttsc's projection.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No variable of the user is skipped by name.
   * @evidence contracts/common.md#meaningful-documentation The summary states why color rows are absent.
   * @evidence contracts/portability.md#os-neutral-implementation The projection applies each system's rule for names.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the variables, and one over the few selected rows.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The environment is the caller's and may differ at each call.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The rows belong to the caller.
   */
  export function selection(
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
  ): [string, string | boolean][] {
    return runtimeBuildEnvironment(env, platform).filter(
      ([name]) =>
        !name.startsWith("<color") && !OWN.test(nameOf(name, platform)),
    );
  }

  /**
   * The compiler source of the user that replaces the installed compiler
   * (`TTSC_TSGO_SOURCE`), or `undefined` when none is declared. Its files can
   * change between two sessions and no key names them, so a compile with one is
   * not shared.
   *
   * @evidence contracts/common.md#principled-implementation The variable is the one ttsc reads the declaration from, under the spelling a native child receives. An empty value declares nothing there either.
   * @evidence contracts/common.md#clear-and-simple-design One lookup answers both whether a source is declared and which.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A relative path, which ttsc refuses, counts as declared, so its failure is not shared.
   * @evidence contracts/common.md#meaningful-documentation The summary states why the declaration ends sharing.
   * @evidence contracts/portability.md#os-neutral-implementation Windows selects among the spellings of the name, and POSIX reads the exact one.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the names on Windows, and one lookup elsewhere.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work One question per capture.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function source(
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
  ): string | undefined {
    const name =
      platform === "win32" ? windowsEnvironmentNames(env).get(SOURCE) : SOURCE;
    return (name === undefined ? undefined : env[name]) || undefined;
  }

  /**
   * A digest of every variable a plugin could have read, without those that
   * differ for each compile of one session: the scratch directory, which
   * `transformScratchEnvironment` names as the temporary one, the channels of
   * the adapters and of ttsc, and the number that `jest-worker`, the pool of
   * Metro, gives each worker. A host hands its modules to the workers in no
   * fixed order, so that number cannot select an output (samchon/ttsc#2819).
   *
   * @evidence contracts/common.md#principled-implementation Every other variable counts, since an undeclared read can be of any.
   * @evidence contracts/common.md#clear-and-simple-design Sorted rows, one digest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No shell or package manager variable is excused; a plugin gains reuse by declaring its reads.
   * @evidence contracts/common.md#meaningful-documentation The summary names what is left out and why.
   * @evidence contracts/portability.md#os-neutral-implementation Windows names are compared in one case, others exactly.
   * @evidence contracts/performance.md#efficient-algorithms One sort and one digest over the environment's text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work It is asked only where a plugin leaves its reads undeclared.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Only the digest leaves the call.
   */
  export function whole(
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform = process.platform,
  ): string {
    const entries =
      platform === "win32"
        ? Array.from(
            windowsEnvironmentNames(env),
            ([name, key]) => [name, env[key]] as const,
          )
        : Object.entries(env);
    return hashText(
      JSON.stringify(
        entries
          .filter(
            ([name, value]) =>
              value !== undefined &&
              !COMPILE.test(nameOf(name, platform)) &&
              !OWN.test(nameOf(name, platform)) &&
              !runtimeBuildEnvironment.unkeyed(name, platform),
          )
          .sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
      ),
    );
  }
}

/**
 * What the adapters set for their own processes, and the config path a compile
 * through a generated tsconfig is told, which the identity holds already.
 */
const OWN = /^TTSC_(?:METRO_.*|UNPLUGIN_.*|SEMANTIC_CONFIG_PATH)$/;

/** What names a compile's scratch directory and the worker asking for it. */
const COMPILE = /^(?:TEMP|TMP|TMPDIR|JEST_WORKER_ID)$/;

/** The variable that names a compiler source of the user. */
const SOURCE = "TTSC_TSGO_SOURCE";

function nameOf(name: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? name.toUpperCase() : name;
}
