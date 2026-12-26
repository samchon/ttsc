import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { SourceImports } from "../../../../../packages/ttsc/src/compiler/internal/input/SourceImports";
import { SilentImportScan } from "../../../../../packages/ttsc/src/launcher/internal/watch/SilentImportScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that both import scans read the compiler's source text (#3407).
 *
 * 1. Encode one import in both UTF-16 orders and in UTF-8.
 * 2. Check the byte shortcut and both scans across a body edit.
 * 3. Suppress a binding and compare it with a checked binding.
 *
 * @evidence contracts/testing.md#behavioral-verification The byte and text readers and both watch decisions consume temporary files.
 * @evidence contracts/testing.md#independent-expectations The authored module name survives each byte order. An incomplete trailing UTF-16 unit contributes no text.
 * @evidence contracts/testing.md#distinguishing-cases Marked and unmarked UTF-8 retain the byte shortcut for plain bindings. A suppressed binding needs the full reading in every encoding.
 * @evidence contracts/testing.md#execution-ownership The exported unit runs the scans directly without a compiler process or watcher.
 */
export function test_source_imports_decode_compiler_text(): void {
  const root = TestProject.tmpdir("ttsc-import-encoding-");
  const file = path.join(root, "main.ts");
  const files = new Map([[file, file]]);
  const change = { changed: [file], complete: true } as const;
  const buffer = Buffer.alloc(512);
  const name = "café-🌱";
  const effect = `import "${name}";`;
  const binding = `import x from "${name}";`;
  for (const encoding of ["le", "be", "le-odd", "be-odd", "utf8", "bom"]) {
    const utf8 = encoding === "utf8" || encoding === "bom";
    const write = (source: string): void => {
      const text = encoding === "utf8" ? source : `\ufeff${source}`;
      const bytes = Buffer.from(text, utf8 ? "utf8" : "utf16le");
      if (encoding.startsWith("be")) bytes.swap16();
      fs.writeFileSync(file, bytes);
      if (encoding.endsWith("odd")) fs.appendFileSync(file, Buffer.of(0x7f));
    };
    const silent = new SilentImportScan();
    const read = (key: string): string =>
      silent.read(
        files,
        () => key,
        () => false,
      );
    const joining = new JoiningSourceScan();
    write(effect);
    assert.equal(
      SourceImports.plain(file, buffer),
      false,
      "UTF-16 effect escaped the byte scan",
    );
    assert.equal(read("first"), name);
    assert.equal(joining.joins(change, [file]), true);
    write(`${effect}\nexport const n = 1;`);
    assert.equal(read("body"), name);
    assert.equal(joining.joins(change, [file]), false);
    write(`// @ts-ignore\n${binding}`);
    assert.equal(read("ignored"), name);
    write(binding);
    assert.equal(SourceImports.plain(file, buffer), utf8);
    assert.equal(read("checked"), "");
  }
}
