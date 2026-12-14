import type { OwningModuleOptions } from "./OwningModuleOptions";

/**
 * Checked build metadata inherited by a direct ttsx child or registered by a
 * host that discovers roots after hook installation.
 *
 * The directories and actual compiler emit observations describe already-built
 * output; the hooks use them to establish which preparation owns a source. This
 * transport shape does not authenticate its producer or current artifact bytes;
 * trusted preparation and immutable emit are registry/index premises.
 *
 * @evidence contracts/common.md#principled-implementation Selected config, native source/emit roots, output-to-source observations and owning format options bind serving to one checked preparation. The config qualifies cross-package access without replacing compiler provenance.
 * @evidence contracts/common.md#clear-and-simple-design One serializable build manifest groups serving identity and its run-owned caches, keeping loader callbacks and mutable lock state outside the transport.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Explicit entry/output ownership and plugin policy replace basename guesses or independently chosen transform behavior for later roots.
 * @evidence contracts/common.md#meaningful-documentation The purpose and separated member comments explain trusted preparation scope, native coordinates, producer provenance, relative output separators, format defaults, caller-owned orphan storage lifetime and false-only plugin policy without member tags.
 * @evidence contracts/portability.md#os-neutral-implementation Native root/entry/cache paths and producer-native provenance keys remain distinct from slash-separated relative outputs. Producer identity observations and consumer filesystem conversions own physical alias handling; the structural strings do not pin a namespace or certify that every root observation succeeded.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources A type declaration acquires and holds no runtime resource.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A type declaration chooses no processing strategy.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A type declaration computes nothing, so there is no work to share.
 */
export interface RuntimeManifest {
  /** Selected compiler config of the checked preparation, when supplied. */
  readonly tsconfig?: string;

  /** Project root of the entry's owning tsconfig. */
  readonly projectRoot: string;

  /** Source-tree root the emit mirrors (tsgo strips this prefix). */
  readonly rootDir: string;

  /** Directory holding the entry project's emitted JavaScript. */
  readonly emitDir: string;

  /** True only when the checked producer admitted a run-owned output bundle. */
  readonly bundledOutputs?: true;

  /**
   * Selected TypeScript entry coordinate whose preparation created this
   * manifest.
   */
  readonly entrySource?: string;

  /** Exact JavaScript emitted for `entrySource`. */
  readonly entryFile?: string;

  /**
   * The build's record of the JavaScript it emitted, relative to `emitDir` with
   * `/` separators. This lists available outputs; actual source ownership is
   * established by emittedSources rather than reconstructing source
   * membership.
   */
  readonly outputs?: readonly string[];

  /** Actual absolute native output-to-source observations of this checked emit. */
  readonly emittedSources: Readonly<Record<string, readonly string[]>>;

  /** Observed output-specific proof refusals; diagnostic context is not proof. */
  readonly emittedSourceProofFailures?: Readonly<Record<string, string>>;

  /**
   * The entry tsconfig's `module` and `target`, deciding emit CJS/ESM per file.
   * `target` is not decoration: an absent `module` makes tsgo derive the module
   * kind from it.
   */
  readonly moduleOptions?: Readonly<OwningModuleOptions>;

  /** Root directory for per-dependency build output. */
  readonly depCacheDir: string;

  /**
   * Run directory owning this preparation, when the host process prepares
   * entries in-process (such as `ttsc/register`) without exporting
   * `TTSX_RUNTIME_RUN_DIR`. Used to record served dependency projects.
   */
  readonly runDir?: string;

  /**
   * Directory of lowered orphan sources under the resolved cache root, outside
   * the run's disposable project directory. Cache collection or explicit root
   * cleanup, rather than this manifest, determines its continued storage.
   */
  readonly orphanCacheDir?: string;

  /** Consumer boundaries enforced for the run's system fallback cache. */
  readonly systemProjectRoots?: readonly string[];

  /**
   * `false` when the run disabled transform plugins (`ttsx --no-plugins`). A
   * TypeScript root the program reaches outside every checked build is part of
   * the same run, so it is compiled under the same plugin policy as the entry.
   */
  readonly plugins?: false;
}
