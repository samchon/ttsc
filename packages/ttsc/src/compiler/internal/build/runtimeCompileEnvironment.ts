import { TtsxNodeOptions } from "../../../internal/TtsxNodeOptions";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";

/**
 * The environment overlay a runtime build compiles under: the caller's own,
 * without the `NODE_OPTIONS` an enclosing ttsx run gave its program.
 *
 * Ttsx appends its preloads to its program's `NODE_OPTIONS`, so every nested
 * ttsx run inherited one more pair of them. The value is part of a build's key,
 * so one project was compiled and stored once per nesting depth
 * (samchon/ttsc#2201). A compile is not the program's process. It runs with
 * what the user passed, and the key and the processes of the build read this
 * same overlay, so equal keys still mean equal processes.
 *
 * A value the program set itself is not ttsx's any more
 * ({@link TtsxNodeOptions}) and stays as it is.
 *
 * @param overlay The caller's overrides over `inherited`.
 * @param inherited The environment the overlay applies to.
 * @returns The overlay to build with; the given one outside a ttsx program.
 * @evidence contracts/common.md#principled-implementation The received value comes from the record ttsx wrote beside the value it gave, and applies only while that value is in force.
 * @evidence contracts/common.md#clear-and-simple-design One overlay is chosen before the build's context is resolved, so no process or key of the build chooses for itself.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The processes change together with the key; no option string is parsed or filtered.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the cause, the shared use by key and processes, and the program's own value.
 * @evidence contracts/portability.md#os-neutral-implementation SidecarEnvironment applies the host's variable-name identity to every read and to the returned overlay.
 * @evidence contracts/performance.md#efficient-algorithms An ordinary run reads only the record name. A nested run also looks up NODE_OPTIONS, parses the record and copies the overlay. Each Windows lookup scans the consulted layers' names.
 * @evidence contracts/performance.md#reuse-equivalent-work An ordinary run returns the caller's overlay without copying either layer. A nested run finds the builds a direct run stored.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned overlay belongs to the caller; nothing is retained.
 */
export function runtimeCompileEnvironment(
  overlay: NodeJS.ProcessEnv | undefined,
  inherited: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | undefined {
  const read = (name: string) =>
    SidecarEnvironment.read(inherited, name, process.platform, overlay);
  const record = read(TtsxNodeOptions.RECORD);
  if (record === undefined) return overlay;
  const received = TtsxNodeOptions.received({
    [TtsxNodeOptions.RECORD]: record,
    NODE_OPTIONS: read("NODE_OPTIONS"),
  });
  return SidecarEnvironment.merge(overlay, {
    NODE_OPTIONS: received.trim() === "" ? undefined : received,
    [TtsxNodeOptions.RECORD]: undefined,
  });
}
