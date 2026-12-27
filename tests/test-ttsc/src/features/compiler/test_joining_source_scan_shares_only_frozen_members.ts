import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { JoiningSourceScan } from "../../../../../packages/ttsc/src/compiler/internal/build/JoiningSourceScan";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the joining scan shares paths without sharing disk observations.
 *
 * Repeated edits of one source used to read every Program path (#3530).
 *
 * 1. Count reads while changing imports in a member with a different spelling.
 * 2. Move a package export between scans and require a fresh answer.
 * 3. Withdraw and replace the list, then edit a mutable list in place.
 *
 * @evidence contracts/testing.md#behavioral-verification The production scan reads real imports and a manifest. A proxy records every access to a reported file name.
 * @evidence contracts/testing.md#independent-expectations The fixture supplies one package declaration and one local target. Only an import of a listed target can avoid a new listing. Frozen paths need at most one traversal.
 * @evidence contracts/testing.md#distinguishing-cases Fresh and repeated imports, a moved export, an empty report without edits, a same-length replacement and an alias write separate the lifetimes of each input.
 * @evidence contracts/testing.md#execution-ownership This exported unit owns temporary files and calls the scan directly without a watch process.
 */
export function test_joining_source_scan_shares_only_frozen_members(): void {
  const root = TestProject.tmpdir("ttsc-joining-members-");
  const entry = path.join(root, "entry.ts");
  const spelling = [root, ".", "entry.ts"].join(path.sep);
  const helper = path.join(root, "helper.ts");
  const folder = path.join(root, "node_modules", "dep");
  const api = path.join(folder, "api.d.ts");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(helper, "export {};");
  fs.writeFileSync(api, "export {};");
  const target = (file: string): void => {
    fs.writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ exports: { ".": file } }),
    );
  };
  target("./api.d.ts");
  let reads = 0;
  const held = new Proxy(Object.freeze([spelling, helper, api]), {
    get(target, key, receiver) {
      if (typeof key === "string" && /^\d+$/.test(key)) ++reads;
      return Reflect.get(target, key, receiver);
    },
  });
  const scan = new JoiningSourceScan();
  const change = { changed: [entry], complete: true } as const;
  const edit = (text: string, files: readonly string[] = held): boolean => {
    fs.writeFileSync(entry, text);
    return scan.joins(change, files);
  };
  assert.equal(edit("export {};"), false);
  assert.equal(edit('import "./helper";'), false);
  assert.equal(edit('import "dep";'), false);
  assert.equal(edit('import "dep";\n'), false);
  assert.ok(reads <= held.length, "the joining scan reread a frozen list");

  assert.equal(edit("export {};"), false);
  target("./other.d.ts");
  assert.equal(edit('import "dep";'), true);
  assert.equal(edit('import "dep";'), false);
  assert.equal(scan.joins({ complete: true }, []), false);
  assert.equal(edit('import "dep";'), true);

  const other = Object.freeze([helper, api, path.join(root, "other.ts")]);
  assert.equal(scan.joins({ complete: true }, other), false);
  assert.equal(edit('import "dep";'), true);
  assert.equal(edit("export {};", other), true);
  const mutable = [spelling, api];
  assert.equal(edit("export {};", mutable), false);
  mutable[0] = helper;
  assert.equal(edit("export {};", mutable), true);
  mutable[0] = entry;
  assert.equal(edit('import "./helper";', mutable), true);
  mutable[1] = helper;
  scan.forget();
  assert.equal(edit('import "./helper";', mutable), false);
}
