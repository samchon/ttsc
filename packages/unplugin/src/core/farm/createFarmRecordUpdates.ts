/**
 * Ask Farm to update the modules that depend on a file each time the watch
 * bridge moves it (samchon/ttsc#1942).
 *
 * The signals live where every host keeps them, below the root's
 * `node_modules/.cache/ttsc/unplugin`, and Farm holds each as a watch file of
 * the modules that named it. Farm's own watcher cannot report their moves: it
 * ignores every path below `node_modules`, and `farm watch` on Farm 2 observes
 * no watch file outside its root either (measured on Farm 1.7.11 and 2.0.1).
 * Farm's public update relates a file to its dependents all the same, so the
 * adapter makes the request Farm's watcher would have made for a changed path:
 *
 * - A dev server (`configureServer` on Farm 2, `configureDevServer` on Farm 1)
 *   updates through its HMR engine, which also sends the result to the page;
 *   one without HMR updates nothing on a change, and neither does this.
 * - `farm watch` updates through the compiler and writes the resources, as its
 *   loop does for a path the compiler holds a module for.
 *
 * Farm 2 names an update by `{ path, type }` and Farm 1 by the path. Farm 2's
 * compiler is told apart by `waitForCompileFinish`, the public readiness method
 * that came with the item-shaped update. A failed update is reported through
 * Farm's logger when the compiler exposes one, as Farm's own loop reports it.
 *
 * Farm 1 hands its dev server only to `configureDevServer`, a key Farm 2's
 * strict plugin schema refuses, so the plugin cannot carry it from the start.
 * Farm 1 validates no keys, calls `configureCompiler` on the plugin object
 * before its server exists, and later calls `configureDevServer` on that same
 * object once its server and watcher are ready. The compiler hook therefore
 * adds the server hook to its plugin when a Farm 1 compiler arrives, and Farm
 * 2, which validated the plugin before handing over its compiler, never sees
 * it.
 *
 * A move can be announced from inside one of Farm's own hooks, a transform that
 * read a state already gone among them, and Farm's native compile can hold its
 * module graph while it waits for that hook; a graph query made from it would
 * wait on the compile in turn. A request therefore leaves the hook first and
 * waits until the compiler is idle (`compiling`, with Farm 2's
 * `waitForCompileFinish`). Moves heard while it waits are one update of all
 * their files. A file whose modules ran in the compile it waited for is left
 * out, since updating it again would run them twice (samchon/ttsc#2669). A Farm
 * 1 compiler that never becomes idle ends the wait with a report, and the next
 * move starts another one.
 *
 * @evidence contracts/common.md#principled-implementation Each request is the one Farm's own watcher makes for a changed path, through the API that mode uses, so Farm's HMR, queueing and resource writing apply unchanged; it is made only once no hook of the compile is on the stack and the compiler is idle.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the current compiler and server and turns the moves of one wait into one request; the bridge only announces moves.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No Farm watcher, event or private member is touched; only the plugin hooks and update methods Farm publishes are used, and each major receives only the hooks its plugin API defines.
 * @evidence contracts/common.md#meaningful-documentation The comment states why Farm cannot observe the files, which API each mode uses, how the two majors are told apart, how Farm 1's server hook joins the plugin and how failures surface.
 * @evidence contracts/portability.md#os-neutral-implementation Each file is handed back in the absolute native spelling the adapter registered it under.
 * @evidence contracts/performance.md#efficient-algorithms One asynchronous Farm call for all files moved until the compiler is idle; Farm 1, which has no readiness promise, is rechecked every 10 ms only while it compiles, up to a limit.
 * @evidence contracts/performance.md#reuse-equivalent-work A run the awaited compile already made is not requested again.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the latest compiler and server are retained, replaced when Farm creates new ones, and the files awaiting an idle compiler, released as their request is made or their wait ends.
 */
export function createFarmRecordUpdates(
  /**
   * Runs a recheck after a delay; if omitted, a Node timer that keeps no
   * process alive.
   */
  timer: (callback: () => void, delay: number) => unknown = (callback, delay) =>
    setTimeout(callback, delay).unref(),
): {
  /**
   * The Farm plugin hooks that hand over the compiler and the dev server. The
   * compiler hook adds Farm 1's `configureDevServer` to the plugin it is called
   * on.
   */
  hooks: {
    configureCompiler(this: Record<string, unknown>, compiler: unknown): void;
    configureServer(server: unknown): void;
  };

  /**
   * Ask Farm to update the modules that watch a moved file, unless `owed`
   * answers false once Farm is idle.
   */
  request(file: string, owed?: () => boolean): void;
} {
  let compiler: FarmUpdateCompiler | undefined;
  let server: FarmUpdateServer | undefined;
  // The files whose request waits for an idle compiler, with what still owes it.
  let waiting: Map<string, () => boolean> | undefined;
  const keepServer = (value: unknown): void => {
    server = value as FarmUpdateServer;
  };
  const dispatch = (
    files: readonly string[],
    current: FarmUpdateCompiler,
  ): void => {
    const itemShaped = typeof current.waitForCompileFinish === "function";
    const itemsOf = (paths: readonly string[]): unknown[] =>
      itemShaped
        ? paths.map((path) => ({ path, type: "updated" }))
        : [...paths];
    let work: Promise<unknown> | undefined;
    try {
      if (server !== undefined) {
        if (files.length !== 0)
          work = server.hmrEngine?.hmrUpdate(itemsOf(files));
      } else {
        const held = itemsOf(files.filter((file) => current.hasModule(file)));
        if (held.length !== 0)
          work = (
            itemShaped
              ? current.update(held, true, false, false)
              : current.update(held, true)
          ).then(() => current.writeResourcesToDisk());
      }
    } catch (error) {
      work = Promise.reject(error);
    }
    work?.catch((error: unknown) => report(current, error));
  };
  return {
    hooks: {
      configureCompiler(value) {
        compiler = value as FarmUpdateCompiler;
        if (typeof compiler.waitForCompileFinish !== "function")
          this.configureDevServer = keepServer;
      },
      configureServer: keepServer,
    },
    request: (file, owed = () => true) => {
      const current = compiler;
      if (current === undefined) return;
      if (waiting !== undefined) {
        waiting.set(file, owed);
        return;
      }
      waiting = new Map([[file, owed]]);
      const take = (): string[] => {
        const files = [...(waiting ?? [])]
          .filter(([, needed]) => needed())
          .map(([path]) => path);
        waiting = undefined;
        return files;
      };
      untilIdle(current, timer).then(
        () => dispatch(take(), compiler ?? current),
        (error: unknown) => {
          take();
          report(current, error);
        },
      );
    },
  };
}

/**
 * Leave the hook a move may have been announced from, then wait until the
 * compiler is idle: Farm 2 through its readiness promise, Farm 1, which has
 * none, by rechecking its `compiling` flag.
 *
 * Farm 1 clears the flag only after a compile that succeeds, and `farm watch`
 * runs on after one that failed. The rechecks therefore end, with an error that
 * says so (#3830).
 */
async function untilIdle(
  compiler: FarmUpdateCompiler,
  later: (callback: () => void, delay: number) => unknown,
): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  for (let waited = 0; compiler.compiling === true; waited += IDLE_RECHECK_MS) {
    if (typeof compiler.waitForCompileFinish === "function")
      await (compiler.waitForCompileFinish as () => Promise<void>)();
    if (compiler.compiling !== true) return;
    if (waited >= IDLE_LIMIT_MS)
      throw new Error(
        `the compiler stayed busy for ${IDLE_LIMIT_MS / 60_000} minutes, so changed modules were not updated. Farm 1 stays busy after its first compile failed; restart it once the error is repaired.`,
      );
    await new Promise<void>((resolve) => later(resolve, IDLE_RECHECK_MS));
  }
}

/** Report a failed update through Farm's logger, as Farm's own loop does. */
function report(compiler: FarmUpdateCompiler, error: unknown): void {
  const message = `@ttsc/unplugin: Farm update error: ${
    error instanceof Error ? error.message : String(error)
  }`;
  const logger = compiler.config?.logger;
  if (typeof logger?.error === "function")
    logger.error(message, { exit: false });
  else console.error(message);
}

/** How often a Farm 1 compiler, which has no readiness promise, is rechecked. */
const IDLE_RECHECK_MS = 10;

/** The rechecks one wait makes at most, as time; far longer than a compile. */
const IDLE_LIMIT_MS = 600_000;

/** The Farm compiler members a request uses, in both majors. */
interface FarmUpdateCompiler {
  hasModule(path: string): boolean;
  update(
    paths: unknown[],
    sync?: boolean,
    ignoreCompilingCheck?: boolean,
    generateUpdateResource?: boolean,
  ): Promise<unknown>;
  writeResourcesToDisk(): void;
  compiling?: boolean;
  waitForCompileFinish?: unknown;
  config?: {
    logger?: {
      error?: (message: string, options?: { exit?: boolean }) => void;
    };
  };
}

/** The Farm dev server member a request uses, in both majors. */
interface FarmUpdateServer {
  hmrEngine?: { hmrUpdate(path: unknown, force?: boolean): Promise<unknown> };
}
