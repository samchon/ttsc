import assert from "node:assert/strict";
import { setImmediate as turn } from "node:timers/promises";

import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies the host that units use in place of a process reads its requests as
 * one text, because a pipe may cut a character of several bytes.
 *
 * The host once decoded each write by itself. A request with a path outside
 * ASCII could then reach the case with two wrong characters
 * (samchon/ttsc#3994).
 *
 * 1. Cut a character of three bytes into three writes, the last of which also
 *    holds the end of its line and the start of the next one.
 * 2. Finish the second line and require both lines as they were written.
 *
 * @evidence contracts/testing.md#behavioral-verification The stream that a client of the host writes to receives the bytes, and the handler of the host's lines records what arrives.
 * @evidence contracts/testing.md#independent-expectations The bytes of the character and both lines are written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases A decoder for each write gives wrong characters, and one that starts again behind a line loses the second line's first part.
 * @evidence contracts/testing.md#execution-ownership In-process over one authored host, one turn of the event loop for each write; no process starts.
 */
export async function test_an_authored_host_reads_its_requests_as_one_text(): Promise<void> {
  const lines: string[] = [];
  const host = new AuthoredHostProcess(
    { line: (line) => void lines.push(line) },
    { args: [], binary: "tool", options: {} },
  );
  for (const bytes of [
    // U+D3F4 is ED 8F B4.
    Buffer.from([0x61, 0x2f, 0xed]),
    Buffer.from([0x8f]),
    Buffer.concat([Buffer.from([0xb4]), Buffer.from("\nsec")]),
    Buffer.from("ond\n"),
  ]) {
    host.stdin.write(bytes);
    await turn();
  }
  assert.deepEqual(lines, ["a/\ud3f4", "second"]);
}
