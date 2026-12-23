import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { packagedGoRootIdentity } from "../../../../../packages/ttsc/src/plugin/internal/source/packagedGoRootIdentity";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the installed Go SDK's identity uses the platform package and
 * VERSION, with bounded reads and a witness that invalidates on replacement. An
 * unrelated Go root must use its own content identity.
 *
 * 1. Describe two installs of one platform package with the same SDK version.
 *    Compare their identities, also through a directory link, and verify the
 *    reader only touches two files.
 * 2. Change the version inputs and offer a foreign or unreadable root.
 * 3. Take away each part of the identity, one at a time, and require a witness of
 *    the refusal.
 * 4. Put a directory, and a link to a device, in the place of either file, and
 *    require that no byte is read.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the packaged SDK identity reader over real package manifests and SDK paths. The file reader records and delegates each byte read to Node, and the real witness detects a written version file or manifest.
 * @evidence contracts/testing.md#independent-expectations A published package version and its SDK VERSION identify a shipped SDK independently of installation path. The sibling source file must not be read for an installed SDK, and a foreign root has no package identity.
 * @evidence contracts/testing.md#distinguishing-cases Equivalent paths share an identity, an aliased manifest with a physical root as well as with its own; changed package and SDK versions do not, and a wrong root or incomplete manifest yields no package identity. A directory or a device in place of a file declines package identity before any byte read. Mutable SDK content hashing has its own tests.
 * @evidence contracts/testing.md#execution-ownership A direct TypeScript unit uses only task-owned directories and the hasher's file-read adapter. It starts no process.
 */
export function test_packaged_goroot_identity_uses_the_versioned_package(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-packaged-go-"),
  );
  const makePackage = (label: string) => {
    const location = path.join(root, label);
    const manifest = path.join(location, "package.json");
    const sdk = path.join(location, "bin", "go");
    const version = path.join(sdk, "VERSION");
    fs.mkdirSync(path.join(sdk, "src"), { recursive: true });
    fs.writeFileSync(path.join(sdk, "src", "runtime.go"), "package runtime\n");
    const setPackageVersion = (value: string): void => {
      fs.writeFileSync(
        manifest,
        JSON.stringify({
          name: `@ttsc/${process.platform}-${process.arch}`,
          version: value,
        }),
      );
    };
    setPackageVersion("1.2.3");
    fs.writeFileSync(version, "go1.27.0\n");
    return { manifest, sdk, version, setPackageVersion };
  };
  const left = makePackage("left");
  const right = makePackage("right");
  const reads: string[] = [];
  const filesystem = {
    readFile: (file: string): Buffer => {
      reads.push(file);
      return fs.readFileSync(file);
    },
  };
  const witness: PluginBuildEnvironmentWitness.Record = new Map();
  const read = (pkg: typeof left): string | undefined =>
    packagedGoRootIdentity(pkg.manifest, pkg.sdk, filesystem, undefined);
  const first = packagedGoRootIdentity(
    left.manifest,
    left.sdk,
    filesystem,
    witness,
  );
  assert.ok(first);
  assert.deepEqual(reads, [left.manifest, left.version]);
  assert.deepEqual(
    [...witness.keys()],
    [left.sdk, left.manifest, left.version, path.join(left.sdk, "go.env")],
  );
  assert.equal(read(right), first);
  // Go reports the physical root also of a package that was resolved through a
  // Windows 8.3 short name or a linked directory.
  const alias = path.join(root, "alias");
  fs.symlinkSync(
    path.dirname(left.manifest),
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const aliased = path.join(alias, "package.json");
  for (const [label, manifest, sdk, expected] of [
    ["an aliased manifest", aliased, left.sdk, first],
    ["an aliased root", aliased, path.join(alias, "bin", "go"), first],
    ["another root of the alias", aliased, right.sdk, undefined],
    ["another root", left.manifest, right.sdk, undefined],
  ] as const)
    assert.equal(
      packagedGoRootIdentity(manifest, sdk, filesystem, undefined),
      expected,
      label,
    );
  right.setPackageVersion("1.2.4");
  assert.notEqual(read(right), first);
  right.setPackageVersion("1.2.3");
  fs.writeFileSync(right.version, "go1.27.1\n");
  assert.notEqual(read(right), first);
  fs.writeFileSync(left.manifest, "{}");
  assert.equal(PluginBuildEnvironmentWitness.holds(witness), false);
  assert.equal(read(left), undefined);
  // Every part of the published identity has to be there.
  const name = `@ttsc/${process.platform}-${process.arch}`;
  const refused = (label: string) => {
    const seen: PluginBuildEnvironmentWitness.Record = new Map();
    assert.equal(
      packagedGoRootIdentity(right.manifest, right.sdk, filesystem, seen),
      undefined,
      label,
    );
    assert.deepEqual(
      [...seen.keys()],
      [right.sdk, right.manifest, right.version],
      `${label} is witnessed`,
    );
    return seen;
  };
  for (const manifest of [
    { name: "@ttsc/other", version: "1.2.3" },
    { version: "1.2.3" },
    { name },
    { name, version: "" },
    { name, version: 1 },
  ]) {
    fs.writeFileSync(right.manifest, JSON.stringify(manifest));
    refused(JSON.stringify(manifest));
  }
  fs.writeFileSync(right.manifest, "{");
  refused("unparsable manifest");
  // A file that appears later has to retire the answer given without it.
  fs.rmSync(right.manifest);
  const absent = refused("absent manifest");
  assert.equal(PluginBuildEnvironmentWitness.holds(absent), true);
  right.setPackageVersion("1.2.3");
  assert.equal(PluginBuildEnvironmentWitness.holds(absent), false);
  fs.writeFileSync(right.version, " \n");
  refused("blank VERSION");
  fs.writeFileSync(right.version, "go1.27.1\n");
  // Reading a FIFO or a device could block or never end, so whatever is no
  // regular file must be refused before a byte is read.
  right.setPackageVersion("1.2.3");
  for (const place of ["manifest", "version"] as const)
    for (const [kind, put] of [
      ["directory", (file: string) => fs.mkdirSync(file)],
      ["device", (file: string) => fs.symlinkSync(os.devNull, file)],
    ] as const) {
      // Windows links no device; there a directory stands for every kind.
      if (kind === "device" && process.platform === "win32") continue;
      const bytes = fs.readFileSync(right[place]);
      fs.rmSync(right[place]);
      put(right[place]);
      reads.length = 0;
      assert.equal(read(right), undefined, `${kind} as ${place}`);
      assert.deepEqual(reads, [], `${kind} as ${place}`);
      fs.rmSync(right[place], { recursive: true });
      fs.writeFileSync(right[place], bytes);
      assert.ok(read(right));
    }
}
