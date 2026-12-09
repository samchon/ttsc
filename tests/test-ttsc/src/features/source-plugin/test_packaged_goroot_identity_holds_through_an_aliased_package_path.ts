import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { packagedGoRootIdentity } from "../../../../../packages/ttsc/src/plugin/internal/source/packagedGoRootIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the installed Go SDK keeps its package identity when the package was
 * resolved through an alias of its directory while Go reports the physical
 * root, as a project opened through a Windows 8.3 short name or a linked
 * directory does.
 *
 * 1. Install one platform package and reach it through a directory link.
 * 2. Identify the SDK by the aliased manifest with the physical and the aliased
 *    root.
 * 3. Compare both with the identity read through the physical manifest.
 * 4. Offer the aliased manifest a root of another package.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the packaged SDK identity reader over real manifests, SDK paths and a real directory link (a junction on Windows), without stubbing path resolution.
 * @evidence contracts/testing.md#independent-expectations One installed package has one identity however its path is spelled: the expectation is the identity read through the physical path, and a root outside the package still has none.
 * @evidence contracts/testing.md#distinguishing-cases An aliased manifest with a physical root, as Go reports it, failed the former lexical comparison and fell back to hashing every SDK file; the foreign root keeps the comparison from accepting any root.
 * @evidence contracts/testing.md#execution-ownership A direct TypeScript unit uses only task-owned directories and launches no Go process.
 */
export function test_packaged_goroot_identity_holds_through_an_aliased_package_path(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-packaged-go-alias-"),
  );
  const makePackage = (label: string) => {
    const location = path.join(root, label);
    const sdk = path.join(location, "bin", "go");
    fs.mkdirSync(path.join(sdk, "src"), { recursive: true });
    fs.writeFileSync(
      path.join(location, "package.json"),
      JSON.stringify({
        name: `@ttsc/${process.platform}-${process.arch}`,
        version: "1.2.3",
      }),
    );
    fs.writeFileSync(path.join(sdk, "VERSION"), "go1.27.0\n");
    return location;
  };
  const physical = makePackage("installed");
  const foreign = makePackage("foreign");
  const alias = path.join(root, "alias");
  fs.symlinkSync(
    physical,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const filesystem = { readFile: (file: string) => fs.readFileSync(file) };
  const identify = (manifestRoot: string, goRoot: string) =>
    packagedGoRootIdentity(
      path.join(manifestRoot, "package.json"),
      goRoot,
      filesystem,
      undefined,
    );

  const expected = identify(physical, path.join(physical, "bin", "go"));
  assert.ok(expected);
  assert.equal(identify(alias, path.join(physical, "bin", "go")), expected);
  assert.equal(identify(alias, path.join(alias, "bin", "go")), expected);
  assert.equal(identify(alias, path.join(foreign, "bin", "go")), undefined);
}
