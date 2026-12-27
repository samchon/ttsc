import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { ResidentCheckProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcess";
import { ResidentCheckProcessPool } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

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
 * 1. Send requests to an owner thread that lives in this test, one after another.
 *    Answer each with a list, no list, a refused list, or the held list.
 * 2. Require the claim each request makes and the very array each caller gets.
 * 3. Send two requests at once, whose answers replace the list in between. Do the
 *    same for two projects of one process, release one of them, and ask for it
 *    again before its release was answered. Include files on a release reply,
 *    switch between base spellings and vary project and release on each read.
 * 4. Retire the client, and require a later request to be refused and the client
 *    of the next host to claim nothing. Release one of two leases while its
 *    request is being encoded and check the next project on the wire.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client runs against the owner thread it is given; the posted lines and the resolved results are observed.
 * @evidence contracts/testing.md#independent-expectations Each row authors one answer, the claim before it and the list its caller must get.
 * @evidence contracts/testing.md#distinguishing-cases A failed load keeps the held list. A release cannot install another one, and a subsequent reuse marker cannot bring it back.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and no thread.
 */
export async function test_resident_check_process_keeps_the_last_file_list_of_its_host(): Promise<void> {
  const thread = new OwnerThread();
  const client = new ResidentCheckProcess(
    { args: [], binary: "/host", cwd: "/x", env: {} },
    thread as never,
  );
  const first = ["/x/a.ts"];
  const second = ["/x/a.ts", "/x/b.ts"];
  const ledger = new TestFailureLedger();
  for (const [name, claims, answer, files] of [
    ["the first answer", false, { programFiles: first }, first],
    ["an edit", true, { programFilesHeld: true }, first],
    ["a failed load", true, {}, undefined],
    ["the repair", true, { programFilesHeld: true }, first],
    ["a new source", true, { programFiles: second }, second],
    ["an edit after it", true, { programFilesHeld: true }, second],
    ["a refused list", true, { programFilesHeld: false }, undefined],
    ["an answer that means it", false, { programFilesHeld: true }, undefined],
    ["the list again", false, { programFiles: first }, first],
  ] as const)
    await ledger.rowAsync(name, async () => {
      const reply = client.request({ changed: ["/x/a.ts"], complete: true });
      const request = thread.take();
      assert.deepEqual(request.payload, {
        changed: ["/x/a.ts"],
        complete: true,
        ...(claims ? { programFilesHeld: true } : {}),
      });
      thread.answer(request.id, answer);
      const result = await reply;
      assert.equal(result.programFiles, files, "the same array");
      assert.equal("programFilesHeld" in result, false);
    });
  ledger.throwIfFailed("the client held another list than its host");

  // The second request claims the list the first answer then replaces. The host
  // compared with the replacement, and so does the client.
  const both = [client.request({ invalidate: true }), client.request({})];
  const requests = [thread.take(), thread.take()];
  assert.equal(requests[1]!.payload.programFilesHeld, true);
  thread.answer(requests[0]!.id, { programFiles: second });
  thread.answer(requests[1]!.id, { programFilesHeld: true });
  for (const result of await Promise.all(both))
    assert.equal(result.programFiles, second);

  // One process may check several projects, each with a list of its own, which
  // ends with the project's release.
  const project = ["--tsconfig=/y/tsconfig.json"];
  const ask = async (
    payload: ResidentCheckRequest,
    answer: object,
  ): Promise<[claims: unknown, files: unknown]> => {
    const reply = client.request(payload);
    const request = thread.take();
    thread.answer(request.id, answer);
    return [request.payload.programFilesHeld, (await reply).programFiles];
  };
  const same = { programFilesHeld: true };
  const own = ["/y/a.ts"];
  assert.deepEqual(await ask({ project }, { programFiles: own }), [
    undefined,
    own,
  ]);
  assert.deepEqual(await ask({}, same), [true, second]);
  assert.deepEqual(await ask({ project }, same), [true, own]);
  await ask({ project, release: true }, {});
  assert.deepEqual(await ask({ project }, {}), [undefined, undefined]);
  assert.deepEqual(await ask({}, same), [true, second]);

  // A request sent before the release was answered still claims the list. The
  // host dropped it and sends another, which the release's reply must not end.
  await ask({ project }, { programFiles: own });
  const overlapping = [
    client.request({ project, release: true }),
    client.request({ project }),
  ];
  const [released, reopened] = [thread.take(), thread.take()];
  assert.equal(reopened.payload.programFilesHeld, true);
  thread.answer(released.id, {});
  thread.answer(reopened.id, { programFiles: second });
  assert.equal((await Promise.all(overlapping))[1]!.programFiles, second);
  assert.deepEqual(await ask({ project }, same), [true, second]);

  const releasedFiles = await ask(
    { project, release: true },
    { programFiles: own },
  );
  const afterRelease = await ask({ project }, same);
  assert.deepEqual(
    [releasedFiles, afterRelease],
    [
      [true, undefined],
      [undefined, undefined],
    ],
    "release reinstalled a project list",
  );
  assert.deepEqual(await ask({}, same), [true, second]);

  // The native host shares the startup list across both spellings.
  const changed = await ask({ project: [] }, { programFiles: first });
  assert.deepEqual(
    [changed, await ask({}, same)],
    [
      [true, first],
      [true, first],
    ],
    "empty argv split the startup list",
  );
  await ask({ project: [], release: true }, {});
  assert.deepEqual(await ask({ programFilesHeld: true }, same), [
    undefined,
    undefined,
  ]);

  // The selected project and the release bit must be those sent on the wire.
  let selections = 0;
  const selected = client.request({
    get project() {
      return ++selections === 1 ? project : [];
    },
  });
  const sent = thread.take();
  assert.deepEqual(sent.payload, { project });
  thread.answer(sent.id, { programFiles: own });
  assert.equal((await selected).programFiles, own);
  assert.deepEqual(await ask({ project }, same), [true, own]);
  let releases = 0;
  await ask(
    {
      project,
      get release(): true | undefined {
        return ++releases === 1 ? true : undefined;
      },
    },
    { programFiles: second },
  );
  assert.deepEqual(await ask({ project }, same), [undefined, undefined]);
  assert.deepEqual(await ask({}, same), [undefined, undefined]);

  const closing = client.close();
  thread.emit("message", { kind: "terminal" });
  thread.emit("exit", 0);
  await closing;
  await assert.rejects(client.request({}), /disposed/);

  // The host started in its place has sent no list yet.
  const next = new OwnerThread();
  const restarted = new ResidentCheckProcess(
    { args: [], binary: "/host", cwd: "/x", env: {} },
    next as never,
  );
  const reply = restarted.request({});
  const request = next.take();
  assert.deepEqual(request.payload, {});
  next.answer(request.id, { programFiles: first });
  assert.equal((await reply).programFiles, first);
  restarted.dispose();

  // Releasing a project during conversion must not reopen it on the shared
  // host. The surviving lease must still get its own list.
  const shared = new OwnerThread();
  const pool = new ResidentCheckProcessPool(
    (options) => new ResidentCheckProcess(options, shared as never),
  );
  const options = { args: [], binary: "/host", cwd: "/x", env: {} };
  const alpha = pool.acquire("host", options, ["alpha"])!;
  const beta = pool.acquire("host", options, ["beta"])!;
  const paths = ["a.ts"];
  Object.defineProperty(paths, 0, {
    get() {
      alpha.dispose();
      return "a.ts";
    },
  });
  const refused = alpha.request({ changed: paths });
  const release = shared.take();
  assert.deepEqual(release.payload, { project: ["alpha"], release: true });
  shared.answer(release.id, {});
  const remaining = beta.request({});
  const live = shared.take();
  assert.deepEqual(
    live.payload,
    { project: ["beta"] },
    "conversion reopened a released lease",
  );
  shared.answer(live.id, { programFiles: own });
  await assert.rejects(refused, /lease released/);
  assert.equal((await remaining).programFiles, own);
  const another = beta.request({});
  const held = shared.take();
  assert.equal(held.payload.programFilesHeld, true);
  shared.answer(held.id, same);
  assert.equal((await another).programFiles, own);
  const closed = pool.close();
  shared.emit("message", { kind: "terminal" });
  shared.emit("exit", 0);
  await closed;
}

/** The owner thread of a host, answering only what the test tells it to. */
class OwnerThread extends EventEmitter {
  private readonly requests: {
    id: number;
    payload: Record<string, unknown>;
  }[] = [];

  public postMessage(command: {
    kind: string;
    id?: number;
    line?: string;
  }): void {
    if (command.kind === "request")
      this.requests.push({
        id: command.id!,
        payload: JSON.parse(command.line!) as Record<string, unknown>,
      });
  }

  public unref(): void {}

  /** The oldest request nobody took yet. */
  public take(): { id: number; payload: Record<string, unknown> } {
    const request = this.requests.shift();
    assert.ok(request !== undefined, "the client sent no request");
    return request;
  }

  public answer(id: number, fields: object): void {
    this.emit("message", {
      kind: "result",
      id,
      result: {
        diagnostics: [],
        status: 0,
        stderr: "",
        stdout: "",
        telemetry: { pid: 7, programLoads: 1, programUpdates: 0, reused: true },
        ...fields,
      },
    });
  }
}
