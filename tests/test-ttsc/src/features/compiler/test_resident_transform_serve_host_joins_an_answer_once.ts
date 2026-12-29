import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { StreamSequenceSearch } from "../../../../../packages/ttsc/src/compiler/internal/StreamSequenceSearch";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { authorTransformServe } from "../../internal/authorTransformServe";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies a resident transform host joins each stream of an answer once,
 * however many chunks deliver it.
 *
 * An answer holds the output of a whole project and arrives in pipe chunks. A
 * client that joins the stream again for every chunk copies the square of it.
 *
 * 1. Deliver one answer in more than 256 chunks and count the joins of its two
 *    streams.
 * 2. Deliver it again and count the chunks that the search received.
 * 3. Count the joins of a reader that joins per chunk, which must be told apart.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client reads authored chunks, and the engine counts the calls of its production search.
 * @evidence contracts/testing.md#independent-expectations One join per stream and one push per authored chunk follow from the delivery, and the answer has to equal the authored text.
 * @evidence contracts/testing.md#distinguishing-cases A reader with the original defect joins once per chunk, and the same count reports it.
 * @evidence contracts/testing.md#execution-ownership A fresh worker counts the calls. The host lives in this process, and no verdict depends on time or memory.
 */
export async function test_resident_transform_serve_host_joins_an_answer_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const count = (name: string, run: () => void) =>
    countCalls("/StreamSequenceSearch.ts", name, run);

  // 1.
  const joined = await deliver();
  assert.equal(
    await count("bytes", joined.emit),
    2,
    "joins of the two streams of one answer",
  );
  await joined.check();

  // 2.
  const pushed = await deliver();
  assert.equal(
    await count("push", pushed.emit),
    pushed.chunks + 1,
    "searches of the authored chunks",
  );
  await pushed.check();

  // 3.
  const search = new StreamSequenceSearch([Buffer.from("absent")]);
  assert.equal(
    await count("bytes", () => {
      for (let index = 0; index < CHUNKS; ++index) {
        search.push(Buffer.from("x"));
        search.bytes();
      }
    }),
    CHUNKS,
    "a join per chunk was not counted",
  );
}

/** Chunks that the text of the answer fills. */
const CHUNKS = 256;

/** Bytes of one chunk. */
const SIZE = 64;

/** Ask a new client, and return the delivery of its answer. */
async function deliver(): Promise<{
  chunks: number;
  emit: () => void;
  check: () => Promise<void>;
}> {
  const cwd = TestProject.tmpdir("ttsc-transform-serve-large-");
  let nonce = "";
  const program = authorTransformServe((request) => {
    nonce = request.nonce;
    return undefined;
  });
  const client = new ResidentTransformServeHost(
    { binary: path.join(cwd, "host.cjs"), cwd, env: {} },
    program.start,
  );
  const host = program.hosts.at(-1)!;
  const answering = client.run([], {});
  while (nonce === "") await new Promise((resolve) => setImmediate(resolve));
  const text = "x".repeat(CHUNKS * SIZE);
  const frames = authorTransformServe.frames(nonce, {
    reply: { status: 0, stdout: text },
  });
  const stream = Buffer.from(frames.stdout);
  // The line ends in the last chunk, so the client needs every one of them.
  const chunks: Buffer[] = [];
  for (let at = 0; at < stream.length; at += SIZE)
    chunks.push(stream.subarray(at, at + SIZE));
  return {
    chunks: chunks.length,
    emit: () => {
      host.stderr.emit("data", Buffer.from(frames.stderr));
      for (const chunk of chunks) host.stdout.emit("data", chunk);
    },
    check: async () => {
      assert.equal((await answering)?.stdout, text);
      client.dispose();
    },
  };
}
