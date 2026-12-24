import type { ITtscLoadedNativePlugin } from "../../structures/internal/ITtscLoadedNativePlugin";

/**
 * Decide which host answers an in-memory transform and which checks run before
 * it.
 *
 * Only the utility host publishes check diagnostics and host-input proof inside
 * `transform`. A linked check therefore shares its Program, while an executable
 * transform host keeps the check in its own binary. A utility host that holds
 * nothing but the check is asked for the authored source, because printing the
 * unchanged tree would drop the user's formatting.
 *
 * @param nativePlugins The loaded plugins in manifest order.
 * @returns The host and its extra arguments, the check it runs, the checks that
 *   run before it and the transforms.
 * @evidence contracts/common.md#principled-implementation The loader's ownership kind, stage and linked-check marker decide every lane.
 * @evidence contracts/common.md#clear-and-simple-design One pass answers discovery's skip question and the dispatch from the same rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Several executables are reported to the caller, which rejects incompatible hosts.
 * @evidence contracts/common.md#meaningful-documentation The prose states why only the utility host shares a check and when it returns the authored source.
 * @evidence contracts/portability.md#os-neutral-implementation The decision reads no path and starts no process.
 * @evidence contracts/performance.md#efficient-algorithms One pass over the loaded plugins and one over their checks.
 * @evidence contracts/performance.md#reuse-equivalent-work A linked check uses the transform's Program and is absent from the checks that load their own.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned lists borrow the loaded plugins and are not kept.
 */
export function selectNativeTransform(
  nativePlugins: readonly ITtscLoadedNativePlugin[],
): {
  /** Arguments the host receives behind the common ones. */
  args: string[];

  /** The only executable transform, or the first of several. */
  executable: ITtscLoadedNativePlugin | undefined;

  /** The host, absent when the built-in compiler answers. */
  host: ITtscLoadedNativePlugin | undefined;

  /** The check that runs inside the host. */
  linkedCheck: ITtscLoadedNativePlugin | undefined;

  /** Whether more than one executable claims the transform. */
  multipleExecutables: boolean;

  /** Checks that run in their own binaries before the transform. */
  standaloneChecks: ITtscLoadedNativePlugin[];

  /** Transform-stage plugins in manifest order. */
  transformers: ITtscLoadedNativePlugin[];
} {
  const checks: ITtscLoadedNativePlugin[] = [];
  const transformers: ITtscLoadedNativePlugin[] = [];
  let executable: ITtscLoadedNativePlugin | undefined;
  let multipleExecutables = false;
  for (const plugin of nativePlugins) {
    if (plugin.stage === "check") checks.push(plugin);
    else {
      transformers.push(plugin);
      if (plugin.kind !== "linked") {
        if (executable) multipleExecutables = true;
        else executable = plugin;
      }
    }
  }
  const linkedCheck =
    executable === undefined
      ? checks.find((plugin) => plugin.linkedCheck)
      : undefined;
  return {
    args:
      linkedCheck !== undefined && transformers.length === 0
        ? ["--source-only", "--noEmit"]
        : [],
    executable,
    host: executable ?? transformers[0] ?? linkedCheck,
    linkedCheck,
    multipleExecutables,
    standaloneChecks: checks.filter((plugin) => plugin !== linkedCheck),
    transformers,
  };
}
