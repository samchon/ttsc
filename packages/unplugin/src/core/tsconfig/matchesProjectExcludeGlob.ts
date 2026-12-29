import type { IRootPattern } from "./IRootPattern";
import type { ITtscProjectMembershipPolicy } from "./ITtscProjectMembershipPolicy";
import { compile } from "./compile";
import { matches } from "./matches";
import { policyUsesCaseSensitiveFileNames } from "./policyUsesCaseSensitiveFileNames";
import { rootSpellings } from "./rootSpellings";

const compiled = new WeakMap<
  ITtscProjectMembershipPolicy,
  Map<NodeJS.Platform, IRootPattern[]>
>();

/**
 * Whether an `exclude` entry with a wildcard takes a file out of a project.
 *
 * The entry holds for a file it matches and for every file below a directory it
 * matches, as in TypeScript-Go. It says nothing about a `files` entry, which
 * the caller settles. Entries without a wildcard are directories of the policy
 * (`insideExcludedProjectDirectory`).
 *
 * @param platform The grammar of the paths, which a foreign filesystem view
 *   states for itself.
 * @evidence contracts/common.md#principled-implementation
 *   The compiler's own `exclude` grammar and case rule decide, so a file belongs
 *   to the project whose program really has it as a root.
 * @evidence contracts/common.md#clear-and-simple-design
 *   Compilation, component matching and root spellings are the ones the root
 *   specs use; this function only selects the exclude entries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No suffix such as `.spec.ts` is known here; every answer comes from the
 *   configured entries.
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose states the reach of an entry and the two questions that others
 *   answer.
 * @evidence contracts/portability.md#os-neutral-implementation
 *   Paths compare by slash-normalized components of the given platform's grammar
 *   under the compiler's case rule, for each observed spelling of the project
 *   root.
 * @evidence contracts/performance.md#efficient-algorithms
 *   A policy without such an entry costs one property test. Otherwise one file
 *   costs its components times those of the entries, without enumerating paths.
 * @evidence contracts/performance.md#reuse-equivalent-work
 *   One immutable policy compiles its entries once per platform for every file
 *   it is asked about; an edited config supplies another policy.
 * @evidence contracts/performance.md#bound-retention-and-release-resources
 *   The WeakMap holds the patterns only while a caller holds the policy.
 */
export function matchesProjectExcludeGlob(
  file: string,
  policy: ITtscProjectMembershipPolicy,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const specs = policy.rootFileSpecs?.exclude;
  if (specs === undefined || specs.length === 0) return false;
  let byPlatform = compiled.get(policy);
  if (byPlatform === undefined) {
    byPlatform = new Map();
    compiled.set(policy, byPlatform);
  }
  let patterns = byPlatform.get(platform);
  if (patterns === undefined) {
    const caseSensitive = policyUsesCaseSensitiveFileNames(policy);
    patterns = specs.map(
      (spec) => compile(spec, false, caseSensitive, platform, true)!,
    );
    byPlatform.set(platform, patterns);
  }
  const candidates = patterns;
  return rootSpellings(
    file,
    policy,
    candidates[0]!.caseSensitive,
    platform,
  ).some((spelling) => {
    const parts = spelling.replace(/\\/g, "/").split("/");
    return candidates.some((pattern) => matches(parts, pattern, false));
  });
}
