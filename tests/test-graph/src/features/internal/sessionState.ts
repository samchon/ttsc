import assert from "node:assert/strict";

import type { TtscGraphPeer } from "../../../../../packages/graph/src/model/TtscGraphPeer";
import { TtscGraphProtocol } from "../../../../../packages/graph/src/model/TtscGraphProtocol";
import { TtscGraphSessionState } from "../../../../../packages/graph/src/model/TtscGraphSessionState";
import { DUMP_SCHEMA_VERSION } from "../../../../../packages/graph/src/model/loadGraph";
import type { ITtscGraphDump } from "../../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../../packages/graph/src/structures/ITtscGraphSnapshot";

/** Recorded declared transport operations; it generates no response or line. */
export interface StatePort {
  peer: TtscGraphPeer;
  events: TtscGraphPeer.Events;
  writes: Record<string, unknown>[];

  /** How often the session ended this peer. */
  closed: number;
  diagnostic: string;
  live: boolean;

  /** The program ended, and the loss of its peer is told. */
  die: (code: number | null, signal: NodeJS.Signals | null) => void;

  /** The last line could not be written, as `LineHost` tells it. */
  unwritten: (error: Error) => void;
}

/**
 * Exercise authored state with explicit envelopes/events and optional
 * first-peer release.
 */
export function sessionState(
  firstRetirement?: Promise<void>,
  beforeRequest: () => Promise<void> = async () => undefined,
  afterChange: TtscGraphSessionState.Host["afterChange"] = async () => false,
) {
  const ports: StatePort[] = [];
  let closed = 0;
  let artifact = "";
  const session = new TtscGraphSessionState({
    decode: TtscGraphProtocol.decode,
    beforeRequest,
    afterChange,
    artifacts: () => artifact,
    close: () => {
      closed++;
    },
    open: (events) => {
      let exit: TtscGraphPeer["exit"];
      const port: StatePort = {
        events,
        writes: [],
        closed: 0,
        diagnostic: "",
        live: true,
        die: (code, signal) => {
          exit = { code, signal };
          events.failed(new Error("the program ended"));
        },
        unwritten: (cause) =>
          events.failed(new Error("no line was written", { cause })),
        peer: {
          get exit() {
            return exit;
          },
          get stderr() {
            return port.diagnostic;
          },
          write: (line) => {
            port.writes.push(JSON.parse(line));
          },
          close: async () => {
            port.closed++;
            port.live = false;
            if (ports[0] === port) await firstRetirement;
          },
        },
      };
      ports.push(port);
      return port.peer;
    },
  });
  return {
    session,
    ports,
    closed: () => closed,
    setArtifacts: (value: string) => {
      artifact = value;
    },
  };
}

/** Wait for queue admission without a clock, process, file or generated peer. */
export async function admitted(
  ports: StatePort[],
  writes = 1,
): Promise<StatePort> {
  for (let turn = 0; turn < 20; turn++) {
    const port = ports.at(-1);
    if (port !== undefined && port.live && port.writes.length >= writes)
      return port;
    await Promise.resolve();
  }
  assert.fail("state queue did not admit the expected request");
}

/** Complete current request using the original empty valid full-dump input. */
export function emptyResponse(id: number, changed = true): ITtscGraphSnapshot {
  const dump: ITtscGraphDump = {
    project: "/fixture",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: DUMP_SCHEMA_VERSION,
      capabilities: [],
      producer: { tool: "state-input", version: "test", typescript: "test" },
      universe: { configs: [], roots: [] },
      sources: [],
    },
    nodes: [],
    edges: [],
    diagnostics: [],
  };
  return {
    id,
    protocolVersion: 1,
    mode: changed ? "initial" : "unchanged",
    capabilities: [],
    changed,
    ...(changed ? { dump } : {}),
  };
}

/** Assert peer retirement exactly once, independent of kernel adapter coverage. */
export function assertRetired(port: StatePort): void {
  assert.equal(port.live, false);
  assert.equal(port.closed, 1);
}
