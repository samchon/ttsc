import { RESOLUTION_INPUT_RECORDER_PATH } from "./RESOLUTION_INPUT_RECORDER_PATH";

/**
 * Open the resolution input recorder of one evaluation, or of one lookup.
 *
 * The rule of what a module resolution reads is the recorder's
 * (`RESOLUTION_INPUT_RECORDER_PATH`). The loader brackets the lookup of a
 * plugin entry with it, and the runtime hooks bracket every resolution of a
 * descriptor evaluation, so neither keeps a candidate list of its own.
 *
 * @param options Another clock than the system's for the stamps of the inputs,
 *   in nanoseconds.
 * @evidence contracts/common.md#principled-implementation Every caller receives the ledger of the one shared recorder, whose searches follow the resolver's order and stop where it stops.
 * @evidence contracts/common.md#clear-and-simple-design A typed adapter over the recorder's own factory; callers supply only the resolutions they bracket.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The adapter adds no candidate, extension or resolver rule and replaces no resolver method.
 * @evidence contracts/common.md#meaningful-documentation The prose names the owner of the rule and both callers.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The recorder owns path, link and metadata handling; this adapter passes strings through.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The factory allocates an empty ledger; the recorder owns the cost of each search.
 * @evidence contracts/performance.md#reuse-equivalent-work The recorder module is loaded once, and one ledger reads each path once however many resolutions name it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The returned ledger belongs to its caller and holds no native handle.
 */
export function createResolutionInputRecorder(options?: {
  now?: () => bigint;
}): createResolutionInputRecorder.Recorder {
  return RECORDER.createResolutionInputRecorder(options);
}

/**
 * What the recorder hands to its callers.
 *
 * @evidence contracts/common.md#principled-implementation The shapes state what the recorder returns, with an unproven input distinct from an absent one.
 * @evidence contracts/common.md#clear-and-simple-design One namespace types the ledger and its input records beside the factory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Types assert no proof a record does not carry.
 * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Type declarations perform no native operation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Type declarations execute nothing.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type declarations share no work.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Type declarations retain nothing.
 */
export namespace createResolutionInputRecorder {
  /**
   * One input as it was first read. `hash` and `realpath` are `null` for an
   * absent path, and `signature` is the witness both were read under, as
   * `HostInputMetadataSignatures` takes it. An `unstable` input is an input
   * without proof.
   */
  export type Input =
    | {
        readonly resolved: string;
        readonly hash: string | null;
        readonly realpath: string | null;
        readonly signature: string;
        readonly unstable?: undefined;
      }
    | { readonly resolved: string; readonly unstable: true };

  /** What one load gave. */
  export type Loaded = {
    /** The format the resolver had given the load. */
    readonly format?: string | null;

    /** What the loader below the caller's hook returned. */
    readonly result?: {
      readonly format?: string | null;
      readonly source?: unknown;
    };

    /**
     * Whether the module ran from a text compiled from its file, which the
     * caller compiles again itself from what stands at the end.
     */
    readonly compiled?: boolean;
  };

  /** The ledger of one evaluation. */
  export interface Recorder {
    /**
     * Observe what one resolution will read, before it runs. The importer is a
     * path or a file URL; without one only an absolute specifier is looked up.
     * The conditions are those the resolver takes targets of a package map by.
     */
    beginResolution(
      specifier: string,
      parent: string | undefined,
      conditions?: Iterable<string>,
    ): object;

    /**
     * Settle the resolution {@link beginResolution} began with the module it
     * selected, a path or a file URL, or `undefined` when it failed. The error
     * of a failure tells whether the recorded state explains it. The conditions
     * are for a resolver that selects them by the package it finds.
     */
    endResolution(
      resolution: object,
      resolved: string | undefined,
      error?: unknown,
      conditions?: Iterable<string>,
    ): void;

    /** Observe a module that is about to be loaded, a path or a file URL. */
    beginLoad(url: string): object;

    /**
     * Settle the load {@link beginLoad} began, and compare what it gave with the
     * record. Without `loaded` the load failed.
     */
    endLoad(load: object, loaded?: Loaded): void;

    /**
     * Mark where the evaluation's own code begins: a hook it registers from now
     * on leaves the record incomplete.
     */
    watchHooks(
      host?: Pick<typeof import("node:module"), "registerHooks">,
    ): void;

    /**
     * Record a file loaded outside a resolution, with its package scope.
     * `since` is the earliest moment it can have been loaded, in milliseconds
     * of the system clock, when that was before this call.
     */
    recordFile(file: string, since?: number): void;

    /**
     * Withdraw the inputs that moved since they were first read, for a caller
     * that takes them and reads their content again itself.
     */
    verify(): void;

    /** Re-read every input once and return the proof of those that held still. */
    finish(): {
      complete: boolean;
      hashes: Record<string, string | null>;
      inputs: string[];
      realpaths: Record<string, string | null>;
    };

    /** Take the inputs recorded or withdrawn since the last call. */
    takeInputs(): Input[];
  }
}

/** The recorder, loaded once as a module of its own. */
const RECORDER = require(RESOLUTION_INPUT_RECORDER_PATH) as {
  createResolutionInputRecorder: typeof createResolutionInputRecorder;
};
