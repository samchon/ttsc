import path from "node:path";
import type { BuildOptions } from "vite";

import { PROJECT_RECORD_DIRECTORY } from "../bridge/PROJECT_RECORD_DIRECTORY";
import { hostToolDirectory } from "../bridge/hostToolDirectory";

type Build = Pick<BuildOptions, "watch" | "rollupOptions">;

const recordGlob = `!**/${hostToolDirectory("").split(path.sep).join("/")}/${PROJECT_RECORD_DIRECTORY}/*.{json,signal}`;

/**
 * Admit ttsc project records and their signals (`projectSignals`) to Vite's
 * Rollup build watcher.
 *
 * Vite excludes node_modules even for explicitly registered dependencies.
 * Chokidar's negated pattern admits only the project records. Build watch
 * settings take precedence over Rollup's settings, including an explicit
 * undefined ignore value. Root and environment build settings keep their own
 * configurations. The development server has a different watch channel.
 *
 * @evidence contracts/common.md#principled-implementation Only active build watchers receive the negated project-record pattern. Its directory follows the production path helpers, and user filters continue to govern other paths.
 * @evidence contracts/common.md#clear-and-simple-design Vite's existing Chokidar option precedence determines the ignore list. Each adjusted watch object preserves its unrelated settings.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses Vite's supported watch options without replacing Chokidar methods, watching all dependencies or introducing another observer.
 * @evidence contracts/common.md#meaningful-documentation Explains the explicit-dependency exclusion, filter scope, precedence and build versus server ownership.
 * @evidence contracts/portability.md#os-neutral-implementation Converts the relative tool directory to the slash spelling Chokidar uses for patterns. The host continues to resolve and observe native paths.
 * @evidence contracts/performance.md#efficient-algorithms Visits root and environment build options once, checking and copying each active watcher's effective ignore list only at configuration time.
 * @evidence contracts/performance.md#reuse-equivalent-work Keeps a watch configuration that already admits the pattern. Copies the configuration only when adding the exemption.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The Vite configuration owns the options. This helper opens no watcher and retains no per-build state.
 */
export function includeViteRollupProjectRecords(config: {
  command: string;
  build?: Build;
  environments?: Readonly<Record<string, { build: Build }>>;
}): void {
  if (config.command !== "build") return;
  const builds = [
    config.build,
    ...Object.values(config.environments ?? {}).map(({ build }) => build),
  ];
  for (const build of builds) {
    if (build === undefined || build.watch == null) continue;
    const watch = build.watch;
    const rollup = build.rollupOptions?.watch;
    const { ignored } = {
      ...(rollup && rollup.chokidar),
      ...watch.chokidar,
    };
    const filters = Array.isArray(ignored)
      ? ignored
      : ignored === undefined
        ? []
        : [ignored];
    if (filters.includes(recordGlob)) continue;
    build.watch = {
      ...watch,
      chokidar: { ...watch.chokidar, ignored: [...filters, recordGlob] },
    };
  }
}
