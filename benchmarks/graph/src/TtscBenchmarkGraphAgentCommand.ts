import path from "node:path";

import { TtscBenchmarkConstant } from "./TtscBenchmarkConstant.ts";
import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Command line with which the runner and the suite start an agent harness. */
export namespace TtscBenchmarkGraphAgentCommand {
  /**
   * Makes the arguments of Node.js for one harness.
   *
   * The caller owns the checkout and has prepared it. The harness must not
   * install into it again, because another harness can measure the same checkout
   * at that moment, and `npm ci` removes the modules first (#3918).
   *
   * @param directory Directory of the executable bootstraps.
   * @param harness Agent to run.
   * @param options Named options of the harness; an undefined one is left out.
   */
  export function of(
    directory: string,
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness,
    options: Readonly<Record<string, string | number | undefined>>,
  ): string[] {
    return TtscBenchmarkConstant.nodeTypeScriptArguments(
      path.join(
        directory,
        harness === "codex" ? "agent-ab-codex.ts" : "agent-ab.ts",
      ),
      Object.entries({ ...options, "no-install": 1 })
        .filter(([, value]) => value !== undefined)
        .map(([name, value]) => `--${name}=${value}`),
    );
  }
}
