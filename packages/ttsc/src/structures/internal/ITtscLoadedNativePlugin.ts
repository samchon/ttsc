import type { ITtscPluginCapabilities } from "../ITtscPluginCapabilities";
import type { ITtscPluginContributor } from "../ITtscPluginContributor";
import type { ITtscProjectPluginConfig } from "../ITtscProjectPluginConfig";
import type { TtscPluginStage } from "../TtscPluginStage";

/**
 * Loaded native plugin entry and the executable selected for its dispatch. A
 * linked transform entry can share a compiler host's executable rather than own
 * a separately built process binary.
 *
 * @evidence contracts/common.md#principled-implementation Loaded state pairs the built executable with source, original configuration and stage; executable versus linked distinguishes process dispatch from composition into another host.
 * @evidence contracts/common.md#clear-and-simple-design This host-owned record carries resolved descriptor facts needed by later execution without exposing descriptor evaluation or cache machinery to consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Effective host capabilities and reportsTypeScriptDiagnostics govern forwarding and guard behavior; a linked source does not independently certify its selected host, and names remain labels rather than special-case routing keys.
 * @evidence contracts/common.md#meaningful-documentation Native member comments describe binary provenance, original config, linked ownership and capability meaning; blank member lines and prose/tag separation follow the documentation skill.
 * @evidence contracts/portability.md#os-neutral-implementation Binary and source are resolved native paths supplied by the loader/build owner; this representation neither hardcodes platform suffixes nor serializes process execution as shell text.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface ITtscLoadedNativePlugin {
  /** Built executable or the compiler host selected for a linked transform. */
  binary: string;

  /**
   * Effective dispatch capabilities (see `ITtscPluginCapabilities`). Source
   * composition can inherit the aggregate host's declaration; the builtin
   * linked utility host additionally supplies its owned emit-provenance flag.
   */
  capabilities?: ITtscPluginCapabilities;

  /** Selected plugin entry; native transport serializes its JSON payload. */
  config: ITtscProjectPluginConfig;

  /** Contributor Go sources statically linked into the binary, if any. */
  contributors?: readonly ITtscPluginContributor[];

  /** Whether this source owns a process or is linked into another host. */
  kind: "executable" | "linked";

  /** The selected compiler host also contains this check implementation. */
  linkedCheck?: true;

  /** Optional human label used in diagnostics and native manifests. */
  name?: string;

  /** Whether a check-stage plugin already emits TypeScript diagnostics. */
  reportsTypeScriptDiagnostics?: boolean;

  /** Go source directory selected by the plugin descriptor. */
  source: string;

  /** Pipeline stage where the native source participates. */
  stage: TtscPluginStage;
}
