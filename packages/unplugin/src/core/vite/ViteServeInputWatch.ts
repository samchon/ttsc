import type { TtscTransformHooks } from "../transform/watch/TtscTransformHooks";
import type { TtscWatchInput } from "../transform/watch/TtscWatchInput";
import type { WATCH_PROJECT_GENERATION } from "../transform/watch/WATCH_PROJECT_GENERATION";
import type { ViteDevServerLike } from "./ViteDevServerLike";

/**
 * Register serve-time compiler inputs separately from runtime import edges.
 *
 * @evidence contracts/common.md#principled-implementation
 *   Attach, sequence capture, per-importer replacement and disposal express
 *   compiler-input ownership separately from Vite's executable import graph.
 * @evidence contracts/common.md#clear-and-simple-design
 *   One lifecycle boundary hides observer implementation while preserving the
 *   importer identity and capture token the caller must supply.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   The interface does not invent runtime imports to force compiler assets into
 *   Vite's watcher; reload policy remains with the attached server.
 * @evidence contracts/common.md#meaningful-documentation
 *   Spaced native member comments explain recovery inputs, sequence meaning
 *   and overlapping-restart ownership per documentation guidance.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   The server supplies a native root and declared polling capability; importer
 *   and input registrations carry filesystem spellings and observed identity.
 *   Capture sequences describe observer events, not native wall-clock ordering.
 * @evidenceExclude contracts/performance.md#efficient-algorithms
 *   The boundary selects no input index, comparison or graph traversal;
 *   createInputObserver and the Vite routing operations own those costs.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work
 *   Registration and sequence members expose ownership/proof inputs without
 *   implementing sharing; createViteServeInputWatch owns the shared observer.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
 *   This carrier does not acquire native handles or store registrations;
 *   its observer implementation owns release and retained restart association.
 */
export interface ViteServeInputWatch {
  /**
   * Join an observed generation while keeping this importer's local inputs.
   * `startedAt` is the capture token for replaying changes before registration.
   * The first importer of a generation brings along those of the project's
   * earlier generations that the generation proves current. Returning false
   * leaves registration with the per-importer path.
   *
   * @evidence contracts/common.md#principled-implementation The method joins a generation input set under the importer's capture token while preserving its local inputs and the generation's affected predicate.
   * @evidence contracts/common.md#clear-and-simple-design One method transports the same grouped registration defined by the transform hook and adds Vite's importer and sequence.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Refusal leaves the existing per-importer registration available. The grouped shape requires the exact dependency predicate for a module.
   * @evidence contracts/common.md#meaningful-documentation The comment identifies the capture token, preserved inputs and return value.
   * @evidence contracts/portability.md#os-neutral-implementation The importer and input spellings are native paths. The sequence expresses observer ordering rather than a native timestamp.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The signature specifies the handoff. The observer implementation owns its costs.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The observer implementation owns generation registration reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The signature retains no group state or resources. The observer owns their lifetime.
   */
  replaceGeneration?(
    importer: string,
    startedAt: number,
    ...registration: Parameters<
      NonNullable<TtscTransformHooks[typeof WATCH_PROJECT_GENERATION]>
    >
  ): boolean;

  /**
   * Bind the dev server whose graphs are invalidated. A watching server opens
   * the pinned project-root scope; null watching releases prior registrations
   * and notification resources instead.
   *
   * @evidence contracts/common.md#principled-implementation
   *   The supplied server defines the graph recipient and configured root for
   *   compiler observation; binding occurs before module registrations use it.
   *   Null watching withdraws notification ownership and cannot register inputs.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One attach transition keeps server association and project scope together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Binding a structural host uses the adapter-owned observer, not patched Vite hooks.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose states both effects, with a blank separator before tags
   *   and member spacing following documentation guidance.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   The structural server carries a native configured root, or the adapter
   *   uses native cwd; its watch option declares polling rather than proving
   *   native notification coverage or a filesystem case policy.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   Only the signature of attach is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Only the signature of attach is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Only the signature of attach is declared here; the cost belongs to its
   *   implementation.
   */
  attach(server: ViteDevServerLike): void;

  /**
   * The current change sequence, taken before a compile so registration can
   * tell what changed during it.
   *
   * @evidence contracts/common.md#principled-implementation
   *   A monotonic change-sequence token relates later registration to events
   *   since capture rather than accepting a stale delivery as an event response.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One scalar token exposes the needed observation boundary without event internals.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The token records real observer state, not a fabricated quiet-watcher verdict.
   * @evidence contracts/common.md#meaningful-documentation
   *   The method states when to take the token and why, following native paragraph
   *   and tag separation guidance.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   Only the signature of begin is declared here; the platform behaviour
   *   belongs to its implementation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   Only the signature of begin is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Only the signature of begin is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Only the signature of begin is declared here; the cost belongs to its
   *   implementation.
   */
  begin(): number;

  /**
   * Clear observer registrations and timers and attempt to close its scopes and
   * poller; individual close failures are suppressed. The attached server and
   * opened root are kept so an overlapping restart can register again.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Promise completion represents cleared observer ownership, not proof that
   *   every native handle closed. Server identity and the opened root remain
   *   available for a replacement container's overlapping restart.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One operation exposes release without requiring callers to enumerate handles.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Server retention supports a real restart lifecycle rather than skipping teardown.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose identifies released resources and retained association, with
   *   member/tag spacing following the documentation skill.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation
   *   Only the signature of dispose is declared here; the platform behaviour
   *   belongs to its implementation.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   Only the signature of dispose is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Only the signature of dispose is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Only the signature of dispose is declared here; the cost belongs to its
   *   implementation.
   */
  dispose(): Promise<void>;

  /**
   * Release every compiler input owned by one removed source module.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Importer identity selects that owner's registrations while other importers
   *   can retain shared subscriptions to the same input.
   * @evidence contracts/common.md#clear-and-simple-design
   *   Removal stays expressed in source-module terms rather than watcher handles.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   The operation releases owned subscriptions without changing Vite internals.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose states the ownership boundary and uses the documentation
   *   skill's blank tag/member separators.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Importer is a source-module filesystem spelling, resolved with native
   *   path grammar by the observer; it is not a Vite query-bearing URL or
   *   proof that alternate native spellings identify separate owners.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   Only the signature of forget is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Only the signature of forget is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Only the signature of forget is declared here; the cost belongs to its
   *   implementation.
   */
  forget(importer: string): void;

  /**
   * Replace one importer's compiler inputs with a delivery's, keeping a failed
   * delivery's previous spellings for recovery.
   *
   * @evidence contracts/common.md#principled-implementation
   *   Importer and input evidence define registration ownership; failed delivery
   *   retains recovery spellings and startedAt relates evidence to observer events.
   * @evidence contracts/common.md#clear-and-simple-design
   *   One replacement boundary groups a delivery's inputs and capture token.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts
   *   Retaining failed inputs supports retry after real changes, not a forced
   *   successful transform or a synthetic runtime dependency.
   * @evidence contracts/common.md#meaningful-documentation
   *   Native prose explains replacement/recovery and the neighboring token method
   *   supplies sequence meaning, with tag/member spacing per documentation guidance.
   * @evidence contracts/portability.md#os-neutral-implementation
   *   Importer and TtscWatchInput files carry native filesystem spellings;
   *   input evidence carries the observed identity and condition. The scalar
   *   capture sequence is not a native timestamp or notification guarantee.
   * @evidenceExclude contracts/performance.md#efficient-algorithms
   *   Only the signature of replace is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work
   *   Only the signature of replace is declared here; the cost belongs to its
   *   implementation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources
   *   Only the signature of replace is declared here; the cost belongs to its
   *   implementation.
   */
  replace(
    importer: string,
    inputs: readonly TtscWatchInput[],
    failed?: boolean,
    startedAt?: number,
  ): void;
}
