import path from "node:path";
import type { NativeBuildContext, UnpluginContextMeta } from "unplugin";

import type { HostWatchBridge } from "../bridge/HostWatchBridge";
import { PROJECT_RECORD_DIRECTORY } from "../bridge/PROJECT_RECORD_DIRECTORY";
import { hostToolDirectory } from "../bridge/hostToolDirectory";
import { registerTtscSourceMapLoader } from "./registerTtscSourceMapLoader";
import { reportCompiledProjectRecords } from "./reportCompiledProjectRecords";
import { watchProjectRecords } from "./watchProjectRecords";

/**
 * Compiler surface shared by webpack and Rspack hosts for ttsc hook wiring.
 *
 * @evidence contracts/common.md#principled-implementation Declares the minimal webpack/Rspack hook and rule surface required for source maps, pass opening, record watching, and shutdown cleanup.
 * @evidence contracts/common.md#clear-and-simple-design One structural contract shared by both webpack and Rspack without importing either package at runtime.
 * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Pure structural interface without executable logic.
 * @evidence contracts/common.md#meaningful-documentation Describes the shared webpack/Rspack compiler hook contract.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure interface with no platform dependencies.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Pure interface with no runtime computation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure interface with no caching behavior.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure interface; callers own compiler instances.
 */
export interface WebpackLikeCompiler {
  options: { module: { rules: unknown[] } };
  watching?: { watchOptions?: { ignored?: unknown } };
  hooks: {
    run?: { tap(name: string, callback: () => void): void };
    watchRun?: { tap(name: string, callback: () => void): void };
    done: {
      tap(
        name: string,
        callback: (stats: {
          compilation: { fileDependencies: Iterable<string> };
        }) => void,
      ): void;
    };
    invalid?: {
      tap(name: string, callback: (file: string | null) => void): void;
    };
    watchClose: { tap(name: string, callback: () => void): void };
    shutdown: { tap(name: string, callback: () => void): void };
  };
}

/**
 * Wire shared webpack and Rspack compiler hooks for source-map restoration,
 * early pass opening, watch-record admission, invalidation forwarding, and
 * bridge/lease teardown.
 *
 * Unplugin calls `buildStart` inside `make`, which is too late for Rspack to
 * observe a moved project record before validating its persistent cache
 * (samchon/ttsc#2811). Tapping `run` and `watchRun` opens the pass before cache
 * validation while keeping webpack and Rspack identical.
 *
 * @evidence contracts/common.md#principled-implementation Installs the source-map loader, opens passes on `run`/`watchRun`, forwards `invalid` changes, reports compiled dependencies on `done`, and releases watch/cache resources on `watchClose`/`shutdown`.
 * @evidence contracts/common.md#clear-and-simple-design Isolates webpack/Rspack hook registration from plugin option assembly in `createTtscPluginOptions`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses only supported compiler hooks and leaves cache/bridge ownership with the plugin state callbacks.
 * @evidence contracts/common.md#meaningful-documentation Explains why `run`/`watchRun` run ahead of `buildStart` for Rspack persistent cache validation.
 * @evidence contracts/portability.md#os-neutral-implementation Joins project record directories with `path.join` and forwards native paths unchanged.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Registers six hook callbacks once per compiler instance.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Delegates cache and bridge reuse to caller callbacks.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Releases the bridge on `watchClose`/`shutdown` and the shared cache lease on `shutdown`.
 */
export function wireWebpackCompilerHooks(props: {
  closeBridge: () => Promise<void>;
  compiler: WebpackLikeCompiler;
  framework: UnpluginContextMeta["framework"];
  getBridge: () => HostWatchBridge | undefined;
  hearHostChange: (id: string) => void;
  hostRoot: () => string;
  markPassOpened: () => void;
  name: string;
  openPass: (context: {
    getNativeBuildContext?: () => NativeBuildContext | undefined;
  }) => void;
  recordFallback: () => string | undefined;
  releaseLease: () => void;
}): void {
  const {
    closeBridge,
    compiler,
    framework,
    getBridge,
    hearHostChange,
    hostRoot,
    markPassOpened,
    name,
    openPass,
    recordFallback,
    releaseLease,
  } = props;
  registerTtscSourceMapLoader(compiler);
  const native = {
    compiler,
    framework,
  } as unknown as NativeBuildContext;
  const open = (): void => {
    openPass({ getNativeBuildContext: () => native });
    markPassOpened();
  };
  compiler.hooks.run?.tap(name, open);
  compiler.hooks.watchRun?.tap(name, () => {
    const fallback = recordFallback();
    watchProjectRecords(
      compiler.watching,
      [
        hostToolDirectory(hostRoot()),
        ...(fallback === undefined ? [] : [fallback]),
      ].map((directory) => path.join(directory, PROJECT_RECORD_DIRECTORY)),
    );
    open();
  });
  compiler.hooks.invalid?.tap(name, (file) => {
    if (typeof file === "string") hearHostChange(file);
  });
  compiler.hooks.done.tap(name, (stats) => {
    reportCompiledProjectRecords(
      getBridge(),
      stats.compilation.fileDependencies,
    );
  });
  compiler.hooks.watchClose.tap(name, () => {
    closeBridge().catch(() => undefined);
  });
  compiler.hooks.shutdown.tap(name, () => {
    releaseLease();
    closeBridge().catch(() => undefined);
  });
}
