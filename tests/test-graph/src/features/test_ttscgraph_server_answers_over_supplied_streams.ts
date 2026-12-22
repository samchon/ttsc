import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { PassThrough } from "node:stream";

import { launchGraph } from "../../../../packages/graph/src/internal/launchGraph";
import { TestProject } from "../../../utils/src/TestProject";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

/**
 * Verifies the MCP server answers its client before any graph work, opens one
 * native session for the first real question and ends it with its input.
 *
 * An MCP client gives up on a server that is slow to introduce itself, and one
 * that leaves its native session behind keeps a compiler in memory after the
 * editor closed.
 *
 * 1. Shake hands, list the tool and send an escape over supplied streams.
 * 2. Ask about a declaration of the shared contract twice.
 * 3. End the input: the native session is asked to end and joined.
 * 4. Repeat with a session that ends by a signal, one that refuses the project and
 *    an installation without a producer.
 *
 * @evidence contracts/testing.md#behavioral-verification The default launcher command serves the real MCP SDK transport and tool over supplied streams; the JSON-RPC answers, started programs, status and diagnostics are read.
 * @evidence contracts/testing.md#independent-expectations The requests follow the MCP specification, and the declaration asked for is written in the shared contract's project and present in the server's recorded answer.
 * @evidence contracts/testing.md#distinguishing-cases Requests that need no graph contrast with ones that do; a clean end leaves no status, a failed one leaves 1, and a refused or uninstalled producer fails the call and not the server.
 * @evidence contracts/testing.md#execution-ownership Streams and programs are supplied, so nothing is started; each server's input is ended and its session joined.
 */
export async function test_ttscgraph_server_answers_over_supplied_streams(): Promise<void> {
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-server-"),
  );
  const contract = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "contract", "serve.json"), "utf8"),
  );
  const [initial, unchanged] = contract.steps.map(
    (step: { response: unknown }) => JSON.stringify(step.response),
  );
  const serve = (
    answers: readonly string[],
    end: (child: SuppliedChild) => void = (child) => child.close(0),
    env: NodeJS.ProcessEnv = {
      TTSC_GRAPH_BINARY: path.resolve("/producer/ttscgraph"),
    },
  ) => {
    const supplied = suppliedGraphHost({
      temporary,
      arch: "unknown",
      env,
      spawn: () => {
        const child = new SuppliedChild();
        child.onWrite = () =>
          child.stdout.write(`${answers[child.written.length - 1]}\n`);
        child.onEnd = () => end(child);
        return child;
      },
    });
    launchGraph(["--cwd", "/project"], supplied.host);
    const input = supplied.host.stdin as PassThrough;
    const output = supplied.host.stdout as PassThrough;
    let printed = "";
    output.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    let id = 0;
    const request = async (method: string, params: object) => {
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params })}\n`,
      );
      while (printed.split("\n").length <= id) await settle(1);
      const answer = JSON.parse(printed.split("\n")[id - 1]!);
      assert.equal(answer.id, id);
      return answer.result;
    };
    const call = (type: string, detail: object) =>
      request("tools/call", {
        name: "inspect_typescript_graph",
        arguments: {
          question: "Where is Model declared?",
          draft: { reason: "Find the declaration.", type },
          review: "One declaration is enough.",
          request: { type, ...detail },
        },
      });
    return { supplied, input, request, call };
  };
  const model = { handles: ["Model"] };
  try {
    // 1. No graph work before a question needs it.
    const { supplied, input, request, call } = serve([initial, unchanged]);
    const hello = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1" },
    });
    assert.equal(
      hello.serverInfo.version,
      JSON.parse(
        fs.readFileSync(
          path.join(process.cwd(), "../../packages/graph/package.json"),
          "utf8",
        ),
      ).version,
    );
    const { tools } = await request("tools/list", {});
    assert.deepEqual(
      tools.map((tool: { name: string }) => tool.name),
      ["inspect_typescript_graph"],
    );
    await call("escape", { reason: "The answer is in a document." });
    assert.deepEqual(supplied.started, []);

    // 2. One session for every later question.
    for (let turn = 0; turn < 2; turn++) {
      const answer = await call("details", model);
      assert.ok(!answer.isError, JSON.stringify(answer));
      assert.match(JSON.stringify(answer), /src\/model\.ts#Model:class/u);
    }
    assert.deepEqual(
      supplied.started.map(({ args }) => args),
      [contract.serve],
    );

    // 3. The end of the input ends the session.
    input.end();
    await settle();
    assert.deepEqual(
      [supplied.released.resolvers, supplied.statuses, supplied.written],
      [1, [], { stdout: "", stderr: "" }],
    );

    // 4. A session that fails.
    const killed = serve([initial], (child) => child.close(null, "SIGKILL"));
    await killed.call("details", model);
    killed.input.end();
    while (killed.supplied.statuses.length === 0) await settle(1);
    assert.deepEqual(killed.supplied.statuses, [1]);
    assert.match(killed.supplied.written.stderr, /signal=SIGKILL/u);

    const refusal = contract.steps.find(
      (step: { response: { error?: string } }) => step.response.error,
    ).response;
    for (const [answers, env, message] of [
      [
        [JSON.stringify({ ...refusal, id: 1 })],
        undefined,
        JSON.stringify(refusal.error).slice(1, 20),
      ],
      [[], {}, "@ttsc/graph-win32-unknown is present"],
    ] as const) {
      const failing = serve(answers, undefined, env);
      const answer = await failing.call("details", model);
      assert.equal(answer.isError, true);
      assert.ok(JSON.stringify(answer).includes(message), message);
      assert.ok(await failing.call("escape", { reason: "Not needed." }));
      failing.input.end();
      await settle();
      assert.deepEqual(failing.supplied.statuses, []);
    }
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}
