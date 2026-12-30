import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";

/**
 * Verifies that a GOROOT which JSON may have altered is trusted only when its
 * plain bytes say the same.
 *
 * JSON shows U+FFFD for a byte that is not UTF-8, and for U+FFFD itself. A
 * POSIX path can hold such a byte, so the shown path may name another SDK.
 *
 * 1. Report such a root in JSON and as its own UTF-8 bytes. It is kept.
 * 2. Report it as a byte that is not UTF-8. The root is dropped and nothing of the
 *    reading may be reused.
 * 3. On Windows a path is UTF-16 and cannot hold the byte. The root is kept in
 *    both rows and the bytes are not asked for.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reading runs over a tool on disk, and its values, its witness and the commands it sends are read.
 * @evidence contracts/testing.md#independent-expectations The bytes of both answers are authored, so the case knows which one the shown path stands for.
 * @evidence contracts/testing.md#distinguishing-cases Both rows show the same path in JSON and differ in one byte of the plain answer.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers as the selected version. The variables are passed in.
 */
export function test_a_goroot_with_a_replacement_character_is_confirmed_by_its_bytes(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-bytes-"));
  const module = path.join(root, "module");
  const tools = path.join(root, "tools");
  for (const directory of [module, tools]) fs.mkdirSync(directory);
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  AuthoredGoTool.settle();
  const spelled = `${root}/sdk-\ufffd`;
  const windows = process.platform === "win32";

  const ledger = new TestFailureLedger();
  for (const [name, bytes, confirmed] of [
    ["the character itself", Buffer.from(`${spelled}\n`), true],
    [
      "a byte that is not UTF-8",
      Buffer.from(`${root}/sdk-\xff\n`, "latin1"),
      false,
    ],
  ] as const)
    ledger.row(name, () => {
      let questions = 0;
      go.reply = (query) => {
        if (query.args[1] === "GOROOT") {
          ++questions;
          return { stdout: bytes };
        }
        if (SidecarEnvironment.read(query.env, "GOTOOLCHAIN") === "local")
          return undefined;
        const answer = JSON.parse(go.answer(query).stdout as string);
        return { stdout: JSON.stringify({ ...answer, GOROOT: spelled }) };
      };
      const witness: PluginBuildEnvironmentWitness.Record = new Map();
      const reading = go.run(() =>
        GoEnvironmentReading.read(
          go.binary,
          module,
          { GOENV: "off", PATH: tools, PATHEXT: ".EXE" },
          [],
          witness,
        ),
      );
      const kept = windows || confirmed;
      assert.equal(reading?.values.GOROOT, kept ? spelled : undefined);
      assert.equal(PluginBuildEnvironmentWitness.holds(witness), kept);
      // A confirmed root belongs to the toolchain that Go starts instead of this
      // tool, so the environment is read once more and confirmed again.
      assert.equal(questions, windows ? 0 : confirmed ? 2 : 1);
    });
  ledger.throwIfFailed("A shown GOROOT was judged wrongly");
}
