import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeManifestRegistry } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeManifestRegistry";

/**
 * Verifies build-local source ownership when two registered outputs overlap.
 *
 * 1. Register two builds that emitted a shared source and distinct roots.
 * 2. Select the second root and query both shared and first-build sources.
 * 3. Confirm the shared source still has its ordinary serving precedence.
 *
 * @evidence contracts/testing.md#behavioral-verification The runtime manifest registry creates real ownership indexes from two recorded outputs. The selected result answers local source membership for relative import resolution.
 * @evidence contracts/testing.md#independent-expectations The authored observations assign the shared source to both builds and the first source only to the first build.
 * @evidence contracts/testing.md#distinguishing-cases A shared source belongs to the second build even though direct serving prefers the first. A source exclusive to another build is rejected.
 * @evidence contracts/testing.md#execution-ownership The ttsc unit runner owns both manifest snapshots and their private temporary files. No compiler or interactive runtime process participates.
 */
export function test_runtime_entry_emit_keeps_its_own_source_ownership(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-manifest-owners-"));
  const write = (file: string, content: string) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return fs.realpathSync.native(target);
  };
  try {
    const shared = write("shared.ts", "export const shared = 7;");
    const first = write("first/main.ts", "export const first = 1;");
    const second = write("second/main.ts", "export const second = 2;");
    for (const [name, source] of [
      ["first", first],
      ["second", second],
    ] as const) {
      const entryFile = write(`${name}/emit/main.js`, '"use strict";');
      const emittedShared = write(
        `${name}/emit/shared.js`,
        "exports.shared = 7;",
      );
      RuntimeManifestRegistry.registerManifest({
        projectRoot: path.dirname(source),
        rootDir: root,
        emitDir: path.dirname(entryFile),
        depCacheDir: path.join(root, "cache"),
        entrySource: source,
        entryFile,
        emittedSources: { [entryFile]: [source], [emittedShared]: [shared] },
        outputs: ["main.js", "shared.js"],
      });
    }
    const actual = RuntimeManifestRegistry.findEntryEmit(second);
    assert.ok(actual);
    assert.equal(actual.manifest.entrySource, second);
    assert.equal(actual.containsSource(shared), true);
    assert.equal(actual.containsSource(first), false);
    assert.equal(
      RuntimeManifestRegistry.findEntryEmit(shared)?.manifest.entrySource,
      first,
    );
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}
