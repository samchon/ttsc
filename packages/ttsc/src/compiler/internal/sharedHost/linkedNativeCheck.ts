import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import { SidecarEnvironment } from "./SidecarEnvironment";
import { linkedTransformPlugins } from "./linkedTransformPlugins";

/**
 * Prepare the invocation-owned environment and manifest for a linked check. The
 * check registration follows the linked transform registrations in the host
 * binary.
 *
 * @evidence contracts/common.md#principled-implementation The current caller's activation extends the transform manifest with the adapter that the loader proved was linked to the host.
 * @evidence contracts/common.md#clear-and-simple-design One helper keeps registration ordering and activation consistent across check and transform callers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Inherited environment alone cannot select the check adapter, and plugin names do not control admission.
 * @evidence contracts/common.md#meaningful-documentation The comment identifies the manifest owner and the registration order.
 * @evidence contracts/portability.md#os-neutral-implementation Native environment-name identity belongs to SidecarEnvironment. Native arguments are forwarded as separate strings in JSON.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The namespace groups launch composition. Its operations own the descriptor scans and environment copies.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work This namespace retains no invocation state.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Callers own both results and any process they spawn.
 */
export namespace linkedNativeCheck {
  /**
   * Keep explicit caller inputs and activate the check with its native argv.
   *
   * @evidence contracts/common.md#principled-implementation The explicit operation selects the permitted driver phase and supplies the check adapter's original arguments without its command verb.
   * @evidence contracts/common.md#clear-and-simple-design Callers reuse native check-argument composition and supply its result here.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The operation never relies on a process-global mode or forwards stale inherited check arguments.
   * @evidence contracts/common.md#meaningful-documentation The comment states exactly which fields the caller authorizes.
   * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment handles Windows aliases, and JSON preserves argv strings without shell splitting.
   * @evidence contracts/performance.md#efficient-algorithms The adapter arguments are serialized once and the caller's environment is copied for the invocation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The invocation owns its environment. The helper stores no prior payload.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned environment belongs to the caller and the function opens no handle.
   */
  export function environment(
    env: NodeJS.ProcessEnv | undefined,
    args: readonly string[],
    mode: "1" | "transform" = "1",
  ): NodeJS.ProcessEnv {
    return SidecarEnvironment.merge(env, {
      TTSC_LINKED_CHECK_DIAGNOSTICS: mode,
      TTSC_LINKED_LINT_ARGS: JSON.stringify(
        args.filter((arg) => !arg.startsWith("--plugins-json=")),
      ),
    });
  }

  /**
   * List the entries in native registration order for this invocation.
   *
   * @evidence contracts/common.md#principled-implementation The transform prefix always follows linked source order. Only explicit activation includes the proved adapter.
   * @evidence contracts/common.md#clear-and-simple-design The existing transform filter supplies the prefix and this function appends the check's one registration.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither the adapter name nor unrelated inherited flags change this list.
   * @evidence contracts/common.md#meaningful-documentation The comment identifies the ordering constraint at the host boundary.
   * @evidence contracts/portability.md#os-neutral-implementation The environment lookup uses native key identity; the result passes descriptors through unchanged.
   * @evidence contracts/performance.md#efficient-algorithms One transform filter and, when enabled, one adapter lookup visit the input list without copying descriptor contents.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The supplied list and caller environment define the current result, with no retained cache.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned array is caller-owned. The operation starts no native work.
   */
  export function plugins(
    nativePlugins: readonly ITtscLoadedNativePlugin[],
    read: (name: string) => string | undefined,
  ): ITtscLoadedNativePlugin[] {
    const linked = linkedTransformPlugins(nativePlugins);
    const check = select(nativePlugins, read);
    if (check) linked.push(check);
    return linked;
  }

  /**
   * Select the linked check requested explicitly through the caller's
   * environment.
   *
   * @evidence contracts/common.md#principled-implementation Both a recognized diagnostics mode and a lint argument payload are required.
   * @evidence contracts/common.md#clear-and-simple-design All dispatchers use one protocol predicate.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a loader-verified check registration can run.
   * @evidence contracts/common.md#meaningful-documentation The prose identifies caller-controlled selection.
   * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment handles native environment name identity.
   * @evidence contracts/performance.md#efficient-algorithms Only enabled requests scan the registrations.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The current environment is supplied by the caller.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned registration is borrowed from the caller.
   */
  export function selected(
    nativePlugins: readonly ITtscLoadedNativePlugin[],
    callerEnv: NodeJS.ProcessEnv | undefined,
  ): ITtscLoadedNativePlugin | undefined {
    return select(nativePlugins, (name) =>
      SidecarEnvironment.read(callerEnv, name),
    );
  }

  /** Apply the linked check policy using this invocation's variable reader. */
  function select(
    nativePlugins: readonly ITtscLoadedNativePlugin[],
    read: (name: string) => string | undefined,
  ): ITtscLoadedNativePlugin | undefined {
    const mode = read("TTSC_LINKED_CHECK_DIAGNOSTICS");
    if (
      (mode === "1" || mode === "transform") &&
      read("TTSC_LINKED_LINT_ARGS") !== undefined
    ) {
      return nativePlugins.find((entry) => entry.linkedCheck);
    }
    return undefined;
  }
}
