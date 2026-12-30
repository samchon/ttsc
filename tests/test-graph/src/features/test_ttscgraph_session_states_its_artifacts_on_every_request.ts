import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { TtscGraphNativeArguments } from "../../../../packages/graph/src/model/TtscGraphNativeArguments";
import { TtscGraphShardStore } from "../../../../packages/graph/src/model/TtscGraphShardStore";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import { admitted, emptyResponse, sessionState } from "./internal/sessionState";
import { sessionTransaction } from "./internal/sessionTransactions";

/**
 * Verifies the session writes the host's artifact answer into every request,
 * and the serve argv omits a null overlay.
 *
 * An absent artifacts field would mean the client has no opinion, while an
 * empty string withdraws any overlay. With a host answering the empty string,
 * both the initial and the following unchanged request must carry artifacts:
 * "". The serve argv builder must add no --artifacts flag for a null artifact
 * path.
 *
 * 1. Build the serve argv with a null artifact path and require no --artifacts.
 *    Complete initial and unchanged requests on the same port, requiring each
 *    of their two writes to carry artifacts equal to "". Publish "artifact
 *    path.json", then withdraw it with "", completing each request with an
 *    unchanged reply and checking its written artifacts field. Require all four
 *    requests to use the same port, and the host to have been told of the one
 *    changed generation only.
 * 2. Let the host complete its artifacts after a changed generation, and require a
 *    second write that names them before the request settles. Fail that
 *    completion, and require the next request to ask again although its own
 *    generation did not change.
 * 3. Edit, add and remove one source of a sharded generation, and require exactly
 *    those named, again after a failed completion and not once it was
 *    answered.
 * 4. Lose the peer, delete two sources, and require the next complete generation
 *    to name them apart (samchon/ttsc#2466). Lose the next peer too, and refuse
 *    a successor that starts with an unchanged answer. Let the last caller
 *    leave while the host completes its artifacts, and require the peer that
 *    answered to stay (samchon/ttsc#2816).
 *
 * @evidence contracts/testing.md#behavioral-verification TtscGraphNativeArguments.serve("/fixture", "tsconfig.json", null) must be the serve argv of that project and nothing more; four graph() requests must stay on one port and forward host artifacts "", "", "artifact path.json", "" in order, after an initial response and then unchanged responses. A change the host answers with completed artifacts costs exactly one more write, which carries them.
 * @evidence contracts/testing.md#independent-expectations The expected artifact answers, the absence of the flag, the write counts and the port count of one are authored literals; the first two writes are counted before the host answer changes. The host stub supplies every answer, so the test verifies forwarding rather than real artifact discovery.
 * @evidence contracts/testing.md#distinguishing-cases Initial and unchanged requests are both checked, so a client that stated its artifacts only on the first request would fail. Subsequent unchanged requests forward a non-empty path containing a space and then an empty withdrawal on the same peer. Unchanged generations never ask the host to complete anything, while a completion that failed is owed until it is answered. A caller that leaves after the answer keeps the peer, one that leaves before it loses the peer and its generation. An undefined answer is not covered.
 * @evidence contracts/testing.md#execution-ownership Runs TtscGraphNativeArguments.serve and TtscGraphSessionState in the test process against the recorded line ports of internal/sessionState with typed responses passed to receive; no plugin discovery, native process or decoder is involved.
 */
export async function test_ttscgraph_session_states_its_artifacts_on_every_request(): Promise<void> {
  let asked = 0;
  let complete = async (): Promise<boolean> => false;
  const { session, ports, setArtifacts } = sessionState(
    undefined,
    undefined,
    () => {
      asked++;
      return complete();
    },
  );
  try {
    assert.deepEqual(
      TtscGraphNativeArguments.serve("/fixture", "tsconfig.json", null),
      ["serve", "--cwd", "/fixture", "--tsconfig", "tsconfig.json"],
    );
    const active = session.graph();
    void active.catch(() => undefined);
    const port = await admitted(ports);
    session.receive(port.peer, emptyResponse(Number(port.writes[0]!.id)));
    await active;
    const next = session.graph();
    void next.catch(() => undefined);
    await admitted(ports, 2);
    session.receive(
      port.peer,
      emptyResponse(Number(port.writes[1]!.id), false),
    );
    await next;
    assert.equal(ports.length, 1);
    assert.equal(port.writes.length, 2);
    for (const request of port.writes) assert.equal(request.artifacts, "");
    for (const artifact of ["artifact path.json", ""]) {
      setArtifacts(artifact);
      const refresh = session.graph();
      void refresh.catch(() => undefined);
      await admitted(ports, port.writes.length + 1);
      const request = port.writes.at(-1)!;
      assert.equal(request.artifacts, artifact);
      session.receive(port.peer, emptyResponse(Number(request.id), false));
      await refresh;
    }
    assert.equal(ports.length, 1);

    // Only the initial generation was a change, so the host was told once.
    assert.equal(asked, 1);
    complete = async () => {
      setArtifacts("completed.json");
      return true;
    };
    const completed = session.graph();
    void completed.catch(() => undefined);
    await admitted(ports, 5);
    assert.equal(port.writes[4]!.artifacts, "");
    session.receive(port.peer, emptyResponse(Number(port.writes[4]!.id)));
    await admitted(ports, 6);
    assert.equal(port.writes[5]!.artifacts, "completed.json");
    session.receive(
      port.peer,
      emptyResponse(Number(port.writes[5]!.id), false),
    );
    await completed;
    assert.equal(asked, 2);

    complete = async () => {
      throw new Error("publisher failed");
    };
    for (const changed of [true, false]) {
      const failed = session.graph();
      void failed.catch(() => undefined);
      await admitted(ports, port.writes.length + 1);
      session.receive(
        port.peer,
        emptyResponse(Number(port.writes.at(-1)!.id), changed),
      );
      await assert.rejects(failed, /publisher failed/);
    }
    assert.equal(asked, 4);
    assert.equal(port.writes.length, 8);
    assert.equal(ports.length, 1);

    // The peer has answered, so the last caller may leave without costing it.
    const leaving = new AbortController();
    complete = async () => {
      leaving.abort();
      return false;
    };
    const left = session.graph({ signal: leaving.signal });
    void left.catch(() => undefined);
    await admitted(ports, 9);
    session.receive(
      port.peer,
      emptyResponse(Number(port.writes[8]!.id), false),
    );
    await assert.rejects(left, /cancelled/);
    assert.equal(asked, 5);
    assert.equal(port.live, true);
    assert.equal(port.closed, 0);
  } finally {
    await session.close();
  }
  await namesChangedSources();
}

/** Two generations, the second of which edits, adds and removes a source. */
async function namesChangedSources(): Promise<void> {
  const told: unknown[] = [];
  let fail = false;
  const { session, ports } = sessionState(
    undefined,
    undefined,
    async (changes) => {
      told.push(structuredClone(changes));
      if (fail) throw new Error("publisher failed");
      return false;
    },
  );
  const source = (file: string, digest: string) => ({
    key: file,
    source: { file, checkerDigest: digest, diskDigest: digest },
    nodes: [],
    edges: [],
    diagnostics: [],
  });
  const initial = generationOf([
    source("a.ts", "1"),
    source("b.ts", "1"),
    source("c.ts", "1"),
  ]);
  const second = generationOf([
    source("a.ts", "1"),
    source("b.ts", "2"),
    source("d.ts", "1"),
  ]);
  const send = async (
    snapshot: ITtscGraphSnapshot.ITransaction | undefined,
  ): Promise<void> => {
    const graph = session.graph();
    void graph.catch(() => undefined);
    const last = ports.at(-1);
    const writes = last?.live ? last.writes.length : 0;
    const port = await admitted(ports, writes + 1);
    session.receive(port.peer, {
      id: Number(port.writes.at(-1)!.id),
      protocolVersion: 1,
      mode: snapshot === undefined ? "unchanged" : "incremental",
      capabilities: [],
      changed: snapshot !== undefined,
      ...(snapshot === undefined ? {} : { snapshot }),
    });
    await graph;
  };
  try {
    await send(initial);
    fail = true;
    await assert.rejects(
      send({
        ...second,
        upserts: second.upserts.filter(({ shard }) => shard.key !== "a.ts"),
        deletes: ["c.ts"],
        sequence: 2,
        baseSequence: 1,
        baseGeneration: initial.generation,
      }),
      /publisher failed/,
    );
    fail = false;
    await send(undefined);
    await send(undefined);
    const edit = [
      {
        project: "/fixture",
        complete: false,
        sources: ["c.ts", "b.ts", "b.ts", "d.ts"],
      },
    ];
    assert.deepEqual(told.splice(0), [
      [
        {
          project: "/fixture",
          complete: true,
          sources: ["a.ts", "b.ts", "c.ts"],
        },
      ],
      edit,
      edit,
    ]);

    // Sources deleted or newly admitted while no peer watched are named apart
    // from the timestamp-gated complete generation, so an old-mtime file that
    // entered the project is not skipped by movedSince.
    const losePeer = async (): Promise<void> => {
      const abandoned = new AbortController();
      const cancelled = session.graph({ signal: abandoned.signal });
      void cancelled.catch(() => undefined);
      await admitted(ports, ports.at(-1)!.writes.length + 1);
      abandoned.abort();
      await assert.rejects(cancelled, /cancelled/);
    };
    await losePeer();
    await send(generationOf([source("a.ts", "1"), source("e.ts", "1")]));
    await losePeer();
    await send(generationOf([source("a.ts", "1")]));
    assert.equal(ports.length, 3);
    assert.deepEqual(told, [
      [
        { project: "/fixture", complete: true, sources: ["a.ts", "e.ts"] },
        {
          project: "/fixture",
          complete: false,
          sources: ["b.ts", "d.ts", "e.ts"],
        },
      ],
      [
        { project: "/fixture", complete: true, sources: ["a.ts"] },
        { project: "/fixture", complete: false, sources: ["e.ts"] },
      ],
    ]);

    // A new peer has nothing that could be unchanged.
    await losePeer();
    await assert.rejects(send(undefined), /no initial graph snapshot/);
  } finally {
    await session.close();
  }
}

/** A complete transaction of these shards, with the digests they really have. */
function generationOf(
  shards: ITtscGraphSnapshot.IShard[],
): ITtscGraphSnapshot.ITransaction {
  const base = sessionTransaction();
  const upserts = shards.map((shard) => ({
    shard,
    digest: TtscGraphShardStore.shardDigest(shard),
  }));
  const manifest = upserts.map(({ shard, digest }) => ({
    key: shard.key,
    digest,
  }));
  const { tsconfig, producer, capabilities, universe } = base;
  return {
    ...base,
    upserts,
    manifest,
    generation: createHash("sha256")
      .update(
        JSON.stringify({
          tsconfig,
          producer,
          capabilities,
          universe,
          manifest,
        }),
      )
      .digest("hex"),
  };
}
