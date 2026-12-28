import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { physicalPathOf } from "./physicalPathOf";

/**
 * Add every link passed on the way to a location, each with the physical path
 * it leads to: those above it, itself, and those its own target passes. A link
 * that leads nowhere has an empty path.
 *
 * @param location The path to walk, which need not exist.
 * @param links Receives each link by its path.
 * @param visited The locations walked before, so that paths with a common
 *   beginning walk it once.
 * @param isLink Whether a location is a link; the filesystem's own answer by
 *   default.
 * @evidence contracts/common.md#principled-implementation Each step asks the filesystem whether it is a link, and a target is walked like the location itself, so links of links count too.
 * @evidence contracts/common.md#clear-and-simple-design One walk serves the links to the members and those to the places of unresolved imports.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No package manager's layout is assumed.
 * @evidence contracts/common.md#meaningful-documentation The prose states which links count and what an empty path means.
 * @evidence contracts/portability.md#os-neutral-implementation Node reports junctions and symbolic links alike, and the walk ends at the root of each disk.
 * @evidence contracts/performance.md#efficient-algorithms One question per distinct location, and one resolution per link.
 * @evidence contracts/performance.md#reuse-equivalent-work A location walked before is passed over.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Both collections belong to the caller.
 */
export function addPassedLinks(
  location: string,
  links: Map<string, string>,
  visited: Set<string>,
  isLink: (location: string) => boolean = isSymbolicLink,
): void {
  if (visited.has(location)) return;
  visited.add(location);
  const parent = path.dirname(location);
  if (parent === location) return;
  addPassedLinks(parent, links, visited, isLink);
  if (!isLink(location)) return;
  links.set(location, physicalPathOf(location));
  try {
    // A relative target starts at the directory that physically holds the link.
    const target = path.resolve(
      nativeRealpath(parent),
      fs.readlinkSync(location),
    );
    addPassedLinks(target, links, visited, isLink);
  } catch {
    // It vanished; its own place tells.
  }
}

function isSymbolicLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}
