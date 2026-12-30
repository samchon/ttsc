import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  type WorkspaceProjectLane,
  type WorkspaceProjectReport,
  openWorkspaceProjects,
} from "../../internal/openWorkspaceProjects";

/**
 * Verifies a delegated project whose config moved is replaced in the same
 * cycle, before any event tells of the move.
 *
 * A project is kept with its watch and its session while it is quiet. A link
 * that points elsewhere (#3381), or a config that was removed or restored
 * (#3416), makes the kept result one of another project.
 *
 * 1. Point a linked project elsewhere between two cycles: the old watch and
 *    session close first, and the new target is checked with its delegations.
 * 2. Point it back during a synchronous check and close the watch before that
 *    replacement is settled: each part closes once.
 * 3. Remove a config that is named directly, and restore it: each cycle replaces
 *    the watch once, and the project keeps its spelling in every message.
 * 4. Ask again after each step: the result is repeated without a check.
 *
 * @evidence contracts/testing.md#behavioral-verification The real WorkspaceProjectWatch runs its cycles over real links and configs. Every call to its parts is recorded in order.
 * @evidence contracts/testing.md#independent-expectations The unit moves the config itself, so which project each cycle has to check is known.
 * @evidence contracts/testing.md#distinguishing-cases The quiet cycle after each move separates a replacement from a project that is checked every time. Both lanes run, and a link and a direct config reach the same rule in two ways.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary folders and links and supplies the checks, sessions and watches. No process, thread or watcher starts.
 */
export async function test_a_delegated_project_is_replaced_when_its_config_moves(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-moved-config-"),
  );
  const ledger = new TestFailureLedger();
  for (const lane of ["resident", "one-shot"] as const) {
    /** The one-shot lane checks once more after it registered the watch. */
    const reports = (report: WorkspaceProjectReport) =>
      lane === "resident" ? [report] : [report, report];
    await ledger.rowAsync(
      `a quiet ${lane} project replayed the previous link target`,
      () => retargeted(path.join(root, `link-${lane}`), lane, reports),
    );
    await ledger.rowAsync(
      `a quiet ${lane} project reused a removed config`,
      () => removed(path.join(root, `direct-${lane}`), lane, reports),
    );
  }
  ledger.throwIfFailed("a moved config kept its old project");
}

type Reports = (report: WorkspaceProjectReport) => WorkspaceProjectReport[];

/** 1 and 2. */
async function retargeted(
  directory: string,
  lane: WorkspaceProjectLane,
  reports: Reports,
): Promise<void> {
  const watch = openWorkspaceProjects(directory, lane, {
    link: [
      ...reports({ delegates: ["old"], status: 1 }),
      ...reports({ delegates: ["new"] }),
    ],
    new: reports({ stdout: "new child\n" }),
  });
  const link = path.dirname(watch.config("link"));
  for (const name of ["first", "second"]) {
    const config = watch.config(name);
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, "{}");
  }
  const select = (name: string) =>
    fs.symlinkSync(path.dirname(watch.config(name)), link, "junction");
  select("first");
  assert.equal((await watch.cycle(["link"])).status, 1);
  await watch.watch.settle();
  const previous = watch.hearing("link");
  watch.take();

  // 1.
  fs.unlinkSync(link);
  select("second");
  const current = await watch.cycle(["link"]);
  assert.equal(current.status, 0);
  assert.equal(current.stdout, `ttsc: ${watch.config("new")}\nnew child\n`);
  previous.onTopologyChange();
  await watch.watch.settle();
  const lines = watch.take();
  assert.ok(!lines.includes("change"));
  assert.deepEqual(lines.filter((line) => line.endsWith(" close")).sort(), [
    "link close",
    "old close",
  ]);
  if (lane === "resident") {
    assert.deepEqual(lines.slice(0, 2), ["link close", "link leave"]);
    assert.ok(lines.includes("link check {}"));
  }
  assert.notEqual(watch.hearing("link"), previous);
  assert.deepEqual(await watch.cycle(["link"]), current);
  await watch.watch.settle();
  assert.deepEqual(watch.take(), []);

  // 2.
  fs.unlinkSync(link);
  select("first");
  watch.watch.checks()(watch.config("consumer"), [watch.config("link")]);
  await watch.watch.close();
  const closed = watch.take();
  assert.equal(closed.filter((line) => line === "link close").length, 1);
  assert.equal(
    closed.filter((line) => line === "link leave").length,
    lane === "resident" ? 1 : 0,
  );
}

/** 3. */
async function removed(
  directory: string,
  lane: WorkspaceProjectLane,
  reports: Reports,
): Promise<void> {
  const watch = openWorkspaceProjects(directory, lane, {
    direct: [
      ...reports({ delegates: ["old"] }),
      ...reports({ status: 2, stderr: "missing\n" }),
      ...reports({ delegates: ["new"] }),
    ],
    old: reports({ stdout: "old child\n" }),
    new: reports({ stdout: "new child\n" }),
  });
  const file = watch.config("direct");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const cycle = async (status: number, child?: string) => {
    const result = await watch.cycle(["direct", "direct"]);
    assert.equal(result.status, status);
    assert.equal(result.stderr, status ? `ttsc: ${file}\nmissing\n` : "");
    assert.equal(
      result.stdout,
      child ? `ttsc: ${watch.config(child)}\n${child} child\n` : "",
    );
    await watch.watch.settle();
    const lines = watch.take();
    const hearing = watch.hearing("direct");
    assert.deepEqual(await watch.cycle(["direct"]), result);
    await watch.watch.settle();
    assert.deepEqual(watch.take(), []);
    assert.equal(watch.hearing("direct"), hearing);
    return lines.filter((line) => line.startsWith("direct "));
  };
  try {
    fs.writeFileSync(file, "{}");
    await cycle(0, "old");
    const previous = watch.hearing("direct");
    fs.unlinkSync(file);
    const missing = await cycle(2);
    const absent = watch.hearing("direct");
    assert.notEqual(absent, previous);
    fs.writeFileSync(file, "{}");
    const restored = await cycle(0, "new");
    assert.notEqual(watch.hearing("direct"), absent);
    for (const log of [missing, restored]) {
      const closes = log.filter((line) => line === "direct close");
      assert.equal(closes.length, 1);
      if (lane === "resident")
        assert.deepEqual(log.slice(0, 2), ["direct close", "direct leave"]);
    }
  } finally {
    await watch.watch.close();
  }
}
