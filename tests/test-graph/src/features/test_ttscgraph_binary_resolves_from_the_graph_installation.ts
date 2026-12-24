import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InstalledGraphBinary } from "../../../../packages/graph/src/internal/InstalledGraphBinary";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { resolveGraphBinary } from "../../../../packages/graph/src/resolveGraphBinary";
import { suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies graph resolution from the installed platform package.
 *
 * 1. For each platform, prepare packages with and without a 7.1 producer.
 * 2. Reject an older compiler and resolve the supported and unknown versions.
 * 3. Contrast absolute and relative overrides and an unrelated legacy binary.
 * 4. Open a session over a producer that lost its executable bits.
 *
 * @evidence contracts/testing.md#behavioral-verification InstalledGraphBinary.resolve must return the fixture platform binary (compared by realpath) for an anchor inside the installed package and null for the installation without the platform package; 7.0 is rejected and supported or unknown versions select ttscgraph-7.1; an absolute TTSC_GRAPH_BINARY wins even there, and a relative one falls back to installation lookup. resolveGraphBinary must give the same answer for a cwd holding the old ttsc-platform layout and for an empty cwd, never the old-layout binary. TtscGraphSession must construct and close for a project without ttsc when an absolute override names the producer, and add the executable bits to that producer's other permissions except on Windows.
 * @evidence contracts/testing.md#independent-expectations Expected paths are the files the test itself created and the override values are literals; the old-layout path is the location earlier releases resolved, so returning it is the regression this test distinguishes.
 * @evidence contracts/testing.md#distinguishing-cases Windows, 32-bit ARM Linux and macOS names; installed versus missing platform package, 7.0 versus 7.1 versus unresolvable project TypeScript, absolute versus relative override (the override wins over a 7.1 project), and old-layout versus empty target cwd. The public resolver's own installation is not asserted to exist, because the platform binary is only present after a native build.
 * @evidence contracts/testing.md#execution-ownership Runs InstalledGraphBinary.resolve, resolveGraphBinary and the TtscGraphSession constructor in the test process over temporary node_modules layouts. The session gets a supplied host, graph() is never called and no native process starts.
 */
export async function test_ttscgraph_binary_resolves_from_the_graph_installation(): Promise<void> {
  await assertInstallation({ platform: "win32", arch: "x64" });
  await assertInstallation({ platform: "linux", arch: "arm" });
  await assertInstallation({ platform: "darwin", arch: "arm64" });
}

/** Install the graph for one platform and resolve its producer. */
async function assertInstallation(target: {
  platform: NodeJS.Platform;
  arch: string;
}): Promise<void> {
  const project70 = writeTypeScriptProject("7.0.2");
  const project71 = writeTypeScriptProject("7.1.2");
  const noTypeScript = TestProject.tmpdir("ttscgraph-no-typescript-");
  const platform = `${target.platform}-${target.arch}`;
  const suffix = target.platform === "win32" ? ".exe" : "";
  const executable = `ttscgraph${suffix}`;

  const installed = TestProject.tmpdir("ttscgraph-installed-");
  const anchor = writeGraphPackage(installed);
  const platformPackage = path.join(
    installed,
    "node_modules",
    "@ttsc",
    `graph-${platform}`,
  );
  const binary = writeInert(
    platformPackage,
    `@ttsc/graph-${platform}`,
    executable,
  );
  const binary71 = path.join(platformPackage, "bin", `ttscgraph-7.1${suffix}`);
  fs.writeFileSync(binary71, "inert module-resolution input; never executed");
  const missing = TestProject.tmpdir("ttscgraph-missing-platform-");
  const missingAnchor = writeGraphPackage(missing);

  assert.throws(
    () => InstalledGraphBinary.resolve({}, anchor, project70, target),
    /requires TypeScript 7\.1/,
  );
  for (const [project, expected] of [
    [project71, binary71],
    [noTypeScript, binary71],
  ] as const) {
    const resolved = InstalledGraphBinary.resolve({}, anchor, project, target);
    assert.ok(resolved !== null);
    assert.equal(fs.realpathSync(resolved), fs.realpathSync(expected));
  }
  assert.equal(
    InstalledGraphBinary.resolve({}, missingAnchor, project71, target),
    null,
  );
  assert.equal(
    InstalledGraphBinary.resolve(
      { TTSC_GRAPH_BINARY: binary },
      missingAnchor,
      project71,
      target,
    ),
    binary,
  );
  assert.equal(
    InstalledGraphBinary.resolve(
      { TTSC_GRAPH_BINARY: "ttscgraph" },
      missingAnchor,
      project71,
      target,
    ),
    null,
  );
  const relative = InstalledGraphBinary.resolve(
    { TTSC_GRAPH_BINARY: "ttscgraph" },
    anchor,
    project71,
    target,
  );
  assert.ok(relative !== null);
  assert.equal(fs.realpathSync(relative), fs.realpathSync(binary71));

  const legacy = TestProject.tmpdir("ttscgraph-legacy-target-");
  const legacyBinary = writeInert(
    path.join(legacy, "node_modules", "@ttsc", platform),
    `@ttsc/${platform}`,
    executable,
  );
  writeInert(path.join(legacy, "node_modules", "ttsc"), "ttsc", null);
  const empty = TestProject.tmpdir("ttscgraph-empty-target-");
  const fromLegacy = resolveGraphBinary({}, legacy, target);
  assert.notEqual(
    fromLegacy === null ? null : fs.realpathSync(fromLegacy),
    fs.realpathSync(legacyBinary),
  );
  assert.equal(fromLegacy, resolveGraphBinary({}, empty, target));

  // A package manager can unpack the producer without its executable bits.
  // The session adds them where the platform has any, and takes none away.
  fs.chmodSync(binary, 0o664);
  const mode = fs.statSync(binary).mode & 0o777;
  const session = new TtscGraphSession(
    { cwd: empty, tsconfig: "tsconfig.json" },
    suppliedGraphHost({
      ...target,
      temporary: empty,
      env: { TTSC_GRAPH_BINARY: binary },
    }).host,
  );
  await session.close();
  // A test on Windows has no such bits to add, whichever platform it names.
  assert.equal(
    fs.statSync(binary).mode & 0o777,
    target.platform === "win32" || process.platform === "win32" ? mode : 0o775,
  );
}

/**
 * Write a project installing the given TypeScript version: its manifest and an
 * inert platform compiler, which is all line selection reads.
 */
function writeTypeScriptProject(version: string): string {
  const root = TestProject.tmpdir("ttscgraph-typescript-project-");
  const modules = path.join(root, "node_modules");
  writeInert(path.join(modules, "typescript"), "typescript", null);
  fs.writeFileSync(
    path.join(modules, "typescript", "package.json"),
    JSON.stringify({ name: "typescript", version }),
  );
  writeInert(
    path.join(
      modules,
      "@typescript",
      `typescript-${process.platform}-${process.arch}`,
    ),
    `@typescript/typescript-${process.platform}-${process.arch}`,
    null,
  );
  const lib = path.join(
    modules,
    "@typescript",
    `typescript-${process.platform}-${process.arch}`,
    "lib",
  );
  fs.mkdirSync(lib, { recursive: true });
  fs.writeFileSync(
    path.join(lib, process.platform === "win32" ? "tsc.exe" : "tsc"),
    "inert compiler; never executed",
  );
  return root;
}

/** Write an installed `@ttsc/graph` package and return a file inside it. */
function writeGraphPackage(root: string): string {
  const directory = path.join(root, "node_modules", "@ttsc", "graph");
  fs.mkdirSync(path.join(directory, "lib"), { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({ name: "@ttsc/graph", version: "0.0.0" }),
  );
  const anchor = path.join(directory, "lib", "resolveGraphBinary.js");
  fs.writeFileSync(anchor, "inert module-resolution anchor; never loaded");
  return anchor;
}

/** Write a package manifest and, when named, an inert executable beside it. */
function writeInert(
  directory: string,
  name: string,
  executable: string | null,
): string {
  fs.mkdirSync(path.join(directory, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    JSON.stringify({ name, version: "0.0.0" }),
  );
  if (executable === null) return directory;
  const file = path.join(directory, "bin", executable);
  fs.writeFileSync(file, "inert module-resolution input; never executed");
  return file;
}
