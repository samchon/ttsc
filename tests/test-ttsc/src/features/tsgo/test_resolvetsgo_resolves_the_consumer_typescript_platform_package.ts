import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveTsgo } from "../../../../../packages/ttsc/src/compiler/internal/resolveTsgo";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies resolveTsgo resolves the consumer's `typescript` platform package,
 * also when an override names that same compiler.
 *
 * The normal resolution path walks from `cwd` into `node_modules` to find
 * `typescript`, reads its version and `gitHead`, then locates the
 * platform-specific `@typescript/typescript-<platform>-<arch>` sibling package
 * that contains the actual `tsc` binary. Pins the full resolution contract so
 * changes to the package naming scheme or binary location are caught before
 * they silently fall back to a system-level compiler.
 *
 * Ttsx names the compiler it resolved through `TTSC_TSGO_BINARY` for every
 * process of its program. Calling that one custom took the package's authority
 * away from the program's own builds (samchon/ttsc#2202).
 *
 * 1. Materialize a fake `typescript` tree with its platform package under a temp
 *    `node_modules`, resolve it and compare with the fake metadata.
 * 2. Name the same binary by its own path and through a link, and require the same
 *    whole answer.
 * 3. Name a copy of it and require a custom compiler without a package. Do the
 *    same from a directory without a compiler, which only a second anchor
 *    finds.
 * 4. Delete the binary and assert resolveTsgo throws "TypeScript executable not
 *    found", then restore it and assert resolution succeeds again.
 * 5. Resolve for each system in turn and require its own package, executable name
 *    and spelling rule of the override.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls resolveTsgo with an empty env and a fixture cwd, asserts the returned version, gitHead and binary path, then deletes the executable and asserts the "TypeScript executable not found" error instead of a fallback, and restores it and asserts the binary is resolved again.
 * @evidence contracts/testing.md#independent-expectations The fixture package graph (typescript 7.0.1-rc.consumer with gitHead abc123 and a platform package with lib/tsc or lib/tsc.exe) is authored in the test and the expected values are those literals and the authored binary path, not values read back from the resolver.
 * @evidence contracts/testing.md#distinguishing-cases A complete installation is contrasted with the same installation after its executable is deleted (throws) and after it is restored (resolves). An override with the installed path and one through a link are contrasted with one naming equal bytes at another path; each system is refused before its platform package exists and found after. A directory without a compiler is refused, answered through resolveFrom, and answered by an override.
 * @evidence contracts/testing.md#execution-ownership Unit test discovered once under src/features/tsgo; it calls resolveTsgo directly over package.json files and an empty binary written into a TestProject.tmpdir tree, which is never executed. No real typescript package is installed and no compiler is launched.
 */
export function test_resolvetsgo_resolves_the_consumer_typescript_platform_package() {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-tsgo-test-"));
  const nativeRoot = path.join(root, "node_modules", "typescript");
  const platformRoot = path.join(
    root,
    "node_modules",
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
  );
  fs.mkdirSync(nativeRoot, { recursive: true });
  fs.mkdirSync(path.join(platformRoot, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(nativeRoot, "package.json"),
    JSON.stringify({
      name: "typescript",
      version: "7.0.1-rc.consumer",
      gitHead: "abc123",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(platformRoot, "package.json"),
    JSON.stringify({
      name: `@typescript/typescript-${process.platform}-${process.arch}`,
      version: "7.0.1-rc.consumer",
    }),
    "utf8",
  );
  const binary = path.join(
    platformRoot,
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  );
  fs.writeFileSync(binary, "", "utf8");

  const resolved = resolveTsgo({
    cwd: root,
    env: {},
  });

  assert.equal(resolved.version, "7.0.1-rc.consumer");
  assert.equal(resolved.gitHead, "abc123");
  assert.equal(resolved.binary, binary);

  const linked = path.join(root, "linked-platform");
  fs.symlinkSync(
    platformRoot,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  const copy = path.join(root, path.basename(binary));
  fs.copyFileSync(binary, copy);
  const override = (named: string) => ({
    cwd: root,
    env: { TTSC_TSGO_BINARY: named },
  });
  const throughLink = path.join(linked, "lib", path.basename(binary));
  for (const named of [binary, throughLink])
    assert.deepEqual(
      resolveTsgo(override(named)),
      resolved,
      `an override naming the installed compiler is that compiler: ${named}`,
    );
  assert.deepEqual(
    resolveTsgo(override(copy)),
    { binary: copy, packageJson: "", packageRoot: root, version: "custom" },
    "equal bytes at another path have no package",
  );
  assert.equal(resolveTsgo.binary({ cwd: root, env: {} }), binary);
  assert.equal(resolveTsgo.binary(override(throughLink)), throughLink);
  assert.deepEqual(
    resolveTsgo({ ...override(copy), binary }),
    resolved,
    "a named compiler wins over the environment's",
  );

  // Another directory has no compiler of its own.
  const elsewhere = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-tsgo-elsewhere-"),
  );
  assert.throws(
    () => resolveTsgo({ cwd: elsewhere, env: {} }),
    /native TypeScript 7 or newer is required/,
  );
  assert.deepEqual(
    resolveTsgo({
      cwd: elsewhere,
      env: {},
      resolveFrom: path.join(root, "package.json"),
    }),
    resolved,
    "the second anchor finds the compiler the first one lacks",
  );
  assert.deepEqual(
    resolveTsgo({ ...override(copy), cwd: elsewhere }),
    { binary: copy, packageJson: "", packageRoot: root, version: "custom" },
    "an override needs no installed compiler",
  );

  fs.unlinkSync(binary);
  assert.throws(
    () => resolveTsgo({ cwd: root, env: {} }),
    /TypeScript executable not found/,
  );
  fs.writeFileSync(binary, "", "utf8");
  assert.equal(resolveTsgo({ cwd: root, env: {} }).binary, binary);

  // Every system finds its own package and executable in one installation. An
  // architecture no host has keeps these apart from the installed one.
  for (const [platform, executable] of [
    ["win32", "tsc.exe"],
    ["linux", "tsc"],
    ["darwin", "tsc"],
  ] as const) {
    const host = { platform, arch: "riscv64" } as const;
    const name = `typescript-${platform}-riscv64`;
    const find = () => resolveTsgo({ cwd: root, env: {} }, host).binary;
    assert.throws(find, new RegExp(`not found \\(@typescript/${name}\\)`));
    const lib = path.join(root, "node_modules", "@typescript", name, "lib");
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, "..", "package.json"), "{}");
    fs.writeFileSync(path.join(lib, executable), "");
    assert.equal(find(), path.join(lib, executable));
    // Only Windows reads the override in another spelling.
    assert.equal(
      resolveTsgo({ cwd: root, env: { ttsc_tsgo_binary: copy } }, host).version,
      platform === "win32" ? "custom" : "7.0.1-rc.consumer",
    );
  }
}
