import assert from "node:assert/strict";
import path from "node:path";

import { allocateEvaluationDirectory } from "../../../../../packages/ttsc/src/plugin/internal/load/allocateEvaluationDirectory";

/**
 * Verifies the scratch folder of a typed descriptor evaluation is taken from
 * the best parent that accepts it.
 *
 * The generated entry imports the descriptor by a relative path, which two
 * Windows volumes do not have between them. A temporary folder that refuses a
 * file must not end the load while another one would accept it.
 *
 * 1. State the parents of a Windows and a POSIX system, and which refuse.
 * 2. Compare the parents tried in order, and the folder returned.
 * 3. Require the first refusal once all refused, and any other error at once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production order runs over supplied parents and answers.
 * @evidence contracts/testing.md#independent-expectations Each expected order is written out from the volumes in the row.
 * @evidence contracts/testing.md#distinguishing-cases Parents on the same and on other volumes, a record store on each, none at all, one, some and all refusing, and an error that is no refusal.
 * @evidence contracts/testing.md#execution-ownership A unit over literal paths; it touches no file.
 */
export function test_descriptor_scratch_is_allocated_where_its_entry_can_be_reached(): void {
  const refuse = (code: string, parent: string) =>
    Object.assign(new Error(`${code}: ${parent}`), { code });
  for (const [name, paths, candidates, record, codes, tried, outcome] of [
    ["first", path.win32, ["D:\\t", "D:\\u"], undefined, [], ["D:\\t"], 0],
    [
      "the volume of the descriptor",
      path.win32,
      ["C:\\t", "D:\\t"],
      undefined,
      [],
      ["D:\\t"],
      0,
    ],
    [
      "the record store before another volume",
      path.win32,
      ["C:\\t"],
      "D:\\store",
      [],
      ["D:\\store"],
      0,
    ],
    [
      "a record store on another volume",
      path.win32,
      ["C:\\t"],
      "E:\\store",
      [],
      ["C:\\t"],
      0,
    ],
    [
      "each refusal in turn",
      path.win32,
      ["C:\\t", "D:\\t", "C:\\t", "E:\\t"],
      "D:\\store",
      ["EACCES", "EROFS", "EPERM"],
      ["D:\\t", "D:\\store", "C:\\t", "E:\\t"],
      3,
    ],
    [
      "one POSIX volume",
      path.posix,
      ["/a", "/b"],
      "/store",
      ["EACCES", "EACCES"],
      ["/a", "/b", "/store"],
      2,
    ],
    [
      "all refused",
      path.posix,
      ["/a", "/b"],
      undefined,
      ["EROFS", "EACCES"],
      ["/a", "/b"],
      "EROFS: /a",
    ],
    [
      "another error",
      path.posix,
      ["/a", "/b"],
      "/store",
      ["ENOSPC"],
      ["/a"],
      "ENOSPC: /a",
    ],
    ["no parent", path.posix, [], undefined, [], [], undefined],
  ] as [
    name: string,
    paths: typeof path,
    candidates: string[],
    record: string | undefined,
    codes: string[],
    tried: string[],
    outcome: number | string | undefined,
  ][]) {
    const asked: string[] = [];
    let records = 0;
    const run = () =>
      allocateEvaluationDirectory({
        allocate: (parent) => {
          asked.push(parent);
          const code = codes[asked.length - 1];
          if (code !== undefined) throw refuse(code, parent);
          return paths.join(parent, "scratch");
        },
        candidates: candidates.map((directory) => ({ directory })),
        paths,
        recordParent: () => (++records, record),
        source:
          paths === path.win32 ? "D:\\project\\plugin" : "/project/plugin",
      });
    if (typeof outcome === "string")
      assert.throws(run, { message: outcome }, name);
    else
      assert.equal(
        run(),
        outcome === undefined
          ? undefined
          : paths.join(tried[outcome]!, "scratch"),
        name,
      );
    assert.deepEqual(asked, tried, name);
    if (name === "first")
      assert.equal(records, 0, "the store is asked only when it is needed");
  }
}
