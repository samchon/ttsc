import fs from "node:fs";

import { EmitOwnershipIndex } from "../../../compiler/internal/EmitOwnershipIndex";
import { DependencyBuildGeneration } from "./DependencyBuildGeneration";
import type { OwningModuleOptions } from "./OwningModuleOptions";
import { RuntimeEmitProvenance } from "./RuntimeEmitProvenance";
import { RuntimeProjectMarker } from "./RuntimeProjectMarker";
import { readDependencyCache } from "./readDependencyCache";

/**
 * Shared emit-directory preparation, marker verification, and atomic generation
 * publication lifecycle for dependency and single-root builds in
 * `installRuntimeHooks`.
 *
 * Unifies the security-critical validation and publication sequence previously
 * duplicated across `buildRoot` and `buildDependency` so both lanes enforce
 * identical managed-directory guards, copied-marker proofs, provenance checks,
 * and atomic metadata commits.
 *
 * @evidence contracts/common.md#principled-implementation Both project and single-root dependency lanes enforce the same managed emit-directory guard, copied project-marker capture/recheck, authoritative provenance requirement, compiler-currency assertion, and atomic generation marker publication.
 * @evidence contracts/common.md#clear-and-simple-design Three cohesive lifecycle operations (`prepareEmitDir`, `verifyEmitMarkers`, `finalize`) remove ~80 lines of duplicated validation boilerplate from `installRuntimeHooks`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every unsafe directory, unproved project marker, missing provenance record, or stale compiler throws explicitly rather than publishing an unverified generation.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the unified lifecycle contract shared by dependency and root build lanes.
 * @evidence contracts/portability.md#os-neutral-implementation Delegates native path containment, marker checks, output listing, and atomic marker rename to `readDependencyCache`, `RuntimeProjectMarker`, `EmitOwnershipIndex`, and `DependencyBuildGeneration`.
 * @evidence contracts/performance.md#efficient-algorithms Constant filesystem checks plus one output listing and one atomic metadata publication per freshly built generation.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Publication establishes reusable generation records for subsequent cache lookups.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no state or open handles across calls.
 */
export namespace DependencyGenerationLifecycle {
  /**
   * Prepare `emitDir` for a fresh dependency or single-root generation.
   * Unmanaged runs clear any preexisting directory; managed runs verify
   * `canChange(emitDir)` and create `emitDir` exclusively without following
   * redirected paths.
   *
   * @evidence contracts/common.md#principled-implementation Managed runs verify directory ownership before creating the generation directory and refuse redirected paths.
   * @evidence contracts/common.md#clear-and-simple-design Single preparation helper shared by `buildRoot` and `buildDependency`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refuses unsafe managed destinations before writing any compiler output.
   * @evidence contracts/common.md#meaningful-documentation Distinguishes unmanaged cleanup from managed exclusive creation.
   * @evidence contracts/portability.md#os-neutral-implementation Uses Node `fs.rmSync` and `fs.mkdirSync` without platform branches.
   * @evidence contracts/performance.md#efficient-algorithms At most one removal or two directory creations per generation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Fresh generation preparation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Acquires no handles.
   */
  export function prepareEmitDir(
    cacheDir: string,
    emitDir: string,
    canChange?: (directory: string) => boolean,
  ): void {
    if (canChange === undefined) {
      fs.rmSync(emitDir, { force: true, recursive: true });
      return;
    }
    if (!canChange(emitDir)) {
      throw new Error(`ttsx: unsafe system dependency output: ${emitDir}`);
    }
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(emitDir);
  }

  /**
   * Capture copied project markers inside `emitDir` (for managed runs) and
   * verify that `emitDir` remains qualified for publication.
   *
   * @evidence contracts/common.md#principled-implementation Captures observed project-marker proofs and rechecks managed directory safety before admitting any output.
   * @evidence contracts/common.md#clear-and-simple-design One shared marker-verification step for both root and project builds.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects unproved or unsafe project markers inside managed output trees.
   * @evidence contracts/common.md#meaningful-documentation States managed marker capture and refusal semantics.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates native marker capture and path qualification to `RuntimeProjectMarker` and `readDependencyCache.canUseEmit`.
   * @evidence contracts/performance.md#efficient-algorithms Unmanaged runs return immediately with zero filesystem work; managed runs check only `emitDir` and any copied markers.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Current observation of newly written outputs.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns caller-owned marker proofs with no retained handles.
   */
  export function verifyEmitMarkers(
    emitDir: string,
    emittedSources: Readonly<Record<string, readonly string[]>> | undefined,
    canChange?: (directory: string) => boolean,
  ): RuntimeProjectMarker.Proofs | undefined {
    const emittedProjectMarkers =
      canChange === undefined
        ? undefined
        : RuntimeProjectMarker.capture(emitDir, emittedSources ?? {});
    if (
      !readDependencyCache.canUseEmit(
        emitDir,
        emitDir,
        emittedSources ?? {},
        canChange,
        emittedProjectMarkers,
      )
    ) {
      throw new Error(`ttsx: unsafe system dependency output: ${emitDir}`);
    }
    return emittedProjectMarkers;
  }

  /**
   * Validate authoritative emit provenance, list emitted outputs, recheck
   * compiler currency, atomically publish the generation metadata marker, and
   * return the `BuiltProject` descriptor.
   *
   * @evidence contracts/common.md#principled-implementation Enforces provenance validity and compiler currency before publishing metadata and returning the served descriptor.
   * @evidence contracts/common.md#clear-and-simple-design Unifies the terminal validation, publication, and result construction shared by `buildRoot` and `buildDependency`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never publishes a generation lacking authoritative `emittedSources` provenance or built by a superseded compiler.
   * @evidence contracts/common.md#meaningful-documentation States exact ordering of provenance check, output listing, compiler currency check, and atomic publication.
   * @evidence contracts/portability.md#os-neutral-implementation Delegates output enumeration and atomic publication to `EmitOwnershipIndex` and `DependencyBuildGeneration`.
   * @evidence contracts/performance.md#efficient-algorithms One output enumeration and one atomic metadata rename per completed generation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Publishes an immutable generation for downstream cache hits.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a plain value object and retains no handles.
   */
  export function finalize(props: {
    readonly bundledOutputs?: true;
    readonly emitDir: string;
    readonly emittedProjectMarkers?: RuntimeProjectMarker.Proofs;
    readonly emittedSourceProofFailures?: Readonly<Record<string, string>>;
    readonly emittedSources: unknown;
    readonly generation: string;
    readonly input?: Parameters<typeof DependencyBuildGeneration.publish>[2];
    readonly metaPath: string;
    readonly missingProvenanceCause?: unknown;
    readonly missingProvenanceMessage: string;
    readonly moduleOptions: OwningModuleOptions;
    readonly rootDir: string;
    readonly assertCompilerCurrent: () => void;
  }): DependencyBuildGeneration.BuiltProject {
    if (!RuntimeEmitProvenance.isRecord(props.emittedSources)) {
      throw new Error(
        props.missingProvenanceMessage,
        props.missingProvenanceCause === undefined
          ? undefined
          : { cause: props.missingProvenanceCause },
      );
    }
    const outputs = EmitOwnershipIndex.listOutputs(
      props.emitDir,
      props.bundledOutputs === true,
    );
    props.assertCompilerCurrent();
    DependencyBuildGeneration.publish(
      props.metaPath,
      {
        generation: props.generation,
        bundledOutputs: props.bundledOutputs,
        moduleOptions: props.moduleOptions,
        outputs,
        rootDir: props.rootDir,
        emittedSources: props.emittedSources,
        emittedProjectMarkers: props.emittedProjectMarkers,
        emittedSourceProofFailures: props.emittedSourceProofFailures,
      },
      props.input,
    );
    return {
      emitDir: props.emitDir,
      bundledOutputs: props.bundledOutputs,
      moduleOptions: props.moduleOptions,
      outputs,
      rootDir: props.rootDir,
      emittedSources: props.emittedSources,
      emittedProjectMarkers: props.emittedProjectMarkers,
      emittedSourceProofFailures: props.emittedSourceProofFailures,
    };
  }
}
