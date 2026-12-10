import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies that resident transform hosts declaring `residentTransformProjects`
 * serve several projects from one process, move a project to a free host when
 * its own is busy with a generation, and bound the Programs they keep.
 *
 * Each workspace package that selects its own tsconfig used to get its own
 * resident host, and each host parsed the sources the packages share
 * (samchon/ttsc#2087). A peer host logs every request it receives, so these
 * steps observe routing, working directories and releases without the native
 * host.
 *
 * 1. Answer two projects from one host, each request naming its project and
 *    directory.
 * 2. Hold the host busy with one project, answer the other from a new host, and
 *    require the first host to release the project that moved once it is free.
 * 3. Answer more projects than MAX_HOSTS and require the least recently used one
 *    released with the request that exceeded the bound.
 * 4. Hold the second host's release of an evicted project and require its own
 *    project's next generation to wait for that host instead of moving.
 * 5. Route a project whose directory is missing to the one-shot command, and
 *    require its neighbor's next generation on the same host.
 * 6. Answer two directories without the capability and require one host each.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual registry starts real peer processes, and the cases read the requests each process received.
 * @evidence contracts/testing.md#independent-expectations Process identities, request fields and release lists are compared with literal project directories, not with the registry's own state.
 * @evidence contracts/testing.md#distinguishing-cases Sequential projects, an unshared host, a busy owner, an owner only sending a release, a missing project directory and the Program bound each produce a different routing or release record.
 * @evidence contracts/testing.md#execution-ownership The unit-module executor discovers this unit/compiler export and invokes the source registry; the peer processes are created under a temporary directory removed at the end.
 */
export async function test_resident_transform_serve_hosts_share_one_host_among_projects(): Promise<void> {
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsc-transform-projects-"),
  );
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, HOST);
  const directory = (name: string): string => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const call = (
    args: string[],
    cwd: string,
    projects = true,
  ): ResidentTransformServeHosts.ICall => ({
    args,
    binary,
    cwd,
    env: { ...process.env, TTSC_TRANSFORM_PROJECTS_LOG: root },
    projects,
  });
  const requests = (pid: string): Record<string, unknown>[] =>
    fs
      .readFileSync(path.join(root, `${pid}.jsonl`), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  const held: Promise<ResidentTransformServeHost.IAnswer | undefined>[] = [];
  try {
    // 1. One host for two projects.
    const alpha = directory("alpha");
    const beta = directory("beta");
    const first = await ResidentTransformServeHosts.run(call(["echo"], alpha));
    const second = await ResidentTransformServeHosts.run(call(["echo"], beta));
    assert.equal(first?.stdout, second?.stdout);
    const shared = first!.stdout;
    assert.deepEqual(
      requests(shared).map((request) => [request.project, request.cwd]),
      [
        [alpha, alpha],
        [beta, beta],
      ],
    );
    // 2. A busy owner hands its project to a new host and releases it later.
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const gate = path.join(root, "gate");
    held.push(
      ResidentTransformServeHosts.run(call(["wait", gate], alpha)).finally(
        finish,
      ),
    );
    const moved = await ResidentTransformServeHosts.run(call(["echo"], beta));
    assert.notEqual(moved?.stdout, shared);
    fs.writeFileSync(gate, "");
    await finished;
    await waitFor(() =>
      requests(shared).some(
        (request) =>
          request.args === undefined &&
          JSON.stringify(request.release) === JSON.stringify([beta]),
      ),
    );

    // 3. More projects than the bound release the least recently used ones.
    // Both hosts keep one project, so the more recent one takes the rest.
    const extra: string[] = [];
    for (
      let index = 0;
      index !== ResidentTransformServeHosts.MAX_HOSTS;
      ++index
    ) {
      const project = directory(`extra-${index}`);
      extra.push(project);
      assert.equal(
        (await ResidentTransformServeHosts.run(call(["echo"], project)))
          ?.stdout,
        moved!.stdout,
      );
    }
    // alpha and beta were used least recently; each leaves the host keeping it.
    const released = (pid: string): string[] =>
      requests(pid).flatMap((request) =>
        Array.isArray(request.release) ? (request.release as string[]) : [],
      );
    await waitFor(() => released(shared).includes(alpha));
    assert.ok(released(moved!.stdout).includes(beta));
    for (const project of extra)
      assert.ok(
        ![...released(shared), ...released(moved!.stdout)].includes(project),
        project,
      );

    // 4. An owner sending a release keeps its project's next generation.
    const last = extra[extra.length - 1]!;
    const gate2 = path.join(root, "gate-2");
    let finish2!: () => void;
    const finished2 = new Promise<void>((resolve) => (finish2 = resolve));
    held.push(
      ResidentTransformServeHosts.run(call(["wait", gate2], last)).finally(
        finish2,
      ),
    );
    // The owner is busy, so this project joins the other host, and the bound
    // queues a release of the owner's least recently used project.
    assert.equal(
      (await ResidentTransformServeHosts.run(call(["echo"], directory("late"))))
        ?.stdout,
      shared,
    );
    const hold = path.join(root, "hold-releases");
    fs.writeFileSync(hold, "");
    fs.writeFileSync(gate2, "");
    await finished2;
    const kept = ResidentTransformServeHosts.run(call(["echo"], extra[1]!));
    await waitFor(() =>
      requests(moved!.stdout).some(
        (request) =>
          request.args === undefined &&
          JSON.stringify(request.release) === JSON.stringify([extra[0]]),
      ),
    );
    fs.rmSync(hold);
    assert.equal((await kept)?.stdout, moved!.stdout);

    // 5. A missing project directory runs one-shot and keeps the hosts.
    assert.equal(
      await ResidentTransformServeHosts.run(
        call(["echo"], path.join(root, "missing")),
      ),
      undefined,
    );
    assert.equal(
      (await ResidentTransformServeHosts.run(call(["echo"], extra[1]!)))
        ?.stdout,
      moved!.stdout,
    );

    // 6. A host without the capability keeps one process per directory.
    const lone = await ResidentTransformServeHosts.run(
      call(["echo"], alpha, false),
    );
    const other = await ResidentTransformServeHosts.run(
      call(["echo"], beta, false),
    );
    assert.notEqual(lone?.stdout, other?.stdout);
    assert.notEqual(lone?.stdout, shared);
    assert.equal(requests(lone!.stdout)[0]!.project, undefined);
  } finally {
    ResidentTransformServeHosts.dispose();
    await Promise.all(held);
    // Disposal signals the hosts without joining them, and a host's working
    // directory is inside root, which Windows refuses to remove while the
    // host runs. Every host logged its first request under its process id.
    const pids = fs
      .readdirSync(root)
      .filter((name) => name.endsWith(".jsonl"))
      .map((name) => Number(name.slice(0, -".jsonl".length)));
    await waitFor(() => pids.every((pid) => !running(pid))).catch(() => {});
    fs.rmSync(root, { force: true, maxRetries: 10, recursive: true });
  }
}

/** Whether the process `pid` still runs. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt !== 500; ++attempt) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("condition not reached");
}

/**
 * A `transform-serve` peer that logs each request to `<pid>.jsonl` and answers
 * with its process id: `echo` at once, `wait <file>` once the file exists, and
 * a request without `args` as a release.
 */
const HOST = `
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
const log = path.join(process.env.TTSC_TRANSFORM_PROJECTS_LOG, process.pid + ".jsonl");
const answer = (nonce) => {
  process.stderr.write("ttsc-transform-serve:" + nonce + "\\n");
  process.stdout.write(
    JSON.stringify({ ttscTransformServe: nonce, status: 0, stdout: String(process.pid) }) + "\\n",
  );
};
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  fs.appendFileSync(log, JSON.stringify(request) + "\\n");
  const hold = path.join(process.env.TTSC_TRANSFORM_PROJECTS_LOG, "hold-releases");
  if (request.args === undefined && fs.existsSync(hold)) {
    const timer = setInterval(() => {
      if (fs.existsSync(hold)) return;
      clearInterval(timer);
      answer(request.nonce);
    }, 10);
    return;
  }
  if (request.args !== undefined && request.args[0] === "wait") {
    const timer = setInterval(() => {
      if (!fs.existsSync(request.args[1])) return;
      clearInterval(timer);
      answer(request.nonce);
    }, 10);
    return;
  }
  answer(request.nonce);
});
`;
