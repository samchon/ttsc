import { availableParallelism } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";

import { CompilerContextSnapshot } from "../../internal/CompilerContextSnapshot";
import { workerModuleUrl } from "../../internal/workerModuleUrl";
import type { ITtscCompilerContext } from "../../structures/ITtscCompilerContext";
import { ResidentTransformChannel } from "./ResidentTransformChannel";
import type { TransformProjectWorkerReply } from "./TransformProjectWorkerReply";
import type { TransformProjectWorkerRequest } from "./TransformProjectWorkerRequest";
import { SidecarEnvironment } from "./sharedHost/SidecarEnvironment";
import type { transformProjectInMemory } from "./transformProjectInMemory";

/**
 * {@link transformProjectInMemory} on a worker thread. Request environment and
 * plugin serialization, worker checkout/startup and structured cloning still
 * execute on the calling thread before its transform runs off-thread.
 *
 * Every part of a transform blocks the thread that runs it: plugin loading
 * computes the source-plugin cache key and evaluates each descriptor in a child
 * process, and the native compile runs synchronously. Awaiting only the native
 * processes would leave plugin loading and source-input processing on the
 * caller's loop. The synchronous transform therefore runs on a worker thread
 * instead, with the same envelope, failures, and descriptor-resilient
 * launches.
 *
 * The worker runs under the environment the compiler defines for everything it
 * starts: the calling thread's `process.env` as it is at this call, with the
 * compiler's own `env` merged over it, the same merge its child processes take
 * (`inheritedSidecarEnv`). Its in-process work therefore reads what the caller
 * configured, a temporary directory above all, without the caller rewriting its
 * own globals around the call. Later caller environment mutations do not edit
 * that captured record; filesystem state remains shared and previously loaded
 * worker-module state still follows its own lifetime. A worker serves one
 * transform at a time and returns to an idle pool afterward, keeping the
 * in-process caches plugin loading builds warm. Concurrent transforms get
 * workers of their own. An idle worker never keeps the process alive.
 *
 * Each request also carries a line back to this thread's resident transform
 * hosts ({@link ResidentTransformChannel}), which a host declaring
 * `residentTransform` answers in place of a `transform` process. The hosts live
 * here rather than on a worker, so every generation of an invocation reaches
 * the same host whichever worker runs it.
 *
 * Warm idle threads are retained up to the host's reported parallelism budget;
 * excess or failed threads receive asynchronous termination requests whose
 * completion is not joined here. The pool bound counts reusable entries, not
 * every physical thread still retiring. Active requests retain their own
 * workers without a concurrency cap or implicit deadline.
 *
 * @param context Compiler context of the requesting {@link TtscCompiler}.
 * @param reuse The answer the caller holds and the changes since, sent to a
 *   resident host; the result then names its own answer as `generation`.
 * @param pool Where the worker comes from and where a reusable one returns; the
 *   pool of this thread by default.
 * @returns A promise for the cloned transform result or its serialized failure
 *   description. Worker error/death and postMessage clone failures also
 *   reject.
 * @throws On synchronous request capture/serialization or worker creation
 *   failure before the promise is constructed.
 * @evidence contracts/common.md#principled-implementation One request exclusively owns a worker until its output, exception or death settles; structured cloning isolates caller data, and adopting that request's environment prevents a pooled worker from inheriting the previous invocation's authority.
 * @evidence contracts/common.md#clear-and-simple-design The public operation owns checkout, exclusive event listeners and return to the idle pool; two private helpers isolate idle-worker retirement from active request settlement.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Blocking work runs in a supported worker boundary rather than rewriting the caller's environment around synchronous work; failures preserve real exceptions and do not substitute measured or expected results.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain why all transform phases move off-thread, environment isolation, warm reuse and retained-population limits following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation A supported module URL requires the native CommonJS source or emitted worker entry while Node retains inherited execution options and preload hooks. The environment snapshot uses native name identity; Windows worker copies are case-sensitive, so canonical merging prevents aliases from defeating caller overrides inside the worker.
 * @evidence contracts/performance.md#efficient-algorithms Pool checkout removes one entry and listeners; environment merge and plugin JSON serialization visit caller data before structured cloning, whose cost includes context, serialized payload and environment bytes. Caller JSON conversion can add arbitrary work. Idle-worker retirement searches/compacts at most the pool budget; worker startup and native transform costs remain delegated, and output cloning is transport work rather than a second transform.
 * @evidence contracts/performance.md#reuse-equivalent-work An exclusively checked-out warm worker reuses the loader's input-validated caches; each request adopts its complete current environment and still executes the transform, so thread reuse is not an unsupported response cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources At most the module-initialization CPU budget remains in the idle pool with event-loop references removed. Excess/failed workers receive unawaited termination requests; retiring native threads are not covered by the reusable-entry count. The resident channel opens only once a worker exists, so a worker that cannot start leaves no referenced port, and terminal settlement closes it. Terminal settlement removes active listeners, while pooled module caches retain their owning data policy. Active requests and live transforms have no concurrency cap or implicit deadline.
 */
export function transformProjectInWorker(
  context: ITtscCompilerContext,
  reuse?: ResidentTransformChannel.IReuse,
  pool: { park(worker: Worker): void; take(): Worker } = POOL,
): Promise<
  ReturnType<typeof transformProjectInMemory> & { generation?: string }
> {
  const env = SidecarEnvironment.merge(process.env, context.env);
  // Only the calling thread routes requests. Compiler and plugin processes
  // must not inherit the session capability or key a build on its value.
  SidecarEnvironment.write(env, "TTSC_TRANSFORM_POOL", undefined);
  const serializedPlugins = CompilerContextSnapshot.serializePlugins(context);
  const worker = pool.take();
  worker.ref();
  // Opened once the worker exists: the channel's listener keeps this thread
  // alive until release closes it, so a worker that cannot start must not
  // leave one behind.
  const resident = ResidentTransformChannel.open(reuse);
  const request: TransformProjectWorkerRequest = {
    context: { ...context, env },
    env,
    resident: resident.end,
    serializedPlugins,
  };
  return new Promise((resolve, reject) => {
    // Without its listeners the worker cannot settle this request again.
    const release = (reusable: boolean): void => {
      resident.close();
      worker.off("message", onMessage);
      worker.off("error", onError);
      worker.off("exit", onExit);
      if (reusable) {
        pool.park(worker);
      } else {
        terminateQuietly(worker);
      }
    };
    const onMessage = (reply: TransformProjectWorkerReply): void => {
      release(true);
      if ("output" in reply) {
        const generation = resident.generation();
        resolve(
          generation === undefined
            ? reply.output
            : { ...reply.output, generation },
        );
        return;
      }
      reject(reply.thrown);
    };
    const onError = (error: Error): void => {
      release(false);
      reject(error);
    };
    const onExit = (code: number): void => {
      release(false);
      reject(
        new Error(
          `ttsc: the transform worker exited with code ${code} before it answered`,
        ),
      );
    };
    worker.on("message", onMessage);
    worker.on("error", onError);
    worker.on("exit", onExit);
    try {
      worker.postMessage(request, [resident.end.port]);
    } catch (error) {
      // A context that cannot be cloned never reached the worker, which stays
      // fit for the next request.
      release(true);
      reject(error);
    }
  });
}

/**
 * Create an idle-worker pool bounded to `maxIdle` warm workers.
 *
 * Parked workers are unreferenced and carry an error/exit retirement listener
 * so a worker that dies while idle is removed from the pool instead of hanging
 * the next caller or raising an unhandled error. Excess workers above `maxIdle`
 * are terminated immediately.
 *
 * @param maxIdle Maximum number of idle workers retained.
 * @param create Factory for a fresh worker when the pool is empty.
 * @evidence contracts/common.md#principled-implementation Idle workers detach retirement listeners on checkout and drop themselves on error or exit so dead workers are never checked out.
 * @evidence contracts/common.md#clear-and-simple-design One factory serves the module singleton pool and unit verification with identical pooling behavior.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No test-only hooks or global overrides; excess workers terminate through the same quiet path.
 * @evidence contracts/common.md#meaningful-documentation States idle-bound, retirement listeners and excess termination.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Operates on Node Worker event interfaces uniformly.
 * @evidence contracts/performance.md#efficient-algorithms O(1) push/pop checkout and O(maxIdle) removal only on unexpected idle death.
 * @evidence contracts/performance.md#reuse-equivalent-work Warm workers are reused LIFO across sequential transforms.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains at most `maxIdle` unreferenced workers; excess and dead workers are released immediately.
 */
export function createTransformWorkerPool(
  maxIdle: number,
  create: () => Worker,
): { dispose(): void; park(worker: Worker): void; take(): Worker } {
  const idle: Worker[] = [];
  const retirements = new WeakMap<Worker, () => void>();
  return {
    park(worker: Worker): void {
      if (idle.length >= maxIdle) {
        terminateQuietly(worker);
        return;
      }
      const retire = (): void => {
        worker.off("error", retire);
        worker.off("exit", retire);
        retirements.delete(worker);
        const index = idle.indexOf(worker);
        if (index !== -1) idle.splice(index, 1);
      };
      worker.on("error", retire);
      worker.on("exit", retire);
      retirements.set(worker, retire);
      worker.unref();
      idle.push(worker);
    },
    dispose(): void {
      while (idle.length > 0) {
        const worker = idle.pop()!;
        const retire = retirements.get(worker);
        if (retire !== undefined) {
          worker.off("error", retire);
          worker.off("exit", retire);
          retirements.delete(worker);
        }
        terminateQuietly(worker);
      }
    },
    take(): Worker {
      const worker = idle.pop();
      if (worker === undefined) return create();
      const retire = retirements.get(worker);
      if (retire !== undefined) {
        worker.off("error", retire);
        worker.off("exit", retire);
        retirements.delete(worker);
      }
      return worker;
    },
  };
}

/**
 * Terminate all idle transform worker threads parked in this thread's pool.
 *
 * @evidence contracts/common.md#principled-implementation Releases parked worker threads explicitly without changing `transformProjectInWorker`'s function signature.
 * @evidence contracts/common.md#clear-and-simple-design Delegates directly to `POOL.dispose()`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Terminates idle workers cleanly via `terminateQuietly`.
 * @evidence contracts/common.md#meaningful-documentation States pool disposal scope.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Delegates to Node `Worker.terminate()`.
 * @evidence contracts/performance.md#efficient-algorithms O(maxIdle) pop and terminate loop.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Ends worker reuse for idle threads.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Frees all parked worker threads and their retirement listeners.
 */
export function disposeTransformWorkerPool(): void {
  POOL.dispose();
}

/** The worker threads of this thread: an idle one, or else a new one. */
const POOL = createTransformWorkerPool(
  availableParallelism(),
  () =>
    new Worker(
      workerModuleUrl(
        path.join(
          __dirname,
          `transformProjectWorker${path.extname(__filename)}`,
        ),
      ),
    ),
);

/** Terminate a worker without leaving an unhandled termination rejection. */
function terminateQuietly(worker: Worker): void {
  void Promise.resolve(worker.terminate()).catch(() => undefined);
}
