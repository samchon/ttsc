import assert from "node:assert/strict";

import type { ResidentReplyKind } from "../../../../../packages/ttsc/src/compiler/internal/ResidentReplyKind";
import { ResidentTransformProcess } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformProcess";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies a reply line settles the request it answers, and only when it
 * answers that operation.
 *
 * Replies carry no request name, so a line taken by the wrong request shifts
 * every later answer. A reply of another shape hands `undefined` to a bundler
 * as the text of a file.
 *
 * 1. Give every reply shape to a transform and to an update, between blank lines,
 *    with a second request behind it that must get its own reply.
 * 2. Send a line that is no reply, and require one error for both requests and for
 *    a later one. A valid line behind it reaches nobody.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client takes authored lines from a host in this process; the outcome of every request is observed.
 * @evidence contracts/testing.md#independent-expectations The protocol decides each row: a boolean `found`, with text only when it is true, answers a transform and a boolean `updated` answers an update.
 * @evidence contracts/testing.md#distinguishing-cases Empty and absent text, look-alike strings, the other operation's reply and unrelated fields; malformed and non-object lines, one of them at the limit of the echo.
 * @evidence contracts/testing.md#execution-ownership The case starts no process. The order of replies belongs to test_line_requests_give_each_reply_to_its_own_place.
 */
export async function test_resident_transform_process_admits_only_the_reply_of_its_operation(): Promise<void> {
  const ledger = new TestFailureLedger();
  /** Ask twice of a host that answers the second request with these lines. */
  const ask = async (kind: ResidentReplyKind, lines: string[]) => {
    let asked = 0;
    const client = new ResidentTransformProcess(
      { args: [], binary: "/host", cwd: "/x", env: {} },
      AuthoredHostProcess.starter({
        line: (_, host) => {
          if (++asked === 2)
            host.stdout.write(lines.map((line) => `${line}\n`).join(""));
        },
      }).start,
    );
    const outcomes = await Promise.all(
      [client.request({}, kind), client.request({}, "update")].map((reply) =>
        reply.catch((error: unknown) => error),
      ),
    );
    return { client, outcomes };
  };

  // 1. Which reply answers which operation.
  for (const [reply, transform, update] of [
    [{}, false, false],
    [{ typescript: "", found: false }, true, false],
    [{ found: false }, true, false],
    [{ found: false, typescript: null }, true, false],
    [{ found: true }, false, false],
    [{ found: true, typescript: 42 }, false, false],
    [{ found: true, typescript: "" }, true, false],
    [{ found: true, typescript: "x", extra: "retained" }, true, false],
    [{ found: "false", typescript: "x" }, false, false],
    [{ updated: true }, false, true],
    [{ updated: false }, false, true],
    [{ updated: "false" }, false, false],
  ] as const)
    for (const [kind, admitted] of [
      ["transform", transform],
      ["update", update],
    ] as const) {
      const line = JSON.stringify(reply);
      await ledger.rowAsync(`${kind}: ${line}`, async () => {
        const second = { updated: true, second: true };
        const { client, outcomes } = await ask(kind, [
          " \t\r",
          ` ${line} `,
          "",
          JSON.stringify(second),
        ]);
        client.dispose();
        assert.deepEqual(outcomes, [
          admitted
            ? reply
            : new Error(
                `ttsc: resident transform host sent an invalid ${kind} reply: ${line}`,
              ),
          second,
        ]);
      });
    }

  // 2. Lines that leave no request its place.
  for (const [line, echoed] of [
    ["{not json", "{not json"],
    ["[]", "[]"],
    ["42", "42"],
    ['"str"', '"str"'],
    ["true", "true"],
    ["null", "null"],
    ["x".repeat(200), "x".repeat(200)],
    ["x".repeat(201), `${"x".repeat(200)}…`],
  ] as const)
    await ledger.rowAsync(`malformed: ${line}`, async () => {
      const { client, outcomes } = await ask("update", [
        line,
        '{"updated":true}',
      ]);
      const [terminal] = outcomes;
      assert.deepEqual(
        terminal,
        new Error(
          `ttsc: resident transform host sent a malformed reply: ${echoed}`,
        ),
      );
      assert.equal(outcomes[1], terminal);
      await assert.rejects(
        client.request({}, "update"),
        (error) => error === terminal,
      );
    });
  ledger.throwIfFailed("reply lines");
}
