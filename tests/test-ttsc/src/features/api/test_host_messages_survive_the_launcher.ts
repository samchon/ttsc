import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { parseNativeCompileOutput } from "../../../../../packages/ttsc/src/compiler/internal/compileProjectInMemory";
import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";
import { runNativeCheckWithObservations } from "../../../../../packages/ttsc/src/compiler/internal/runNativeCheckWithObservations";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies the launcher reads every member of the messages the Go hosts write,
 * and writes the request they read.
 *
 * Both sides ignore a member they do not know. A name that differs would pass
 * the units of each side and lose a dependency, a proof or a reuse grant. The
 * Go units `TestTransformMessagesMatchTheLaunchersMessages`,
 * `TestCheckObservationRecordMatchesTheLaunchersMessage` and
 * `TestAPIResultsMatchTheLaunchersMessages` hold the hosts to the same recorded
 * messages.
 *
 * 1. Decode the recorded transform, check and compile results and require every
 *    member in the decoded value. Add an empty path to a complete compile
 *    report and require the output to survive without its proof. A graph keeps
 *    its other observations alongside the failure.
 * 2. Ask a resident host with every reuse grant, require the recorded request, and
 *    read the recorded reply.
 *
 * @evidence contracts/testing.md#behavioral-verification The production decoders and the production resident client handle the recorded messages, and complete values are compared.
 * @evidence contracts/testing.md#independent-expectations The messages are recorded literals to which the Go units hold the types that write and read them.
 * @evidence contracts/testing.md#distinguishing-cases Every member of each message is set. An empty path beside valid entries invalidates the whole compiler proof even when the associated predicate is well formed.
 * @evidence contracts/testing.md#execution-ownership A unit over one recorded file. The check record passes through the private file the launcher names, and the resident host lives in this process.
 */
export async function test_host_messages_survive_the_launcher(): Promise<void> {
  const messages = native(
    JSON.parse(
      fs.readFileSync(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/ttsc/test/fixtures/unit/host-messages.json",
        ),
        "utf8",
      ),
    ),
  ) as Record<string, Record<string, unknown>>;

  // 1. What the hosts write.
  assert.deepEqual(
    parseNativeTransformOutput(JSON.stringify(messages.transform), ""),
    messages.transform,
  );

  const completed = {
    diagnostics: [],
    processCompletedNormally: true,
    status: 0,
    stdout: "",
    stderr: "",
  };
  const { compilerObservationsComplete: _, ...check } = messages.check!;
  assert.deepEqual(
    runNativeCheckWithObservations(
      {
        capabilities: { checkObservations: true, workspaceProjectChecks: true },
      },
      ([argument]) => {
        fs.writeFileSync(
          argument!.slice("--check-observations-json=".length),
          JSON.stringify(messages.check),
        );
        return completed;
      },
      "check",
      TestProject.tmpdir("ttsc-host-messages-"),
      undefined,
      true,
    ),
    { ...completed, ...check },
  );

  const {
    observations: compilerObservations,
    observationsComplete: __,
    ...compile
  } = messages.compile!;
  assert.deepEqual(
    parseNativeCompileOutput(JSON.stringify(messages.compile), ""),
    { ...compile, compilerObservations },
  );
  const incomplete = {
    ...messages.compile,
    observations: {
      ...(compilerObservations as Record<string, unknown>),
      "": { fileExists: false },
    },
  };
  assert.deepEqual(
    parseNativeCompileOutput(JSON.stringify(incomplete), ""),
    compile,
    "an empty compiler path admitted an in-memory proof",
  );
  const graph = {
    configs: ["tsconfig.json"],
    inputObservations: {
      "main.ts": { fileExists: true },
      "": { stat: "file" },
    },
  };
  const decoded = parseNativeTransformOutput(
    JSON.stringify({ typescript: {}, graph }),
    "",
  );
  assert.deepEqual(decoded.graph?.inputObservations, {
    "main.ts": { fileExists: true },
  });
  assert.deepEqual(decoded.graph?.inputProofFailures, {
    "": "malformed-observation",
  });

  // 2. The resident host's request and reply. The launcher runs one project per
  // host from its own folder, so it leaves out the three members that say so.
  const {
    args,
    cwd: _cwd,
    environment,
    nonce: _nonce,
    project: _project,
    release: _release,
    ...reuse
  } = messages.serveRequest!;
  const { ttscTransformServe: _reply, ...reply } = messages.serveReply!;
  const requests: authorTransformServe.IRequest[] = [];
  const program = authorTransformServe((request) => {
    requests.push(request);
    return { reply };
  });
  const client = new ResidentTransformServeHost(
    { binary: "host.cjs", cwd: TestProject.WORKSPACE_ROOT, env: {} },
    program.start,
  );
  const answer = await client.run(
    args as string[],
    environment as Record<string, string | null>,
    reuse as ResidentTransformServeHost.IReuse,
  );
  client.dispose();
  assert.equal(requests.length, 1);
  const { nonce, ...request } = requests[0]!;
  assert.equal(typeof nonce, "string");
  assert.deepEqual(request, { args, environment, ...reuse });
  assert.deepEqual(answer, {
    generation: reply.generation,
    status: reply.status,
    stderr: "",
    stdout: "",
  });
}

/** Spell the recorded absolute paths as this system does. */
function native(value: unknown): unknown {
  if (typeof value === "string")
    return /^\/(?:project|store)(?:\/|$)/.test(value)
      ? path.resolve(value)
      : value;
  if (Array.isArray(value)) return value.map(native);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [native(key), native(entry)]),
  );
}
