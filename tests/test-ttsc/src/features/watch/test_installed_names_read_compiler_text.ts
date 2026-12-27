import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { InstalledNames } from "../../../../../packages/ttsc/src/launcher/internal/watch/InstalledNames";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch keeps the package an encoded declaration can resolve
 * while its files are still arriving (#3479).
 *
 * 1. Write imports with escaped letters, separators and a line continuation.
 *    Resolve a mapped import through an escaped JSON value.
 * 2. Ask about the decoded packages and their near misses under UTF-8 and
 *    both byte orders of UTF-16.
 * 3. Change only the mapping and ask again with the same declaration stamp.
 *
 * @evidence contracts/testing.md#behavioral-verification InstalledNames reads a temporary declaration and manifest through its production entry.
 * @evidence contracts/testing.md#independent-expectations Each spelling is written out beside the intended package and an unrelated prefix.
 * @evidence contracts/testing.md#distinguishing-cases Escapes affect an ordinary package, a scope, the mapped import marker and its target. A manifest edit leaves the declaration unchanged.
 * @evidence contracts/testing.md#execution-ownership One in-process unit uses native files without a compiler or native watcher.
 */
export function test_installed_names_read_compiler_text(): void {
  const folder = path.join(
    TestProject.tmpdir("ttsc-names-"),
    "node_modules",
    "dep",
  );
  fs.mkdirSync(folder, { recursive: true });
  const member = path.join(folder, "index.d.ts");
  const manifest = path.join(folder, "package.json");
  const members = new Map([["member", member]]);
  const names = new InstalledNames();
  const source = [
    'export * from "f\\u006fo";',
    'export * from "@org\\x2fother/sub";',
    "import 'ba\\\nr';",
    'import "\\u0023local";',
    'import "plain";',
  ].join("\n");
  const encoded = Buffer.from("\ufeff" + source, "utf16le");
  const ask = (stamp: string): string[] => [
    ...names.among(
      ["foo", "f", "@org/other", "bar", "mapped", "map", "plain", "next"],
      members,
      () => stamp,
    ),
  ];
  fs.writeFileSync(manifest, '{"imports":{"#local":"map\\u0070ed"}}');
  for (const [index, bytes] of [
    Buffer.from(source),
    encoded,
    Buffer.from(encoded).swap16(),
  ].entries()) {
    fs.writeFileSync(member, bytes);
    assert.deepEqual(
      ask(String(index)),
      ["foo", "@org/other", "bar", "mapped", "plain"],
      "lost an encoded package",
    );
  }
  fs.writeFileSync(manifest, '{"imports":{"#local":"next"}}');
  assert.deepEqual(ask("2"), ["foo", "@org/other", "bar", "plain", "next"]);
}
