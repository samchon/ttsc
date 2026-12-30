import assert from "node:assert/strict";
import { serialize } from "node:v8";

import { decodeCapabilityCommandReply } from "../../../../../packages/ttsc/src/plugin/internal/decodeCapabilityCommandReply";

/**
 * Verifies that a reply of the command relay which carries no result is never
 * read as one, because the caller would take a lost command for a finished
 * one.
 *
 * 1. Decode a reply that holds a failure and an unknown end alone.
 * 2. Decode bytes that are no reply. They throw.
 *
 * @evidence contracts/testing.md#behavioral-verification The production decoder reads bytes of Node's own encoder and bytes that no encoder wrote.
 * @evidence contracts/testing.md#independent-expectations The fields that the reply has and lacks are authored.
 * @evidence contracts/testing.md#distinguishing-cases A reply without a result contrasts with bytes that are no reply. A reply with one belongs to test_capabilitycommandreply_preserves_error_metadata_and_native_outputs.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over authored values; nothing starts.
 */
export function test_a_command_reply_without_a_result_claims_none(): void {
  // 1.
  const reply = decodeCapabilityCommandReply(
    serialize({ retirement: "unknown", thrown: { message: "unproved" } }),
  );
  assert.equal(reply.retirement, "unknown");
  assert.equal(reply.result, undefined);
  assert.deepEqual(reply.thrown, { message: "unproved" });

  // 2.
  assert.throws(() => decodeCapabilityCommandReply(Buffer.from([0, 1, 2])));
}
