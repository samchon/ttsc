import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies that leases do not consume the unleased resident host allowance.
 *
 * 1. Fill every unleased slot with busy hosts or with idle hosts.
 * 2. Admit a held invocation and release its two owners one at a time.
 * 3. Release a busy host under pressure and complete its reply explicitly.
 *
 * @evidence contracts/testing.md#behavioral-verification The registry starts authored hosts, delivers requests and retires them through its normal lifecycle.
 * @evidence contracts/testing.md#independent-expectations A held key adds one host to the limit. The last release returns the idle population to the limit without stopping a busy response.
 * @evidence contracts/testing.md#distinguishing-cases Busy and idle capacity, one and two owners, and a release before the response cover each admission boundary.
 * @evidence contracts/testing.md#execution-ownership Authored hosts run in process. Each row disposes the registry and settles its outstanding requests without timers or a compiler.
 */
export async function test_resident_transform_serve_hosts_admit_leases_at_capacity(): Promise<void> {
  const ledger = new TestFailureLedger();
  const registry = ResidentTransformServeHosts;
  const root = TestProject.tmpdir("ttsc-resident-limit-");
  const limit = registry.MAX_HOSTS;
  for (const kind of ["idle", "busy", "release during reply"] as const)
    await ledger.rowAsync(kind, async () => {
      registry.dispose();
      const ready = Promise.withResolvers<() => void>();
      const program = authorTransformServe((request, host) => {
        if (request.args[0] === "wait") return undefined;
        if (request.args[0] === "later") {
          ready.resolve(() => {
            const frames = authorTransformServe.frames(request.nonce, {
              reply: { status: 0 },
            });
            host.stderr.write(frames.stderr);
            host.stdout.write(frames.stdout);
          });
          return undefined;
        }
        return { reply: { status: 0 } };
      });
      const call = (key: string, verb = "answer") => ({
        args: [verb],
        binary: path.join(root, "host"),
        binaryIdentity: "supplied",
        cwd: root,
        env: { KEY: key },
      });
      const live = () => program.hosts.filter((host) => host.running).length;
      const requests = Array.from({ length: limit }, (_, index) =>
        registry.run(
          call(String(index), kind === "idle" ? "answer" : "wait"),
          program.start,
        ),
      );
      try {
        if (kind === "idle") await Promise.all(requests);
        assert.equal(live(), limit);
        const first = {};
        const second = {};
        const held = call(
          "held",
          kind === "release during reply" ? "later" : "answer",
        );
        const answer = registry.run(held, program.start, undefined, first);
        assert.equal(live(), limit + 1, "held admission preserves every slot");
        registry.lease(held, second);
        if (kind !== "release during reply") assert.ok(await answer);
        registry.release(first);
        assert.equal(live(), limit + 1, "the second owner still holds it");
        registry.release(second);
        if (kind === "release during reply") {
          assert.equal(live(), limit + 1, "no busy host was stopped");
          const complete = await ready.promise;
          complete();
          assert.ok(await answer);
        }
        assert.equal(live(), limit);
        assert.equal(program.hosts[0]!.running, kind !== "idle");
      } finally {
        registry.dispose();
        await Promise.all(requests);
      }
    });
  ledger.throwIfFailed("lease transitions changed the unleased allowance");
}
