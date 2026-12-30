import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveGoCompiler } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveGoCompiler";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the search for the bundled Go compiler never takes another file for
 * a package whose path is no text, and tells that it skipped the package.
 *
 * Node reads such a path as text and so names another folder. What stands there
 * would be started as the compiler. Where nothing does, the search once passed
 * over the installed package without a word (samchon/ttsc#3837).
 *
 * 1. Install the Go package of this platform into a private tree. Where no folder
 *    can have such a name, require its compiler and stop.
 * 2. On Linux, link the package to a folder whose name is no text.
 * 3. Search twice for each thing that stands or stood at the name that Node reads.
 *    Require the refusal of a whole package there, and otherwise the next place
 *    of the search with one line about the skipped package.
 *
 * @evidence contracts/testing.md#behavioral-verification The selector of the build searches the private tree, as it searches the tree of an installed ttsc.
 * @evidence contracts/testing.md#independent-expectations The case writes the package at the path that npm gives it. The refusal and the line name the installed path, which is text. Release 0.41.2 went on to the same place, without a line.
 * @evidence contracts/testing.md#distinguishing-cases Other systems than Linux find the ordinary package. The rows are the ends that Node's lookup of the other name can have: an answer, a remembered answer, and an error of the file system with three codes. Only the answer is another package. `test_go_compiler_is_found_in_the_documented_order` covers the other places.
 * @evidence contracts/testing.md#execution-ownership The case owns both package trees and their link. It starts neither Go file.
 */
export function test_bundled_go_package_selection_refuses_a_lossy_native_alias(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-bundled-go-alias-")),
  );
  const scope = path.join(root, "node_modules", "@ttsc");
  const name = `${process.platform}-${process.arch}`;
  const alias = path.join(scope, name);
  const twin = path.join(root, "sdk-\ufffd");
  const raw = Buffer.concat([Buffer.from(`${root}/sdk-`), Buffer.from([0xff])]);
  const native = (suffix: string): Buffer =>
    Buffer.concat([raw, Buffer.from(suffix)]);
  const binary = process.platform === "win32" ? "go.exe" : "go";
  const relative = `bin/go/bin/${binary}`;
  const lines: string[] = [];
  const search = (caller: string = "caller") =>
    resolveGoCompiler(
      { HOME: root },
      path.join(root, `${caller}.cjs`),
      (line) => void lines.push(line),
    );
  try {
    fs.mkdirSync(path.join(alias, "bin/go/bin"), { recursive: true });
    fs.writeFileSync(path.join(alias, relative), "fixture");
    if (process.platform !== "linux") {
      assert.deepEqual(search(), {
        binary: path.join(alias, relative),
        bundled: true,
        packageManifest: path.join(alias, "package.json"),
      });
      return;
    }
    const installed = path.join(root, "installed");
    fs.renameSync(alias, installed);
    fs.mkdirSync(native("/bin/go/bin"), { recursive: true });
    fs.writeFileSync(native(`/${relative}`), "fixture");
    fs.symlinkSync(raw, alias);
    const failures = new TestFailureLedger();
    // Node remembers each step, so the order of the rows belongs to them.
    for (const [name, stand] of [
      ["nothing has the lossy name", () => undefined],
      ["a file has the lossy name", () => fs.writeFileSync(twin, "")],
      ["a link to itself has the lossy name", () => fs.symlinkSync(twin, twin)],
      ["an empty folder has the lossy name", () => fs.mkdirSync(twin)],
      [
        "a whole package has the lossy name",
        () => fs.renameSync(installed, twin),
      ],
      ["the package of the lossy name was removed", () => undefined],
    ] as const)
      failures.row(name, () => {
        stand();
        lines.length = 0;
        const installedAt = path.join(alias, relative);
        try {
          if (name === "a whole package has the lossy name")
            assert.throws(() => search(name), {
              message: `ttsc: bundled Go executable has no UTF-8 physical path: ${installedAt}`,
            });
          else
            for (let time = 0; time < 2; ++time)
              assert.deepEqual(search(name), { binary: "go", bundled: false });
          assert.deepEqual(
            lines,
            name === "a whole package has the lossy name"
              ? []
              : [
                  `ttsc: skipped package @ttsc/${process.platform}-${process.arch}: its path is no UTF-8 text: ${installedAt}\n`,
                ],
          );
        } finally {
          const stood = fs.lstatSync(twin, { throwIfNoEntry: false });
          if (stood?.isDirectory()) fs.rmSync(twin, { recursive: true });
          else if (stood !== undefined) fs.unlinkSync(twin);
        }
      });
    failures.throwIfFailed("a package at a path without text");
  } finally {
    if (process.platform === "linux" && fs.existsSync(raw)) {
      if (fs.lstatSync(alias, { throwIfNoEntry: false })?.isSymbolicLink())
        fs.unlinkSync(alias);
      if (fs.existsSync(native(`/${relative}`)))
        fs.unlinkSync(native(`/${relative}`));
      for (const part of ["/bin/go/bin", "/bin/go", "/bin", ""])
        if (fs.existsSync(native(part))) fs.rmdirSync(native(part));
    }
    fs.rmSync(root, { recursive: true });
  }
}
