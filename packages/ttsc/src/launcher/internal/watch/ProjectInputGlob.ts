import path from "node:path";

import type { ProjectInputPathIdentityContext } from "../../../internal/pathIdentity/ProjectInputPathIdentityContext";
import { isProjectInputPathIdentityWithin } from "../../../internal/pathIdentity/isProjectInputPathIdentityWithin";
import { literalGlobRoot } from "./literalGlobRoot";
import { matchesGlobSegment } from "./matchesGlobSegment";

/**
 * Pure compiled project-input glob matcher and directory-descent pruner
 * extracted from `WatchTopology`.
 *
 * Compiles each project-input glob once against its literal root and observed
 * case sensitivity, supports case-sensitive, case-insensitive, and unknown
 * case-policy matching (admitting either interpretation when policy is unproven
 * so no declared input can be missed), and provides directory-prefix pruning
 * for incremental directory walks.
 *
 * @evidence contracts/common.md#principled-implementation Compiles glob segments once with explicit case-sensitive, case-insensitive and unknown-policy branches so unproven case policies never hide declared inputs.
 * @evidence contracts/common.md#clear-and-simple-design Isolates pure glob compilation, relative/absolute matching and directory-descent pruning into one testable module.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Uses memoized DP for `**` globstars to prevent exponential backtracking rather than compiling untrusted regexes.
 * @evidence contracts/common.md#meaningful-documentation Native prose states compilation, unknown-case admission and directory pruning.
 * @evidence contracts/portability.md#os-neutral-implementation Splits paths using native `path.relative`/`path.sep` and checks root containment via `isProjectInputPathIdentityWithin`.
 * @evidence contracts/performance.md#efficient-algorithms Linear matching for non-globstar patterns and O(P * C) memoized matching for `**` patterns, with O(1) literal-segment comparisons.
 * @evidence contracts/performance.md#reuse-equivalent-work Compiles each glob pattern once into reusable segment descriptors shared across every candidate match and directory walk.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Pure data structures owned by the calling topology.
 */
export namespace ProjectInputGlob {
  /**
   * One compiled segment of a project-input glob pattern.
   *
   * @evidence contracts/common.md#principled-implementation Discriminates globstar (`**`), exact literal and wildcard segment kinds.
   * @evidence contracts/common.md#clear-and-simple-design Three-variant discriminated union.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Type alias only.
   * @evidence contracts/common.md#meaningful-documentation Names segment kinds.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Type alias only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Type alias only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Type alias only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Type alias only.
   */
  export type CompiledGlobSegment =
    | { readonly kind: "globstar" }
    | { readonly kind: "literal"; readonly value: string }
    | { readonly kind: "pattern"; readonly pattern: string };

  /**
   * Precompiled representation of one project-input glob pattern.
   *
   * @evidence contracts/common.md#principled-implementation Stores root identity, observed case sensitivity and pre-split segment lists.
   * @evidence contracts/common.md#clear-and-simple-design Immutable descriptor created once by `compile`.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts Interface only.
   * @evidence contracts/common.md#meaningful-documentation Names root and sensitivity fields.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Interface only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Interface only.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Interface only.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Interface only.
   */
  export interface CompiledProjectInputGlob {
    readonly caseInsensitive?: readonly CompiledGlobSegment[];
    readonly caseSensitive?: readonly CompiledGlobSegment[];
    readonly hasGlobstar: boolean;
    readonly rootKey: string;
    readonly rootPath: string;
    readonly sensitive: boolean | undefined;
  }

  /**
   * Compile one absolute project-input glob pattern under `identities`.
   *
   * @evidence contracts/common.md#principled-implementation Resolves literal root and case sensitivity once so subsequent matches avoid repeated root/case queries.
   * @evidence contracts/common.md#clear-and-simple-design Single pass splitting relative segments into `globstar`/`literal`/`pattern`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown sensitivity (`undefined`) retains both case-sensitive and case-insensitive segment tables.
   * @evidence contracts/common.md#meaningful-documentation States compilation against `identities`.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `identities.resolve`, `identities.caseSensitive` and native `path.relative`.
   * @evidence contracts/performance.md#efficient-algorithms Linear in pattern segment count.
   * @evidence contracts/performance.md#reuse-equivalent-work Pre-compiles segment metadata once for all later matches.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns one value object.
   */
  export function compile(
    pattern: string,
    identities: ProjectInputPathIdentityContext,
  ): CompiledProjectInputGlob {
    const root = identities.resolve(literalGlobRoot(pattern));
    const sensitive = identities.caseSensitive(root.path);
    const patternParts = path
      .relative(root.path, identities.resolve(pattern).path)
      .split(path.sep);
    const hasGlobstar = patternParts.includes("**");
    return {
      caseInsensitive:
        sensitive !== true
          ? patternParts.map((segment) => compileSegment(segment.toLowerCase()))
          : undefined,
      caseSensitive:
        sensitive !== false ? patternParts.map(compileSegment) : undefined,
      hasGlobstar,
      rootKey: root.key,
      rootPath: root.path,
      sensitive,
    };
  }

  /**
   * Test whether an already-resolved candidate path matches `compiled`.
   *
   * @evidence contracts/common.md#principled-implementation Gates on root identity containment before segment matching.
   * @evidence contracts/common.md#clear-and-simple-design Delegates segment matching to `matchesParts`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects paths outside `compiled.rootKey` immediately.
   * @evidence contracts/common.md#meaningful-documentation States resolved-candidate matching contract.
   * @evidence contracts/portability.md#os-neutral-implementation Uses `isProjectInputPathIdentityWithin` and `path.relative`.
   * @evidence contracts/performance.md#efficient-algorithms Early containment reject before splitting segments.
   * @evidence contracts/performance.md#reuse-equivalent-work Uses precompiled segments.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state.
   */
  export function matches(
    compiled: CompiledProjectInputGlob,
    candidate: { readonly key: string; readonly path: string },
  ): boolean {
    if (!isProjectInputPathIdentityWithin(compiled.rootKey, candidate.key))
      return false;
    const candidateParts = path
      .relative(compiled.rootPath, candidate.path)
      .split(path.sep);
    return matchesParts(compiled, candidateParts);
  }

  /**
   * Match pre-split relative segments against `compiled`.
   *
   * @evidence contracts/common.md#principled-implementation Admits either case-sensitive or case-insensitive match when case policy is unknown.
   * @evidence contracts/common.md#clear-and-simple-design Delegates to `matchParts` for each active sensitivity branch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never drops a potential match under unproven case sensitivity.
   * @evidence contracts/common.md#meaningful-documentation States relative segment matching.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure array matching.
   * @evidence contracts/performance.md#efficient-algorithms Avoids lowercasing candidate segments when case-sensitive already matched or when only case-sensitive is active.
   * @evidence contracts/performance.md#reuse-equivalent-work Uses precompiled segment descriptors.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state.
   */
  export function matchesParts(
    compiled: CompiledProjectInputGlob,
    candidateParts: readonly string[],
  ): boolean {
    if (
      compiled.caseSensitive !== undefined &&
      matchParts(compiled.caseSensitive, candidateParts, compiled.hasGlobstar)
    )
      return true;
    if (
      compiled.caseInsensitive !== undefined &&
      matchParts(
        compiled.caseInsensitive,
        candidateParts.map((segment) => segment.toLowerCase()),
        compiled.hasGlobstar,
      )
    )
      return true;
    return false;
  }

  /**
   * Decide whether any file strictly below `dirParts` (relative to the walk
   * root) can match `compiled` under `prefix`.
   *
   * @evidence contracts/common.md#principled-implementation Prunes directory subtrees only when neither prefix nor suffix segments can match any descendant.
   * @evidence contracts/common.md#clear-and-simple-design Splits prefix check from compiled suffix descent check.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Never prunes a subtree that could contain a match under either case interpretation when `rootSensitive` is `undefined`.
   * @evidence contracts/common.md#meaningful-documentation States directory-descent pruning contract.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure segment array check.
   * @evidence contracts/performance.md#efficient-algorithms Allows callers to skip entire non-matching directory subtrees during walk.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses precompiled glob and lowercased prefix segments.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state.
   */
  export function mayMatchBelow(
    compiled: CompiledProjectInputGlob,
    prefix: readonly string[],
    prefixLower: readonly string[] | undefined,
    rootSensitive: boolean | undefined,
    dirParts: readonly string[],
  ): boolean {
    if (dirParts.length <= prefix.length) {
      return prefixSegmentsMatch(
        prefix,
        prefixLower,
        rootSensitive,
        dirParts,
        dirParts.length,
      );
    }
    if (
      !prefixSegmentsMatch(
        prefix,
        prefixLower,
        rootSensitive,
        dirParts,
        prefix.length,
      )
    )
      return false;
    const subParts =
      prefix.length === 0 ? dirParts : dirParts.slice(prefix.length);
    if (
      compiled.caseSensitive !== undefined &&
      compiledGlobMayMatchBelow(compiled.caseSensitive, subParts)
    )
      return true;
    if (
      compiled.caseInsensitive !== undefined &&
      compiledGlobMayMatchBelow(
        compiled.caseInsensitive,
        subParts.map((segment) => segment.toLowerCase()),
      )
    )
      return true;
    return false;
  }

  /**
   * Match a walk-relative file segment list `fileParts` against `compiled`
   * rooted at `prefix`.
   *
   * @evidence contracts/common.md#principled-implementation Verifies prefix alignment before delegating suffix segments to `matchesParts`.
   * @evidence contracts/common.md#clear-and-simple-design Shares `prefixSegmentsMatch` with `mayMatchBelow`.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects files at or above `prefix` depth cleanly.
   * @evidence contracts/common.md#meaningful-documentation States relative walk-file matching.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Pure array comparison.
   * @evidence contracts/performance.md#efficient-algorithms Short-circuits on length or prefix mismatch before slicing.
   * @evidence contracts/performance.md#reuse-equivalent-work Reuses precompiled glob and prefix arrays.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No retained state.
   */
  export function matchesRelative(
    compiled: CompiledProjectInputGlob,
    prefix: readonly string[],
    prefixLower: readonly string[] | undefined,
    rootSensitive: boolean | undefined,
    fileParts: readonly string[],
  ): boolean {
    if (fileParts.length <= prefix.length) return false;
    if (
      !prefixSegmentsMatch(
        prefix,
        prefixLower,
        rootSensitive,
        fileParts,
        prefix.length,
      )
    )
      return false;
    const subParts =
      prefix.length === 0 ? fileParts : fileParts.slice(prefix.length);
    return matchesParts(compiled, subParts);
  }
}

function prefixSegmentsMatch(
  prefix: readonly string[],
  prefixLower: readonly string[] | undefined,
  rootSensitive: boolean | undefined,
  parts: readonly string[],
  length: number,
): boolean {
  if (length === 0) return true;
  if (rootSensitive !== false) {
    let exact = true;
    for (let index = 0; index < length; index++) {
      if (prefix[index] !== parts[index]) {
        exact = false;
        break;
      }
    }
    if (exact) return true;
  }
  if (prefixLower !== undefined) {
    for (let index = 0; index < length; index++) {
      if (prefixLower[index] !== parts[index]!.toLowerCase()) return false;
    }
    return true;
  }
  return false;
}

function compiledGlobMayMatchBelow(
  pattern: readonly ProjectInputGlob.CompiledGlobSegment[],
  dirParts: readonly string[],
): boolean {
  const visit = (patternIndex: number, dirIndex: number): boolean => {
    if (dirIndex === dirParts.length) return patternIndex < pattern.length;
    if (patternIndex === pattern.length) return false;
    const segment = pattern[patternIndex]!;
    if (segment.kind === "globstar") return true;
    return (
      matchSegment(segment, dirParts[dirIndex]!) &&
      visit(patternIndex + 1, dirIndex + 1)
    );
  };
  return visit(0, 0);
}

function matchParts(
  pattern: readonly ProjectInputGlob.CompiledGlobSegment[],
  candidate: readonly string[],
  hasGlobstar: boolean,
): boolean {
  if (!hasGlobstar) {
    if (pattern.length !== candidate.length) return false;
    for (let index = 0; index < pattern.length; index++) {
      const segment = pattern[index]!;
      if (
        segment.kind !== "globstar" &&
        !matchSegment(segment, candidate[index]!)
      )
        return false;
    }
    return true;
  }
  const stride = candidate.length + 1;
  const memo = new Map<number, boolean>();
  const visit = (patternIndex: number, candidateIndex: number): boolean => {
    const key = patternIndex * stride + candidateIndex;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let matched: boolean;
    if (patternIndex === pattern.length) {
      matched = candidateIndex === candidate.length;
    } else {
      const segment = pattern[patternIndex]!;
      if (segment.kind === "globstar") {
        matched =
          visit(patternIndex + 1, candidateIndex) ||
          (candidateIndex !== candidate.length &&
            visit(patternIndex, candidateIndex + 1));
      } else {
        matched =
          candidateIndex !== candidate.length &&
          matchSegment(segment, candidate[candidateIndex]!) &&
          visit(patternIndex + 1, candidateIndex + 1);
      }
    }
    memo.set(key, matched);
    return matched;
  };
  return visit(0, 0);
}

function compileSegment(pattern: string): ProjectInputGlob.CompiledGlobSegment {
  if (pattern === "**") return { kind: "globstar" };
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return { kind: "literal", value: pattern };
  }
  return { kind: "pattern", pattern };
}

function matchSegment(
  segment: Exclude<ProjectInputGlob.CompiledGlobSegment, { kind: "globstar" }>,
  candidate: string,
): boolean {
  return segment.kind === "literal"
    ? segment.value === candidate
    : matchesGlobSegment(segment.pattern, candidate);
}
