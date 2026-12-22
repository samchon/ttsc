import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as nextTurn } from "node:timers/promises";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { hostToolDirectory } from "../../../../../packages/unplugin/src/core/bridge/hostToolDirectory";
import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { createTtscPluginOptions } from "../../../../../packages/unplugin/src/core/createTtscPluginOptions";
import { createTurbopackWatchState } from "../../../../../packages/unplugin/src/core/turbopack/createTurbopackWatchState";
import { runTurbopackLoader } from "../../../../../packages/unplugin/src/core/turbopack/runTurbopackLoader";
import { TestProject } from "../../../../utils/src/TestProject";
import { createScriptedTimers } from "../createScriptedTimers";
import { observerWaves } from "../observerWaves";
import type { createGraphProject } from "./createGraphProject";

/** The build hosts, each with a rule of its own for a module it holds. */
export const COUNTING_HOSTS = [
  "farm",
  "rolldown",
  "rollup",
  "rspack",
  "turbopack",
  "vite",
  "webpack",
] as const;
export type CountingHostKind = (typeof COUNTING_HOSTS)[number];

type GraphProject = ReturnType<typeof createGraphProject>;

/** What a host model builds on. */
interface Session {
  openBridge: typeof openHostWatchBridge;
  project: GraphProject;
  /** Count the run of a module and keep what the host serves for it. */
  ran(name: string, code: string): void;
}

/** One build, if any file the host watches asks for it. */
type Build = () => Promise<boolean>;

/**
 * A watching build host over a graph project that counts which modules it runs.
 *
 * The plugin and its bridge are the real ones. The host is a model of the rule
 * by which each bundler keeps a module, written from the bundler's own
 * documentation and source, and it knows nothing of the plugin's files except
 * that the plugin named them. Observer events and delays are the case's.
 */
export function createCountingHost(
  kind: CountingHostKind,
  project: GraphProject,
) {
  const timers = createScriptedTimers();
  const listeners = new Set<(eventType: string, file: string) => void>();
  const bridges: HostWatchBridge[] = [];
  const runs = new Map<string, number>();
  const served = new Map<string, string>();
  let builds = 0;
  const build = HOSTS[kind]({
    openBridge: (root, _operations, _polling, announce, host) => {
      const bridge = openHostWatchBridge(
        root,
        {
          caseSensitive: () => true,
          later: timers.later,
          poll: () => ({ close: () => undefined }),
          watch: (_root, listener) => {
            listeners.add(listener);
            return { close: () => void listeners.delete(listener) };
          },
        },
        false,
        announce,
        host,
      );
      bridges.push(bridge);
      return bridge;
    },
    project,
    ran: (name, code) => {
      runs.set(name, (runs.get(name) ?? 0) + 1);
      served.set(name, code);
    },
  });

  /** Build until nothing the host watches asks for another build. */
  const drain = async (): Promise<void> => {
    for (;;) {
      // Farm's requests answer within a few turns.
      for (let turn = 0; turn < 4; turn += 1) await nextTurn();
      if (!(await build())) return;
      builds += 1;
      assert.ok(builds < 20, `${kind} builds without an end`);
    }
  };
  return {
    close: async (): Promise<void> => {
      for (const bridge of bridges) await bridge.close();
    },
    /** What the host serves for a module. */
    served: (name: string) => served.get(name),
    /**
     * Let the host answer an edit of `files`, and count what it did.
     *
     * @param observer Whether the bridge hears of the edit before the host's
     *   own watcher, or only after the host built for it.
     */
    settle: async (
      files: readonly string[] = [],
      observer: "first" | "last" = "first",
    ) => {
      builds = 0;
      runs.clear();
      const hear = async (): Promise<void> => {
        if (files.length === 0) return;
        // An editor that replaces a file reports a rename for every edit.
        for (const file of files)
          for (const listener of listeners) listener("rename", file);
        // Only an event makes the observer wait for a timer.
        await observerWaves();
      };
      if (observer === "first") await hear();
      await drain();
      if (observer === "last") {
        await hear();
        await drain();
      }
      // Whatever is still owed asks again, with a delay that grows.
      for (const delay of [1_000, 3_600_000]) {
        timers.advance(delay);
        await drain();
      }
      return {
        builds,
        compiles: project.asked().length,
        runs: Object.fromEntries([...runs].sort()),
      };
    },
  };
}

const HOSTS: Record<CountingHostKind, (session: Session) => Build> = {
  farm: openFarm,
  rolldown: (session) => openRollup("rolldown", session),
  rollup: (session) => openRollup("rollup", session),
  rspack: (session) => openWebpack("rspack", session),
  turbopack: openTurbopack,
  vite: (session) => openRollup("vite", session),
  webpack: (session) => openWebpack("webpack", session),
};

/**
 * Webpack and Rspack keep a module while the snapshot of its file and its
 * dependencies holds. The snapshot is taken as of the build's start, so a file
 * written later invalidates the module. A build decides it at its own start,
 * before `make`. The watcher drops every file its session ignores, which for
 * Rspack is all of `node_modules` unless the session says otherwise.
 *
 * Rspack compares contents only in the first build of a process. Read from
 * `dist/index.js` of `@rspack/core` 1.7.11: `Watching` sets that default of
 * `ignored`, collects `modifiedFiles` before it calls `watchRun`, and watches
 * from the time the last build began. `Compiler` calls the native `build` once,
 * after `run` or `watchRun`, and then `rebuild(modifiedFiles)`. So a signal
 * that moves in a later `watchRun`, or with a date before that build, is never
 * heard.
 */
function openWebpack(
  framework: "rspack" | "webpack",
  { openBridge, project, ran }: Session,
): Build {
  const raw = createPlugin(framework, project, openBridge);
  const hooks: Record<string, (value?: unknown) => unknown> = {};
  const tap = (name: string) => {
    const register = (_plugin: string, callback: () => unknown) => {
      hooks[name] = callback;
    };
    return { tap: register, tapPromise: register };
  };
  const watching: {
    startTime: number;
    watchOptions: { ignored?: RegExp };
  } = {
    startTime: 0,
    watchOptions:
      framework === "rspack"
        ? { ignored: /[\\/](?:\.git|node_modules)[\\/]/ }
        : {},
  };
  const compiler = {
    hooks: {
      done: tap("done"),
      invalid: tap("invalid"),
      shutdown: tap("shutdown"),
      watchClose: tap("watchClose"),
      watchRun: tap("watchRun"),
    },
    options: { module: { rules: [] } },
    watching,
    watchMode: true,
  };
  call(raw[framework], undefined, compiler);

  const records = path.dirname(
    projectRecordFile(hostToolDirectory(project.root), project.tsconfig),
  );
  const snapshots = new Map<string, Map<string, string | undefined>>();
  const movedOf = (name: string): string[] =>
    [...(snapshots.get(name) ?? [[project.file(name), undefined] as const])]
      .filter(([file, state]) => read(file) !== state)
      .map(([file]) => file);
  let started = false;
  /** What the watcher reports since the last build began. */
  const report = (): Set<string> =>
    new Set(
      [...new Set([...project.modules(), ...snapshots.keys()])]
        .flatMap(movedOf)
        .filter(
          (file) =>
            watching.watchOptions.ignored?.test(file.replaceAll("\\", "/")) !==
              true &&
            (framework === "webpack" ||
              !started ||
              writtenSince(file, watching.startTime)),
        ),
    );
  return async () => {
    const changed = report();
    if (changed.size === 0) return false;
    if (started) for (const file of changed) hooks.invalid!(file);
    const modified = framework === "rspack" && started ? report() : undefined;
    started = true;
    watching.startTime = Date.now();
    await hooks.watchRun!();

    const names = project.modules();
    for (const name of [...snapshots.keys()])
      if (!names.includes(name)) snapshots.delete(name);
    const stale = names.filter((name) =>
      movedOf(name).some((file) => modified?.has(file) ?? true),
    );
    const present = new Map(
      (fs.existsSync(records) ? fs.readdirSync(records) : [])
        .map((name) => path.join(records, name))
        .map((file) => [file, read(file)]),
    );
    const native = { compiler, framework };
    await call(raw.buildStart, { getNativeBuildContext: () => native });
    for (const name of stale) {
      const source = project.read(name);
      const snapshot = new Map<string, string | undefined>([
        [project.file(name), source],
      ]);
      const loaderContext = {
        addDependency: (file: string) =>
          void snapshot.set(
            file,
            present.has(file)
              ? present.get(file)
              : fs.statSync(file).mtimeMs < performance.timeOrigin
                ? read(file)
                : undefined,
          ),
      };
      ran(
        name,
        await transform(
          raw,
          { getNativeBuildContext: () => ({ ...native, loaderContext }) },
          source,
          project.file(name),
        ).then(({ code }) => code),
      );
      snapshots.set(name, snapshot);
    }
    hooks.done!({
      compilation: {
        fileDependencies: new Set(
          [...snapshots.values()].flatMap((snapshot) => [...snapshot.keys()]),
        ),
      },
    });
    return true;
  };
}

/**
 * Rollup asks for a cached module whose source and transform dependencies did
 * not change, and Vite builds with it. Rolldown keeps no module, so each of its
 * builds runs them all. A build starts when a watched file changes, and the
 * watcher takes a file's state after the build that first named it.
 */
function openRollup(
  framework: "rolldown" | "rollup" | "vite",
  { openBridge, project, ran }: Session,
): Build {
  const raw = createPlugin(framework, project, openBridge);
  const block = raw[framework] as Record<string, unknown>;
  const meta = {
    rollupVersion: "4.0.0",
    ...(framework === "rolldown" ? { rolldownVersion: "1.0.0" } : {}),
    watchMode: true,
  };
  if (framework === "vite")
    call(
      block.configResolved,
      { meta },
      {
        build: { watch: {} },
        command: "build",
        optimizeDeps: {},
        resolve: { alias: [] },
        root: project.root,
      },
    );
  const cached = new Map<
    string,
    { dependencies: Set<string>; meta: unknown; source: string }
  >();
  let watched = new Map<string, string | undefined>();
  return async () => {
    const changed = [...watched]
      .filter(([file, state]) => read(file) !== state)
      .map(([file]) => file);
    const names = project.modules();
    if (changed.length === 0 && names.every((name) => cached.has(name)))
      return false;
    for (const file of changed)
      await call(block.watchChange, { meta }, file, {
        event: fs.existsSync(file) ? "update" : "delete",
      });
    const before = new Map(
      [...watched.keys()].map((file) => [file, read(file)]),
    );
    const next = new Map<string, string | undefined>();
    const files = new Set<string>();
    const context = {
      addWatchFile: (file: string) => void files.add(file),
      meta,
    };
    await call(raw.buildStart, context);
    for (const name of [...cached.keys()])
      if (!names.includes(name)) cached.delete(name);
    for (const name of names) {
      const source = project.read(name);
      const file = project.file(name);
      next.set(file, source);
      const held = cached.get(name);
      if (
        framework !== "rolldown" &&
        held?.source === source &&
        !changed.some((input) => held.dependencies.has(input)) &&
        (await call(block.shouldTransformCachedModule, context, {
          id: file,
          meta: held.meta,
        })) !== true
      ) {
        for (const dependency of held.dependencies) files.add(dependency);
        continue;
      }
      const dependencies = new Set<string>();
      const result = await transform(
        raw,
        {
          addWatchFile: (dependency: string) => {
            dependencies.add(dependency);
            files.add(dependency);
          },
          meta,
        },
        source,
        file,
      );
      cached.set(name, { dependencies, meta: result.meta, source });
      ran(name, result.code);
    }
    await call(block.buildEnd, context);
    for (const file of files)
      if (!next.has(file))
        next.set(file, before.has(file) ? before.get(file) : read(file));
    watched = next;
    return true;
  };
}

/**
 * Farm updates the modules whose path was requested, and those that named a
 * requested path as a watch file. Its own watcher requests changed modules and
 * ignores everything below `node_modules`.
 */
function openFarm({ openBridge, project, ran }: Session): Build {
  const raw = createPlugin("farm", project, openBridge);
  const farm = raw.farm as unknown as Record<string, unknown> & {
    updateModules: { executor(): void };
  };
  const sources = new Map<string, string>();
  const related = new Map<string, Set<string>>();
  const requested = new Set<string>();
  call(farm.configResolved, undefined, {
    compilation: { mode: "development" },
    root: project.root,
  });
  call(farm.configureCompiler, farm, {
    hasModule: (file: string) =>
      [...related.values()].some((files) => files.has(file)),
    update: async (items: { path: string }[]) => {
      for (const item of items) requested.add(item.path);
    },
    waitForCompileFinish: async () => undefined,
    writeResourcesToDisk: () => undefined,
  });
  let started = false;
  return async () => {
    const names = project.modules();
    for (const name of [...sources.keys()])
      if (!names.includes(name)) {
        sources.delete(name);
        related.delete(name);
      }
    const stale = names.filter(
      (name) =>
        sources.get(name) !== project.read(name) ||
        [...(related.get(name) ?? [])].some((file) => requested.has(file)),
    );
    requested.clear();
    if (stale.length === 0) return false;
    const context = (name: string) => ({
      getNativeBuildContext: () => ({
        context: {
          addWatchFile: (module: string, file: string) => {
            assert.equal(module, project.file(name));
            related.get(name)!.add(file);
          },
        },
        framework: "farm",
      }),
    });
    if (started) farm.updateModules.executor();
    else await call(raw.buildStart, context(stale[0]!));
    started = true;
    for (const name of stale) {
      const source = project.read(name);
      sources.set(name, source);
      related.set(name, new Set());
      const { code } = await transform(
        raw,
        context(name),
        source,
        project.file(name),
      );
      ran(name, code);
    }
    return true;
  };
}

/**
 * Turbopack runs a module again once a file it read or a dependency its loader
 * named differs from the state taken as the loader returned. Its workers take
 * the modules in turn, whichever of them ran a module before.
 */
function openTurbopack({ openBridge, project, ran }: Session): Build {
  const store = TestProject.tmpdir("ttsc-unplugin-counting-pool-");
  const workers = [0, 1].map(() => ({
    cache: project.worker(store).cache,
    cwd: () => project.root,
    environment: {},
    watchState: createTurbopackWatchState({
      openBridge: (root) =>
        openBridge(root, {}, false, undefined, { modules: true, pooled: true }),
    }),
  }));
  const states = new Map<string, Map<string, string | undefined>>();
  let turn = 0;
  return async () => {
    const stale = project
      .modules()
      .filter((name) =>
        [
          ...(states.get(name) ?? [[project.file(name), undefined] as const]),
        ].some(([file, state]) => read(file) !== state),
      );
    for (const name of stale) {
      const dependencies = new Set<string>();
      const source = project.read(name);
      const code = await new Promise<string>((resolve, reject) =>
        runTurbopackLoader(
          {
            addDependency: (file) => void dependencies.add(file),
            async: () => (error, content) =>
              error === undefined
                ? resolve(content as string)
                : reject(error as Error),
            cacheable: () => undefined,
            emitError: reject,
            getOptions: () => ({ project: project.tsconfig }),
            resourcePath: project.file(name),
            rootContext: project.root,
          },
          source,
          workers[turn++ % workers.length]!,
        ),
      );
      states.set(
        name,
        new Map<string, string | undefined>([
          [project.file(name), source],
          ...[...dependencies].map((file) => [file, read(file)] as const),
        ]),
      );
      ran(name, code);
    }
    return stale.length !== 0;
  };
}

function createPlugin(
  framework: "farm" | "rolldown" | "rollup" | "rspack" | "vite" | "webpack",
  project: GraphProject,
  openBridge: typeof openHostWatchBridge,
) {
  return createTtscPluginOptions(
    { project: project.tsconfig },
    { framework } as never,
    {
      createCache: () => project.cache,
      createServeInputs: () => ({
        attach: () => undefined,
        begin: () => 1,
        dispose: async () => undefined,
        forget: () => undefined,
        replace: () => undefined,
      }),
      cwd: () => project.root,
      environment: {},
      farmFallback: () => undefined,
      openBridge,
    },
  );
}

/** Call a hook on its host's context. */
function call(hook: unknown, self: unknown, ...values: unknown[]): unknown {
  assert.equal(typeof hook, "function");
  return (hook as (...values: unknown[]) => unknown).call(self, ...values);
}

async function transform(
  raw: ReturnType<typeof createPlugin>,
  self: unknown,
  source: string,
  file: string,
): Promise<{ code: string; meta?: unknown }> {
  return (await call(raw.transform, self, source, file)) as {
    code: string;
    meta?: unknown;
  };
}

/**
 * Whether a file is gone or was written after `start`. The clock of a file
 * system can stand some 16 ms behind `Date.now()`.
 */
function writtenSince(file: string, start: number): boolean {
  const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return mtime === undefined || mtime >= start - 18;
}

function read(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}
