import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildNativeCompiler } from "../../../../../packages/ttsc/src/compiler/internal/buildNativeCompiler";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies what ttsc asks for when it builds its own compiler host.
 *
 * The version and the module text are part of the host's cache key. A request
 * that loses one serves the host of another release, and only a real build
 * reached this composition (samchon/ttsc#2350).
 *
 * 1. Request the host of a package with both files, and compare every member.
 * 2. Take the files away or break them, and read the labels used instead.
 * 3. Declare a compiler source, with and without its batch package.
 * 4. Install a compiler ttsc does not support, and name its line beforehand.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function composes each request; only the build of the binary is supplied.
 * @evidence contracts/testing.md#independent-expectations Source folder, tokens, flags and messages are written out.
 * @evidence contracts/testing.md#distinguishing-cases Present, absent, malformed and mistyped metadata, both kinds of compiler source and both line authorities are separate.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts nothing.
 */
export function test_compiler_host_is_keyed_by_its_package_and_modules(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-host-key-"));
  new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, text: string): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  };
  write("package.json", '{"name":"app"}');
  const packageRoot = at("installed/ttsc");
  fs.mkdirSync(packageRoot, { recursive: true });

  type Options = Parameters<typeof buildNativeCompiler>[0];
  type Request = Parameters<
    NonNullable<Parameters<typeof buildNativeCompiler>[1]>
  >[0];
  const requested = (change: Partial<Options> = {}): Request => {
    const requests: Request[] = [];
    const binary = buildNativeCompiler(
      {
        cacheBaseDir: root,
        env: { GOFLAGS: "-mod=mod" },
        packageRoot,
        ...change,
      },
      (request) => {
        requests.push(request);
        return at("host");
      },
    );
    assert.equal(binary, at("host"));
    assert.equal(requests.length, 1);
    return requests[0]!;
  };

  // 1. The whole module text is the token, so any dependency moves it.
  const modules =
    "module example.com/ttsc\n\nrequire example.com/other v1.0.0\n";
  write("installed/ttsc/package.json", '{"version":"1.2.3"}');
  write("installed/ttsc/go.mod", modules);
  const { overlayDirs, ...request } = requested({ cacheDir: at("cache") });
  assert.deepEqual(
    { ...request, env: { ...request.env } },
    {
      baseDir: root,
      // The code that composes the build is this checkout's, not the package's.
      buildLabel: JSON.parse(
        fs.readFileSync(
          path.join(TestProject.WORKSPACE_ROOT, "packages/ttsc/package.json"),
          "utf8",
        ),
      ).version,
      cacheDir: at("cache"),
      env: { GOFLAGS: "-mod=mod" },
      label: "compiler host",
      pluginName: "ttsc",
      quiet: true,
      source: path.join(packageRoot, "cmd", "ttsc"),
      ttscVersion: "1.2.3",
      tsgoVersion: modules,
    },
  );
  assert.notEqual(overlayDirs!.length, 0, "the host links ttsc's own modules");

  // 2. Metadata that cannot be read gets a label, never another build.
  for (const manifest of ['{"version":1}', "{", undefined]) {
    if (manifest === undefined) {
      fs.rmSync(at("installed/ttsc/package.json"));
      fs.rmSync(at("installed/ttsc/go.mod"));
    } else write("installed/ttsc/package.json", manifest);
    const { ttscVersion, tsgoVersion } = requested();
    assert.deepEqual(
      { ttscVersion, tsgoVersion },
      {
        ttscVersion: "0.0.0",
        tsgoVersion: manifest === undefined ? "unknown" : modules,
      },
      String(manifest),
    );
  }

  // 3. A declared compiler source is linked, and its batch package is tagged.
  write("compiler/go.mod", "module github.com/microsoft/typescript-go\n");
  for (const batch of [false, true]) {
    if (batch) write("compiler/internal/batch/batch.go", "package batch\n");
    const declared = requested({
      env: { GOFLAGS: "-mod=mod", TTSC_TSGO_SOURCE: at("compiler") },
    });
    assert.deepEqual(
      declared.overlayDirs,
      [...overlayDirs!, at("compiler")].sort(),
    );
    assert.equal(
      declared.env!.GOFLAGS,
      batch ? "-mod=mod -tags=ttsc_compiler_batch" : "-mod=mod",
    );
  }

  // 4. The project's compiler decides, unless the caller already asked it.
  write(
    "node_modules/typescript/package.json",
    '{"name":"typescript","version":"7.0.2"}',
  );
  assert.throws(() => requested(), /requires TypeScript 7\.1 or later/);
  assert.equal(requested({ line: "7.1" }).baseDir, root);
}
