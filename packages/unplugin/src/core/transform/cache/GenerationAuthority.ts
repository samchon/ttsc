import type { TtscCachedProjectTransform } from "./TtscCachedProjectTransform";

/**
 * Explicit delivery and reuse authority of one cached project generation.
 *
 * Replaces ad-hoc combinations of `projectSnapshotComplete`,
 * `freshDeliveryOnly`, `passDeliveryOnly`, and `snapshotDeliveryOnly` with one
 * exhaustive discriminated union so every consumer agrees on what a generation
 * may spill, retain as predecessor, persist, or share across deliveries.
 *
 * - `reusable`: complete, proven snapshot eligible for spilling, cross-pass
 *   reuse, predecessor retention, narrow persistent validation, and host
 *   records.
 * - `incomplete`: partial or unproven generation requiring full snapshot checks
 *   and ineligible for spilling or predecessor retention.
 * - `fresh-pass`: coherent local success admitted without full observer proof,
 *   permitted to share first deliveries inside its exact nonwatching pass with
 *   host cache withdrawal, never spilled or persisted.
 * - `fresh-single`: incomplete observation limited to one nonwatching delivery,
 *   evicted immediately and never shared, spilled, or persisted.
 * - `snapshot-pass`: captured native snapshot permitted to share first deliveries
 *   only in its original explicit pass, never spilled or persisted.
 * - `snapshot-single`: captured native snapshot outside an explicit pass, never
 *   shared, spilled, or persisted.
 *
 * @evidence contracts/common.md#principled-implementation Classifies every generation into one explicit authority state rather than letting callers independently combine correlated optional booleans.
 * @evidence contracts/common.md#clear-and-simple-design One six-variant union and small helper predicates replace scattered multi-flag conditionals across spill, predecessor, proof, validation, delivery and watch-notification owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Incomplete, fresh-only, and snapshot-only variants never escalate to reusable authority or bypass pass/nonwatching requirements.
 * @evidence contracts/common.md#meaningful-documentation Lists all six variants and their exact reuse, spill, and eviction boundaries.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure state classification without platform dependencies.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Constant-time flag classification.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure classification over generation state.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns shared immutable singleton variant objects and retains nothing.
 */
export type GenerationAuthority =
  | { readonly kind: "reusable" }
  | { readonly kind: "incomplete" }
  | { readonly kind: "fresh-pass" }
  | { readonly kind: "fresh-single" }
  | { readonly kind: "snapshot-pass" }
  | { readonly kind: "snapshot-single" };

export namespace GenerationAuthority {
  export const REUSABLE: GenerationAuthority = Object.freeze({
    kind: "reusable",
  });
  export const INCOMPLETE: GenerationAuthority = Object.freeze({
    kind: "incomplete",
  });
  export const FRESH_PASS: GenerationAuthority = Object.freeze({
    kind: "fresh-pass",
  });
  export const FRESH_SINGLE: GenerationAuthority = Object.freeze({
    kind: "fresh-single",
  });
  export const SNAPSHOT_PASS: GenerationAuthority = Object.freeze({
    kind: "snapshot-pass",
  });
  export const SNAPSHOT_SINGLE: GenerationAuthority = Object.freeze({
    kind: "snapshot-single",
  });

  /**
   * Classify the effective authority of `cached`.
   *
   * @evidence contracts/common.md#principled-implementation Maps the four generation authority flags onto one exhaustive six-variant discriminated union in strict precedence order.
   * @evidence contracts/common.md#clear-and-simple-design Single classification entry point eliminates divergent flag combinations across consumers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Snapshot-only and fresh-only flags always take precedence over reusable snapshot completion.
   * @evidence contracts/common.md#meaningful-documentation Summary and namespace prose document all six variants and their rules.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure boolean flag inspection without platform logic.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time branch check returning frozen singleton objects.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses frozen singleton variant descriptors with zero allocation.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns shared immutable singletons and retains no per-generation state.
   */
  export function of(
    cached: Pick<
      TtscCachedProjectTransform,
      | "freshDeliveryOnly"
      | "passDeliveryOnly"
      | "projectSnapshotComplete"
      | "snapshotDeliveryOnly"
    >,
  ): GenerationAuthority {
    if (cached.snapshotDeliveryOnly === true)
      return cached.passDeliveryOnly === true ? SNAPSHOT_PASS : SNAPSHOT_SINGLE;
    if (cached.freshDeliveryOnly === true)
      return cached.passDeliveryOnly === true ? FRESH_PASS : FRESH_SINGLE;
    if (cached.projectSnapshotComplete === true) return REUSABLE;
    return INCOMPLETE;
  }

  /**
   * Whether `cached` is fully proven and eligible for spill, predecessor, or
   * persistent reuse.
   *
   * @evidence contracts/common.md#principled-implementation Returns true only when `of(cached)` classifies the generation as `reusable`.
   * @evidence contracts/common.md#clear-and-simple-design Named predicate over `GenerationAuthority.of`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Incomplete, fresh-only, and snapshot-only generations never pass.
   * @evidence contracts/common.md#meaningful-documentation States exact eligibility boundaries.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure variant check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time classification and string equality.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over current generation flags.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isReusable(cached: TtscCachedProjectTransform): boolean {
    return of(cached).kind === "reusable";
  }

  /**
   * Whether `cached` may share first deliveries within its current explicit
   * pass.
   *
   * @evidence contracts/common.md#principled-implementation Admits only `reusable`, `fresh-pass`, and `snapshot-pass` variants for pass-scoped first-delivery sharing.
   * @evidence contracts/common.md#clear-and-simple-design Named predicate over `GenerationAuthority.of`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Single-delivery and incomplete generations are refused.
   * @evidence contracts/common.md#meaningful-documentation States exact pass-sharing scope.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure variant check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time variant comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over current generation flags.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function canSharePass(cached: TtscCachedProjectTransform): boolean {
    const kind = of(cached).kind;
    return (
      kind === "reusable" || kind === "fresh-pass" || kind === "snapshot-pass"
    );
  }

  /**
   * Whether `cached` is a fresh-only local result (`fresh-pass` or
   * `fresh-single`).
   *
   * @evidence contracts/common.md#principled-implementation Distinguishes local fresh-only generations from reusable, incomplete, and snapshot-only authorities.
   * @evidence contracts/common.md#clear-and-simple-design Named predicate over `GenerationAuthority.of`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never conflates fresh-only results with reusable or snapshot-only generations.
   * @evidence contracts/common.md#meaningful-documentation Names both matching fresh-only variants.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure variant check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time variant comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over current generation flags.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isFreshOnly(cached: TtscCachedProjectTransform): boolean {
    const kind = of(cached).kind;
    return kind === "fresh-pass" || kind === "fresh-single";
  }

  /**
   * Whether `cached` is a captured native snapshot (`snapshot-pass` or
   * `snapshot-single`).
   *
   * @evidence contracts/common.md#principled-implementation Distinguishes snapshot-only authorities from reusable, incomplete, and fresh-only generations.
   * @evidence contracts/common.md#clear-and-simple-design Named predicate over `GenerationAuthority.of`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never treats snapshot-only captures as reusable generations.
   * @evidence contracts/common.md#meaningful-documentation Names both matching snapshot-only variants.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure variant check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time variant comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over current generation flags.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isSnapshotOnly(cached: TtscCachedProjectTransform): boolean {
    const kind = of(cached).kind;
    return kind === "snapshot-pass" || kind === "snapshot-single";
  }

  /**
   * Whether any delivery error must evict `cached` instead of leaving a
   * transient owner behind.
   *
   * @evidence contracts/common.md#principled-implementation Returns true for every fresh-only and snapshot-only variant so transient owners cannot linger after a delivery error.
   * @evidence contracts/common.md#clear-and-simple-design Named predicate over `GenerationAuthority.of`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never leaves transient generations retained after delivery refusal.
   * @evidence contracts/common.md#meaningful-documentation Explains eviction policy on delivery errors.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure variant check.
   * @evidence contracts/performance.md#efficient-algorithms Constant-time variant comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Pure predicate over current generation flags.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  export function isTransientDelivery(
    cached: TtscCachedProjectTransform,
  ): boolean {
    const kind = of(cached).kind;
    return kind !== "reusable" && kind !== "incomplete";
  }
}
