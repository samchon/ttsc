import crypto from "node:crypto";
import path from "node:path";

import { KeptPrivateConfig } from "../../../launcher/internal/KeptPrivateConfig";
import { recordCacheFileUse } from "../../../plugin/internal/source/recordCacheFileUse";
import { defaultExcludeOverlay } from "../project/defaultExcludeOverlay";
import { readProjectConfig } from "../project/readProjectConfig";
import { readEffectiveCompilerOptions } from "../readEffectiveCompilerOptions";
import { SidecarEnvironment } from "../sharedHost/SidecarEnvironment";
import type { RunBuildOptions } from "./RunBuildOptions";
import type { RuntimeBuildCache } from "./RuntimeBuildCache";

/**
 * The config a build that moves its outputs into a private directory compiles
 * through, so its Program holds the files its project's own build selects.
 *
 * A build that isolates its outputs (`isolateOutputsTo` or
 * `privateOutputDestinations`) overrides `outDir`, and the compiler then leaves
 * out the private directory instead of the project's own output directories
 * (`defaultExcludeOverlay`). Such a build compiles through a kept overlay that
 * states the project's default exclude, placed by `KeptPrivateConfig` where the
 * type search is the original config's. The overlay's directory would also be
 * the default `rootDir` and its common source directory
 * (`GetCommonSourceDirectory` in `internal/outputpaths` of the pinned
 * TypeScript-Go), so it is used only when the build's `rootDir` is fixed:
 * pinned by the build, or declared by the config or the forwarded flags. Native
 * plugins keep discovering from the original config's directory.
 *
 * A build that cannot read its effective options, has no isolation, no resolved
 * project, no such `rootDir`, no overlay to state or no place to keep one
 * builds the original config.
 *
 * @evidence contracts/common.md#principled-implementation Every isolating lane passes through runBuild, so one selection applies the compiler's default exclude to all of them, and only where the overlay's location changes nothing else the compiler anchors at the config.
 * @evidence contracts/common.md#clear-and-simple-design One selection returns the options to build and the kept file whose use runBuild records; the overlay text, its place and the use record belong to their own owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unknown effective option, an unfixed rootDir or an unkept place builds the original config rather than guessing.
 * @evidence contracts/common.md#meaningful-documentation The prose names the compiler rules the overlay keeps, when it is used and what plugins see.
 * @evidence contracts/portability.md#os-neutral-implementation Paths resolve through node:path, and the kept file is named by a hash of its text.
 * @evidence contracts/performance.md#efficient-algorithms The effective options are read only once the declarations leave an overlay possible, and the original chain is parsed again only to restate an overlay.
 * @evidence contracts/performance.md#reuse-equivalent-work An overlay whose text is unchanged is the same kept file, so a stored build's replay reads what it recorded.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Only the returned options and file name escape; the kept file is collected with its cache root.
 */
export namespace MovedOutputConfig {
  /**
   * The options to build with, and the kept overlay when they compile through
   * one.
   *
   * @param options The build's own options.
   * @returns The options with the overlay as their config and project, or the
   *   options unchanged.
   * @evidence contracts/common.md#principled-implementation Outputs and rootDir come from the effective options the build forwards, resolved against its compiler-argument directory.
   * @evidence contracts/common.md#clear-and-simple-design One pass from the options to the replaced config.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failure to read the overlay back builds the original config.
   * @evidence contracts/common.md#meaningful-documentation Parameter and result are described.
   * @evidence contracts/portability.md#os-neutral-implementation node:path resolves every directory.
   * @evidence contracts/performance.md#efficient-algorithms Readers run lazily inside the overlay decision.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each build reads its current config.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The reader closure is released with the call.
   */
  export function select(options: RunBuildOptions): {
    options: RunBuildOptions;
    kept?: string;
  } {
    const project = options.resolvedProject;
    if (
      project === undefined ||
      (options.isolateOutputsTo === undefined &&
        options.privateOutputDestinations === undefined)
    )
      return { options };
    const argsCwd = path.resolve(options.compilerArgsCwd ?? project.root);
    const overlay = defaultExcludeOverlay({
      configPaths: project.configPaths,
      tsconfig: project.path,
      templateOptions: () => {
        const restated: Record<string, unknown> = {};
        readProjectConfig(
          {
            cwd: project.root,
            projectRoot: project.root,
            tsconfig: project.path,
          },
          restated,
        );
        return restated;
      },
      outputs: () => {
        const effective = readEffectiveCompilerOptions(
          project,
          options.passthrough,
          options.binary,
          SidecarEnvironment.merge(process.env, options.env),
          argsCwd,
        );
        if (effective === null) return [];
        const pinned =
          options.emit === true && options.pinInferredRootDir === true;
        if (!pinned && typeof effective("rootDir") !== "string") return [];
        return (["outDir", "declarationDir"] as const).flatMap((name) => {
          const value = effective(name);
          return typeof value === "string" && value.length !== 0
            ? [path.resolve(argsCwd, value)]
            : [];
        });
      },
    });
    if (overlay === undefined) return { options };
    const text = JSON.stringify(overlay, null, 2);
    // Named by its text, which names the original config, so builds that
    // forward different output directories never rewrite each other's.
    const kept = KeptPrivateConfig.keep(
      path.dirname(project.path),
      `.ttsc-outputs.${crypto
        .createHash("sha256")
        .update(text)
        .digest("hex")
        .slice(0, 32)}.tsconfig.json`,
      text,
    );
    if (kept === undefined) return { options };
    let resolvedProject: ReturnType<typeof readProjectConfig>;
    try {
      resolvedProject = readProjectConfig({
        cwd: project.root,
        projectRoot: project.root,
        tsconfig: kept,
      });
    } catch {
      return { options };
    }
    return {
      options: {
        ...options,
        pluginConfigDir: options.pluginConfigDir ?? path.dirname(project.path),
        resolvedProject,
        tsconfig: kept,
      },
      kept,
    };
  }

  /**
   * A deferred publication that records the kept overlay's use once it
   * finishes, when no capture of the build can read its stamps any more.
   *
   * @param publication The deferred publication.
   * @param kept The kept overlay.
   * @returns The publication with the use recorded on completion.
   * @evidence contracts/common.md#principled-implementation A capture refuses an input that moved after its clock reference, so the use is recorded only after the publication finished.
   * @evidence contracts/common.md#clear-and-simple-design The step is wrapped; park and request pass through.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Progress is returned unchanged.
   * @evidence contracts/common.md#meaningful-documentation Parameters and result are described.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The wrapper performs no native operation of its own.
   * @evidence contracts/performance.md#efficient-algorithms One comparison per step.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A wrapper computes nothing.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The wrapper holds the publication and the file name until its owner drops it.
   */
  export function recording(
    publication: RuntimeBuildCache.Publication,
    kept: string,
  ): RuntimeBuildCache.Publication {
    return {
      step: () => {
        const progress = publication.step();
        if (progress === true) recordCacheFileUse(kept);
        return progress;
      },
      park: () => publication.park(),
      request: () => publication.request(),
    };
  }
}
