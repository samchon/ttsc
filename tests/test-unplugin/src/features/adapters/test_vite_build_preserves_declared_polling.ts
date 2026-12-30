import assert from "node:assert/strict";

import { buildHostDeclaresPolling } from "../../../../../packages/unplugin/src/core/bridge/buildHostDeclaresPolling";
import { createTransformCacheLease } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheLease";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { createViteBuildLifecycle } from "../../../../../packages/unplugin/src/core/vite/createViteBuildLifecycle";

/**
 * Verifies Vite supplies polling from the command that owns the watcher.
 *
 * 1. Configure a build whose server and Rollup options declare polling that the
 *    build watcher overrides, and require no polling.
 * 2. Start the build watcher without its own setting, and require inherited Rollup
 *    polling unless the Chokidar environment refuses it.
 * 3. Require an explicit build setting, a watcherless build and
 *    environment-specific watchers to decide polling in turn.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the owning lifecycle and bridge polling selector with resolved Vite settings and explicit environment declarations.
 * @evidence contracts/testing.md#independent-expectations Authored booleans describe the active command, the selected build watcher and the Chokidar environment override.
 * @evidence contracts/testing.md#distinguishing-cases Unused server options cannot force build polling. Inherited Rollup options, explicit build overrides, environment-specific watchers, settled configuration changes and a watcherless build retain independent checks.
 * @evidence contracts/testing.md#execution-ownership The named unplugin unit runs the real configuration consumers without a host, compiler or filesystem observer.
 */
export function test_vite_build_preserves_declared_polling(): void {
  const cache = createTtscTransformCache();
  const lifecycle = createViteBuildLifecycle(cache, () => ({
    cache,
    lease: createTransformCacheLease(cache),
  }));
  type Config = Parameters<typeof lifecycle.configure>[0];
  const build: NonNullable<Config["build"]> = {
    watch: { chokidar: { usePolling: false } },
    rollupOptions: { watch: { chokidar: { usePolling: true } } },
  };
  const config: Config = {
    command: "build",
    server: { watch: { usePolling: true } },
    build,
  };
  lifecycle.configure(config);
  assert.equal(lifecycle.usePolling, false);
  assert.equal(
    buildHostDeclaresPolling(undefined, {}, lifecycle.usePolling),
    false,
  );

  build.watch = {};
  const owner = {};
  lifecycle.start(owner);
  assert.equal(lifecycle.usePolling, true);
  assert.equal(
    buildHostDeclaresPolling(undefined, {}, lifecycle.usePolling),
    true,
  );
  assert.equal(
    buildHostDeclaresPolling(
      undefined,
      { CHOKIDAR_USEPOLLING: "false" },
      lifecycle.usePolling,
    ),
    false,
  );

  build.watch = { chokidar: { usePolling: true } };
  build.rollupOptions = { watch: { chokidar: { usePolling: false } } };
  lifecycle.start(owner);
  assert.equal(lifecycle.usePolling, true);

  build.watch = null;
  lifecycle.start(owner);
  assert.equal(lifecycle.buildWatching, false);
  assert.equal(lifecycle.usePolling, false);

  config.environments = {
    client: { build: { watch: { chokidar: { usePolling: true } } } },
    server: { build: { watch: { chokidar: { usePolling: false } } } },
  };
  lifecycle.start(owner);
  assert.equal(lifecycle.buildWatching, true);
  assert.equal(lifecycle.usePolling, true);
  lifecycle.close();
}
