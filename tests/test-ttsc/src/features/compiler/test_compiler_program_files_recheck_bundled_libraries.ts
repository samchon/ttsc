import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerProgramFiles } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerProgramFiles";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a resident list still has its bundled libraries before watch skips
 * the compiler listing. A restored timestamp can hide a removal (#3521).
 *
 * 1. Translate a list twice and require the same result object, and none for a
 *    compiler without the library (samchon/ttsc#2801).
 * 2. Remove a library, replace it with a directory and restore the file.
 * 3. Remove a link target while keeping the reported paths fixed.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch translator receives one immutable array across changes to real temporary files.
 * @evidence contracts/testing.md#independent-expectations Only the regular files created beside the compiler or reached through a link can stand for bundled libraries.
 * @evidence contracts/testing.md#distinguishing-cases One library and several cover isolated and shared lookups. A missing name, a directory and a dangling link invalidate stable membership. Restoration permits reuse.
 * @evidence contracts/testing.md#execution-ownership The compiler unit runner discovers this export. It uses a private directory and starts no compiler or host.
 */
export function test_compiler_program_files_recheck_bundled_libraries(): void {
  const root = TestProject.tmpdir("ttsc-bundled-");
  const source = path.join(root, "source.ts");
  const es5 = "bundled:///libs/lib.es5.d.ts";
  const dom = "bundled:///libs/lib.dom.d.ts";
  const ledger = new TestFailureLedger();
  for (const several of [false, true]) {
    const directory = path.join(root, several ? "many" : "one");
    const library = path.join(directory, "lib.es5.d.ts");
    const second = path.join(directory, "lib.dom.d.ts");
    fs.mkdirSync(directory);
    fs.writeFileSync(library, "");
    if (several) fs.writeFileSync(second, "");
    const report = several ? [es5, source, dom, es5] : [source, es5];
    const read = () =>
      CompilerProgramFiles.fromHost(report, path.join(directory, "tsc"));
    fs.utimesSync(directory, 1, 1);
    const first = read();
    assert.deepEqual(
      first,
      several ? [library, source, second, library] : [source, library],
    );
    assert.equal(read(), first);
    ledger.row("another compiler has its own libraries", () => {
      const other = path.join(root, "other", "tsc");
      fs.mkdirSync(path.dirname(other), { recursive: true });
      assert.equal(CompilerProgramFiles.fromHost(report, other), undefined);
      assert.deepEqual(read(), first);
    });
    fs.unlinkSync(library);
    fs.utimesSync(directory, 1, 1);
    ledger.row("missing library with restored directory time", () => {
      assert.equal(read(), undefined);
    });
    fs.mkdirSync(library);
    fs.utimesSync(directory, 1, 1);
    ledger.row("a directory cannot replace a library", () => {
      assert.equal(read(), undefined);
    });
    fs.rmdirSync(library);
    fs.writeFileSync(library, "");
    fs.utimesSync(directory, 1, 1);
    assert.deepEqual(read(), first);
  }

  // Exercise a linked installation on Windows without file link privileges.
  const install = path.join(root, "install");
  const linked = path.join(root, "linked");
  fs.mkdirSync(install);
  if (process.platform === "win32") fs.symlinkSync(install, linked, "junction");
  else fs.mkdirSync(linked);
  const target = path.join(install, "lib.es5.d.ts");
  const library = path.join(linked, "lib.es5.d.ts");
  const second = path.join(linked, "lib.dom.d.ts");
  fs.writeFileSync(target, "");
  fs.writeFileSync(second, "");
  if (process.platform !== "win32") fs.symlinkSync(target, library, "file");
  const report = [es5, dom];
  const read = () =>
    CompilerProgramFiles.fromHost(report, path.join(linked, "tsc"));
  fs.utimesSync(install, 1, 1);
  assert.deepEqual(read(), [library, second]);
  fs.unlinkSync(target);
  fs.utimesSync(install, 1, 1);
  ledger.row("missing library link target", () => {
    assert.equal(read(), undefined);
  });
  fs.writeFileSync(target, "");
  assert.deepEqual(read(), [library, second]);
  fs.writeFileSync(source, "");
  ledger.row("a bundled name must belong to the compiler directory", () => {
    const outside = ["bundled:///libs/../source.ts"];
    assert.equal(
      CompilerProgramFiles.fromHost(outside, path.join(install, "tsc")),
      undefined,
    );
  });
  ledger.throwIfFailed("watch accepted an unavailable bundled library");
}
