import assert from "node:assert/strict";
import path from "node:path";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies the owner of a host that names every Program file for every edit
 * tells its client about an unchanged list in one field.
 *
 * A plugin brings its own host, which may not know that a client can hold a
 * list. The owner then resolved and copied thousands of paths for every edit of
 * a large project (samchon/ttsc#2903). A list it withheld by mistake would
 * leave the watch with the files of an older Program.
 *
 * 1. Let a host answer one request after another, for two projects, with the same
 *    list, another one, none, one nobody can use, and after a release.
 * 2. Require a list exactly where the client holds another one or none.
 * 3. Send conflicting reports and a list on release. Reopen the project.
 *
 * @evidence contracts/testing.md#behavioral-verification The production owner runs against a host that lives in this process, and its results are compared.
 * @evidence contracts/testing.md#independent-expectations Each row authors one answer and what the client must be told after the rows before it.
 * @evidence contracts/testing.md#distinguishing-cases An absent list can confirm reuse. An unusable list overrides that claim and a release overrides even a valid list for its project alone.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and no thread.
 */
export async function test_resident_check_process_owner_sends_an_unchanged_file_list_once(): Promise<void> {
  const reply = {
    status: 0,
    stdout: "",
    stderr: "",
    telemetry: { pid: 7, programLoads: 1, programUpdates: 0, reused: true },
  };
  let answer: object = {};
  const starter = AuthoredHostProcess.starter({
    line: (_, host) =>
      void host.stdout.write(`${JSON.stringify({ ...reply, ...answer })}\n`),
  });
  const owner = new ResidentCheckProcessHost(
    { args: ["check-serve"], binary: "/host", cwd: "/x", env: {} },
    starter.start,
  );
  const a = path.resolve("a.ts");
  const b = path.resolve("b.ts");
  const c = path.resolve("c.ts");
  // As a host spells it that knows no separator of its own.
  const files = (...names: string[]) => ({
    programFiles: names.map((name) => name.replaceAll("\\", "/")),
  });
  const library = "bundled:///libs/lib.d.ts";
  const listed = (...names: string[]) => ({ programFiles: names });
  const held = { programFilesHeld: true };
  const refused = { programFilesHeld: false };
  const ledger = new TestFailureLedger();
  for (const [name, project, told, expected, release] of [
    ["the first answer", "", files(library, a), listed(library, a)],
    ["an edit", "", files(library, a), held],
    ["a new source", "", files(library, a, b), listed(library, a, b)],
    ["an edit after it", "", files(library, a, b), held],
    ["a renamed source", "", files(library, a, c), listed(library, a, c)],
    ["a removed source", "", files(library, a), listed(library, a)],
    ["a failed load", "", {}, {}],
    ["its repair", "", files(library, a), held],
    ["another project", "/y", files(library, a), listed(library, a)],
    ["an unusable list", "", { programFiles: ["a.ts"] }, refused],
    ["the list after it", "", files(library, a), listed(library, a)],
    ["an edit beside it", "/y", files(library, a), held],
    ["a release", "/y", {}, {}, true],
    ["the project again", "/y", files(library, a), listed(library, a)],
    [
      "invalid list over unchanged marker",
      "/y",
      { programFiles: [], programFilesUnchanged: true },
      refused,
    ],
    ["after a conflict", "/y", files(library, a), listed(library, a)],
    [
      "valid list over unchanged marker",
      "/y",
      { ...files(b), programFilesUnchanged: true },
      listed(b),
    ],
    ["release carrying a list", "/y", files(b), {}, true],
    ["first list after release", "/y", files(b), listed(b)],
    ["release with marker", "/y", { programFilesUnchanged: true }, {}, true],
    ["first list after confirmation", "/y", files(b), listed(b)],
    ["the first project", "", files(library, a), held],
  ] as const)
    await ledger.rowAsync(name, async () => {
      answer = told;
      assert.deepEqual(
        await owner.request("x\n", project, release),
        { ...reply, diagnostics: [], ...expected },
        name,
      );
    });
  await owner.close();
  ledger.throwIfFailed("the client was told another list than it holds");
}
