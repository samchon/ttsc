import assert from "node:assert/strict";

import { includeViteRollupProjectRecords } from "../../../../../packages/unplugin/src/core/vite/includeViteRollupProjectRecords";

/**
 * Verifies Vite's Rollup build watcher admits only the owned record pattern.
 *
 * 1. Run the helper for a serve command and require every watcher unchanged.
 * 2. Run it for a build and require the record pattern appended to the inherited,
 *    overridden and unset filters without mutating shared inputs.
 * 3. Run it again and require each prepared watcher kept by identity.
 *
 * @evidence contracts/testing.md#behavioral-verification Runs the production configuration helper for root and environment build settings and checks the emitted Chokidar options.
 * @evidence contracts/testing.md#independent-expectations Literal project-record path and authored filters establish the expected options independently of the helper's path construction and merging.
 * @evidence contracts/testing.md#distinguishing-cases An inherited filter, an overridden filter list, an explicitly unset filter and shared input objects cover Vite's option precedence. Serve, watcherless builds and repeat configuration preserve existing identities.
 * @evidence contracts/testing.md#execution-ownership The unplugin unit runner owns the pure configuration case. The Vite boundary separately observes actual invalidation and native compilation.
 */
export function test_vite_rollup_build_watches_project_records(): void {
  type Build = NonNullable<
    Parameters<typeof includeViteRollupProjectRecords>[0]["build"]
  >;
  const record =
    "!**/node_modules/.cache/ttsc/unplugin/records/*.{json,signal}";
  const globalFilter = (file: string): boolean => file.endsWith(".log");
  const localFilters = [/\.tmp$/, "unused/**"];
  const sharedWatch = { buildDelay: 80 };
  const root: Build = {
    watch: sharedWatch,
    rollupOptions: { watch: { chokidar: { ignored: globalFilter } } },
  };
  const client: Build = {
    watch: sharedWatch,
    rollupOptions: { watch: { chokidar: { ignored: localFilters } } },
  };
  const server: Build = {
    watch: { chokidar: { ignored: undefined, usePolling: true } },
    rollupOptions: root.rollupOptions,
  };
  const disabled: Build = { watch: null };
  const config = {
    command: "build",
    build: root,
    environments: {
      client: { build: client },
      server: { build: server },
      disabled: { build: disabled },
    },
  };

  includeViteRollupProjectRecords({ ...config, command: "serve" });
  assert.equal(root.watch, sharedWatch);
  assert.equal(client.watch, sharedWatch);

  includeViteRollupProjectRecords(config);
  assert.deepEqual(root.watch, {
    buildDelay: 80,
    chokidar: { ignored: [globalFilter, record] },
  });
  assert.deepEqual(client.watch, {
    buildDelay: 80,
    chokidar: { ignored: [/\.tmp$/, "unused/**", record] },
  });
  assert.deepEqual(server.watch, {
    chokidar: { ignored: [record], usePolling: true },
  });
  assert.equal(disabled.watch, null);
  assert.deepEqual(sharedWatch, { buildDelay: 80 });
  assert.deepEqual(localFilters, [/\.tmp$/, "unused/**"]);

  const prepared = [root.watch, client.watch, server.watch];
  includeViteRollupProjectRecords(config);
  assert.equal(root.watch, prepared[0]);
  assert.equal(client.watch, prepared[1]);
  assert.equal(server.watch, prepared[2]);
}
