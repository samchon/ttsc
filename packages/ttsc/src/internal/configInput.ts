/**
 * Shared plugin configuration candidate observation and upward discovery used
 * by `ttsc`, `@ttsc/banner`, `@ttsc/strip`, and `@ttsc/lint`.
 */
import { RuntimeFilesystem } from "../launcher/internal/runtime/RuntimeFilesystem";
import { HostInputObservationPhase } from "../plugin/internal/load/HostInputObservationPhase";

export const DIRECTORY_INPUT_HASH = HostInputObservationPhase.DIRECTORY_HASH;
export const hostInputRealpath = RuntimeFilesystem.hostInputRealpath;
export * from "./discoverConfigInputs";
export * from "./observeConfigCandidate";
export * from "./validatePluginEntryKeys";
