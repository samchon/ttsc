import path from "node:path";

import { systemTempOutsideProject } from "./systemTempOutsideProject";

/**
 * The directories of recorded answers in the private directory of a project's
 * installation (`systemTempOutsideProject.installationTemp`), which `ttsc
 * clean` removes.
 *
 * Everything else in that directory belongs to a running process or is
 * collected by its owner's name, so a clean leaves it alone. These hold answers
 * that any later run computes again. They lie there because `@ttsc/lint`,
 * `@ttsc/evidence` and `ttscgraph` select the place from the project they read,
 * whatever the cache directory is.
 *
 * @param projectRoot Root of the project to clean.
 * @evidence contracts/common.md#principled-implementation The targets are the directories whose files nobody owns; a writer that loses one creates it again and a reader computes its answer.
 * @evidence contracts/common.md#clear-and-simple-design One list serves the command and the API; placement stays with the installation selector and deletion safety with the cleanup transaction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The directory itself is never a target, because live processes keep state in it, and looking for it creates nothing.
 * @evidence contracts/common.md#meaningful-documentation The prose states which entries stay and why these lie outside the cache root.
 * @evidence contracts/portability.md#os-neutral-implementation The selector resolves the physical installation and refuses links; native joins name the children.
 * @evidence contracts/performance.md#efficient-algorithms One walk to the nearest installation and one join per name.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work A clean asks once.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The list is the caller's and no handle is held.
 */
export function installationAnswerTargets(projectRoot: string): string[] {
  const directory =
    systemTempOutsideProject.presentInstallationTemp(projectRoot);
  return directory === undefined
    ? []
    : ANSWER_DIRNAMES.map((name) => path.join(directory, name));
}

/**
 * The answers `@ttsc/evidence` read from Prisma and Swagger documents, the
 * settled texts of `ttsc format`, the graphs of `ttscgraph serve` and the
 * evaluated lint configs.
 */
const ANSWER_DIRNAMES = [
  "ttsc-evidence-answers",
  "ttsc-formats",
  "ttsc-graphs",
  "ttsc-lint-config-cache",
];
