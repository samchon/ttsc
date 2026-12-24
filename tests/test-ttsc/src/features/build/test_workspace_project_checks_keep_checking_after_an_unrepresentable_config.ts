import assert from "node:assert/strict";
import path from "node:path";

import { resolvePhysicalProjectPath } from "../../../../../packages/ttsc/src/compiler/internal/project/resolvePhysicalProjectPath";
import { createWorkspaceProjectChecks } from "../../../../../packages/ttsc/src/launcher/internal/createWorkspaceProjectChecks";
import { RuntimeFilesystem } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeFilesystem";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies a config whose physical path no string can hold is refused, and that
 * the refusal affects only its own workspace check.
 *
 * Linux admits any bytes in a file name. A lossy spelling of such a path names
 * another file, so reading it would check the wrong project.
 *
 * 1. Turn the bytes of physical paths into a string or a witness, and require only
 *    the witness to be refused.
 * 2. Queue a refused config twice before an ordinary one, in both lanes.
 * 3. Use the refused config as a cycle boundary and then as the selected config.
 *
 * @evidence contracts/testing.md#behavioral-verification The production encoder, path resolver and both queues run with the native lookup passed in; the returned paths, reports and checked configs are observed.
 * @evidence contracts/testing.md#independent-expectations A byte path with 0xff, a cut sequence or an overlong one is not UTF-8 by its definition. U+FFFD itself is, although decoding the others yields it.
 * @evidence contracts/testing.md#distinguishing-cases An absent path keeps its spelling while a byte path is refused. A refused delegated config reports one error, as the default config it only ends a cycle, and as the consumer it aborts the queue.
 * @evidence contracts/testing.md#execution-ownership The case touches no file and starts no process, so every system runs all of it.
 */
export async function test_workspace_project_checks_keep_checking_after_an_unrepresentable_config(): Promise<void> {
  // 1. Which paths a string can hold.
  const bytes = (...parts: (number | string)[]) =>
    Buffer.concat(
      parts.map((part) =>
        typeof part === "string" ? Buffer.from(part) : Buffer.from([part]),
      ),
    );
  const location = path.resolve("alias.json");
  const resolve = (physical: Buffer) =>
    resolvePhysicalProjectPath(location, "extended config", () =>
      RuntimeFilesystem.nativePathWitness(physical),
    );
  const ledger = new TestFailureLedger();
  for (const spelling of ["/a/tsconfig.json", "/a/é-\ufffd-😀.json"])
    ledger.row(spelling, () =>
      assert.equal(resolve(bytes(spelling)), spelling),
    );
  const witnesses = new Set<string>();
  for (const physical of [
    bytes("/a/", 0xff, ".json"),
    bytes("/a/", 0xfe, ".json"),
    bytes("/a/", 0xc3),
    bytes("/a/", 0xc0, 0xaf),
  ])
    ledger.row(`bytes ${physical.toString("hex")}`, () => {
      witnesses.add(RuntimeFilesystem.nativePathWitness(physical));
      assert.throws(() => resolve(physical), {
        code: "TTSC_UNREPRESENTABLE_PROJECT_PATH",
        message: `ttsc: extended config has no UTF-8 physical path: ${location}`,
      });
    });
  ledger.throwIfFailed("a physical path was taken for another");
  assert.equal(witnesses.size, 4, "two byte paths never look the same");
  assert.equal(
    resolvePhysicalProjectPath(location, "extended config", () => {
      throw Object.assign(new Error("absent"), { code: "ENOENT" });
    }),
    location,
  );

  // 2 and 3. The queue around such a config.
  const refused = path.resolve("alias", "tsconfig.json");
  const consumer = path.resolve("tsconfig.json");
  const ordinary = path.resolve("ordinary.json");
  const physicalPath = (config: string) =>
    resolvePhysicalProjectPath(config, "selected config", () =>
      config === refused
        ? RuntimeFilesystem.nativePathWitness(bytes("/opaque-", 0xff))
        : config,
    );
  const check = (config: string) => {
    assert.equal(config, ordinary);
    return { diagnostics: [], status: 0, stderr: "", stdout: "ordinary ok\n" };
  };
  for (const [lane, startCycle] of [
    ["one-shot", () => createWorkspaceProjectChecks({}, check, physicalPath)],
    [
      "resident",
      () =>
        createWorkspaceProjectChecks.async(
          async (config) => check(config),
          undefined,
          physicalPath,
        ),
    ],
  ] as const)
    await ledger.rowAsync(`the ${lane} queue`, async () => {
      const result = await startCycle()(consumer, [refused, refused, ordinary]);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, `ttsc: ${ordinary}\nordinary ok\n`);
      assert.equal(
        result.stderr,
        `ttsc: ${refused}: ttsc: selected config has no UTF-8 physical path: ${refused}\n`,
      );
      assert.equal(result.diagnostics.length, 0);

      const owner = await startCycle()(consumer, [refused, ordinary], refused);
      assert.equal(owner.status, 0);
      assert.equal(owner.stdout, result.stdout);
      assert.equal(owner.stderr, "");

      await assert.rejects(
        async () => startCycle()(refused, [ordinary]),
        /selected config has no UTF-8 physical path/,
      );
    });
  ledger.throwIfFailed("a refused config ended more than its own check");
}
