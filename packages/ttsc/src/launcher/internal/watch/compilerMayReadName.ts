import path from "node:path";

import { ProjectInputWatchRules } from "./ProjectInputWatchRules";

/**
 * Whether the compiler may read a file of this name, so that its appearance can
 * move a project's membership.
 *
 * The compiler admits a root or a resolution only for a source, declaration,
 * JavaScript or JSON name (`package.json` and configs included), or for an
 * extension a content mapper admits, which a current member shows once its
 * first file was listed. Membership grows through module resolution as well as
 * through `include`, so the name alone decides: a JSON file an import names, a
 * source outside every include base or a package's declarations all count.
 *
 * @param location The file's path; only its name is read.
 * @param memberExtension Whether a current member has this lower-case
 *   extension.
 * @param mapped Suffixes the configured content mappers admit, in lower case.
 * @returns Whether a file of this name may join the Program.
 * @evidence contracts/common.md#principled-implementation The names follow every way the compiler admits a file, roots and resolutions alike, and a mapper's admission shows through a member.
 * @evidence contracts/common.md#clear-and-simple-design One rule serves a named watch event, a created directory and a registration's inspection, so all three admit the same entries.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No include pattern, option or location narrows the answer: resolution reaches beyond all of them.
 * @evidence contracts/common.md#meaningful-documentation The comment names each admitted kind and why the name alone decides.
 * @evidence contracts/portability.md#os-neutral-implementation Native basename and extname read the name; case folding is the language's extension policy, not filesystem identity.
 * @evidence contracts/performance.md#efficient-algorithms Constant name work plus the caller's extension lookup and one pass over the mapper suffixes.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A pure answer about one name.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained.
 */
export function compilerMayReadName(
  location: string,
  memberExtension: (extension: string) => boolean,
  mapped: readonly string[] = [],
): boolean {
  if (ProjectInputWatchRules.projectInputPathMayAffectProgram(location))
    return true;
  const name = path.basename(location).toLowerCase();
  if (mapped.some((suffix) => name.endsWith(suffix))) return true;
  const extension = path.extname(location).toLowerCase();
  return extension !== "" && memberExtension(extension);
}
