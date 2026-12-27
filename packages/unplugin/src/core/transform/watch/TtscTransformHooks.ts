import { MANAGED_PROJECT_RECORDS } from "../../bridge/MANAGED_PROJECT_RECORDS";
import type { TtscProjectRegistration } from "./TtscProjectRegistration";
import type { TtscWatchInput } from "./TtscWatchInput";
import type { TtscWatchInputEvidence } from "./TtscWatchInputEvidence";
import { WATCH_PROJECT_GENERATION } from "./WATCH_PROJECT_GENERATION";

/**
 * How a host learns what one delivery depends on. A host takes one of two
 * shapes:
 *
 * - A host that keys each module on the inputs of that module alone, such as
 *   `@ttsc/metro`'s fingerprint or a Vite dev server's module graph, takes them
 *   through {@link addWatchFile} or {@link addWatchFiles}.
 * - A build host, which watches files and snapshots them in a persistent cache,
 *   takes the project's record through {@link project}: a generation compiles
 *   the whole project, so a module's output is a function of the project's
 *   state and of nothing finer, and the record is that state as one file.
 *
 * @evidence contracts/common.md#principled-implementation Optional module callbacks and project registration represent the host's dependency models; explicit delivery lifecycle and actual cache withdrawal additionally distinguish a one-shot fresh-only answer from unsupported watching or unknown observation capability.
 * @evidence contracts/common.md#clear-and-simple-design Named callback signatures preserve function-property variance and leave registration policy with the host rather than introducing a second host abstraction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Hosts supply actual lifecycle and cache-withdrawal capabilities rather than guessed watch modes, no-op permission callbacks, bundler mutation or fabricated dependencies for an unknown input closure.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs distinguish module and project hosts, recovery batches, unwritable records and volatility; spaced member comments and separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Absolute native watch spellings and host-owned tool directories cross this explicit boundary; no OS name or fixed directory determines their capabilities.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscTransformHooks only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscTransformHooks only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscTransformHooks only declares a shape; it has no handle or retained
 *   state at runtime.
 */
export interface TtscTransformHooks {
  /**
   * Register the generation's inputs and this module's local inputs together.
   * Call `affected` with resolved native paths to check this module against
   * the current contents of the set. Return false for flat registration.
   *
   * @evidence contracts/common.md#principled-implementation The four arguments bind the predicate to this delivery as in v0.41.2 (samchon/ttsc#3508).
   * @evidence contracts/common.md#clear-and-simple-design Hosts need only supply the changed paths for this module.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refusal retains the per-module handoff.
   * @evidence contracts/common.md#meaningful-documentation The comment specifies the path set and refusal.
   * @evidence contracts/portability.md#os-neutral-implementation Changes use the native spellings registered with the host.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The host implements registration.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host owns grouping.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature retains no data.
   */
  watchGeneration?: (
    owner: string,
    inputs: readonly TtscWatchInput[],
    local: readonly TtscWatchInput[],
    affected: (changed: ReadonlySet<string>) => boolean,
  ) => boolean;

  /**
   * Join a shared compiler generation with this module's routing and membership
   * inputs. `owner` names the generation and `project` the project it compiled,
   * which its later generations share. The callback can use `affected` to
   * decide if changed paths reach a module of the generation. Supply one
   * immutable set per change. This internal registration takes precedence
   * over `watchGeneration`. Returning false requests flat registration.
   *
   * @evidence contracts/common.md#principled-implementation The callback receives the generation owner, its project and its input set, the module's input set, and the generation's invalidation predicate over its modules.
   * @evidence contracts/common.md#clear-and-simple-design The callback separates group registration from module dependency selection and reports whether it accepted the handoff.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refusal keeps the flat dependency handoff. Joining a group still supplies module-local inputs and the affected predicate.
   * @evidence contracts/common.md#meaningful-documentation The comment explains the two input sets, the predicate and the return value.
   * @evidence contracts/portability.md#os-neutral-implementation Both input sets carry native watch spellings, and the predicate receives native spellings reported by the observer.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration supplies a callback shape. Its implementation owns registration costs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The host decides whether its generation registrations can be shared.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains no input set or native watcher.
   */
  [WATCH_PROJECT_GENERATION]?: (
    owner: string,
    project: string,
    inputs: readonly TtscWatchInput[],
    local: readonly TtscWatchInput[],
    affected: (file: string, changed: ReadonlySet<string>) => boolean,
  ) => boolean;

  /**
   * Native config already selected by the host for this delivered module.
   *
   * A host that freezes routing and its discovery inputs in one transaction
   * supplies that config here and retains those inputs in its watch channel.
   * Startup entries select their own projects from the user's
   * `options.project`, independently of another module's discovered route.
   */
  projectSelection?: string;

  /**
   * Invoked once per absolute watch-input path derived for the transformed file
   * `F`: the plugin-reported `dependencies[F]` list unioned with the host-owned
   * reference graph's contribution — the reachability closure of `graph.edges`
   * from `F`, the `graph.globals` files, the `graph.configs` chain, importer
   * `graph.candidates`, and universal `graph.resolutionInputs`, together with
   * the universal host inputs and plugin source directories. For a file the
   * envelope declared `dependenciesComplete` without also declaring it
   * volatile, the reachability closure and `graph.globals` are dropped;
   * `dependencies[F]`, importer `graph.candidates`, `graph.resolutionInputs`,
   * the universal host inputs, the plugin source directories and the universal
   * `graph.configs` chain remain. See `selectWatchInputs` for the exact
   * derivation.
   */
  addWatchFile?: TtscAddWatchFile;

  /**
   * Batched form of {@link addWatchFile}. For a flat delivery, this callback
   * receives one batch in place of individual calls to `addWatchFile`. `failed`
   * marks a recovery batch: a failed compiler can omit inputs from its previous
   * successful result, so replacing hosts should retain those spellings until
   * the next successful delivery. The third argument carries the generation's
   * environment reads for hosts that include non-file inputs in their
   * persistent keys. The fourth argument is the compiler environment digest
   * when a plugin did not declare all of its reads.
   */
  addWatchFiles?: TtscAddWatchFiles;

  /**
   * Receives each text the transform reports to the user without failing the
   * module: compile warnings, a module outside the program, an alias that was
   * not forwarded. Each text ends with a newline. Left unset, they go to
   * stderr.
   *
   * @evidence contracts/common.md#principled-implementation One text per report reaches the host that owns the user's terminal.
   * @evidence contracts/common.md#clear-and-simple-design One callback takes finished text, so the host formats nothing.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A host receives its own reports without replacing the process's stderr.
   * @evidence contracts/common.md#meaningful-documentation The comment names the reported texts, their newline and the default.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The callback receives text and performs no native operation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The declaration has no computation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each report is delivered once and leaves no work to reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The declaration retains no text.
   */
  notice?: (text: string) => void;

  /** Accept shared, immutable generation inputs across module deliveries. */
  reuseWatchInputs?: true;

  /**
   * Whether the batch of {@link addWatchFile} or {@link addWatchFiles} also
   * carries the project's root-file membership: one input for the project root,
   * of kind `membership` (samchon/ttsc#1419), which a dev server's watcher
   * observes by walking the project again when a membership snapshot is
   * available. A build host's record ({@link project}) carries captured
   * membership or an explicit null when it is unavailable.
   *
   * With `true` the membership replaces any other registration of the project
   * root, because one watch answers for both. A host that compares evidence
   * instead of watching, as `@ttsc/metro` does, asks for `"apart"` and gets the
   * two side by side (samchon/ttsc#2921).
   */
  membership?: boolean | "apart";

  /**
   * Whether the delivered id is already a bare filesystem path, as esbuild, Bun
   * and a webpack-style loader context hand it (`args.path`, `resourcePath`),
   * with any query or hash held apart by the host. A `?` or `#` in such a path
   * belongs to a directory or file name, so the transform uses the id as it is.
   * Left unset, the id is a bundler module id (Vite, Rollup, webpack, Rspack,
   * Farm) whose query and hash suffix is stripped and whose host-wrapper
   * queries (`?raw`, `?url`) are left to the host.
   */
  exactPath?: boolean;

  /**
   * Actual delivery lifecycle reported by the adapter. False identifies a
   * one-shot execution; true identifies watching, and absence leaves it
   * unknown. Fresh output with unavailable observations requires false plus a
   * supported cache-withdrawal callback. When project.watching is supplied,
   * both declarations must agree for that admission.
   */
  watching?: boolean;

  /**
   * The compile store a session outside a worker pool keeps its generations in,
   * so the next process serves an unchanged project without a compile
   * (samchon/ttsc#2666). Only a watching session names one. Nobody waits for
   * its compile, so it is stored in the background. A one-shot build leaves it
   * unset: it would write each module for a process that may never come, and
   * parallel builds of one project would wait for each other's lock.
   */
  store?: string;

  /**
   * A build host's registration: the transform writes the project's record
   * below `toolDirectory` (`projectRecordFile`) to the generation's state and
   * hands it over once per delivery, with the generation's inputs for a
   * watching session's bridge (`registerProjectRecord`).
   */
  project?: {
    /** The directory generated under private storage by the built-in adapter. */
    [MANAGED_PROJECT_RECORDS]?: "toolDirectory" | "fallbackToolDirectory";
    /** Called once per delivery, failed deliveries included. */
    register: TtscRegisterWatchProject;

    /** The host's tool directory (`hostToolDirectory`), where the record lives. */
    toolDirectory: string;

    /**
     * Where the record lives when `toolDirectory` cannot be written
     * (`fallbackToolDirectory`, samchon/ttsc#1480), or `undefined` for a host
     * that accepts no record outside its root, or none this user can write.
     */
    fallbackToolDirectory?: string;

    /**
     * Whether the host watches this session. A successful delivery that can be
     * handed no record would be served from the host's watcher's silence after
     * a type-only edit, so it fails instead
     * (`TtscProjectRecordUnwritableError`); a host that cannot tell whether it
     * watches, esbuild, leaves this unset.
     */
    watching?: boolean;

    /**
     * Whether the session's bridge moves the signal of each module a change
     * reaches. Left unset, a delivery that writes a new state over the record
     * moves them (`restoredModules`).
     */
    signalsModules?: boolean;
  };

  /**
   * Invoked when the module's output depends on inputs no file-dependency
   * snapshot of the module represents: the plugin declared the transformed file
   * volatile (the envelope's `volatile` list), or the module was handed over
   * without a complete host-observation closure, or without the project's
   * record, which could not be written. An opaque cache can also opt in to this
   * callback for a generated workspace that must be resolved again. Adapters
   * should mark the module uncacheable where the bundler exposes that control
   * (e.g. a webpack loader context's `cacheable(false)`), or answer the
   * bundler's cache for it where the bundler asks instead (Rollup's
   * `shouldTransformCachedModule`, through the module's `meta`).
   */
  markVolatile?: TtscMarkVolatile;

  /** Use markVolatile for workspace replay when the host has no restore hook. */
  workspaceReplayUsesVolatility?: true;
}

/**
 * Receive one absolute watch spelling and its optional generation facts.
 *
 * @evidence contracts/common.md#principled-implementation The two parameters keep the host's lexical registration key separate from optional evidence used to validate that input.
 * @evidence contracts/common.md#clear-and-simple-design A named function type retains the original callback-property signature and optional evidence without method bivariance.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts This supported callback boundary supplies dependencies without replacing host methods or inventing observations.
 * @evidence contracts/common.md#meaningful-documentation Native prose describes spelling and optional facts; the owning member documents derivation, with a blank tag separator following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation The callback receives a native absolute spelling and generation-owned identity facts; it does not impose path case policy on the host.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscAddWatchFile only declares a shape; it has no computation at runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscAddWatchFile only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscAddWatchFile only declares a shape; it has no handle or retained
 *   state at runtime.
 */
export type TtscAddWatchFile = (
  file: string,
  evidence?: TtscWatchInputEvidence,
) => void;

/**
 * Receive a readonly input batch and its recorded environment reads. When a
 * plugin leaves reads undeclared, persistent caches must also compare the
 * fourth argument with the current compiler environment digest.
 *
 * @evidence contracts/common.md#principled-implementation The batch and optional failure flag express replacement versus recovery delivery; optional environment reads retain non-file inputs for persistent keys.
 * @evidence contracts/common.md#clear-and-simple-design A single named function signature preserves the optional flag and original function-property assignability.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Recovery is an explicit host contract rather than successful evidence manufactured for a failed compile.
 * @evidence contracts/common.md#meaningful-documentation Native prose and the owning member explain readonly batching and failed retention; separated tags follow documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation Native input spellings and filesystem identities remain in the documented input carrier without conversion to platform guesses.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscAddWatchFiles only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscAddWatchFiles only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscAddWatchFiles only declares a shape; it has no handle or retained
 *   state at runtime.
 */
export type TtscAddWatchFiles = (
  inputs: readonly TtscWatchInput[],
  failed?: boolean,
  environmentInputs?: Readonly<Record<string, string | null>>,
  wholeEnvironment?: string,
) => void;

/**
 * Hand a host the project record and its watching inputs for this delivery.
 *
 * @evidence contracts/common.md#principled-implementation The registration carrier supplies the record path, failure state and input snapshot callback needed by a project-based host.
 * @evidence contracts/common.md#clear-and-simple-design A named callback signature preserves the nested property contract without adding a runtime wrapper or changing method variance.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Registration uses the supported host callback rather than patching its watcher or cache internals.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the delivery role and the registration type documents the payload, with separated tags following documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation The payload carries the record's actual native path; the host selects its writable location through the existing project boundary.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscRegisterWatchProject only declares a shape; it has no computation at
 *   runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscRegisterWatchProject only declares a shape; it has no work to reuse
 *   at runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscRegisterWatchProject only declares a shape; it has no handle or
 *   retained state at runtime.
 */
export type TtscRegisterWatchProject = (
  registration: TtscProjectRegistration,
) => void;

/**
 * Mark the delivered module uncacheable when file dependencies cannot cover it.
 *
 * @evidence contracts/common.md#principled-implementation A no-argument notification expresses the current delivery's volatility without pretending that a synthetic file captures non-file dependencies.
 * @evidence contracts/common.md#clear-and-simple-design The named callback retains the existing function-property signature and leaves each bundler's cache control with its adapter.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The supported notification exposes uncertainty instead of forcing a cache hit through hidden host mutation.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the uncacheable effect and the owning member explains its triggers; separated tags follow documentation guidance.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation This no-argument cache-control notification carries no native filesystem or process representation.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   TtscMarkVolatile only declares a shape; it has no computation at runtime.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   TtscMarkVolatile only declares a shape; it has no work to reuse at
 *   runtime.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   TtscMarkVolatile only declares a shape; it has no handle or retained
 *   state at runtime.
 */
export type TtscMarkVolatile = () => void;
