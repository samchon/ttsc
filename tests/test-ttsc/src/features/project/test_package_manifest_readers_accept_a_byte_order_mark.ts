import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveNativeTypeScriptPackage } from "../../../../../packages/ttsc/src/compiler/internal/resolveNativeTypeScriptPackage";
import { ConfigJsonText } from "../../../../../packages/ttsc/src/internal/ConfigJsonText";
import { RuntimeModuleFormat } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeModuleFormat";
import { workspaceReferenceDependencies } from "../../../../../packages/ttsc/src/launcher/internal/runtime/workspaceReferenceDependencies";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";

/**
 * Verifies that ttsc's readers of user-authored and installed `package.json`
 * files accept a leading UTF-8 byte order mark, as Node and TypeScript do.
 *
 * Windows PowerShell 5 writes the mark, and `JSON.parse` rejects it: TypeScript
 * package discovery found no compiler, a `"type": "module"` package was served
 * as CommonJS, a workspace root's `workspaces` was ignored, and a referenced
 * package was not built ahead of its first import.
 *
 * 1. Parse marked text and refuse marked malformed text.
 * 2. Discover a TypeScript alias through a marked project manifest and a marked
 *    installed manifest.
 * 3. Classify a source below a marked `"type": "module"` manifest as a module.
 * 4. Select a marked workspace root as the cache owner of a member package.
 * 5. Seed the prebuild with a referenced project whose marked manifest exports
 *    TypeScript.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls ConfigJsonText.parse, resolveNativeTypeScriptPackage, RuntimeModuleFormat.moduleFormat, resolveSourceBuildCachePaths and workspaceReferenceDependencies on authored manifests and asserts the parsed value, the selected package, the module format, the cache root and the seeded project.
 * @evidence contracts/testing.md#independent-expectations Node's handling of a leading mark, npm's alias syntax, Node's package-scope rule and the documented `<workspaceRoot>/node_modules/.cache/ttsc` layout define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases Marked and marked-malformed text, a marked alias manifest that only discovery through the mark reaches, a marked module scope, and a marked workspace root that would otherwise leave the member package as its own cache owner. The Go readers are owned by TestPackageManifestAcceptsAByteOrderMark.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree.
 */
export function test_package_manifest_readers_accept_a_byte_order_mark(): void {
  const bom = "\uFEFF";
  assert.deepEqual(ConfigJsonText.parse(`${bom}{"name":"bom"}`), {
    name: "bom",
  });
  assert.throws(() => ConfigJsonText.parse(`${bom}{"name":`), SyntaxError);

  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-bom-manifest-")),
  );
  try {
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };

    const project = path.join(root, "project");
    write(
      path.join(project, "package.json"),
      `${bom}{"devDependencies":{"ts7":"npm:typescript@7"}}`,
    );
    const alias = path.join(project, "node_modules", "ts7", "package.json");
    write(alias, `${bom}{"name":"typescript","version":"7.0.2"}`);
    const discovered = resolveNativeTypeScriptPackage(
      path.join(project, "src", "main.ts"),
    );
    assert.equal(
      discovered === undefined
        ? undefined
        : fs.realpathSync.native(discovered.packageJson),
      fs.realpathSync.native(alias),
    );
    assert.equal(discovered?.manifest.version, "7.0.2");

    const esm = path.join(root, "esm");
    write(path.join(esm, "package.json"), `${bom}{"type":"module"}`);
    assert.equal(
      RuntimeModuleFormat.moduleFormat(path.join(esm, "src", "main.ts"), null),
      "module",
    );

    const workspace = path.join(root, "workspace");
    const member = path.join(workspace, "packages", "app");
    write(
      path.join(workspace, "package.json"),
      `${bom}{"workspaces":["packages/*"]}`,
    );
    write(path.join(member, "package.json"), '{"name":"app"}');
    const { TTSC_CACHE_DIR: _ignored, ...env } = process.env;
    assert.equal(
      resolveSourceBuildCachePaths(member, undefined, env).root,
      path.join(workspace, "node_modules", ".cache", "ttsc"),
    );

    const referrer = path.join(root, "references", "tsconfig.json");
    const library = path.join(root, "references", "library");
    write(referrer, JSON.stringify({ references: [{ path: "./library" }] }));
    write(path.join(library, "tsconfig.json"), "{}");
    write(
      path.join(library, "package.json"),
      `${bom}{"exports":"./src/index.ts"}`,
    );
    assert.deepEqual(
      workspaceReferenceDependencies(referrer, []),
      [path.join(library, "tsconfig.json")],
      "a referenced package with a marked manifest was passed over",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
