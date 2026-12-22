import assert from "node:assert/strict";
import path from "node:path";

import * as mod from "../../../../../packages/vscode/src/serverResolution";

/**
 * Verifies VS Code client roots follow each Windows directory's identity.
 *
 * VS Code and Node can report one workspace with different drive and segment
 * casing, and two servers for it would answer twice. A directory can also be
 * case sensitive, where equal names in different case are two projects.
 *
 * 1. Inject a Windows directory map with ordinary and case-sensitive directories.
 * 2. Compare root keys, planned roots and the owner of a file in both.
 * 3. Ask for files that do not exist and for one outside every root.
 *
 * @evidence contracts/testing.md#behavioral-verification rootKey, planNonOverlappingClientRoots and selectDeepestRootForPath join aliases of ordinary directories, separate the case-sensitive ones and select the deepest owner.
 * @evidence contracts/testing.md#independent-expectations The injected map and per-directory case setting define identity; expected roots are literals and not lowercased strings.
 * @evidence contracts/testing.md#distinguishing-cases A drive alias, a junction, an 8.3 name and folded segments against two sensitive siblings, an existing against a missing descendant in each kind, a nested against an outer owner, and a file without an owner. Folding every path fails the sensitive rows and comparing text fails the ordinary ones.
 * @evidence contracts/testing.md#execution-ownership This unit runs the real identity resolver with supplied directory observations, so its result does not depend on the host's file system; no language client starts.
 */
export function test_vscode_server_resolution_follows_windows_directory_identity() {
  const sensitive = [
    "C:\\Sensitive",
    "C:\\Sensitive\\Project",
    "C:\\Sensitive\\Project\\src",
    "C:\\Sensitive\\project",
    "C:\\Sensitive\\project\\src",
  ];
  const ordinary = new Map(
    [
      "C:\\Repo",
      "C:\\Repo\\Packages",
      "C:\\Repo\\Packages\\Demo",
      "C:\\Repo\\Packages\\Demo\\src",
    ].flatMap((directory) =>
      // A junction on another drive and an 8.3 name lead to the same folder.
      ["C:\\Repo", "D:\\Link", "C:\\REPO~1"].map((alias) => [
        directory.replace("C:\\Repo", () => alias).toLowerCase(),
        directory,
      ]),
    ) as [string, string][],
  );
  const identities = mod.createServerRootPathIdentityContext("win32", {
    caseSensitive: (directory) =>
      directory.toLowerCase().startsWith("c:\\sensitive"),
    realpath: (location) => {
      const resolved = path.win32.normalize(location);
      const directory = sensitive.includes(resolved)
        ? resolved
        : ordinary.get(resolved.toLowerCase());
      if (directory !== undefined) return directory;
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  });
  const same = (left: string, right: string): boolean =>
    mod.rootKey(left, "win32", identities) ===
    mod.rootKey(right, "win32", identities);
  const plan = (roots: readonly string[]): string[] =>
    mod.planNonOverlappingClientRoots(roots, undefined, "win32", identities);
  const ownerOf = (
    file: string,
    roots: readonly string[],
  ): string | undefined =>
    mod.selectDeepestRootForPath(file, roots, "win32", identities);

  assert.equal(same("C:\\Repo", "c:\\repo"), true);
  assert.equal(same("C:\\REPO\\packages", "c:\\repo\\PACKAGES"), true);
  assert.equal(same("C:\\Repo\\Future.ts", "c:\\repo\\future.ts"), true);
  assert.deepEqual(plan(["C:\\Repo", "c:\\repo"]), ["C:\\Repo"]);
  for (const alias of ["D:\\Link", "C:\\REPO~1"]) {
    assert.equal(same(alias, "C:\\Repo"), true);
    assert.equal(plan(["C:\\Repo", alias]).length, 1);
    assert.equal(
      ownerOf(`${alias}\\Packages\\Demo\\src\\main.ts`, ["C:\\Repo"]),
      "C:\\Repo",
    );
  }
  const demo = "C:\\Repo\\Packages\\Demo";
  assert.equal(
    ownerOf("c:\\repo\\packages\\demo\\src\\main.ts", ["C:\\Repo", demo]),
    demo,
  );
  assert.equal(ownerOf("C:\\Other\\main.ts", ["C:\\Repo"]), undefined);

  const [upper, lower] = ["C:\\Sensitive\\Project", "C:\\Sensitive\\project"];
  const both = [upper!, lower!];
  assert.equal(same(upper!, lower!), false);
  assert.equal(same(`${upper}\\Future.ts`, `${upper}\\future.ts`), false);
  assert.deepEqual(plan(both).sort(), [...both].sort());
  assert.equal(ownerOf(`${upper}\\src\\main.ts`, both), upper);
  assert.equal(ownerOf(`${lower}\\src\\main.ts`, both), lower);
}
