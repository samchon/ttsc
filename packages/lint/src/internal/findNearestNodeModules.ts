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
    path: Pick<typeof path, "dirname" | "join" | "resolve">;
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
 * The directory test of this system.
 *
 * @evidence contracts/common.md#principled-implementation The test follows links, because an installation can be reached through one.
 * @evidence contracts/common.md#clear-and-simple-design The search and the scratch allocator share one test.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The filesystem answers; no name does.
 * @evidence contracts/common.md#meaningful-documentation The summary states whose test it is.
 */
export namespace findNearestNodeModules {
  /**
   * Whether a location of this system leads to a directory.
   *
   * @param location The path to test.
   * @returns False for a missing location and for a file.
   * @evidence contracts/common.md#principled-implementation Existence is asked first, so a missing location is an answer and not an error.
   * @evidence contracts/common.md#clear-and-simple-design Two questions to the filesystem.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Another failure is thrown instead of being read as a missing directory.
   * @evidence contracts/common.md#meaningful-documentation The result states both negative cases.
   */
  export function leadsToDirectory(location: string): boolean {
    return fs.existsSync(location) && fs.statSync(location).isDirectory();
  }
}
