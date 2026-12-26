import type { RunBuildOptions } from "../../compiler/internal/build/RunBuildOptions";
import type { RuntimeBuildCache } from "../../compiler/internal/build/RuntimeBuildCache";
import type { buildSingleRootProject } from "./buildSingleRootProject";

/**
 * The runtime store options of a build through a kept single-root config, and
 * when that config's use is recorded.
 *
 * Recording a use moves the config's stamps, and a capture refuses an input
 * whose stamps moved after its clock reference. The use is recorded at once for
 * a restored, adopted or stored build, or when the deferred publication
 * finishes. A fresh build left for parking is proven later against stamps taken
 * before its compile, so the run that restores or adopts it records the use.
 *
 * @param runtime The store and the run that asks.
 * @param use Records the config's use.
 * @returns The options for `runBuild`, and `completed`, told its exit status.
 * @evidence contracts/common.md#principled-implementation The use is recorded only once no capture of this build can still read the config's stamps.
 * @evidence contracts/common.md#clear-and-simple-design One flag, set by either publication route, separates a finished build from an unproven one.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A parked fresh build and a failed one record nothing; no delay stands for the proof.
 * @evidence contracts/common.md#meaningful-documentation States why a recorded use can refuse a build and who records it for each route.
 * @evidence contracts/portability.md#os-neutral-implementation It passes callbacks and native directories through and interprets no path.
 * @evidence contracts/performance.md#efficient-algorithms Constant work around the publication the store hands over.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work It decides when a use is recorded and computes no result to share.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The wrapped publication lives as long as the caller steps it, and nothing else is held.
 */
export function keptConfigBuild(
  runtime: NonNullable<Parameters<typeof buildSingleRootProject>[0]["runtime"]>,
  use: () => void,
): { options: Partial<RunBuildOptions>; completed: (status: number) => void } {
  let deferred = false;
  return {
    options: {
      runtimeCacheDir: runtime.directory,
      canChangeRuntimeBuild: runtime.canChange,
      runtimeBuildRunDir: runtime.runDir,
      onRuntimeCompile: runtime.onCompile,
      bundleRuntimeOutputs: true,
      ...(runtime.parkIn !== undefined
        ? {
            runtimePublicationRunDir: runtime.parkIn,
            onRuntimePublicationParkRequest: () => {
              deferred = true;
            },
          }
        : {
            deferRuntimePublication: (
              publication: RuntimeBuildCache.Publication,
            ) => {
              deferred = true;
              runtime.defer!({
                abandon: () => publication.abandon(),
                step: () => {
                  const progress = publication.step();
                  if (progress === true) use();
                  return progress;
                },
                park: () => publication.park(),
                request: () => publication.request(),
              });
            },
          }),
    },
    completed: (status) => {
      if (!deferred && status === 0) use();
    },
  };
}
