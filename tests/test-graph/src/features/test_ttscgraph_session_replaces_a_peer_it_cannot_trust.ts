import assert from "node:assert/strict";

import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import {
  type StatePort,
  admitted,
  assertRetired,
  emptyResponse,
  sessionState,
} from "./internal/sessionState";
import { sessionTransaction } from "./internal/sessionTransactions";

/**
 * Verifies every way a peer can fail its request replaces that peer, while a
 * well-formed native error reply does not.
 *
 * A peer that sent an unreadable line, a response contradicting its own mode or
 * a transaction the shard store refuses cannot be trusted again, and one whose
 * request was aborted may still answer it. Its successor starts at sequence
 * one, so nothing the old peer committed may remain. A sidecar-reported error
 * is a valid answer to one request, so it fails that request only.
 *
 * 1. For each failure, admit a request on a fresh session and break it:
 *    contradicting envelopes, bodies of another schema, refused transactions, a
 *    refused delta on a committed generation, a line that is not JSON, a failed
 *    write, transport or process, and an abort.
 * 2. Require the failure's own message and the port retired (reader detached, then
 *    stdio joined).
 * 3. Request again, answer the second port with a sequence-one transaction, and
 *    require an empty node list and exactly two opened ports.
 * 4. For a well-formed error reply, require the "boom" rejection, the port still
 *    live with no retirement, and the next request answered on the same port.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscGraphSessionState must reject graph() with each row's literal message, retire that port as close(false) then close(true) with live false, open a second port for the next graph() and resolve it from a sequence-one transaction to a model with no nodes. A mode "error" envelope carrying an error and no body must reject graph() with "@ttsc/graph: boom" while the port stays live with no retirement and answers the next graph().
 * @evidence contracts/testing.md#independent-expectations The envelopes, corrupted fields, the non-JSON line and the reason whose toString throws are authored from the serve response grammar; messages, the retirement sequence [false, true], the empty node list and the port counts are literals. Digests and generations of the transactions are pinned literals in sessionTransactions, so no product hasher decides which check fires.
 * @evidence contracts/testing.md#distinguishing-cases Each transaction row corrupts one field and leaves every earlier check valid: the generation, one upsert digest, a config the universe lists twice, and a manifest key a delta repeats. That delta follows a committed generation, so its successor's sequence one is accepted only by a reset store. The changed response in unchanged mode and the error beside a snapshot are valid in every other member, so each isolates one check. The abort lands after the write, where a queued one would not retire the peer; the unprintable reason must not stop the cleanup. The two foreign schemas differ from a valid body in that number alone. An unknown request id, a queued abort and the release of an exited child belong to siblings.
 * @evidence contracts/testing.md#execution-ownership This exported src/features entry runs the owning session state and shard store with recorded line ports in the test process, without a native child, installation or product serializer. Only the non-JSON line passes TtscGraphProtocol.decode, which it fails at JSON.parse; the other rows deliver typed envelopes to receive.
 */
export async function test_ttscgraph_session_replaces_a_peer_it_cannot_trust(): Promise<void> {
  const failures: unknown[] = [];
  const unprintable = {
    toString(): string {
      throw new Error("unprintable cancellation reason");
    },
  };
  const rows: [string, RegExp, (request: Request) => void][] = [
    [
      "error beside a non-error mode",
      /an error response carried snapshot state/,
      answers({ mode: "initial", changed: false, error: "boom" }),
    ],
    [
      "error beside a changed flag",
      /an error response carried snapshot state/,
      answers({ mode: "error", changed: true, error: "boom" }),
    ],
    [
      "error beside a snapshot",
      /an error response carried snapshot state/,
      answers(() => ({
        mode: "error",
        changed: false,
        error: "boom",
        snapshot: sessionTransaction(),
      })),
    ],
    [
      "error mode without an error",
      /an error-mode response omitted its error/,
      answers({ mode: "error", changed: false }),
    ],
    [
      "changed response in unchanged mode",
      /a changed response did not carry exactly one snapshot body/,
      answers(() => ({
        mode: "unchanged",
        changed: true,
        snapshot: sessionTransaction(),
      })),
    ],
    [
      "changed response with no body",
      /a changed response did not carry exactly one snapshot body/,
      answers({ mode: "initial", changed: true }),
    ],
    [
      "changed response with two bodies",
      /a changed response did not carry exactly one snapshot body/,
      ({ port, id, receive }) =>
        receive(port, { ...emptyResponse(id), snapshot: sessionTransaction() }),
    ],
    [
      "unchanged mode carrying a dump",
      /an unchanged response carried changed mode or snapshot state/,
      ({ port, id, receive }) =>
        receive(port, {
          ...emptyResponse(id),
          mode: "unchanged",
          changed: false,
        }),
    ],
    [
      "initial mode that changed nothing",
      /an unchanged response carried changed mode or snapshot state/,
      ({ port, id, receive }) =>
        receive(port, { ...emptyResponse(id), changed: false }),
    ],
    [
      "wrong generation",
      /native generation wrong-generation/,
      answers(() => {
        const snapshot = sessionTransaction();
        snapshot.generation = "wrong-generation";
        return { mode: "initial", changed: true, snapshot };
      }),
    ],
    [
      "wrong shard digest",
      /digest wrong-digest does not match/,
      answers(() => {
        const snapshot = sessionTransaction();
        snapshot.upserts[0]!.digest = "wrong-digest";
        return { mode: "initial", changed: true, snapshot };
      }),
    ],
    [
      "config listed twice",
      /config shard disagrees with universe input tsconfig\.json/,
      answers(() => ({
        mode: "initial",
        changed: true,
        snapshot: sessionTransaction("duplicateConfig"),
      })),
    ],
    [
      REFUSED_DELTA,
      /manifest must be strictly key-sorted/,
      answers(() => ({
        mode: "incremental",
        changed: true,
        snapshot: {
          ...sessionTransaction("duplicateManifest"),
          sequence: 2,
          baseSequence: 1,
          baseGeneration: sessionTransaction().generation,
        },
      })),
    ],
    [
      "first answer without a generation",
      /native session returned no initial graph snapshot/,
      answers({ mode: "unchanged", changed: false }),
    ],
    [
      "dump of an older schema",
      /sends dump schema v5, this client reads v9\. Reinstall @ttsc\/graph/,
      ({ port, id, receive }) => {
        const response = emptyResponse(id);
        response.dump!.provenance.schemaVersion = 5;
        receive(port, response);
      },
    ],
    [
      "snapshot of a newer schema",
      /sends dump schema v10, this client reads v9\. Reinstall @ttsc\/graph/,
      answers(() => ({
        mode: "initial",
        changed: true,
        snapshot: { ...sessionTransaction(), schemaVersion: 10 },
      })),
    ],
    [
      "line that is not JSON",
      /returned invalid JSON/,
      ({ port }) => port.events.line("not-json"),
    ],
    [
      "request that could not be written",
      /could not request native snapshot: write EPIPE/,
      ({ port }) => port.written(new Error("write EPIPE")),
    ],
    [
      "transport failure",
      /native session failed: spawn ENOENT/,
      ({ port }) => port.events.error(new Error("spawn ENOENT")),
    ],
    [
      "exit with last words",
      /native session exited \(code=null, signal=SIGKILL\): out of memory$/,
      ({ port }) => {
        port.diagnostic = "out of memory\n";
        port.events.exit(null, "SIGKILL");
      },
    ],
    [
      "abort with a reason",
      /^AbortError: .*request cancelled: caller left$/,
      ({ controller }) => controller.abort(new Error("caller left")),
    ],
    [
      "abort with an unprintable reason",
      /native snapshot request cancelled/,
      ({ controller }) => controller.abort(unprintable),
    ],
  ];
  for (const [label, message, fail] of rows) {
    const { session, ports } = sessionState();
    const receive = (port: StatePort, response: ITtscGraphSnapshot): void =>
      session.receive(port.peer, response);
    const commit = async (): Promise<void> => {
      const graph = session.graph();
      void graph.catch(() => undefined);
      const port = await admitted(ports);
      receive(port, {
        id: Number(port.writes.at(-1)!.id),
        protocolVersion: 1,
        mode: "initial",
        capabilities: [],
        changed: true,
        snapshot: sessionTransaction(),
      });
      assert.deepEqual((await graph).nodes, []);
    };
    try {
      if (label === REFUSED_DELTA) await commit();
      const controller = new AbortController();
      const active = session.graph({ signal: controller.signal });
      void active.catch(() => undefined);
      const port = await admitted(ports, label === REFUSED_DELTA ? 2 : 1);
      const id = Number(port.writes.at(-1)!.id);
      fail({ port, id, receive, controller });
      await assert.rejects(active, message);
      assertRetired(port);
      await commit();
      assert.equal(ports.length, 2);
    } catch (error) {
      failures.push(new Error(label, { cause: error }));
    } finally {
      await session.close();
    }
  }

  {
    const { session, ports } = sessionState();
    try {
      const active = session.graph();
      void active.catch(() => undefined);
      const port = await admitted(ports);
      session.receive(port.peer, {
        id: Number(port.writes[0]!.id),
        protocolVersion: 1,
        mode: "error",
        capabilities: [],
        changed: false,
        error: "boom",
      });
      await assert.rejects(active, /@ttsc\/graph: boom/);
      // The outcome of a write whose request was answered decides nothing.
      port.written(new Error("write EPIPE"));
      assert.equal(port.live, true);
      assert.deepEqual(port.retirement, []);
      const next = session.graph();
      void next.catch(() => undefined);
      await admitted(ports, 2);
      assert.equal(ports.length, 1);
      session.receive(port.peer, emptyResponse(Number(port.writes[1]!.id)));
      assert.deepEqual((await next).nodes, []);
    } catch (error) {
      failures.push(new Error("native error reply", { cause: error }));
    } finally {
      await session.close();
    }
  }
  if (failures.length) throw new AggregateError(failures, "peer replacement");
}

/** The one row whose request follows a generation the peer already committed. */
const REFUSED_DELTA = "delta repeating a manifest key";

/** The admitted request a row breaks, and the ways it can reach the session. */
interface Request {
  port: StatePort;
  id: number;
  receive: (port: StatePort, response: ITtscGraphSnapshot) => void;
  controller: AbortController;
}

/** What a row's envelope says beyond its request id and protocol version. */
type Envelope = Pick<
  ITtscGraphSnapshot,
  "mode" | "changed" | "error" | "snapshot"
>;

/** Break a request by answering it with one envelope. */
function answers(
  envelope: Envelope | (() => Envelope),
): (request: Request) => void {
  return ({ port, id, receive }) =>
    receive(port, {
      id,
      protocolVersion: 1,
      capabilities: [],
      ...(typeof envelope === "function" ? envelope() : envelope),
    });
}
