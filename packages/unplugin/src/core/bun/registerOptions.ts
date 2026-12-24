import { isDeepStrictEqual } from "node:util";

import type { BunRuntimeGlobal } from "./BunRuntimeGlobal";
import type { TtscBunLoaderOptions } from "./TtscBunLoaderOptions";
import { createBunFilter } from "./createBunFilter";
import { ensureRegistered } from "./ensureRegistered";
import { registrationState } from "./registrationState";

/**
 * Register one loader on `runtime` and make `options` its pending options.
 *
 * `register` documents the public behavior. This takes the runtime as a
 * parameter, so its caller alone decides where the runtime comes from.
 *
 * @throws When options are not structured-cloneable, when `filter` holds a
 *   value that is not a RegExp, or when a different option value is supplied
 *   after the first load.
 * @evidence contracts/common.md#principled-implementation
 *   Structured cloning captures option values before installation, including
 *   each filter pattern with its match position reset. Before first
 *   load the pending snapshot is replaceable; afterward deep equality permits
 *   only idempotent calls, matching the immutable runtime module session.
 * @evidence contracts/common.md#clear-and-simple-design
 *   It coordinates snapshot creation and state checks while ensureRegistered
 *   exclusively installs the single loader.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   Changed-after-lock failures report unsupported requests; they do not
 *   install compensating overlapping loaders.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native paragraphs name the public owner of the behavior, the reason for the
 *   runtime parameter and the thrown failures.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation
 *   Performs no filesystem, path or process operation of its own.
 * @evidence contracts/performance.md#efficient-algorithms
 *   structuredClone follows the supplied option graph and allocates its detached
 *   snapshot; filter validation copies its P patterns once and discards them.
 *   A locked call additionally pays deep-comparison cost even when
 *   idempotent. First installation delegates plugin construction/setup to
 *   ensureRegistered and the host.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   Runtime-keyed state shares one registration. Before lock each call replaces
 *   activeOptions; after lock only deep-strict-equal snapshots are accepted,
 *   without replacing the installed loader or changing its effective options.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   Transfers the detached snapshot into runtime state, replacing the old pending
 *   value until lock. The installed provider/state retains locked options and
 *   the loader's setup cache for the runtime session; no teardown or fixed option
 *   byte bound is provided here. Rejected snapshot/deep-compare values are local.
 */
export function registerOptions(
  runtime: BunRuntimeGlobal,
  options?: TtscBunLoaderOptions,
): void {
  const state = registrationState(runtime);
  const snapshot = snapshotOptions(options);
  // Report an invalid filter to the call that supplied it, not to the first
  // module load that happens to resolve the options.
  createBunFilter(snapshot?.filter);
  if (state.optionsLocked) {
    if (isDeepStrictEqual(snapshot, state.lockedOptions)) {
      return;
    }
    throw new Error(
      "@ttsc/unplugin/bun-register options are locked because the runtime " +
        "loader has started handling a TypeScript module. Restart the Bun " +
        "process to use different compiler or plugin options.",
    );
  }
  state.activeOptions = snapshot;
  ensureRegistered(runtime, state);
}

/** Detach JSON-shaped options from mutations made after `register` returns. */
function snapshotOptions(
  options: TtscBunLoaderOptions | undefined,
): TtscBunLoaderOptions | undefined {
  if (options === undefined) return undefined;
  try {
    return structuredClone(options);
  } catch (cause) {
    throw new TypeError(
      "@ttsc/unplugin/bun-register options must contain structured-cloneable values.",
      { cause },
    );
  }
}
