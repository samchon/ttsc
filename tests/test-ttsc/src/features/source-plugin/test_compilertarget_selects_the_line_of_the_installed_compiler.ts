import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTarget } from "../../../../../packages/ttsc/src/plugin/internal/source/CompilerTarget";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the compiler minimum and the warning policy for newer releases.
 *
 * 1. Reject older versions and classify supported and unknown inputs.
 * 2. Change the installed manifest and capture warnings for newer versions.
 * 3. Resolve a custom compiler and check that Go flags remain unchanged.
 *
 * @evidence contracts/testing.md#behavioral-verification The resolver reads manifests and invokes the custom binary.
 * @evidence contracts/testing.md#independent-expectations Literal versions and warning text specify the minimum and fallback.
 * @evidence contracts/testing.md#distinguishing-cases Older releases fail and repeated newer versions warn once.
 * @evidence contracts/testing.md#execution-ownership A temporary project owns the manifests and restores stderr after resolution.
 */
export function test_compilertarget_selects_the_line_of_the_installed_compiler(): void {
  for (const version of ["6.0.3", "7.0.0", "7.0.2", "7.0.1-rc"])
    assert.throws(
      () => CompilerTarget.lineOf(version),
      /requires TypeScript 7\.1/,
    );
  for (const [version, line, newer] of [
    ["7.1.0", "7.1", false],
    ["7.1.0-dev.20261019.1", "7.1", false],
    ["Version 7.1.0-dev.20261020.3", "7.1", false],
    ["7.2.0", "7.1", true],
    ["8.0.0", "7.1", true],
    ["custom", "7.1", false],
    ["", "7.1", false],
  ] as const)
    assert.deepEqual(
      CompilerTarget.lineOf(version),
      { line, newer },
      `lineOf(${JSON.stringify(version)})`,
    );

  const root = TestProject.tmpdir("ttsc-compiler-target-");
  const manifest = path.join(
    root,
    "node_modules",
    "typescript",
    "package.json",
  );
  const platform = path.join(
    root,
    "node_modules",
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
  );
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  fs.mkdirSync(path.join(platform, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(platform, "package.json"),
    JSON.stringify({ name: path.basename(platform), version: "0.0.0" }),
  );
  fs.writeFileSync(
    path.join(
      platform,
      "lib",
      process.platform === "win32" ? "tsc.exe" : "tsc",
    ),
    "",
  );
  const custom = path.join(root, "custom-tsc.cjs");
  fs.writeFileSync(
    custom,
    'process.stdout.write("Version 7.1.0-dev.20261020.3\\n");\n',
  );
  const install = (version: string): void =>
    fs.writeFileSync(manifest, JSON.stringify({ name: "typescript", version }));

  const warnings: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    warnings.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  const env = { PATH: process.env.PATH };
  const resolved: string[] = [];
  try {
    install("7.0.2");
    assert.throws(
      () => CompilerTarget.resolve(root, env),
      /requires TypeScript/,
    );
    for (const version of ["7.1.0-dev.20261020.3", "7.2.0", "7.2.0", "8.0.0"]) {
      install(version);
      resolved.push(CompilerTarget.resolve(root, env));
    }
    resolved.push(
      CompilerTarget.resolve(root, { ...env, TTSC_TSGO_BINARY: custom }),
    );
  } finally {
    process.stderr.write = write;
  }
  assert.deepEqual(resolved, ["7.1", "7.1", "7.1", "7.1", "7.1"]);
  assert.deepEqual(warnings, [
    "ttsc: TypeScript 7.2.0 is newer than every compiler target this ttsc supports; using the TypeScript 7.1 compiler target.\n",
    "ttsc: TypeScript 8.0.0 is newer than every compiler target this ttsc supports; using the TypeScript 7.1 compiler target.\n",
  ]);

  const base = { GOFLAGS: "-tags=netgo -trimpath" };
  assert.equal(CompilerTarget.buildEnv(base, "7.1", root), base);
}
