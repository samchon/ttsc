import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

import { ResidentTransformChannel } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformChannel";
import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { workerModuleUrl } from "../../../../../packages/ttsc/src/internal/workerModuleUrl";

/**
 * Verifies resident transform hosts answer repeated invocations from one
 * process with the one-shot command's output.
 *
 * A transform generation's own temporary directories and snapshot document
 * travel with its request, so generations that differ only there must reach one
 * `transform-serve` process, see their own values, and read back what the
 * command wrote, plugin output included. Anything else must fall back to the
 * one-shot command or get its own host.
 *
 * 1. Answer two generations that differ in request-scoped variables from one
 *    process, with plugin output in place and batch tuning withheld.
 * 2. Resolve undefined for a busy host and for a host that dies, then replace the
 *    dead host.
 * 3. Reach the same host synchronously from a worker through the channel.
 * 4. Start a separate host for a changed variable that is not request-scoped, and
 *    share one host across worker processes through a pool opened in a
 *    directory too deep for a Unix socket path.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production ResidentTransformServeHosts.run and ResidentTransformChannel open/call against a real Node `transform-serve` peer over stdin, stdout and stderr pipes, and asserts the reconstructed status, standard output and standard error, the request environment the peer saw, its process id and its own environment.
 * @evidence contracts/testing.md#independent-expectations The peer is authored here: its literal plugin output, status 3 and echoed request define the expected answer without reading registry internals; process ids come from the peer itself.
 * @evidence contracts/testing.md#distinguishing-cases Request-scoped changes keep the process while a non-scoped change replaces it; a busy host and a dead host each yield undefined, and a dead host's next call starts a new process rather than reusing it. A pool opened below a directory too deep for a socket path still shares one host across three worker processes, and disposal removes the private socket directory it made.
 * @evidence contracts/testing.md#execution-ownership The case starts Node peer processes and one worker thread with no Go build or native compiler; dispose stops every host and the scratch directory is removed afterward.
 */
export async function test_resident_transform_serve_hosts_answer_repeated_invocations_from_one_process(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-transform-serve-"));
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, HOST);
  const base: NodeJS.ProcessEnv = { ...process.env };
  for (const name of [...ResidentTransformServeHosts.REQUEST_SCOPED, BATCH])
    SidecarEnvironment.write(base, name, undefined);
  const call = (
    args: string[],
    scoped: Record<string, string>,
    extra: NodeJS.ProcessEnv = {},
  ): ResidentTransformServeHosts.ICall => ({
    args,
    binary,
    cwd: os.tmpdir(),
    env: SidecarEnvironment.merge(base, extra, scoped, { [BATCH]: "1" }),
  });
  try {
    const first = parse(
      await ResidentTransformServeHosts.run(
        call(["echo"], { TEMP: "first-temp", TTSC_COMPILATION_SNAPSHOT: "a" }),
      ),
    );
    assert.deepEqual(first.reply.args, ["echo"]);
    assert.deepEqual(first.reply.environment, {
      TEMP: "first-temp",
      TMP: null,
      TMPDIR: null,
      TTSC_COMPILATION_SNAPSHOT: "a",
    });
    assert.equal(first.reply.batch, null);
    const second = parse(
      await ResidentTransformServeHosts.run(
        call(["echo"], { TEMP: "second-temp", TMP: "second-tmp" }),
      ),
    );
    assert.equal(second.reply.pid, first.reply.pid);
    assert.deepEqual(second.reply.environment, {
      TEMP: "second-temp",
      TMP: "second-tmp",
      TMPDIR: null,
      TTSC_COMPILATION_SNAPSHOT: null,
    });

    const slow = ResidentTransformServeHosts.run(call(["slow"], {}));
    assert.equal(
      await ResidentTransformServeHosts.run(call(["echo"], {})),
      undefined,
    );
    assert.equal(parse(await slow).reply.pid, first.reply.pid);
    assert.equal(
      await ResidentTransformServeHosts.run(call(["crash"], {})),
      undefined,
    );
    const replaced = parse(
      await ResidentTransformServeHosts.run(call(["echo"], {})),
    );
    assert.notEqual(replaced.reply.pid, first.reply.pid);

    const line = ResidentTransformChannel.open();
    let answers: (ResidentTransformServeHost.IAnswer | null)[];
    try {
      answers = await new Promise((resolve, reject) => {
        const worker = new Worker(
          workerModuleUrl(
            fileURLToPath(
              new URL(
                "../../internal/resident-transform-channel-caller.ts",
                import.meta.url,
              ),
            ),
          ),
          {
            transferList: [line.end.port],
            workerData: {
              calls: [
                call(["echo"], { TEMP: "worker-temp" }),
                call(["echo"], { TEMP: "worker-temp-again" }),
              ],
              end: line.end,
            },
          },
        );
        worker.once("message", (message) => {
          resolve(message);
          void worker.terminate();
        });
        worker.once("error", reject);
      });
    } finally {
      line.close();
    }
    assert.equal(answers.length, 2);
    for (const [index, temp] of [
      "worker-temp",
      "worker-temp-again",
    ].entries()) {
      const answer = parse(answers[index] ?? undefined);
      assert.equal(answer.reply.pid, replaced.reply.pid);
      assert.equal(answer.reply.environment.TEMP, temp);
    }

    const other = parse(
      await ResidentTransformServeHosts.run(
        call(["echo"], {}, { TTSC_TRANSFORM_SERVE_TEST: "other" }),
      ),
    );
    assert.notEqual(other.reply.pid, replaced.reply.pid);

    // Each worker starts with no local Program. The session process alone
    // owns the native host that receives all three invocations.
    const worker = async (
      mode: string,
      endpoint = process.env.TTSC_TRANSFORM_POOL,
    ) => {
      const script = `
        const {ResidentTransformServeHosts: hosts}=require(process.argv[1]);
        hosts.run(JSON.parse(process.argv[2])).then(answer=>{
          console.log(JSON.stringify(answer));
          hosts.dispose();
        });
      `;
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          "-e",
          script,
          fileURLToPath(
            new URL(
              "../../../../../packages/ttsc/lib/compiler/internal/ResidentTransformServeHosts.js",
              import.meta.url,
            ),
          ),
          JSON.stringify({
            args: ["echo"],
            binary,
            cwd: os.tmpdir(),
            env: { TTSC_TRANSFORM_SERVE_TEST: mode },
          }),
        ],
        { env: { ...process.env, TTSC_TRANSFORM_POOL: endpoint } },
      );
      return parse(JSON.parse(stdout)).reply.pid;
    };
    // A socket path below this directory is longer than macOS or Linux
    // admits, as below a deep temporary directory, so the pool must place its
    // socket elsewhere rather than not open.
    const deep = path.join(root, "d".repeat(120));
    fs.mkdirSync(deep);
    ResidentTransformServeHosts.openPool(deep);
    const endpoint = process.env.TTSC_TRANSFORM_POOL;
    assert.ok(endpoint, "the pool opens below a deep directory");
    const [address] = JSON.parse(endpoint) as [string, string];
    const owners = new Set<number>();
    for (let i = 0; i < 3; i++) owners.add(await worker("pooled"));
    assert.equal(owners.size, 1);
    assert.ok(!owners.has(await worker("isolated")));
    ResidentTransformServeHosts.dispose();
    if (process.platform !== "win32")
      assert.equal(
        fs.existsSync(path.dirname(address)),
        false,
        "disposal removes the socket directory the pool made",
      );
    assert.ok(
      !owners.has(await worker("pooled", endpoint)),
      "a lost owner falls back locally",
    );
  } finally {
    ResidentTransformServeHosts.dispose();
    fs.rmSync(root, { force: true, maxRetries: 10, recursive: true });
  }
}

const BATCH = "TTSC_BATCH";

/** Check the plugin output around the peer's reply and return that reply. */
function parse(answer: ResidentTransformServeHost.IAnswer | undefined): {
  reply: {
    args: string[];
    batch: string | null;
    environment: Record<string, string | null>;
    pid: number;
  };
} {
  assert.notEqual(answer, undefined);
  assert.equal(answer!.status, 3);
  assert.equal(answer!.stderr, "plugin-err\n");
  assert.ok(answer!.stdout.startsWith("plugin-out\n"), answer!.stdout);
  assert.ok(answer!.stdout.endsWith("\n"), answer!.stdout);
  return {
    reply: JSON.parse(answer!.stdout.slice("plugin-out\n".length)),
  };
}

/**
 * A `transform-serve` peer: it writes plugin output on both streams, then the
 * stderr frame and the reply line, echoing the request, its own process id and
 * whether it inherited batch tuning. `slow` answers late and `crash` exits
 * without answering.
 */
const HOST = `
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.args[0] === "crash") process.exit(9);
  const answer = () => {
    process.stdout.write("plugin-out\\n");
    process.stderr.write("plugin-err\\n");
    process.stderr.write("ttsc-transform-serve:" + request.nonce + "\\n");
    const stdout = JSON.stringify({
      args: request.args,
      batch: process.env.TTSC_BATCH ?? null,
      environment: request.environment,
      pid: process.pid,
    }) + "\\n";
    process.stdout.write(
      JSON.stringify({ ttscTransformServe: request.nonce, status: 3, stdout }) + "\\n",
    );
  };
  if (request.args[0] === "slow") setTimeout(answer, 300);
  else answer();
});
`;
