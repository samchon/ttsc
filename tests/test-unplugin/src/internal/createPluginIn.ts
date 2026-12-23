import type { UnpluginContextMeta, UnpluginOptions } from "unplugin";

import { openHostWatchBridge } from "../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { createTtscPluginOptions } from "../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { farmRecordFallback } from "../../../../packages/unplugin/src/core/farm/farmRecordFallback";
import type { TtscUnpluginOptions } from "../../../../packages/unplugin/src/core/options/TtscUnpluginOptions";
import { createTtscTransformCache } from "../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { createViteServeInputWatch } from "../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";

/**
 * Create the plugin a host running in `cwd` gets, with the product's own cache,
 * watches and record storage.
 *
 * It shares no compile session and keeps no store, which are the user's.
 */
export function createPluginIn(
  cwd: string,
  options: TtscUnpluginOptions | undefined,
  meta: UnpluginContextMeta,
): UnpluginOptions {
  return createTtscPluginOptions(options, meta, {
    createCache: createTtscTransformCache,
    createServeInputs: createViteServeInputWatch,
    cwd: () => cwd,
    environment: {},
    farmFallback: farmRecordFallback,
    openBridge: openHostWatchBridge,
  });
}
