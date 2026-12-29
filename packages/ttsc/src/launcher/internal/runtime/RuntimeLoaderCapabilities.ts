import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  MessageChannel,
  Worker,
  type WorkerOptions,
  threadId,
} from "node:worker_threads";

import { E2ETrace } from "../../../internal/E2ETrace";
import { TrustedPreloadGraph } from "../../../internal/TrustedPreloadGraph";
import { HeldTerminationSignals } from "../../../system/process/HeldTerminationSignals";

/**
 * What this runtime's module loader does on its own.
 *
 * The ttsx runtime serves TypeScript through `module.registerHooks`, the
 * supported customization API. How far that API reaches differs between Node
 * releases in both directions, so this helper instance memoizes actual
 * public-API probes. The shape of an imported CommonJS module is documented by
 * version and is not asked. Main-thread temporary hooks deregister afterwards;
 * the separate worker owns its hooks until termination. The runtime installer
 * asks about `require.resolve` before its own hooks exist, so nothing that
 * probe loads is recorded as an input of the program.
 *
 * @evidence contracts/common.md#principled-implementation Public loader probes observe the actual require.resolve and hooked-import behavior, which no documented version range settles; the documented namespace shape follows the version.
 * @evidence contracts/common.md#clear-and-simple-design One namespace owns three independent capability answers and two private probes, keeping loader adaptation choices with the hook consumer.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Temporary registerHooks/deregister boundaries are supported customization, not private-loader mutation; the worker tests a real ESM-to-CommonJS path rather than a fixture version table.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain which loader differences require observation and describe each affected behavior; worker comments distinguish synchronous require from the probed import path.
 * @evidence contracts/portability.md#os-neutral-implementation Native filenames become URLs through pathToFileURL and workers use Node APIs; no shell quoting, separator substitution or OS-name case rule implements the probes.
 * @evidence contracts/performance.md#efficient-algorithms Two memoized probe paths delegate native resolution or Worker initialization; input path text, loader work and startup latency are not bounded by the fixed probe count. Atomics waits at most ten seconds after worker construction; that wait is not a bound on constructor or teardown latency.
 * @evidence contracts/performance.md#reuse-equivalent-work Completed booleans serve this helper instance under the installer's stable native-loader premise; arbitrary later external hook changes are not re-probed. Propagated exceptions leave initialization unset; worker construction/failure/no-answer paths can instead memoize conservative false.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Two booleans remain with this helper instance. Main-thread temporary hooks deregister in finally. Worker termination is requested asynchronously after the answer wait, so completed teardown and release of its hooks/streams are not certified by return.
 */
export namespace RuntimeLoaderCapabilities {
  /**
   * Whether `require.resolve` consults resolve hooks registered with
   * `module.registerHooks`.
   *
   * A runtime whose `require.resolve` does consult them resolves a TypeScript
   * source through ttsx's own resolve hook; one that does not answers from
   * Node's resolver alone, which knows no TypeScript source.
   *
   * @evidence contracts/common.md#principled-implementation A sentinel request through require.resolve observes whether the public resolve hook was actually consulted, giving the consumer grounds for its corresponding resolution lane.
   * @evidence contracts/common.md#clear-and-simple-design The public accessor exposes one cached capability while a private probe owns registration and cleanup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No private Node resolver is patched and no version-specific expected answer replaces the actual supported-hook observation.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish hook-aware and native-only resolution and explain why the distinction affects TypeScript sources.
   * @evidence contracts/portability.md#os-neutral-implementation The probe uses a native filename converted with pathToFileURL; Node supplies synchronous module resolution on each supported host.
   * @evidence contracts/performance.md#efficient-algorithms One sentinel request through temporary public hooks initializes the boolean; path text and delegated native resolution are initialization costs. Later calls read the helper-instance memo without another registration.
   * @evidence contracts/performance.md#reuse-equivalent-work requireResolve stores the running loader's stable capability for subsequent consumers; a thrown probe does not store an invented answer.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The temporary hook deregisters in finally; this helper instance retains the boolean. Node and the surrounding installed runtime own any delegated module/cache state.
   */
  export function requireResolveConsultsHooks(): boolean {
    requireResolve ??= probeRequireResolve();
    return requireResolve;
  }

  /**
   * Whether the namespace of a CommonJS module imported from ESM carries a
   * `module.exports` export beside `default` and the statically detected
   * names.
   *
   * Node documents the export as added in 23.0.0, by a semver-major change that
   * no 22 release takes over (nodejs/node#53848), so the version is the whole
   * answer.
   *
   * WARNING: do not ask Node by a module. A `require` of an ES module that has
   * a default export and no `module.exports` export makes Node build a facade
   * for it, and Node 24 can abort there. Every process paid that risk.
   *
   * @param version The Node version, as `process.versions.node` spells it.
   * @evidence contracts/common.md#principled-implementation Node's documented history names the release that added the export, and a semver-major change stays out of the older line.
   * @evidence contracts/common.md#clear-and-simple-design One comparison of the major version; no module, hook or stored answer.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The comparison states Node's documented contract; no single release is excepted, and an abort is neither retried nor hidden.
   * @evidence contracts/common.md#meaningful-documentation The prose says why the version suffices and why a module must not be asked.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The version is the same on every operating system.
   * @evidence contracts/performance.md#efficient-algorithms One number is read from a short text.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The comparison costs no more than a kept answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
   */
  export function commonJsNamespaceCarriesModuleExports(
    version: string = process.versions.node,
  ): boolean {
    return Number.parseInt(version, 10) >= 23;
  }

  /**
   * Whether a CommonJS module the ESM loader evaluates from source a load hook
   * returned exposes `require.cache` and `require.extensions` as objects.
   *
   * A runtime that does not (Node 22) evaluates it with a narrower `require`:
   * no `cache`, `extensions`, or `resolve.paths`, whose calls go through the
   * ESM loader and cannot load a module Node's CommonJS loader would load.
   * Whenever any load hook is registered, every CommonJS module an `import`
   * reaches takes that path there, the ones the hook passes to `nextLoad`
   * included.
   *
   * @param answers Opens the answers earlier processes kept, if there are any.
   * @evidence contracts/common.md#principled-implementation A worker runs an actual ESM import whose hooked CommonJS body observes cache/extensions object properties; only that positive result permits the caller's unadapted lane. This does not independently test every require method or arbitrary CommonJS dependency.
   * @evidence contracts/common.md#clear-and-simple-design The synchronous accessor hides worker coordination and returns one cached loader capability rather than exposing timing or worker state to hook consumers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The probe registers supported hooks in its own worker and preserves public createRequire adaptation on uncertain results instead of replacing Node internals.
   * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain narrowed require and why passthrough CommonJS imports are affected; private prose identifies the required asynchronous import path.
   * @evidence contracts/portability.md#os-neutral-implementation Node workers and pathToFileURL handle the native execution boundary without process shell commands or platform-specific loader guesses.
   * @evidence contracts/performance.md#efficient-algorithms Worker construction delegates native thread/startup work; one four-byte shared answer and a bounded Atomics wait coordinate this attempt. Repeated accessor calls read the helper-instance memo, including cached conservative negatives, without another worker.
   * @evidence contracts/performance.md#reuse-equivalent-work The running Node loader's require behavior is shared across imports, and by the kept answers across processes and threads; a conservative negative result after failure consistently selects the facade that supplies ordinary require.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One worker, and a second one for a late answer, belong to initialization and receive terminate in finally; one boolean remains afterwards. The synchronous accessor does not await termination, so completion of teardown is not independently bounded here. Opt-in observations distinguish the actual creation of the first worker, its termination request with the number stored until then, and its exit event under one probe id. An error of the worker is heard and leaves the program running. Exit reports this worker lifecycle only and cannot establish an OS executable-lock owner.
   */
  export function hookedCommonJsImportKeepsRequire(
    answers?: () => IAnswers | undefined,
  ): boolean {
    hookedCommonJsRequire ??= recall(
      answers,
      () => identity(process),
      () => probeHookedCommonJsRequire(),
    );
    return hookedCommonJsRequire;
  }

  /**
   * Answers kept from one process to the next, each under everything it depends
   * on.
   *
   * @evidence contracts/common.md#principled-implementation Both operations take the full identity, so an answer cannot be read under other facts than it was written under.
   * @evidence contracts/common.md#clear-and-simple-design One reader and one writer; where the answers lie is the supplier's.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A read value stays unknown, so a caller has to check what it got.
   * @evidence contracts/common.md#meaningful-documentation The prose states what an answer is kept under and each member says what it does.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The declaration performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration runs nothing.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work `recall` owns the reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The supplier owns the stored answers.
   */
  export interface IAnswers {
    /**
     * The kept answer, or undefined without one.
     *
     * @evidence contracts/common.md#principled-implementation The full identity selects the answer, so facts that differ find none.
     * @evidence contracts/common.md#clear-and-simple-design One question; where the answer lies is the supplier's.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts The result stays unknown, so the caller checks its type before use.
     * @evidence contracts/common.md#meaningful-documentation The comment states the answer and its absence.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only and performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work `recall` owns the reuse of what is read.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The supplier owns the stored answers.
     */
    read: (identity: unknown) => unknown;

    /**
     * Keep an answer.
     *
     * @evidence contracts/common.md#principled-implementation The answer is kept under the full identity it was given for.
     * @evidence contracts/common.md#clear-and-simple-design One effect with nothing to report back.
     * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a boolean can be kept, so a probe without an answer cannot be recorded.
     * @evidence contracts/common.md#meaningful-documentation The interface states what an answer is kept under and the comment states the effect.
     * @evidenceExclude contracts/portability.md#os-neutral-implementation The member declares a signature only and performs no native operation.
     * @evidenceExclude contracts/performance.md#efficient-algorithms The member declares a signature only and chooses no strategy.
     * @evidenceExclude contracts/performance.md#reuse-equivalent-work `recall` owns the reuse of what is written.
     * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The supplier owns the stored answers.
     */
    write: (identity: unknown, value: boolean) => void;
  }

  /**
   * The kept answer of a probe, or the probe's own answer, which is then kept.
   *
   * A probe that ends without an answer counts as `false` here and is not kept:
   * the machine may only have been too busy (samchon/ttsc#2519).
   *
   * @param answers Opens the kept answers, or gives none to keep nothing.
   * @param identify Everything the answer depends on.
   * @param probe Asks Node itself.
   * @evidence contracts/common.md#principled-implementation An answer is taken only under the exact identity it was given for, and only a real answer of the probe is kept.
   * @evidence contracts/common.md#clear-and-simple-design One read, one probe and one write, with the storage left to the caller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed probe is never recorded as an answer, and a kept value of another type is asked again.
   * @evidence contracts/common.md#meaningful-documentation The prose states why a missing answer is not kept.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies every native operation.
   * @evidence contracts/performance.md#efficient-algorithms A kept answer costs one observation of the executable and one read.
   * @evidence contracts/performance.md#reuse-equivalent-work Processes and threads of one Node executable with the same flags share the answer.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The function retains nothing.
   */
  export function recall(
    answers: (() => IAnswers | undefined) | undefined,
    identify: () => unknown,
    probe: () => boolean | undefined,
  ): boolean {
    let kept: IAnswers | undefined;
    let asked: unknown;
    try {
      kept = answers?.();
      if (kept !== undefined) asked = identify();
    } catch {
      // A process without an identity, or without a store, keeps no answer.
      kept = undefined;
    }
    const known = kept?.read(asked);
    if (typeof known === "boolean") return known;
    const answer = probe();
    if (answer !== undefined) kept?.write(asked, answer);
    return answer ?? false;
  }

  /**
   * What decides how a Node process loads modules: its executable, its version
   * and the flags it runs under.
   *
   * WARNING (samchon/ttsc#2724): a preload can register loader hooks, and a
   * flag names its path but not its content. So a process with a preload that
   * is not ttsx's own has no identity.
   *
   * @param node The process to identify.
   * @throws When the executable cannot be observed or foreign code is
   *   preloaded.
   * @evidence contracts/common.md#principled-implementation The executable's path, size and time, every component version and both sources of flags are named, and flags that load foreign code are refused because nothing here covers that code.
   * @evidence contracts/common.md#clear-and-simple-design One list of facts after one check of the flags.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts What cannot be observed throws, so its answer is not kept.
   * @evidence contracts/common.md#meaningful-documentation The prose says what the facts stand for and why a preload has none.
   * @evidence contracts/portability.md#os-neutral-implementation Platform and architecture are part of the list, and the path keeps its native spelling.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the flags and one metadata observation of the executable, whose bytes are not read.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work `recall` owns the reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The list belongs to the caller.
   */
  export function identity(
    node: Pick<
      NodeJS.Process,
      "arch" | "env" | "execArgv" | "execPath" | "platform" | "versions"
    >,
  ): unknown {
    const nodeOptions = readNodeOptions(node.env, node.platform);
    const options = TrustedPreloadGraph.parse(nodeOptions);
    if (options === null || [node.execArgv, options].some(preloadsForeignCode))
      throw new Error("ttsx: a preload can change how modules load");
    const { mtimeMs, size } = fs.statSync(node.execPath);
    return [
      node.execPath,
      size,
      mtimeMs,
      node.versions,
      node.platform,
      node.arch,
      node.execArgv,
      nodeOptions,
    ];
  }

  /**
   * Read `NODE_OPTIONS` with Windows case-insensitive minimum-spelling
   * semantics without importing `compiler/` on the `ttsx` preload path.
   */
  function readNodeOptions(
    env: NodeJS.ProcessEnv,
    platform: NodeJS.Platform,
  ): string {
    if (platform !== "win32") return env.NODE_OPTIONS ?? "";
    let selected: string | undefined;
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() !== "NODE_OPTIONS") continue;
      if (selected === undefined || key < selected) selected = key;
    }
    return selected !== undefined ? (env[selected] ?? "") : "";
  }

  /**
   * Whether the flags load code before the program that is not ttsx's own. A
   * configuration file can name such code, so it counts as well.
   */
  function preloadsForeignCode(flags: readonly string[]): boolean {
    return flags.some((flag, index) => {
      const equals = flag.indexOf("=");
      const name = equals === -1 ? flag : flag.slice(0, equals);
      if (
        !/^(?:-r|--(?:require|import|(?:experimental-)?loader|experimental-(?:default-)?config-file))$/.test(
          name.replaceAll("_", "-"),
        )
      )
        return false;
      const target = equals === -1 ? flags[index + 1] : flag.slice(equals + 1);
      return (
        target === undefined ||
        !OWN_PRELOADS.includes(target.replace(/\.[jt]s$/, ""))
      );
    });
  }

  let requireResolve: boolean | undefined;
  let hookedCommonJsRequire: boolean | undefined;
  let probeTraceOrdinal = 0;

  /**
   * Ask the runtime by running the path that narrows `require`: an `import()`,
   * whose CommonJS dependency the ESM loader evaluates from a hook's source. A
   * synchronous `require()` path is not the asynchronous import path whose
   * behavior this probe asks about. The import runs in a worker thread with
   * hooks of its own that answer only the probe's two virtual modules, while
   * this thread waits for its answer.
   *
   * The worker runs the preloads of the program, because a loader hook of one
   * can change the answer (samchon/ttsc#2724). One that throws in a worker ends
   * the probe without an answer and leaves the program alone.
   *
   * This thread hears of that end only after its wait. The worker therefore
   * holds one end of a channel, which closes with it. When the answer is late,
   * a second worker without preloads listens to the other end and ends the
   * wait.
   *
   * @param start Starts a worker thread.
   * @param wait Blocks this thread until the answer changes.
   * @returns Whether `require` is kept, or undefined without an answer.
   * @evidence contracts/common.md#principled-implementation The worker loads modules under the flags and preloads of this process, so it answers for this process. A channel closes however the thread that holds its end has ended.
   * @evidence contracts/common.md#clear-and-simple-design The answer is one shared number, and each way to have none is undefined.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An error of the worker is no answer. It is not told as `false`, so nobody keeps it. The close never replaces an answer that was given.
   * @evidence contracts/common.md#meaningful-documentation The prose states what runs in the worker, why the preloads do, what an error of one means and how the wait learns of it.
   * @evidence contracts/portability.md#os-neutral-implementation Threads, channels and shared memory of Node behave the same on every system.
   * @evidence contracts/performance.md#efficient-algorithms One thread start and one wait of at most ten seconds. A second thread starts only for an answer that is late, and a worker that has ended then costs about a quarter of a second.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work `recall` owns the reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Both workers are ended and the channel is closed after the answer or the wait.
   */
  export function probeHookedCommonJsRequire(
    start: (
      script: string,
      options: WorkerOptions,
    ) => Pick<Worker, "on" | "once" | "terminate" | "threadId"> = (
      script,
      options,
    ) => new Worker(script, options),
    wait: typeof HeldTerminationSignals.wait = HeldTerminationSignals.wait,
  ): boolean | undefined {
    const answer = new Int32Array(new SharedArrayBuffer(4));
    const { port1: life, port2: witness } = new MessageChannel();
    let worker: ReturnType<typeof start>;
    try {
      worker = start(HOOKED_COMMONJS_REQUIRE_PROBE, {
        eval: true,
        stderr: true,
        stdout: true,
        transferList: [life],
        workerData: { answer, life },
      });
    } catch {
      life.close();
      witness.close();
      return undefined;
    }
    // Node ends the program for an error that nobody hears.
    worker.on("error", () => undefined);
    let watcher: ReturnType<typeof start> | undefined;
    const workerThreadId = worker.threadId;
    const probeId = process.env.TTSC_E2E_TRACE
      ? String(++probeTraceOrdinal)
      : undefined;
    if (probeId !== undefined) {
      try {
        const fields = { probeId, pid: process.pid, threadId, workerThreadId };
        E2ETrace.capabilityResolution("runtime-loader-worker-created", fields);
        worker.once("exit", (exitCode) =>
          E2ETrace.capabilityResolution("runtime-loader-worker-exited", {
            ...fields,
            exitCode,
          }),
        );
      } catch {
        // Observer registration must not change the probe or worker errors.
      }
    }
    let stored = 0;
    try {
      if (wait(answer, 0, 0, LATE_ANSWER_MS) === "timed-out") {
        try {
          watcher = start(ENDED_PROBE_WATCHER, {
            env: {},
            eval: true,
            execArgv: [],
            transferList: [witness],
            workerData: { answer, witness },
          });
          watcher.on("error", () => undefined);
        } catch {
          // Without a second thread the wait only takes its whole time.
        }
        wait(
          answer,
          0,
          0,
          HOOKED_COMMONJS_REQUIRE_PROBE_TIMEOUT_MS - LATE_ANSWER_MS,
        );
      }
    } finally {
      // Ending the first worker closes the channel too, so read before it.
      stored = Atomics.load(answer, 0);
      void Promise.resolve(worker.terminate()).catch(() => undefined);
      if (watcher !== undefined)
        void Promise.resolve(watcher.terminate()).catch(() => undefined);
      // The port left this thread with the second worker.
      if (watcher === undefined) witness.close();
      if (probeId !== undefined)
        E2ETrace.capabilityResolution(
          "runtime-loader-worker-terminate-requested",
          {
            probeId,
            pid: process.pid,
            threadId,
            workerThreadId,
            answer: stored,
          },
        );
    }
    // Anything but a "kept" answer counts as narrowed: the facade the runtime
    // then uses supplies the supported public createRequire adaptation,
    // while worker startup and requested termination remain separate costs.
    return stored === 1 ? true : stored === 2 ? false : undefined;
  }

  function probeRequireResolve(): boolean {
    const sentinel = `./.ttsc-require-resolve-probe-${process.pid}`;
    let consulted = false;
    const probe = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier !== sentinel) return nextResolve(specifier, context);
        consulted = true;
        return { shortCircuit: true, url: pathToFileURL(__filename).href };
      },
    });
    try {
      require.resolve(sentinel);
    } catch {
      // A runtime that never consulted the hook refuses the sentinel.
    } finally {
      probe.deregister();
    }
    return consulted;
  }
}

/** The preloads this package's version covers, without their extension. */
const OWN_PRELOADS: readonly string[] = [
  "ttsc/register",
  path.resolve(__dirname, "../../../register"),
  path.resolve(__dirname, "../runtimeHookPreload"),
  path.resolve(__dirname, "../runtimeOwnerPreload"),
];

/**
 * How long the probe waits for its worker. No startup latency is guaranteed;
 * the answer wait is ten seconds after construction and does not bound worker
 * creation or completed termination.
 */
const HOOKED_COMMONJS_REQUIRE_PROBE_TIMEOUT_MS = 10_000;

/**
 * How long the probe waits before it asks whether its worker still runs. Most
 * answers come sooner, so most probes start one thread.
 */
const LATE_ANSWER_MS = 250;

/**
 * The second worker of `probeHookedCommonJsRequire`. The channel closes when
 * the first worker has ended. If no answer was stored until then, it stores 3.
 */
const ENDED_PROBE_WATCHER = `
const { workerData } = require("node:worker_threads");
const { answer, witness } = workerData;
witness.on("close", () => {
  Atomics.compareExchange(answer, 0, 0, 3);
  Atomics.notify(answer, 0);
});
witness.ref();
`;

/**
 * The worker body of `probeHookedCommonJsRequire`: an ES module importing a
 * CommonJS module that reports whether cache/extensions are objects, both
 * served from source by the worker's own hooks. It stores 1 when kept, 2 when
 * narrowed, and 3 when the import failed.
 */
const HOOKED_COMMONJS_REQUIRE_PROBE = `
const { workerData } = require("node:worker_threads");
const { registerHooks } = require("node:module");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const base = path.join(__dirname, ".ttsc-hooked-require-probe-" + process.pid);
const importer = pathToFileURL(base + ".mjs").href;
const moduleUrl = pathToFileURL(base + ".cjs").href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === importer) return { shortCircuit: true, url: importer };
    if (specifier === moduleUrl || specifier === base + ".cjs")
      return { shortCircuit: true, url: moduleUrl };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === importer)
      return { format: "module", shortCircuit: true, source: "import kept from " + JSON.stringify(moduleUrl) + ";\\nexport default kept;\\n" };
    if (url === moduleUrl)
      return { format: "commonjs", shortCircuit: true, source: "module.exports = typeof require.cache === 'object' && typeof require.extensions === 'object';\\n" };
    return nextLoad(url, context);
  },
});
const answer = (value) => {
  Atomics.store(workerData.answer, 0, value);
  Atomics.notify(workerData.answer, 0);
};
import(importer).then((namespace) => answer(namespace.default === true ? 1 : 2), () => answer(3));
`;
