import { PluginBuildEnvironmentReadings } from "ttsc/plugin-source";

import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";

/**
 * The readings of the environment a plugin build is keyed on, for one observed
 * filesystem.
 *
 * Every proof of a plugin source compares its files under this view, so the
 * environment must come from the same view. The host's own readings run Go. A
 * view that supplies its readings runs none.
 *
 * @evidence contracts/common.md#principled-implementation The view that supplies the files also names the environment, so one proof never mixes two hosts.
 * @evidence contracts/common.md#clear-and-simple-design One selection replaces a choice at each proof.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A view without readings gets the host's native ones, never an assumed label.
 * @evidence contracts/common.md#meaningful-documentation The paragraph states why the view owns the reading and what each source of it costs.
 * @evidence contracts/portability.md#os-neutral-implementation Selection reads no platform name; the native reader owns tool lookup.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Selecting one property performs no reading.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The selected owner keeps and qualifies its readings.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The selection retains nothing.
 */
export function pluginBuildEnvironments(
  filesystem: TtscTransformFilesystemOperations,
): NonNullable<TtscTransformFilesystemOperations["buildEnvironments"]> {
  return filesystem.buildEnvironments ?? PluginBuildEnvironmentReadings;
}
