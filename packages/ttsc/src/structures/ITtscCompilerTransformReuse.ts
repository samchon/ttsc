import type { ITtscCompilerTransformation } from "./ITtscCompilerTransformation";

/**
 * What a caller of `TtscCompiler.transformAsync` already holds, so a resident
 * transform host can answer with only what changed.
 *
 * The certificate says which files changed since {@link previous} was made. A
 * host that no longer holds that answer, or whose Program cannot follow the
 * certificate, transforms the project again, and the result is the same; only
 * the work differs. The host trusts a complete certificate for files it does
 * not list, so set {@link complete} only when {@link changed} lists every change
 * since {@link previous}.
 *
 * @evidence contracts/common.md#principled-implementation The certificate lets the host skip work only after its own proof; the merged result is the one-shot result.
 * @evidence contracts/common.md#clear-and-simple-design One record carries the held result and the change certificate.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An incomplete or invalidating certificate makes the host transform the project again.
 * @evidence contracts/common.md#meaningful-documentation Each member states what the caller promises with it.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation A record performs no operation; paths keep the caller's spelling.
 * @evidenceExclude contracts/performance.md#efficient-algorithms A record runs no algorithm.
 * @evidence contracts/performance.md#reuse-equivalent-work The held result stands for every file the host leaves out of its answer.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The caller owns the held result; the compiler keeps what it needs from it in a weak map, and a lease lasts until its owner is released.
 */
export interface ITtscCompilerTransformReuse {
  /**
   * A result an earlier `transformAsync` returned. Its `typescript`,
   * `sourceMaps` and `dependencies` records are what the next answer joins to,
   * so they must still hold what was returned. An entry may have become a
   * getter that returns the same value, which the joined result keeps without
   * calling it. A caller that holds no result yet, such as a watch at its first
   * compile, leaves it out and can still take the {@link lease}.
   */
  previous?: ITtscCompilerTransformation;

  /** The host generation published with an adopted previous result. */
  programGeneration?: string;

  /** Files whose content changed since {@link previous}. */
  changed?: readonly string[];

  /**
   * Whether {@link changed} lists every change since {@link previous}, with no
   * file added, removed or renamed and no configuration changed.
   */
  complete?: boolean;

  /** Whether the project changed in a way the certificate cannot describe. */
  invalidate?: boolean;

  /**
   * The owner that keeps the resident hosts this call reaches past their idle
   * time, for a caller that will edit again such as a bundler's watch. The
   * lease lasts until `TtscCompiler.release(owner)`.
   */
  lease?: object;
}
