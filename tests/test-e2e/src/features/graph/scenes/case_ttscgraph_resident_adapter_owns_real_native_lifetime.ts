import { TtscGraphSession } from "@ttsc/graph";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscGraphSession as Source } from "../../../../../../packages/graph/src/model/TtscGraphSession";
import { FixtureFiles } from "../../../internal/FixtureFiles";
import { installedTargetBoundary } from "../../../internal/graph/internal/installedTargetBoundary";

// The built declarations leave out the types of private members, so the sources
// name them, and the compiler names a member that is gone.
type State = Source["state"];
type Peer = NonNullable<State["child"]>;

/** Poll actual child exit while retaining only the handle this case owns. */
async function exited(peer: Peer): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (peer.exit === undefined) {
    assert.ok(Date.now() < deadline, "owned native graph child did not exit");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Wait for artifact checks to admit a pending native request. */
async function active(state: State): Promise<Peer> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (state["pending"].size === 1 && state["child"] !== undefined)
      return state["child"];
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.fail("native request did not acquire pending ownership");
}

/**
 * Verifies the default resident adapter owns real native I/O and retirement.
 *
 * Source state inputs do not establish that Node's pipes reach the compiler or
 * that retirement reaches the kernel. This control drives the actual default
 * adapter with the real native producer, then observes actual child exits.
 *
 * 1. Read a real declaration twice through the public resident facade and require
 *    unchanged model identity.
 * 2. Abort a confirmed active write and require that producer to exit, then
 *    recover on a replacement.
 * 3. Close active and queued calls twice, require one settlement each and actual
 *    exit, and forbid respawn.
 *
 * @evidence contracts/testing.md#behavioral-verification The workspace-built public session uses its default Node adapter and explicitly selected actual native binary; real nodes, unchanged identity, AbortError, replacement identity, exactly-once close settlements and actual process exit are checked.
 * @evidence contracts/testing.md#independent-expectations A literal exported function defines the expected compiler fact; read-only pending/child observations establish active ownership and actual exitCode/signal-based liveness, with literal terminal errors and settlement counters.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged reuse contrasts active abort and replacement, then terminal close contrasts retryable retirement; a resolved no-publisher artifact answer is checked separately from unavailable discovery.
 * @evidence contracts/testing.md#execution-ownership The graph.native-lifetimes candidate invokes this scene. It exercises the workspace package's default adapter, Node pipes and real native producer. The Graph source units own scripted port policy. Packed executable identity belongs to the installation boundary.
 * @evidence contracts/e2e.md#necessary-boundary Only this real process boundary can connect state retirement to Node stream termination and kernel child exit while confirming producer frames pass the built runtime validator.
 * @evidence contracts/e2e.md#shared-execution The shared installed-consumer project also supplies this original resident declaration, empty-artifact discovery and HTTP viewer inputs. The facade here is workspace-built and the explicit native selection is independent of that installation's resolution profile. This public session shares initial/unchanged work; active abort requires one replacement, and both terminal requests share it. Sharing directories does not remove either required native lifetime; unchanged returned model identity is not compiler Program identity or construction-count evidence.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Original resident config temporarily applies while this distinct public session owns its cold generation. Discovery may already be warm, so cold capability discovery is not claimed. Finally awaits close and attempts every peer join before restoring config. Unconfirmed closure retains the project and blocks dependent reuse without changing inputs an unresolved process may read; restoration failure also blocks reuse.
 * @evidence contracts/e2e.md#preserved-coverage Direct policy owners include tests/test-graph/src/features/test_ttscgraph_session_replaces_a_peer_it_cannot_trust.ts, test_ttscgraph_queued_native_request_can_abort_before_start.ts, test_ttscgraph_native_session_close_terminates_child_once.ts and test_ttscgraph_session_states_its_artifacts_on_every_request.ts, selected by the existing features runner/claim. Those authored port matrices are not actual process-survival evidence; real retirement, no-publisher discovery, stdio decoding and native recovery remain here rather than being asserted from recorded unit-port calls.
 */
export async function case_ttscgraph_resident_adapter_owns_real_native_lifetime(
  Session: typeof TtscGraphSession = TtscGraphSession,
): Promise<void> {
  const target = installedTargetBoundary();
  const root = target.root;
  const configFile = path.join(root, "tsconfig.json");
  const original = fs.readFileSync(configFile);
  const session = new Session({
    cwd: root,
    tsconfig: "tsconfig.json",
    binary: target.binary,
  });
  const state: State = session["state"];
  const peers = new Set<Peer>();
  const primaryFailures: unknown[] = [];
  try {
    fs.writeFileSync(
      configFile,
      FixtureFiles.read(
        "graph/ttscgraph_resident_adapter_owns_real_native_lifetime/inputs-1",
      )["tsconfig.json"]!,
    );
    const first = await session.graph();
    peers.add(state["child"]!);
    assert.ok(
      first.nodes.some((node) => node.name === "NativeResidentControl"),
    );
    assert.equal(await session.graph(), first);
    const artifacts: Source["artifacts"] = session["artifacts"];
    assert.equal(
      artifacts?.file,
      null,
      "no-publisher discovery did not resolve an empty artifact answer",
    );

    const controller = new AbortController();
    const aborted = session.graph({ signal: controller.signal });
    void aborted.catch(() => undefined);
    const old = await active(state);
    peers.add(old);
    controller.abort({
      toString(): string {
        throw new Error("unprintable cancellation reason");
      },
    });
    await assert.rejects(aborted, /native snapshot request cancelled/);
    await exited(old);
    const recovered = await session.graph();
    assert.ok(
      recovered.nodes.some((node) => node.name === "NativeResidentControl"),
    );
    assert.notEqual(state["child"], old);
    peers.add(state["child"]!);

    let activeSettlements = 0;
    let queuedSettlements = 0;
    const head = session.graph().finally(() => {
      activeSettlements++;
    });
    void head.catch(() => undefined);
    const current = await active(state);
    const queued = session.graph().finally(() => {
      queuedSettlements++;
    });
    void queued.catch(() => undefined);
    const closure = Promise.allSettled([session.close(), session.close()]);
    await assert.rejects(head, /native session closed/);
    await assert.rejects(queued, /native session is closed/);
    assert.equal(activeSettlements, 1);
    assert.equal(queuedSettlements, 1);
    assert.equal(state["pending"].size, 0);
    for (const result of await closure)
      if (result.status === "rejected") throw result.reason;
    await exited(current);
    await assert.rejects(session.graph(), /native session is closed/);
    assert.equal(peers.size, 2);
  } catch (error) {
    primaryFailures.push(error);
    throw error;
  } finally {
    const cleanupErrors: unknown[] = [];
    if (state["child"] !== undefined) peers.add(state["child"]);
    try {
      await session.close();
    } catch (error) {
      cleanupErrors.push(error);
    }
    for (const peer of peers) {
      try {
        await exited(peer);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length)
      try {
        target.retainUnjoined(
          "Resident graph peer or sidecar closure was not established",
        );
      } catch (error) {
        cleanupErrors.push(error);
      }
    else {
      try {
        fs.writeFileSync(configFile, original);
      } catch (error) {
        cleanupErrors.push(error);
        target.preventReuse("Resident profile config restoration failed");
      }
    }
    if (cleanupErrors.length)
      throw new AggregateError(
        [...primaryFailures, ...cleanupErrors],
        "Resident assertions and peer cleanup failed",
      );
  }
}
