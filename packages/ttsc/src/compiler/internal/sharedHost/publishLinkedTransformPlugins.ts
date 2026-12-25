import type { ITtscLoadedNativePlugin } from "../../../structures/internal/ITtscLoadedNativePlugin";
import { NativePluginArguments } from "../build/NativePluginArguments";
import type { SidecarEnvironment } from "./SidecarEnvironment";

/**
 * Publish this invocation's linked plugins and analysis options to a sidecar.
 *
 * `TTSC_LINKED_PLUGINS_JSON` names the plugins linked into the host binary this
 * invocation selected. Every sidecar env starts from `process.env`, so a ttsc
 * running inside another host's sidecar would otherwise hand the outer run's
 * manifest to a nested build that linked nothing, and the Go host would run
 * plugins it never chose, or fail on a payload it cannot parse. The manifest is
 * per-invocation state the spawning host owns, the rule the forwarded tsgo
 * payload already follows. A caller that named the variable explicitly keeps
 * it. The file transform plan and linked check toggle also belong to the
 * current invocation and may come only from its caller. A command that already
 * serialized this exact linked list can pass its manifest string directly.
 *
 * @evidence contracts/common.md#principled-implementation A selected linked list supplies the manifest. Otherwise each channel comes from the current caller, so an outer host's analysis and transform settings cannot steer a new invocation.
 * @evidence contracts/common.md#clear-and-simple-design Publication delegates the wire shape to NativePluginArguments and native name identity to the environment boundary; this helper owns only which invocation may supply the manifest.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Descriptor data selects the linked libraries. Inherited payloads are removed before spawning, so a session never retries after using the wrong plan.
 * @evidence contracts/common.md#meaningful-documentation The native paragraphs explain current-host ownership, nested-run contamination and explicit caller preservation following the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation The writer removes Windows aliases before publishing one authoritative channel; POSIX changes only the exact protocol name.
 * @evidence contracts/performance.md#efficient-algorithms The invocation shares its name index across all channels. Only a supplied plugin list needs serialization.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Current linked descriptor configuration and destination environment are mutable invocation effects; this publisher owns no shared immutable manifest identity or invalidation coordinator.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Manifest text is stored only on the caller-owned environment; this module retains no linked-plugin population or running host.
 */
export function publishLinkedTransformPlugins(
  { read, write }: ReturnType<typeof SidecarEnvironment.channels>,
  linked: readonly ITtscLoadedNativePlugin[] | string,
): void {
  write(
    LINKED_PLUGINS_ENV,
    typeof linked === "string"
      ? linked
      : linked.length !== 0
        ? NativePluginArguments.serializeNativePlugins(linked)
        : read(LINKED_PLUGINS_ENV),
  );
  for (const option of LINKED_PLUGIN_OPTIONS) write(option, read(option));
}

const LINKED_PLUGINS_ENV = "TTSC_LINKED_PLUGINS_JSON";
const LINKED_PLUGIN_OPTIONS = [
  "TTSC_LINKED_TRANSFORM_PROJECTS",
  "TTSC_LINKED_CHECK_DIAGNOSTICS",
  "TTSC_LINKED_LINT_ARGS",
];
