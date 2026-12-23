import assert from "node:assert/strict";
import path from "node:path";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies the client of a resident host keeps the last file list the host sent
 * and gives it back for every answer that means it.
 *
 * A host once named every Program file for every edit (samchon/ttsc#2771). It
 * now leaves out a list equal to the last one it sent, but only for a client
 * that says it holds that list. A client that answered with another list would
 * make the watch follow files of an older Program, and one that claimed a list
 * it lost would never learn the files.
 *
 * 1. Send requests to a host that lives in this test, one after another.
 * 2. Answer each with a list, no list, a refused list, or the held list.
 * 3. Require the claim each request makes and the list each caller gets, which is
 *    the very array of the earlier answer when the host means that one.
 * 4. Send two requests at once, whose answers replace the list in between.
 * 5. Do the same for two projects of one process, release one of them, and ask for
 *    it again before its release was answered.
 * 6. Close the client, and require a later request to be refused, a payload that
 *    cannot be serialized to fail alone, and the client of the next host to
 *    claim nothing.
 * 7. Take the lock of the starts, as another thread does. The client starts its
 *    host once the lock is free, and a client closed meanwhile ends at once
 *    without a host. A failed start rejects the request.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client and its transport run against a host behind the start function they take; the written lines and the resolved results are observed.
 * @evidence contracts/testing.md#independent-expectations Each row authors one answer, the claim before it and the list its caller must get.
 * @evidence contracts/testing.md#distinguishing-cases A failed load without a list keeps the held one, a refused list ends it, and an answer that means a list the client lost carries none. A waiting start happens after the release for a live client and never for a closed one.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and no thread.
 */
export async function test_resident_check_process_keeps_the_last_file_list_of_its_host(): Promise<void> {
  /** Start a client whose host answers with the queued fields, in order. */
  const open = () => {
    const requests: Record<string, unknown>[] = [];
    const answers: object[] = [];
    const starter = AuthoredHostProcess.starter({
      line: (line, host) => {
        requests.push(JSON.parse(line) as Record<string, unknown>);
        const answer = answers.shift();
        assert.ok(answer !== undefined, "the client sent no such request");
        host.stdout.write(
          `${JSON.stringify({
            status: 0,
            stderr: "",
            stdout: "",
            telemetry: {
              pid: 7,
              programLoads: 1,
              programUpdates: 0,
              reused: true,
            },
            ...answer,
          })}\n`,
        );
      },
    });
    const client = new ResidentCheckProcess(
      { args: [], binary: "/host", cwd: "/x", env: {} },
      starter.start,
    );
    /** Send all payloads at once and read the lists, then the claims. */
    const ask = async (
      ...asked: [payload: ResidentCheckRequest, answer: object][]
    ) => {
      answers.push(...asked.map(([, answer]) => answer));
      const results = await Promise.all(
        asked.map(([payload]) => client.request(payload)),
      );
      return {
        claims: requests
          .splice(0)
          .map(({ programFilesHeld }) => programFilesHeld),
        lists: results.map(({ programFiles }) => programFiles),
        results,
      };
    };
    return { ask, client };
  };

  const { ask, client } = open();
  const first = [path.resolve("a.ts")];
  const second = [path.resolve("a.ts"), path.resolve("b.ts")];
  const same = { programFilesUnchanged: true };
  const ledger = new TestFailureLedger();
  let kept: readonly string[] | undefined;
  for (const [name, claim, answer, files] of [
    ["the first answer", undefined, { programFiles: first }, first],
    ["an edit", true, same, first],
    ["a failed load", true, {}, undefined],
    ["the repair", true, same, first],
    ["a new source", true, { programFiles: second }, second],
    ["an edit after it", true, same, second],
    ["a refused list", true, { programFiles: ["a.ts"] }, undefined],
    ["an answer that means it", undefined, same, undefined],
    ["the list again", undefined, { programFiles: first }, first],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const { claims, lists, results } = await ask([
        { changed: first, complete: true },
        answer,
      ]);
      assert.deepEqual(claims, [claim]);
      assert.deepEqual(lists, [files]);
      if ("programFiles" in answer) kept = lists[0];
      else if (files !== undefined)
        assert.equal(lists[0], kept, "the same array");
      assert.equal("programFilesHeld" in results[0]!, false);
    });
  ledger.throwIfFailed("the client held another list than its host");

  // The second request claims the list the first answer then replaces. The host
  // compared with the replacement, and so does the client.
  const both = await ask(
    [{ invalidate: true }, { programFiles: second }],
    [{}, same],
  );
  assert.deepEqual(both.claims, [true, true]);
  assert.deepEqual(both.lists, [second, second]);
  assert.equal(both.lists[0], both.lists[1]);

  // One process may check several projects, each with a list of its own, which
  // ends with the project's release.
  const project = ["--tsconfig=/y/tsconfig.json"];
  const own = [path.resolve("y", "a.ts")];
  const one = async (payload: ResidentCheckRequest, answer: object) => {
    const { claims, lists } = await ask([payload, answer]);
    return [claims[0], lists[0]];
  };
  assert.deepEqual(await one({ project }, { programFiles: own }), [
    undefined,
    own,
  ]);
  assert.deepEqual(await one({}, same), [true, second]);
  assert.deepEqual(await one({ project }, same), [true, own]);
  await one({ project, release: true }, {});
  assert.deepEqual(await one({ project }, {}), [undefined, undefined]);
  assert.deepEqual(await one({}, same), [true, second]);

  // A request sent before the release was answered still claims the list. The
  // host dropped it and sends another, which the release's reply must not end.
  await one({ project }, { programFiles: own });
  const overlapping = await ask(
    [{ project, release: true }, {}],
    [{ project }, { programFiles: second }],
  );
  assert.deepEqual(overlapping.claims, [true, true]);
  assert.deepEqual(overlapping.lists[1], second);
  assert.deepEqual(await one({ project }, same), [true, second]);

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  await assert.rejects(
    client.request(circular as ResidentCheckRequest),
    TypeError,
  );
  assert.deepEqual(await one({}, same), [true, second], "it failed alone");

  await client.close();
  await client.waitForExit();
  await assert.rejects(client.request({}), /disposed/);

  // The host started in its place has sent no list yet.
  const next = open();
  assert.deepEqual((await next.ask([{}, { programFiles: first }])).claims, [
    undefined,
  ]);
  await next.client.close();

  // Another thread may hold the lock of the starts, long before it is free.
  const waiting = () => {
    const lock = new Int32Array(new SharedArrayBuffer(8));
    Atomics.store(lock, 0, 1);
    const starter = AuthoredHostProcess.starter({});
    const client = new ResidentCheckProcess(
      { args: [], binary: "/host", cwd: "/x", env: {} },
      starter.start,
      lock,
    );
    const release = async () => {
      // Waiters wake in their order, so the client has acted before this one.
      const woken = Atomics.waitAsync(lock, 0, 1).value;
      Atomics.store(lock, 0, 0);
      Atomics.notify(lock, 0);
      await woken;
    };
    return { client, release, starter };
  };
  const late = waiting();
  assert.equal(late.starter.hosts.length, 0, "the caller runs on");
  await late.release();
  assert.equal(late.starter.hosts.length, 1);
  await late.client.close();

  // A stop meanwhile is answered at once, and no host starts behind it.
  const stopped = waiting();
  const refused = assert.rejects(stopped.client.request({}), /disposed/);
  await stopped.client.close();
  await refused;
  await stopped.client.waitForExit();
  await stopped.release();
  assert.equal(stopped.starter.hosts.length, 0);

  // A host that cannot start fails its requests and leaves nothing to join.
  const missing = new ResidentCheckProcess(
    { args: [], binary: "/host", cwd: "/x", env: {} },
    () => {
      throw new Error("no such host");
    },
  );
  await assert.rejects(missing.request({}), /no such host/);
  await missing.close();
}
