import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import { SuppliedChild, suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies a session asks for the publishers of a project again only when the
 * proof of its last answer or a file behind it moved, and survives a proof that
 * cannot be released.
 *
 * Discovery can build a plugin. Asked by every request, it would cost each
 * answer that time. A failed release that ended the session would leave the
 * editor without a graph.
 *
 * 1. Ask twice while the proof stands, and require one discovery.
 * 2. Edit the config the answer came from, and require a second one.
 * 3. Let the proof expire and the release of both proofs fail. Require one error
 *    with both causes.
 * 4. Let the releases succeed again, and require an answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The public session drives its real publication and staleness check over a real config file; the discoveries, released proofs, answers and the error are read.
 * @evidence contracts/testing.md#independent-expectations The test counts its own discoveries and authors both failures. A project without a publisher is proven by its proof and its config, so only their movement may ask again.
 * @evidence contracts/testing.md#distinguishing-cases A standing proof contrasts with an expired one, and an unchanged config with an edited one. The old and the new proof fail in one request, and the next request has the same old proof to release.
 * @evidence contracts/testing.md#execution-ownership Supplied programs and streams in this process over a temporary folder; nothing is started, and the session is closed.
 */
export async function test_ttscgraph_session_keeps_what_a_current_proof_covers(): Promise<void> {
  const { steps } = serveContract();
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-proof-"),
  );
  const config = path.join(temporary, "tsconfig.json");
  fs.writeFileSync(config, "{}");
  let discoveries = 0;
  let current = true;
  let failing = false;
  const refusals = [new Error("old proof"), new Error("new proof")];
  const supplied = suppliedGraphHost({
    temporary,
    building: async () => {
      discoveries++;
    },
    current: () => current,
    releasing: async () => {
      if (failing) throw refusals.shift();
    },
    spawn: () => {
      const child = new SuppliedChild();
      child.onWrite = (line) => {
        const step = steps[child.written.length === 1 ? 0 : 1]!;
        const { id } = JSON.parse(line);
        child.stdout.write(`${JSON.stringify({ ...step.response, id })}\n`);
      };
      child.onEnd = () => child.close(0);
      return child;
    },
  });
  const session = new TtscGraphSession(
    {
      cwd: temporary,
      tsconfig: "tsconfig.json",
      binary: "/producer/ttscgraph",
    },
    supplied.host,
  );
  try {
    const first = await session.graph();
    assert.equal(await session.graph(), first);
    assert.deepEqual([discoveries, supplied.released.proofs], [1, 0]);

    fs.writeFileSync(config, '{ "files": [] }');
    await session.graph();
    assert.deepEqual([discoveries, supplied.released.proofs], [2, 1]);

    current = false;
    failing = true;
    const causes = [...refusals];
    await assert.rejects(session.graph(), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.message, "@ttsc/graph: artifact cleanup failed");
      assert.deepEqual(error.errors, causes);
      return true;
    });
    failing = false;
    assert.equal(await session.graph(), first);
    assert.equal(discoveries, 4);
    assert.equal(supplied.started.length, 1);
  } finally {
    await session.close();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
