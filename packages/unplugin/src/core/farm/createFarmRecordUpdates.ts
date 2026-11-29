/**
 * Ask Farm to update the modules that depend on a project record each time the
 * watch bridge moves it (samchon/ttsc#1942).
 *
 * The record lives where every host keeps it, below the root's
 * `node_modules/.cache/ttsc/unplugin`, and Farm holds it as a watch file of
 * each module that named it. Farm's own watcher cannot report its moves: it
 * ignores every path below `node_modules`, and `farm watch` on Farm 2 observes
 * no watch file outside its root either (measured on Farm 1.7.11 and 2.0.1).
 * Farm's public update relates the record to its dependents all the same, so
 * the adapter makes the request Farm's watcher would have made for a changed
 * path:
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
 * `waitForCompileFinish`). Moves of one record while it waits are one request,
 * which reads the record as the last move left it.
 *
 * @evidence contracts/common.md#principled-implementation Each request is the one Farm's own watcher makes for a changed path, through the API that mode uses, so Farm's HMR, queueing and resource writing apply unchanged; it is made only once no hook of the compile is on the stack and the compiler is idle.
 * @evidence contracts/common.md#clear-and-simple-design One owner holds the current compiler and server and turns a record move into one request; the bridge only announces moves.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No Farm watcher, event or private member is touched; only the plugin hooks and update methods Farm publishes are used, and each major receives only the hooks its plugin API defines.
 * @evidence contracts/common.md#meaningful-documentation The comment states why Farm cannot observe the record, which API each mode uses, how the two majors are told apart, how Farm 1's server hook joins the plugin and how failures surface.
 * @evidence contracts/portability.md#os-neutral-implementation The record is handed back in the absolute native spelling the adapter registered it under.
 * @evidence contracts/performance.md#efficient-algorithms One feature check and one asynchronous Farm call per record once the compiler is idle; moves made while it compiles are one request, and Farm 1, which has no readiness promise, is rechecked every 10 ms only while it compiles.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every move is a new change Farm has to apply.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the latest compiler and server are retained, replaced when Farm creates new ones, and the records awaiting an idle compiler, each released as its request is made.
 */
export function createFarmRecordUpdates(): {
  /**
   * The Farm plugin hooks that hand over the compiler and the dev server. The
   * compiler hook adds Farm 1's `configureDevServer` to the plugin it is called
   * on.
   */
  hooks: {
    configureCompiler(this: Record<string, unknown>, compiler: unknown): void;
    configureServer(server: unknown): void;
  };

  /** Ask Farm to update the modules that watch a moved record. */
  request(record: string): void;
} {
  let compiler: FarmUpdateCompiler | undefined;
  let server: FarmUpdateServer | undefined;
  // The records whose request waits for an idle compiler.
  const waiting = new Set<string>();
  const keepServer = (value: unknown): void => {
    server = value as FarmUpdateServer;
  };
  const dispatch = (record: string, current: FarmUpdateCompiler): void => {
    const itemShaped = typeof current.waitForCompileFinish === "function";
    const item = itemShaped ? { path: record, type: "updated" } : record;
    let work: Promise<unknown> | undefined;
    try {
      if (server !== undefined) work = server.hmrEngine?.hmrUpdate(item);
      else if (current.hasModule(record))
        work = (
          itemShaped
            ? current.update([item], true, false, false)
            : current.update([item], true)
        ).then(() => current.writeResourcesToDisk());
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
    request: (record) => {
      const current = compiler;
      if (current === undefined || waiting.has(record)) return;
      waiting.add(record);
      untilIdle(current).then(
        () => {
          waiting.delete(record);
          dispatch(record, compiler ?? current);
        },
        (error: unknown) => {
          waiting.delete(record);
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
 */
async function untilIdle(compiler: FarmUpdateCompiler): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
  while (compiler.compiling === true) {
    if (typeof compiler.waitForCompileFinish === "function")
      await (compiler.waitForCompileFinish as () => Promise<void>)();
    if (compiler.compiling === true)
      await new Promise((resolve) => setTimeout(resolve, IDLE_RECHECK_MS));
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
