import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies the population of resident transform hosts stays bounded without
 * dropping a host its owner still holds.
 *
 * At most MAX_HOSTS unleased hosts live, busy ones included. A host that is
 * dropped too early costs a dev server its warm Program on the next edit
 * (samchon/ttsc#2168), and one that is kept or started too much costs memory.
 *
 * 1. Fill the population and require the least recently used idle host to make
 *    room, a busy one never, and no start at all when every host is busy.
 * 2. Hold one host by two owners, one of them twice, and retire idle hosts after
 *    each release.
 * 3. Move an owner to another invocation, and to one no host can answer. End a
 *    host while it is idle, and require a new one for the next call.
 * 4. Count environment scans when a single call leases and runs a host.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production registry's run, lease, release, retireIdle and dispose with hosts that live in this process, and observes which are started and which are ended.
 * @evidence contracts/testing.md#independent-expectations MAX_HOSTS and the authored order of calls fix the hosts that must run after each step.
 * @evidence contracts/testing.md#distinguishing-cases An idle population admits a host and a busy one starts none; a release by one of two owners keeps the host and the last one drops it; a leased host survives a full population.
 * @evidence contracts/testing.md#execution-ownership The case starts no process, and dispose ends every host.
 */
export async function test_resident_transform_serve_hosts_admit_a_new_host_only_with_room(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-transform-population-");
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, "host");
  const program: ReturnType<typeof authorTransformServe> = authorTransformServe(
    (request, host) =>
      request.args[0] === "hold"
        ? undefined
        : {
            reply: {
              generation: String(program.hosts.indexOf(host)),
              status: 0,
            },
          },
  );
  const call = (
    key: string,
    verb = "echo",
  ): ResidentTransformServeHosts.ICall => ({
    args: [verb],
    binary,
    cwd: root,
    env: { KEY: key },
  });
  const run = (input: ResidentTransformServeHosts.ICall) =>
    ResidentTransformServeHosts.run(input, program.start);
  /** The host that answers `key`, by the order it was started in. */
  const host = async (key: string): Promise<number> =>
    Number((await run(call(key)))?.generation);
  const running = (): number[] =>
    program.hosts.flatMap((item, index) => (item.running ? [index] : []));
  const limit = ResidentTransformServeHosts.MAX_HOSTS;
  const range = (from: number, to: number): number[] =>
    Array.from({ length: to - from }, (_, index) => from + index);

  ResidentTransformServeHosts.dispose();
  try {
    // 1. A full population of idle hosts retires the least recently used.
    for (const index of range(0, limit))
      assert.equal(await host(`idle-${index}`), index);
    assert.equal(await host("idle-0"), 0, "using a host makes it recent");
    assert.equal(await host("new"), limit);
    const retired = limit === 1 ? 0 : 1;
    assert.deepEqual(
      running(),
      range(0, limit + 1).filter((index) => index !== retired),
    );
    // One of busy hosts starts nothing, and its hosts all stay.
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), []);
    const start = program.hosts.length;
    const held = range(0, limit).map((index) =>
      run(call(`busy-${index}`, "hold")),
    );
    assert.equal(await run(call("declined")), undefined);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), range(start, start + limit));
    ResidentTransformServeHosts.dispose();
    assert.deepEqual(
      await Promise.all(held),
      held.map(() => undefined),
      "disposal settles every pending generation",
    );
    assert.deepEqual(running(), []);

    // 2. Two owners of one host, which also outlives a full population.
    const owners = [{}, {}] as const;
    const leased = await host("leased");
    for (const owner of [owners[0], ...owners])
      ResidentTransformServeHosts.lease(call("leased"), owner);
    for (const index of range(0, limit + 1)) await host(`pressure-${index}`);
    assert.equal(running().length, limit + 1);
    ResidentTransformServeHosts.release(owners[0]);
    ResidentTransformServeHosts.release(owners[0]);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), [leased]);

    // 3. The second owner moves, then reaches no host at all.
    const moved = await host("moved");
    ResidentTransformServeHosts.lease(call("moved"), owners[1]);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), [moved]);
    assert.equal(await host("moved"), moved);
    ResidentTransformServeHosts.lease(
      { ...call("moved"), binary: path.join(root, "missing") },
      owners[1],
    );
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), []);

    // An owner can hold an invocation before its host starts.
    let scans = 0;
    const leasedCall = call("counted");
    leasedCall.env = new Proxy(leasedCall.env, {
      ownKeys(target) {
        ++scans;
        return Reflect.ownKeys(target);
      },
    });
    const answer = await ResidentTransformServeHosts.run(
      leasedCall,
      program.start,
      undefined,
      owners[1],
    );
    assert.ok(answer);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), [Number(answer.generation)]);
    assert.equal(scans, 1, "the lease and dispatch share one prepared call");
    ResidentTransformServeHosts.lease(call("early"), owners[1]);
    const early = await host("early");
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), [early]);
    const ended = once(program.hosts[early]!, "close");
    program.hosts[early]!.exit(1);
    await ended;
    const next = await host("early");
    assert.notEqual(next, early);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), [next], "the lease covers the new host");
    ResidentTransformServeHosts.release(owners[1]);
    ResidentTransformServeHosts.retireIdle();
    assert.deepEqual(running(), []);
  } finally {
    ResidentTransformServeHosts.dispose();
  }
}
