import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";

import { ResidentCheckProcessHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies that a resident check keeps a disputed file without certifying its
 * contents, so the watch still hears its next edit (#3461).
 *
 * 1. Report hashes and absence under several spellings of one path.
 * 2. Keep every declared file and only the hashes that agree.
 * 3. Reuse the same host for a later agreement and an agreed absence.
 * 4. Require malformed hashes and relative keys to retire their hosts.
 *
 * @evidence contracts/testing.md#behavioral-verification The production process owner decodes each reply over its ordinary streams.
 * @evidence contracts/testing.md#independent-expectations Dot segments preserve a path. Only agreement identifies one content or absence. The directory marker follows the native protocol's DirectoryDigest.
 * @evidence contracts/testing.md#distinguishing-cases Both orders and a return to the initial hash reject first and last wins. An independent file and a following answer check the scope of rejection.
 * @evidence contracts/testing.md#execution-ownership AuthoredHostProcess supplies the in-process test-ttsc unit with streams. The case closes the owner on every exit.
 */
export async function test_resident_check_process_requires_agreeing_host_hashes(): Promise<void> {
  const file = path.resolve("input");
  const dot = `${path.dirname(file)}/./input`;
  const third = `${path.dirname(file)}/././input`;
  const other = path.resolve("other");
  const a = "a".repeat(64);
  const b = createHash("sha256")
    .update("ttsc:host-input:directory\0")
    .digest("hex");
  const reply = {
    status: 0,
    stdout: "",
    stderr: "",
    telemetry: { pid: 7, programLoads: 1, programUpdates: 0, reused: true },
    hostInputs: [file, other],
  };
  const starter = AuthoredHostProcess.starter({
    line: (line, host) => {
      const answer = { ...reply, hostInputHashes: JSON.parse(line) };
      host.stdout.write(`${JSON.stringify(answer)}\n`);
    },
  });
  const open = () =>
    new ResidentCheckProcessHost(
      { args: ["check-serve"], binary: "/host", cwd: "/x", env: {} },
      starter.start,
    );
  const owner = open();
  const ledger = new TestFailureLedger();
  try {
    for (const [row, hashes, expected] of [
      ["change", { [file]: a, [dot]: b }, {}],
      ["reverse", { [dot]: b, [file]: a }, {}],
      ["repeated", { [file]: a, [dot]: b, [third]: a }, {}],
      ["appeared", { [dot]: null, [file]: a }, {}],
      ["vanished", { [file]: a, [dot]: null }, {}],
      ["equal", { [file]: a, [dot]: a }, { [file]: a }],
      ["absent", { [file]: null, [dot]: null }, { [file]: null }],
    ] as const)
      await ledger.rowAsync(row, async () => {
        const line = JSON.stringify({ ...hashes, [other]: b });
        const result = await owner.request(`${line}\n`);
        assert.deepEqual(result.hostInputs, reply.hostInputs);
        assert.deepEqual(result.hostInputHashes, { ...expected, [other]: b });
      });
  } finally {
    await owner.close();
  }
  for (const malformed of [{ [file]: "short" }, { relative: a }])
    await ledger.rowAsync("malformed witness", async () => {
      const invalid = open();
      try {
        await assert.rejects(
          invalid.request(`${JSON.stringify(malformed)}\n`),
          /malformed reply/,
        );
      } finally {
        await invalid.close();
      }
    });
  ledger.throwIfFailed("conflicting resident hashes survived");
}
