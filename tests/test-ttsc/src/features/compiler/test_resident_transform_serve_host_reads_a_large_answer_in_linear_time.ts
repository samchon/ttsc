import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";

/**
 * Verifies a resident transform host reads a large answer with work linear in its
 * size, as a plain reader of the same pipe does.
 *
 * The host joined every output chunk onto the buffered stream and searched both
 * streams from their start on every chunk, so a generation of tens of megabytes
 * cost the square of its output (samchon/ttsc#2063). Processor time of this
 * process measures that work; elapsed time also counts what other processes
 * take from the machine (#2228).
 *
 * 1. Start one `transform-serve` peer for the host and one for a reader that
 *    collects chunks, joins them once and decodes the reply as the host does.
 * 2. Have each peer answer a 32 MiB reply line, alternating host and reader for
 *    three rounds, after one small warm-up generation each.
 * 3. Require the answer intact and the median processor time of the host within
 *    three times the reader's.
 *
 * @evidence contracts/testing.md#behavioral-verification The production ResidentTransformServeHost constructor and run answer a real Node peer over stdin, stdout and stderr pipes, and the reconstructed status and standard output are checked.
 * @evidence contracts/testing.md#independent-expectations The reference is a reader authored here that touches each chunk once, joins once and parses once over the same peer and pipe; the bound is a ratio of processor times in one process, so machine speed and load cancel, and the reply text is the peer's literal.
 * @evidence contracts/testing.md#distinguishing-cases At 32 MiB a reader that copies or rescans the stream per pipe chunk is an order of magnitude slower than the linear reader, while a linear host stays near it; the three-times bound sits between the two, and medians of alternating rounds damp one slow round. StreamSequenceSearch's own test owns split-point positions.
 * @evidence contracts/testing.md#execution-ownership The case starts Node peer processes with no Go build or native compiler; both are disposed and the scratch directory is removed afterward.
 */
export async function test_resident_transform_serve_host_reads_a_large_answer_in_linear_time(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-transform-serve-"));
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, PEER);
  const host = new ResidentTransformServeHost({
    binary,
    cwd: os.tmpdir(),
    env: process.env,
  });
  const reader = spawn(process.execPath, [binary, "transform-serve"], {
    cwd: os.tmpdir(),
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  try {
    const viaHost = async (size: number): Promise<number> => {
      const started = process.cpuUsage();
      const answer = await host.run([String(size)], {});
      const work = spent(started);
      assert.notEqual(answer, undefined);
      assert.equal(answer!.status, 0);
      assert.equal(answer!.stdout.length, size + 1);
      assert.ok(answer!.stdout.endsWith("x\n"));
      return work;
    };
    const viaReader = (size: number): Promise<number> =>
      new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        const started = process.cpuUsage();
        const onData = (chunk: Buffer): void => {
          chunks.push(chunk);
          // The reply is one JSON line, so its only raw newline ends it.
          if (chunk[chunk.length - 1] !== 0x0a) return;
          reader.stdout.off("data", onData);
          const reply = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            stdout: string;
          };
          const work = spent(started);
          if (reply.stdout.length !== size + 1) reject(new Error("short"));
          else resolve(work);
        };
        reader.stdout.on("data", onData);
        reader.stdin.write(
          `${JSON.stringify({ nonce: "reader", args: [String(size)] })}\n`,
        );
      });

    await viaHost(1024);
    await viaReader(1024);
    const hostWork: number[] = [];
    const readerWork: number[] = [];
    for (let round = 0; round < 3; ++round) {
      hostWork.push(await viaHost(SIZE));
      readerWork.push(await viaReader(SIZE));
    }
    const hostMedian = median(hostWork);
    const readerMedian = median(readerWork);
    assert.ok(
      hostMedian <= 3 * readerMedian,
      `the host spent ${hostWork.map(Math.round).join("/")} ms where a linear reader spent ${readerWork.map(Math.round).join("/")} ms`,
    );
  } finally {
    host.dispose();
    reader.kill();
    fs.rmSync(root, { force: true, maxRetries: 10, recursive: true });
  }
}

const SIZE = 32 * 1024 * 1024;

/** Processor milliseconds this process spent since `started`. */
function spent(started: NodeJS.CpuUsage): number {
  const { system, user } = process.cpuUsage(started);
  return (system + user) / 1_000;
}

function median(values: readonly number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}

/**
 * A `transform-serve` peer whose reply carries `args[0]` bytes of standard
 * output in one line, after its standard error frame.
 */
const PEER = `
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const stdout = "x".repeat(Number(request.args[0])) + "\\n";
  process.stderr.write("ttsc-transform-serve:" + request.nonce + "\\n");
  process.stdout.write(
    JSON.stringify({ ttscTransformServe: request.nonce, status: 0, stdout }) + "\\n",
  );
});
`;
