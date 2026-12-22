import assert from "node:assert/strict";
import path from "node:path";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { readReferencedProjects } from "../../../../../packages/ttsc/src/launcher/internal/watch/readReferencedProjects";

/**
 * Verifies a watch reads each project of a workspace once, however many others
 * reference it.
 *
 * Every build's report resolves the projects again, so a second reading is paid
 * on each save (samchon/ttsc#2484).
 *
 * 1. Resolve an application whose two libraries reference the same third one, by
 *    its directory and by its config, and one of which refers back.
 * 2. Every project stands once, in the order it was found, and entries without a
 *    path name nothing.
 * 3. Each reference was read once from the directory of the first project that
 *    named it.
 *
 * @evidence contracts/testing.md#behavioral-verification The production traversal runs; the reading of one project is supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations The authored references fix the order and the readings.
 * @evidence contracts/testing.md#distinguishing-cases A shared reference, one spelled as a file, a cycle and malformed entries.
 * @evidence contracts/testing.md#execution-ownership One in-process call; nothing is read from disk and no process starts.
 */
export function test_referenced_projects_are_read_once(): void {
  type Project = Parameters<typeof readReferencedProjects>[0];
  type Read = NonNullable<Parameters<typeof readReferencedProjects>[2]>;
  const root = path.resolve("workspace");
  const references: Record<string, unknown> = {
    app: [{ path: "../left" }, { path: "../right" }],
    left: [{ path: "../shared" }, { path: "" }, {}, null, "../right"],
    right: [{ path: "../shared" }, { path: "../shared/tsconfig.json" }],
    shared: [{ path: "../app" }],
  };
  const project = (name: string): Project => {
    const config = path.join(root, name, "tsconfig.json");
    return {
      configFiles: new Map([[config, { references: references[name] }]]),
      path: config,
    } as unknown as Project;
  };
  const readings: string[] = [];
  const projects = readReferencedProjects(
    project("app"),
    createProjectInputPathIdentityContext({
      caseSensitive: () => true,
      throwOnRealpathError: false,
    }),
    (({ cwd, tsconfig }: { cwd: string; tsconfig: string }) => {
      readings.push(
        [cwd, tsconfig]
          .map((location) => path.relative(root, location))
          .join(" ")
          .replaceAll(path.sep, "/"),
      );
      const [name] = path.relative(root, tsconfig).split(path.sep);
      return project(name!);
    }) as Read,
  );
  assert.deepEqual(
    projects.map((found) => path.basename(path.dirname(found.path))),
    ["app", "left", "right", "shared"],
  );
  assert.deepEqual(readings, [
    "app left",
    "app right",
    "left shared",
    // Only reading it tells that this config is the one of the directory.
    "right shared/tsconfig.json",
    "shared app",
  ]);
}
