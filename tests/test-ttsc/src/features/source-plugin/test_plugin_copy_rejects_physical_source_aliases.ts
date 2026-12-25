import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies copy containment through source and destination aliases (#3194).
 *
 * 1. Reach one empty module through two parent spellings.
 * 2. Reject an existing, excluded child and admit a sibling.
 * 3. Distinguish two POSIX byte paths with the same decoded spelling.
 *
 * @evidence contracts/testing.md#behavioral-verification The workspace copier resolves the actual linked paths. No compiler or plugin runs.
 * @evidence contracts/testing.md#independent-expectations A link to the parent reaches the same module. The sibling and a different native root are independent.
 * @evidence contracts/testing.md#distinguishing-cases Lexical containment misses both directions. A decoded path comparison conflates different byte names.
 * @evidence contracts/testing.md#execution-ownership All entries are test-owned. The historical copier can only visit empty roots and pruned descendants.
 */
export function test_plugin_copy_rejects_physical_source_aliases(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-copy-"));
  const parent = path.join(root, "parent");
  const alias = path.join(root, "alias");
  const source = path.join(parent, "module");
  const linked = path.join(alias, "module");
  fs.mkdirSync(source, { recursive: true });
  const kind = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(parent, alias, kind);
  const reject = (from: string, to: string) =>
    assert.throws(
      () => SourcePluginWorkspace.materialize(from, to),
      /cannot copy plugin source into itself/,
      "a linked parent hid the physical source directory",
    );
  reject(source, linked);
  reject(linked, source);
  fs.mkdirSync(path.join(source, ".ttsc"));
  reject(source, path.join(linked, ".ttsc"));
  const sibling = path.join(alias, "module-other");
  SourcePluginWorkspace.materialize(source, sibling);
  assert.deepEqual(fs.readdirSync(sibling), []);

  if (process.platform !== "linux") return;
  const entries: Buffer[] = [];
  const raw = (byte: number, name: string) => {
    const location = Buffer.concat([
      Buffer.from(root + "/"),
      Buffer.from([byte]),
    ]);
    fs.mkdirSync(location);
    entries.push(location);
    const link = path.join(root, name);
    fs.symlinkSync(location, link);
    return link;
  };
  try {
    const a = raw(0xfe, "first");
    const b = raw(0xff, "second");
    const secondName = path.join(root, "also-first");
    fs.symlinkSync(a, secondName);
    reject(a, secondName);
    SourcePluginWorkspace.materialize(a, b);
    assert.deepEqual(fs.readdirSync(b), []);
  } finally {
    for (const entry of entries) fs.rmdirSync(entry);
  }
}
