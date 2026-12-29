import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setImmediate as turn } from "node:timers/promises";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { WatchBuildObservation } from "../../../../utils/src/WatchBuildObservation";

/**
 * Verifies a watch observation reads each output stream as one text, because
 * the system may cut a character of several bytes between two chunks.
 *
 * Each chunk was once decoded by itself. A path with such a character then
 * stood broken in the transcript, and a case that waited for its line did not
 * end (samchon/ttsc#3994).
 *
 * 1. Cut a character of three bytes on stdout and one of two bytes on stderr, and
 *    deliver the parts of both streams in turn.
 * 2. Compare the recorded chunks and the transcript with the authored texts, and
 *    require the build of the cut line to be counted.
 * 3. Fail each stream and require its own error.
 *
 * @evidence contracts/testing.md#behavioral-verification The operation that WatchSession calls for both of its pipes reads real Node streams. The case checks the transcript, the records, the counters and the reported error.
 * @evidence contracts/testing.md#independent-expectations The bytes of both characters and the texts of the chunks are written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases The parts of the two streams alternate, so a decoder for each chunk and one decoder for both streams each give another text. The last chunk of stdout also holds a whole line, and the streams fail one by one.
 * @evidence contracts/testing.md#execution-ownership In-process over two in-memory streams, one turn of the event loop for each chunk; nothing is started.
 */
export async function test_watch_build_observation_decodes_each_stream_as_one_text(): Promise<void> {
  const ledger = new TestFailureLedger();
  await ledger.rowAsync("characters cut between two chunks", async () => {
    const records: object[] = [];
    const watch = new WatchBuildObservation("cut watch", undefined, (entry) =>
      records.push(entry),
    );
    const streams = { stdout: new PassThrough(), stderr: new PassThrough() };
    watch.follow(streams.stdout, "stdout");
    watch.follow(streams.stderr, "stderr");
    for (const [stream, bytes] of [
      // U+D3F4 is ED 8F B4, and U+00E9 is C3 A9.
      ["stdout", Buffer.from([0x61, 0x2f, 0xed])],
      ["stderr", Buffer.from([0x62, 0x2f, 0xc3])],
      ["stdout", Buffer.from([0x8f])],
      ["stderr", Buffer.from([0xa9, 0x0a])],
      [
        "stdout",
        Buffer.concat([
          Buffer.from([0xb4]),
          Buffer.from("\n[ttsc] rebuilding at last\n"),
        ]),
      ],
    ] as const) {
      streams[stream].write(bytes);
      await turn();
    }
    assert.deepEqual(records, [
      { stream: "stdout", text: "a/" },
      { stream: "stderr", text: "b/" },
      { stream: "stderr", text: "\u00e9\n" },
      { stream: "stdout", text: "\ud3f4\n[ttsc] rebuilding at last\n" },
    ]);
    assert.equal(
      watch.transcript(),
      "a/b/\u00e9\n\ud3f4\n[ttsc] rebuilding at last\n",
    );
    assert.equal(watch.hasPendingBuild(), true);
  });
  for (const stream of ["stdout", "stderr"] as const)
    await ledger.rowAsync(`an error of ${stream}`, async () => {
      const watch = new WatchBuildObservation("failed watch");
      const source = new PassThrough();
      const original = new Error(`${stream} broke`);
      watch.follow(source, stream);
      source.destroy(original);
      await turn();
      assert.throws(
        () => watch.assertRunning(),
        (error: unknown) => error === original,
      );
    });
  ledger.throwIfFailed("A watch observation read its streams wrongly");
}
