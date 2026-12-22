import fs from "node:fs";
import path from "node:path";

/**
 * Resolve an installed package's `package.json` as the installation is now.
 *
 * Node keeps the path it resolved for a request as long as the process lives. A
 * long-lived owner, such as a watch, would find the former package after a
 * package manager pointed its link at another directory, or moved it to another
 * `node_modules` (samchon/ttsc#2729). Node's own lookup directories are
 * therefore read again, and their first package stands where it is physically
 * another one than Node's answer. Under Plug'n'Play no directory decides, so
 * Node's answer stands.
 *
 * Throws what Node throws for a package it cannot find.
 *
 * @param onInput Hears each looked up place before it is read, up to the one
 *   that holds the package.
 *
 * @evidence contracts/common.md#principled-implementation Node names the lookup directories and their order, and the first one that holds the manifest is what a fresh process would select.
 * @evidence contracts/common.md#clear-and-simple-design One function answers for the compiler package and its platform package.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Node's private path cache is neither read nor edited, and no package location is guessed.
 * @evidence contracts/common.md#meaningful-documentation Prose states which cache goes stale, when Node's answer stands and what throws.
 * @evidence contracts/portability.md#os-neutral-implementation Native path joins and physical paths compare both answers, so links and junctions follow the host.
 * @evidence contracts/performance.md#efficient-algorithms One Node lookup, one existence check per directory up to the first holder and two physical path reads.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Installations change between calls, which is the reason this function reads them again.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous path reads retain nothing.
 */
export function resolvePackageManifestPath(
  requireFrom: NodeJS.Require,
  name: string,
  onInput?: (file: string) => void,
): string {
  const request = `${name}/package.json`;
  const installed = requireFrom.resolve
    .paths(request)
    ?.map((directory) => path.join(directory, request))
    .find((file) => {
      onInput?.(file);
      return fs.existsSync(file);
    });
  const answer = requireFrom.resolve(request);
  if (installed === undefined || process.versions.pnp !== undefined) {
    onInput?.(answer);
    return answer;
  }
  const physical = fs.realpathSync(installed);
  return fs.existsSync(answer) && fs.realpathSync(answer) === physical
    ? answer
    : physical;
}
