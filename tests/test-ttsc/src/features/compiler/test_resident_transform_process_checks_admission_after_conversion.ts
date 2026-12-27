import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { ResidentTransformProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformProcess";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies that conversion cannot enqueue an unowned transform request.
 *
 * Early cancellation must preserve earlier replies. Admitting a request after
 * retirement would leave its caller waiting forever.
 *
 * 1. Cancel during conversion beside a waiting call. Try a conversion that
 *    produces no JSON and require the next reply to keep its owner.
 * 2. Change the options after a write and abort the original signal.
 * 3. Dispose another client during conversion and check listener ownership.
 *
 * @evidence contracts/testing.md#behavioral-verification The production transform client writes to an authored process. The test observes delivered lines, replies, rejection reasons and abort listeners.
 * @evidence contracts/testing.md#independent-expectations Only the two ordinary file requests should reach the first host before cancellation. Each caller names its own expected answer.
 * @evidence contracts/testing.md#distinguishing-cases Cancellation before admission preserves other slots. Cancellation after admission retires them. Disposal during conversion leaves no listener.
 * @evidence contracts/testing.md#execution-ownership The case owns local streams and controllers. Both clients retire without an external process or clock.
 */
export async function test_resident_transform_process_checks_admission_after_conversion(): Promise<void> {
  const lines: string[] = [];
  const starter = AuthoredHostProcess.starter({
    line: (line, host) => {
      lines.push(line);
      host.stdout.write('{"found":true,"typescript":"ok"}\n');
    },
  });
  const open = () =>
    new ResidentTransformProcess(
      { args: [], binary: "/host", cwd: "/x", env: {} },
      starter.start,
    );
  const client = open();
  const early = new AbortController();
  const first = client.request({ file: "first" }, "transform");
  const cancelled = client.request(
    {
      get file() {
        early.abort("before");
        return "cancelled";
      },
    },
    "transform",
    { signal: early.signal },
  );
  const [before, during] = await Promise.allSettled([first, cancelled]);
  assert.ok(
    before.status === "fulfilled",
    "conversion cancelled the earlier request",
  );
  assert.deepEqual(before.value, { found: true, typescript: "ok" });
  assert.ok(during.status === "rejected");
  assert.match(String(during.reason), /cancelled: before$/);
  assert.equal(getEventListeners(early.signal, "abort").length, 0);
  await assert.rejects(
    client.request({ toJSON: () => undefined }, "transform"),
    /no JSON value/,
  );
  assert.deepEqual(await client.request({ file: "next" }, "transform"), {
    found: true,
    typescript: "ok",
  });
  assert.deepEqual(lines, ['{"file":"first"}', '{"file":"next"}']);

  const late = new AbortController();
  const options = { signal: late.signal };
  const written = client.request({ file: "late" }, "transform", options);
  options.signal = new AbortController().signal;
  late.abort("original");
  await assert.rejects(written, /cancelled: original$/);
  assert.equal(getEventListeners(late.signal, "abort").length, 0);
  await assert.rejects(client.request({}, "transform"), /retired/);

  const stopped = open();
  const signal = options.signal;
  const disposed = stopped.request(
    {
      get file() {
        stopped.dispose();
        return "never";
      },
    },
    "transform",
    { signal },
  );
  assert.equal(getEventListeners(signal, "abort").length, 0);
  await assert.rejects(disposed, /host disposed$/);
}
