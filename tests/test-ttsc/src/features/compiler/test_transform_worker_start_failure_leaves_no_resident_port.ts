import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Verifies a transform whose worker cannot start leaves nothing that keeps the
 * process alive.
 *
 * Under Node's permission model without `--allow-worker`, the worker
 * constructor throws. The transform's line to the resident transform hosts
 * listens on a port that keeps the event loop alive, so opening it before that
 * throw would hang the caller's process forever.
 *
 * 1. Call transformProjectInWorker in a Node process that denies Workers and
 *    observe the constructor's ERR_ACCESS_DENIED.
 * 2. Assert no MessagePort is among the resources keeping that process alive.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production transformProjectInWorker in a fresh Node process whose Worker constructor is denied by Node's real permission boundary, and reads process.getActiveResourcesInfo afterward.
 * @evidence contracts/testing.md#independent-expectations The expected error code is Node's documented ERR_ACCESS_DENIED for a denied Worker, and the expectation is that no MessagePort remains active.
 * @evidence contracts/testing.md#distinguishing-cases A channel opened before the worker leaves an active MessagePort here; one opened after it leaves none.
 * @evidence contracts/testing.md#execution-ownership The case starts one Node process through register-unit-loader.mjs with no worker, Go build or native compiler, and waits for it to close.
 */
export async function test_transform_worker_start_failure_leaves_no_resident_port(): Promise<void> {
  const repository = path.resolve(import.meta.dirname, "../../../../..");
  const child = spawn(
    process.execPath,
    [
      "--permission",
      "--allow-fs-read=*",
      "--import",
      pathToFileURL(path.join(repository, "config/register-unit-loader.mjs"))
        .href,
      "--input-type=module",
    ],
    { cwd: repository, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );
  const output: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
  child.stderr.on("data", (chunk: Buffer) => output.push(chunk));
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  child.stdin.end(`
    import { transformProjectInWorker } from './packages/ttsc/src/compiler/internal/transformProjectInWorker.ts';
    let code;
    try {
      transformProjectInWorker({});
    } catch (error) {
      code = error.code;
    }
    setImmediate(() => {
      console.log(JSON.stringify({ code, resources: process.getActiveResourcesInfo() }));
      process.exit(0);
    });
  `);
  const status = await closed;
  const text = Buffer.concat(output).toString("utf8");
  assert.equal(status, 0, text);
  const report: { code?: string; resources: string[] } = JSON.parse(
    text.trim().split(/\r?\n/).at(-1)!,
  );
  assert.equal(report.code, "ERR_ACCESS_DENIED", text);
  assert.equal(report.resources.includes("MessagePort"), false, text);
}
