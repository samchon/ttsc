import fs from "node:fs";
import path from "node:path";

/**
 * Find the nearest `node_modules` directory at or above a directory.
 *
 * @param start Directory whose ancestors are searched, itself first.
 * @param edges The path rules of the volume and its directory test, which
 *   follows links; those of this system by default.
 * @returns Its lexical path, or `undefined` when no ancestor holds one.
 * @evidence contracts/common.md#principled-implementation Node resolves a package from the nearest installation, and a file of that name is no installation.
 * @evidence contracts/common.md#clear-and-simple-design One walk serves the evaluator's links, environment and scratch directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The volume root ends the walk; no fixed depth does.
 * @evidence contracts/common.md#meaningful-documentation The prose states the order, the link rule and the empty answer.
 */
export function findNearestNodeModules(
  start: string,
  edges: {
    path: {
      dirname(p: string): string;
      join(...paths: string[]): string;
      resolve(...paths: string[]): string;
    };
    leadsToDirectory(location: string): boolean;
  } = { path, leadsToDirectory: findNearestNodeModules.leadsToDirectory },
): string | undefined {
  let dir = edges.path.resolve(start);
  while (true) {
    const candidate = edges.path.join(dir, "node_modules");
    if (edges.leadsToDirectory(candidate)) return candidate;
    const parent = edges.path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The directory test of this system, shared with the scratch allocator.
 *
 * @evidence contracts/common.md#principled-implementation The walk and the allocator must agree on what an installation is, so both ask this one test.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds the default of the function's own parameter and nothing else.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The filesystem answers for the location; its name decides nothing.
 * @evidence contracts/common.md#meaningful-documentation The headline names both users, and the member states the answer for a file and a missing location.
 */
export namespace findNearestNodeModules {
  /**
   * Whether a location of this system leads to a directory.
   *
   * @param location The path to test.
   * @returns False for a missing, unreadable, or non-directory location.
   */
  export function leadsToDirectory(location: string): boolean {
    try {
      return (
        fs.statSync(location, { throwIfNoEntry: false })?.isDirectory() === true
      );
    } catch {
      return false;
    }
  }
}
