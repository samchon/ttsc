import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { PassThrough } from "node:stream";

import { launchGraph } from "../../../../packages/graph/src/internal/launchGraph";
import type { reflectGraph } from "../../../../packages/graph/src/server/createServer";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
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
 * 1. Shake hands, list the tool and send an escape over supplied streams. Ask
 *    about a declaration of the shared contract twice. End the input: the
 *    native session is asked to end and joined, once. An input that fails
 *    instead has the same effect.
 * 2. Repeat with a session that ends by a signal, one whose process dies under
 *    every other question or every one, one that refuses the project and an
 *    installation without a producer.
 * 3. Ping and list the tool while a question waits for a plugin's cold build, then
 *    finish the build, or end the input before it finished. Ask a question that
 *    the server reads only after its input ended.
 * 4. Let the server fail before it serves: the process ends at once with status 1
 *    and the reason, so its client is not left waiting.
 *
 * @evidence contracts/testing.md#behavioral-verification The default launcher command serves the real MCP SDK transport and tool over supplied streams; the JSON-RPC answers, started programs, status and diagnostics are read.
 * @evidence contracts/testing.md#independent-expectations The requests follow the MCP specification, and the declaration asked for is written in the shared contract's project and present in the server's recorded answer.
 * @evidence contracts/testing.md#distinguishing-cases Requests that need no graph contrast with ones that do; a clean end leaves no status, a failed one leaves 1, and a refused or uninstalled producer fails the call and not the server. A build that finishes answers its question, and one the end of the input stops starts no session. Neither does one that is read after that end.
 * @evidence contracts/testing.md#execution-ownership Streams, programs and the controller typia generates are supplied, so nothing is started and no transform is needed; each server's input is ended and its session joined.
 */
export async function test_ttscgraph_server_answers_over_supplied_streams(): Promise<void> {
  const temporary = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-server-"),
  );
  const contract = serveContract();
  const [initial, unchanged] = contract.steps.map((step) =>
    JSON.stringify(step.response),
  ) as [string, string];
  const serve = (
    answers: readonly string[],
    end: (child: SuppliedChild) => void = (child) => child.close(0),
    env: NodeJS.ProcessEnv = {
      TTSC_GRAPH_BINARY: path.resolve("/producer/ttscgraph"),
    },
    building?: (signal: AbortSignal | undefined) => Promise<void>,
    reflect: typeof reflectGraph = authoredController,
  ) => {
    const supplied = suppliedGraphHost({
      temporary,
      building,
      arch: "unknown",
      env,
      spawn: () => {
        const child = new SuppliedChild();
        // A program without a further answer dies under the request.
        child.onWrite = (line) => {
          const answer = answers[child.written.length - 1];
          if (answer === undefined) {
            child.stdin.emit("error", new Error("write EPIPE"));
            child.close(null, "SIGKILL");
          } else {
            const { id } = JSON.parse(line);
            const response = { ...JSON.parse(answer), id };
            child.stdout.write(`${JSON.stringify(response)}\n`);
          }
        };
        child.onEnd = () => end(child);
        return child;
      },
    });
    launchGraph(["--cwd", "/project"], supplied.host, reflect);
    const input = supplied.host.stdin as PassThrough;
    const output = supplied.host.stdout as PassThrough;
    let printed = "";
    output.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    let id = 0;
    const answered = () =>
      printed
        .split("\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line));
    const request = async (method: string, params: object) => {
      const own = ++id;
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: own, method, params })}\n`,
      );
      for (;;) {
        const answer = answered().find((line) => line.id === own);
        if (answer !== undefined) return answer.result;
        // A server that ended answers nothing more, and says why.
        assert.deepEqual(supplied.exits, [], supplied.written.stderr);
        await settle(1);
      }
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
          path.join(TestProject.WORKSPACE_ROOT, "packages/graph/package.json"),
          "utf8",
        ),
      ).version,
    );
    const { tools } = await request("tools/list", {});
    assert.deepEqual(
      tools.map((tool: { name: string }) => tool.name),
      ["inspect_typescript_graph"],
    );
    escaped(await call("escape", { reason: ELSEWHERE }));
    assert.deepEqual(supplied.started, []);

    // One session for every later question.
    for (let turn = 0; turn < 2; turn++) {
      const answer = await call("details", model);
      assert.ok(!answer.isError, JSON.stringify(answer));
      assert.match(JSON.stringify(answer), /src\/model\.ts#Model:class/u);
    }
    assert.deepEqual(
      supplied.started.map(({ args }) => args),
      [
        contract.serve.map((argument) =>
          argument === "/project" ? path.resolve(argument) : argument,
        ),
      ],
    );

    // The end of the input ends the session.
    input.end();
    await settle();
    assert.deepEqual(
      [supplied.released.resolvers, supplied.statuses, supplied.written],
      [1, [], { stdout: "", stderr: "" }],
    );

    // An input that fails closes without an end, and ends the session as well.
    const lost = serve([initial]);
    await lost.call("details", model);
    lost.input.destroy(new Error("read EIO"));
    await settle();
    assert.deepEqual(
      [lost.supplied.released.resolvers, lost.supplied.statuses],
      [1, []],
      "the failed input left the session open",
    );

    // 2. A session that fails.
    const killed = serve([initial], (child) => child.close(null, "SIGKILL"));
    await killed.call("details", model);
    killed.input.end();
    while (killed.supplied.statuses.length === 0) await settle(1);
    assert.deepEqual(killed.supplied.statuses, [1]);
    assert.match(killed.supplied.written.stderr, /signal=SIGKILL/u);

    // A native process that dies under a question leaves the server working.
    const dying = serve([initial]);
    for (const started of [1, 2, 3]) {
      const answer = await dying.call("details", model);
      assert.ok(!answer.isError, JSON.stringify(answer));
      assert.equal(dying.supplied.started.length, started);
    }
    const dead = serve([]);
    for (const started of [1, 2]) {
      const answer = await dead.call("details", model);
      assert.equal(answer.isError, true);
      // The broken pipe comes first, and the signal is the cause.
      assert.match(
        JSON.stringify(answer),
        /native session exited \(code=null, signal=SIGKILL\)/u,
      );
      assert.equal(dead.supplied.started.length, started);
    }
    for (const { input, supplied } of [dying, dead]) {
      input.end();
      await settle();
      assert.deepEqual(supplied.statuses, []);
    }

    const refusal = contract.steps.find(
      (step) => step.response.error,
    )!.response;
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
      escaped(await failing.call("escape", { reason: ELSEWHERE }));
      failing.input.end();
      await settle();
      assert.deepEqual(failing.supplied.statuses, []);
    }

    // 3. A question that waits for a plugin's build holds nothing else up, and
    // the end of the input ends the build instead of the wait.
    for (const outcome of ["built", "ended"] as const) {
      const builds: { signal: AbortSignal; finish: () => void }[] = [];
      const cold = serve(
        [initial],
        undefined,
        undefined,
        (signal) =>
          new Promise<void>((resolve, reject) => {
            assert.ok(signal);
            builds.push({ signal, finish: resolve });
            signal.addEventListener("abort", () => reject(signal.reason), {
              once: true,
            });
          }),
      );
      const asked: { isError?: boolean }[] = [];
      void cold.call("details", model).then((answer) => asked.push(answer));
      while (builds.length === 0) await settle(1);
      assert.deepEqual(await cold.request("ping", {}), {});
      assert.equal((await cold.request("tools/list", {})).tools.length, 1);
      assert.deepEqual([asked, cold.supplied.started], [[], []]);
      if (outcome === "built") {
        builds[0]!.finish();
        while (asked.length === 0) await settle(1);
        assert.match(JSON.stringify(asked), /src\/model\.ts#Model:class/u);
      }
      cold.input.end();
      await settle();
      assert.equal(builds[0]!.signal.aborted, true, outcome);
      assert.deepEqual(
        asked.map((answer) => answer.isError === true),
        [outcome === "ended"],
      );
      assert.deepEqual(
        [
          builds.length,
          cold.supplied.started.length,
          cold.supplied.released.resolvers,
          cold.supplied.statuses,
        ],
        [1, outcome === "built" ? 1 : 0, 1, []],
        outcome,
      );
    }

    const late = serve([initial]);
    assert.deepEqual(await late.request("ping", {}), {});
    const asked = late.call("details", model);
    late.input.emit("end");
    const refused = await asked;
    assert.equal(refused.isError, true);
    assert.match(JSON.stringify(refused), /server is closed/u);
    assert.deepEqual([late.supplied.started, late.supplied.statuses], [[], []]);

    // 4. A server that cannot be built ends its process with the reason.
    const broken = serve([], undefined, undefined, undefined, () => {
      throw new Error("no controller");
    });
    await assert.rejects(broken.request("initialize", {}), /no controller/u);
    assert.deepEqual(
      [broken.supplied.exits, broken.supplied.written],
      [[1], { stdout: "", stderr: "@ttsc/graph: no controller\n" }],
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

/** Why a call needs no graph, as its answer has to repeat it. */
const ELSEWHERE = "The answer is in a document.";

/** Require an escape to be answered. A failed call is a result as well. */
function escaped(answer: { isError?: boolean }): void {
  const text = JSON.stringify(answer);
  assert.ok(!answer.isError, text);
  assert.ok(text.includes(ELSEWHERE), text);
}

/**
 * The controller typia generates in a built package, written out for the one
 * tool: a unit applies no transform. It checks no argument, which is the
 * generated validator's own work.
 */
const authoredController: typeof reflectGraph = (application) => ({
  protocol: "class",
  name: "ttsc-graph",
  application: {
    functions: [
      {
        name: "inspect_typescript_graph",
        parameters: {
          type: "object",
          properties: {},
          required: [],
          additionalProperties: false,
          $defs: {},
        },
        parse: () => assert.fail("the transport parses JSON"),
        coerce: (data) => data,
        validate: (data) => ({ success: true, data }),
      },
    ],
    config: { strict: false, validate: null },
  },
  execute: application,
});
