import { Worker, type WorkerOptions } from "node:worker_threads";

import { workerModuleUrl } from "./workerModuleUrl";

/**
 * Start a thread that lives as long as its watch.
 *
 * V8 doubles the space for new objects whenever much of it survives, up to 32
 * MiB, and returns it only with an ordinary collection of the whole heap. A
 * resting thread allocates nothing, so none comes. Each thread of a watch kept
 * what its first build had needed until the watch ended (samchon/ttsc#2895).
 *
 * So the space is bounded from the start. Collections of new objects then come
 * more often, and each has less to visit. A `--max-semi-space-size` of the user
 * goes before the bound.
 *
 * @param filename The CommonJS entry (`workerModuleUrl`).
 * @param options The thread's options.
 * @returns The thread, which belongs to the caller.
 * @evidence contracts/common.md#principled-implementation Node's documented resource limit bounds the space itself, so V8 never takes the memory it would not give back.
 * @evidence contracts/common.md#clear-and-simple-design One function starts every lasting thread of a watch; the entry and the thread's life stay with its owner.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No collection is forced and no thread is ended to get memory back.
 * @evidence contracts/common.md#meaningful-documentation The prose states why a resting thread keeps the space and what the bound changes.
 * @evidence contracts/portability.md#os-neutral-implementation The limit belongs to V8 and is the same on every platform.
 * @evidence contracts/performance.md#efficient-algorithms A collection visits the surviving new objects only, and fewer of them gather between two.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every call starts a thread of its own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources What a resting thread keeps for new objects is bounded.
 * @see https://nodejs.org/api/worker_threads.html#new-workerfilename-options
 */
export function startResidentWorker(
  filename: string,
  options: Omit<WorkerOptions, "resourceLimits">,
): Worker {
  return new Worker(workerModuleUrl(filename), {
    ...options,
    resourceLimits: { maxYoungGenerationSizeMb: YOUNG_GENERATION_MB },
  });
}

/** Two halves of one MiB each, and as much for large new objects. */
const YOUNG_GENERATION_MB = 3;
