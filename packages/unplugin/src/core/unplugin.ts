import { type UnpluginInstance, createUnplugin } from "unplugin";

import { createTtscPluginOptions } from "./createTtscPluginOptions";
import type { TtscUnpluginOptions } from "./options/TtscUnpluginOptions";

/**
 * The unified `@ttsc/unplugin` instance, carrying one adapter per bundler.
 *
 * Built from one factory for Vite, Rollup, Rolldown, webpack, Rspack, esbuild,
 * and Farm, so every host runs the same transform core. Each host owns its own
 * lifecycle boundaries: when a delivery pass begins, when a generation is kept
 * across rebuilds, and when watchers are released. Compiler-only inputs reach
 * each host's watch channel without entering its runtime module graph.
 */
export const unplugin: UnpluginInstance<
  TtscUnpluginOptions | undefined,
  false
> = createUnplugin((options, meta) => createTtscPluginOptions(options, meta));
