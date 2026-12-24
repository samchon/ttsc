import type { WorkerOptions } from "node:worker_threads";

import { TrustedPreloadGraph } from "../../../internal/TrustedPreloadGraph";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";

/**
 * How the thread that answers `observeLexicalPackagePath` starts: with the
 * package conditions of its owner and nothing else of its command line.
 *
 * @evidence contracts/common.md#principled-implementation Conditions alone decide a package selection, so they alone pass to the thread; a preload would run the user's code twice.
 * @evidence contracts/common.md#clear-and-simple-design One member selects the arguments that also name a thread, the other builds its options.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Node's own option rules split NODE_OPTIONS; no text is matched against a preload.
 * @evidence contracts/common.md#meaningful-documentation The prose states what passes and why the rest does not.
 * @evidence contracts/portability.md#os-neutral-implementation Variables are removed under the platform's name rule and no path is built.
 * @evidence contracts/performance.md#efficient-algorithms Each member scans its input once.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller keeps the thread these inputs start.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export namespace LexicalResolverThread {
  /**
   * What Node read when the owning process started.
   *
   * @evidence contracts/common.md#principled-implementation Both sources of startup conditions are kept apart, because Node reads the environment before the arguments.
   * @evidence contracts/common.md#clear-and-simple-design Three facts, each as Node reports it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The admitted options tell the version apart; no version number is compared.
   * @evidence contracts/common.md#meaningful-documentation Each member names its source.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type holds text of Node's own and performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration holds nothing.
   */
  export interface IStartup {
    /** Options Node admits in NODE_OPTIONS, which tell its version apart. */
    allowed: ReadonlySet<string>;

    /** `process.execArgv`. */
    execArgv: readonly string[];

    /** The value of NODE_OPTIONS. */
    nodeOptions: string | undefined;
  }

  /**
   * Project the active native conditions, with argv fallback on older hooks.
   *
   * Startup options are read as `OptionsParser::Parse` of Node's
   * `src/node_options-inl.h` reads them.
   *
   * @param conditions The conditions a resolver hook reported for the request.
   * @param startup What the process started with, read without them.
   * @returns Node arguments that make a thread resolve under them.
   * @evidence contracts/common.md#principled-implementation Reported conditions are complete, so a default one that is absent is switched off; startup options keep Node's order, the environment first.
   * @evidence contracts/common.md#clear-and-simple-design Two sources of one list, each with one loop.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only condition options are admitted; an unknown option is dropped, never forwarded.
   * @evidence contracts/common.md#meaningful-documentation The parameters state which source wins.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Option names are the same on every system.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the conditions or over the startup options.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A handful of strings per request.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
   */
  export function options(
    conditions: readonly string[] | undefined,
    startup: IStartup,
  ): string[] {
    if (conditions !== undefined) {
      const defaults = new Set([
        "node",
        "require",
        "node-addons",
        "module-sync",
      ]);
      const result = conditions
        .filter((condition) => !defaults.has(condition))
        .map((condition) => `--conditions=${condition}`);
      if (!conditions.includes("node-addons")) result.push("--no-addons");
      if (!conditions.includes("module-sync"))
        result.push(
          startup.allowed.has("--no-require-module")
            ? "--no-require-module"
            : "--no-experimental-require-module",
        );
      return result;
    }
    const result: string[] = [];
    for (const argv of [
      TrustedPreloadGraph.parse(startup.nodeOptions ?? "") ?? [],
      startup.execArgv,
    ]) {
      for (let index = 0; index < argv.length; index++) {
        const argument = argv[index]!;
        // Node joins a value to a long option alone, and `-C=x` is unknown to it.
        const equals = argument.startsWith("--") ? argument.indexOf("=") : -1;
        const name = (
          equals === -1 ? argument : argument.slice(0, equals)
        ).replaceAll("_", "-");
        if (name === "--conditions" || name === "-C") {
          // A value of its own escapes a leading hyphen.
          const value =
            equals === -1
              ? argv[++index]?.replace(/^\\-/, "-")
              : argument.slice(equals + 1);
          if (value !== undefined) result.push(`--conditions=${value}`);
        } else if (CONDITION_SWITCHES.has(name)) {
          // Node ignores what is joined to a switch.
          result.push(name);
        }
      }
    }
    return result;
  }

  /**
   * The options of a thread that resolves without following links.
   *
   * @param options The arguments of {@link options}.
   * @param environment The environment of the owning process.
   * @returns Options for a thread whose source is given as text.
   * @evidence contracts/common.md#principled-implementation Explicit arguments replace the owner's, and NODE_OPTIONS is removed because Node would read it again.
   * @evidence contracts/common.md#clear-and-simple-design One copy and one literal.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The owner's environment is copied, never changed.
   * @evidence contracts/common.md#meaningful-documentation The parameters name their sources.
   * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment removes the variable under each system's name rule.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the environment per started thread.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Built once per started thread.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The options belong to the caller.
   */
  export function workerOptions(
    options: readonly string[],
    environment: NodeJS.ProcessEnv,
  ): WorkerOptions {
    const env = { ...environment };
    SidecarEnvironment.write(env, "NODE_OPTIONS", undefined);
    return { env, eval: true, execArgv: ["--preserve-symlinks", ...options] };
  }
}

const CONDITION_SWITCHES = new Set([
  "--addons",
  "--no-addons",
  "--require-module",
  "--no-require-module",
  "--experimental-require-module",
  "--no-experimental-require-module",
]);
