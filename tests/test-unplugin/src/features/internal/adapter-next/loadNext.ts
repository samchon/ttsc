import type { NextLikeConfig } from "../../../../../../packages/unplugin/src/core/next/NextLikeConfig";
import { wrapNextConfig } from "../../../../../../packages/unplugin/src/core/next/next";
import type { TtscUnpluginOptions } from "../../../../../../packages/unplugin/src/core/options/TtscUnpluginOptions";
import type { INextLikeConfig } from "./INextLikeConfig";

/**
 * Load the authored `next` wrapper on a system without effects.
 *
 * The public wrapper opens a session in the process environment, reads the
 * user's private records and writes to stderr. All scenarios share one process,
 * so each call here opens nothing, names no fallback and drops the warning
 * unless `system` observes them.
 */
export async function loadNext(
  system: Partial<Parameters<typeof wrapNextConfig>[2]> = {},
): Promise<(config?: INextLikeConfig, options?: unknown) => INextLikeConfig> {
  return (config = {}, options) =>
    wrapNextConfig(
      config as NextLikeConfig,
      options as TtscUnpluginOptions | undefined,
      {
        cwd: process.cwd,
        fallbackDirectory: () => undefined,
        notice: () => undefined,
        openSession: () => undefined,
        ...system,
      },
    ) as INextLikeConfig;
}
