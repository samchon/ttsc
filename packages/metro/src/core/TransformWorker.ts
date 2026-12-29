import {
  createTtscTransformCache,
  readTtscTransformSession,
  resolveOptions,
  shareTtscTransformCache,
} from "@ttsc/unplugin/api";

import type { ResolvedTtscMetroOptions } from "./TtscMetroOptions";
import type { UpstreamTransformer } from "./UpstreamTransformer";
import { createSnapshotRecorder } from "./fingerprint";
import { resolveOptionsFromEnv } from "./options";
import { resolveUpstreamTransformer } from "./upstream";

/**
 * What one Metro worker keeps across the files it handles.
 *
 * Metro loads the transformer once per worker process and reuses it for every
 * file, so each member answers alike for the whole life of its worker.
 *
 * @evidence contracts/common.md#principled-implementation Every member is derived from the environment the worker was started with, which is Metro's only channel from its config process.
 * @evidence contracts/common.md#clear-and-simple-design One shape names the options, the shared generations and the recorder a delivery and the static key need.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The shape holds no result of a file and no switch for tests.
 * @evidence contracts/common.md#meaningful-documentation Member comments state what each one is and why it lives as long as the worker.
 * @evidence contracts/portability.md#os-neutral-implementation Members carry values and functions without a platform assumption.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type declares no computation.
 * @evidence contracts/performance.md#reuse-equivalent-work Options, normalized compile options and the recorder are made once and answer every file.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The worker owns one of each until its process ends.
 */
export interface TransformWorker {
  /**
   * Environment the worker was started with. The declarations of the package
   * show it, and a project that reads them may have no Node types.
   */
  environment: Record<string, string | undefined>;

  /** Compiled projects the worker's deliveries share. */
  generations: ReturnType<typeof createTtscTransformCache>;

  /** The options `withTtsc` published. */
  options: FirstUse<ResolvedTtscMetroOptions>;

  /** The same options as the shared transform core takes them. */
  compile: FirstUse<ReturnType<typeof resolveOptions>>;

  /** Records the delivered projects that the run's key did not walk. */
  recorder: FirstUse<ReturnType<typeof createSnapshotRecorder>>;

  /** Upstream Babel transformer resolved once per worker. */
  upstream: FirstUse<UpstreamTransformer>;
}

/** A value made by the first call and returned by every later one. */
type FirstUse<T> = () => T;

/**
 * Create the state of one Metro worker.
 *
 * The options are read at the first use, not here, because Metro may load the
 * transformer before the variable that carries them is set.
 *
 * @param environment Environment the worker was started with.
 * @param generations Compiled projects its deliveries share. A new cache joins
 *   the compile session `withTtsc` opened, so the pool compiles each generation
 *   once (samchon/ttsc#1390).
 * @evidence contracts/common.md#principled-implementation Options, session and run identity all come from the one supplied environment, so they cannot describe two runs.
 * @evidence contracts/common.md#clear-and-simple-design Construction joins the session; four lazy members derive the rest from the owners that define them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every caller gets the same construction, and nothing is patched or reset.
 * @evidence contracts/common.md#meaningful-documentation The prose explains the lazy options and the joined session.
 * @evidence contracts/portability.md#os-neutral-implementation Environment names are read as their owners define them; no path is interpreted here.
 * @evidence contracts/performance.md#efficient-algorithms Each member is computed at most once.
 * @evidence contracts/performance.md#reuse-equivalent-work Every file of the worker shares the parsed options, the generations, the recorder and the resolved upstream transformer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned object owns its members, and dropping it releases them; the session's files belong to their store.
 */
export function createTransformWorker(
  environment: TransformWorker["environment"] = process.env,
  generations?: TransformWorker["generations"],
): TransformWorker {
  let shared = generations;
  if (shared === undefined) {
    shared = createTtscTransformCache();
    shareTtscTransformCache(shared, readTtscTransformSession(environment));
  }
  let resolved: ResolvedTtscMetroOptions | undefined;
  let compile: ReturnType<typeof resolveOptions> | undefined;
  let recorder: ReturnType<typeof createSnapshotRecorder> | undefined;
  let upstream: UpstreamTransformer | undefined;
  const options = () => (resolved ??= resolveOptionsFromEnv(environment));
  return {
    environment,
    generations: shared,
    options,
    compile: () => (compile ??= resolveOptions(options().ttsc)),
    recorder: () =>
      (recorder ??= createSnapshotRecorder(options().snapshotRunId)),
    upstream: () =>
      (upstream ??= resolveUpstreamTransformer(options().upstreamTransformer)),
  };
}
