import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies package matching resolves each directory once per Go reply. Several
 * requests can name one package through the same path or a link.
 *
 * 1. Return two packages in reverse order for three requests.
 * 2. Request a link twice and change its target between replies.
 * 3. Remove the link and require a fresh lookup to fail.
 *
 * @evidence contracts/testing.md#behavioral-verification NativeSourcePackages.read matches Go records to real directories. Its reader counts calls before delegating to the native filesystem.
 * @evidence contracts/testing.md#independent-expectations Two ordinary paths cost two resolutions. A link adds one spelling. The authored targets determine which name must occupy each position.
 * @evidence contracts/testing.md#distinguishing-cases Repeated paths, reversed records, a moved alias and a removed alias distinguish spelling reuse from physical matching and stale reuse.
 * @evidence contracts/testing.md#execution-ownership AuthoredGoTool supplies the reply in process. The unit owns the temporary directories and link.
 */
export function test_package_selection_resolves_each_directory_once(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-list-dir-"));
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const a = path.join(root, "a");
  const b = path.join(root, "b");
  const link = path.join(root, "link");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  go.reply = () => ({
    stdout: [
      JSON.stringify({ Dir: b, Name: "second" }),
      JSON.stringify({ Dir: a, Name: "first" }),
    ].join("\n"),
  });
  const calls: string[] = [];
  const select = (entries: string[]): string[] => {
    calls.length = 0;
    return go.run(() =>
      NativeSourcePackages.read({
        cwd: root,
        entries,
        env: {},
        goBinary: go.binary,
        pluginName: "directories",
        projectRoot: root,
        realpath: (directory) => {
          calls.push(directory);
          return fs.realpathSync.native(directory);
        },
      }).map((input) => input.Name!),
    );
  };

  assert.deepEqual(select(["./a", "./b", "./a"]), ["first", "second", "first"]);
  assert.equal(calls.length, 2, "repeated package directory lookups");
  assert.deepEqual(calls.sort(), [a, b]);

  const entries = ["./link", "./a", "./b", "./link"];
  for (const [target, name] of [
    [a, "first"],
    [b, "second"],
  ] as const) {
    fs.symlinkSync(target, link, "junction");
    assert.deepEqual(select(entries), [name, "first", "second", name]);
    assert.deepEqual(calls.sort(), [a, b, link]);
    fs.unlinkSync(link);
  }
  assert.throws(() => select(entries), { code: "ENOENT" });
}
