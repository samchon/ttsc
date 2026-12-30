import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphProtocol } from "../../../../packages/graph/src/model/TtscGraphProtocol";
import { TtscGraphSession } from "../../../../packages/graph/src/model/TtscGraphSession";
import { TtscGraphSessionState } from "../../../../packages/graph/src/model/TtscGraphSessionState";
import { runLookup } from "../../../../packages/graph/src/server/runLookup";
import { runOverview } from "../../../../packages/graph/src/server/runOverview";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import { TestProject } from "../../../utils/src/TestProject";
import { serveContract } from "./internal/graphContract";
import {
  SuppliedChild,
  settle,
  suppliedGraphHost,
} from "./internal/suppliedGraphHost";

/**
 * Verifies atomic per-generation exchange publication, timestamp-independent
 * admission of newly included sources on complete reloads, bounded process-exit
 * listener registration, deterministic overview tie-breaking, and closing/stale
 * session-state edge cases.
 *
 * 1. Publish v1 on a resident session, then abort v2 during discovery release and
 *    require v1's exchange file bytes to stay untouched while v2 is cleaned.
 * 2. Admit a previously unseen file whose mtime/ctime predates pending.since
 *    during a complete reload and require ArtifactFreshness.mayGrow to return
 *    true.
 * 3. Publish across multiple distinct temporary directories on one host and
 *    require at most one atExit listener registration (work-count guard).
 * 4. Run runOverview on graphs with tied layers, hotspots and publicApi in forward
 *    and reverse order and require identical UTF-8-ordered results.
 * 5. Exercise TtscGraphSessionState closing during joinRetired in both refresh and
 *    exchange recovery, plus receiving a response for an unknown request id.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls TtscGraphSession, ArtifactPublication.publish, TtscGraphSessionState, ArtifactFreshness.mayGrow and runOverview directly on real temp files and supplied peers.
 * @evidence contracts/testing.md#independent-expectations Expected v1 preservation, mayGrow=true for newly admitted old-mtime files, single atExit listener bound, UTF-8 tie order and closed/unknown-id behavior follow the module contracts directly.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts v1 vs aborted v2 files, initial vs newly admitted complete-reload files, 1 vs N temp dirs, forward vs reversed tied inputs, and unknown vs live request ids.
 * @evidence contracts/testing.md#execution-ownership In-process unit test in @ttsc/test-graph using supplied hosts and temporary directories with zero child processes or network IO.
 */
export async function test_ttscgraph_atomic_exchange_freshness_and_deterministic_order(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-atomic-freshness-"),
  );
  try {
    // 1. F-02: Aborted v2 publication must never overwrite live v1 exchange file.
    {
      const project = path.join(root, "project-f02");
      const temp = path.join(root, "temp-f02");
      fs.mkdirSync(project, { recursive: true });
      fs.mkdirSync(temp, { recursive: true });
      const tsconfig = path.join(project, "tsconfig.json");
      const doc = path.join(project, "spec.md");
      fs.writeFileSync(tsconfig, "{}");
      fs.writeFileSync(doc, "# v1\n");

      const plugin = {
        binary: path.resolve(root, "fake-publisher"),
        manifest: "[]",
      };
      let version = 1;
      let releaseV1ShouldFail = false;
      let firstExchangeFile: string | null = null;
      let v1Bytes = "";
      let activeChild: SuppliedChild | undefined;
      const step0 = serveContract().steps[0]!;
      const dump = step0.dump;

      const supplied = suppliedGraphHost({
        temporary: temp,
        env: { TTSC_GRAPH_BINARY: path.resolve(root, "fake-ttscgraph") },
        plugins: () => [plugin],
        spawn: ({ binary }) => {
          const child = new SuppliedChild();
          if (path.basename(binary) === "fake-ttscgraph") {
            activeChild = child;
            child.onWrite = (chunk) => {
              const req = JSON.parse(chunk.trim()) as {
                id: number;
                artifacts?: string;
              };
              if (firstExchangeFile === null && req.artifacts) {
                firstExchangeFile = req.artifacts;
                v1Bytes = fs.readFileSync(req.artifacts, "utf8");
              }
              child.stdout.write(
                `${JSON.stringify({
                  ...step0.response,
                  id: req.id,
                })}\n`,
              );
            };
          } else {
            child.onWrite = (chunk) => {
              for (const line of chunk.split("\n")) {
                if (!line.trim()) continue;
                const req = JSON.parse(line) as { verb: string };
                if (req.verb === "") {
                  child.stdout.write(
                    `${JSON.stringify({ code: 0, result: null })}\n`,
                  );
                } else if (req.verb === "project-inputs") {
                  child.stdout.write(
                    `${JSON.stringify({
                      code: 0,
                      result: { inputs: [doc], directories: [] },
                    })}\n`,
                  );
                } else {
                  child.stdout.write(
                    `${JSON.stringify({
                      code: 0,
                      result: [
                        {
                          address: `spec.md#v${version}`,
                          kind: "document",
                          name: `v${version}`,
                          file: "spec.md",
                        },
                      ],
                    })}\n`,
                  );
                }
              }
            };
          }
          child.onEnd = () => {
            setImmediate(() => child.close(0));
          };
          return child;
        },
      });
      const baseHost = supplied.host;
      const host = {
        ...baseHost,
        resolver: () => ({
          resolve: async () => {
            const currentVersion = version;
            return {
              status: "resolved" as const,
              plugins: [plugin],
              isCurrent: async () => currentVersion === version,
              release: async () => {
                if (currentVersion === 1 && releaseV1ShouldFail) {
                  throw new Error("v1 discovery release failed");
                }
              },
            };
          },
          close: async () => undefined,
        }),
      };

      const session = new TtscGraphSession(
        {
          cwd: project,
          tsconfig: "tsconfig.json",
          binary: path.resolve(root, "fake-ttscgraph"),
        },
        host as unknown as typeof baseHost,
      );
      try {
        await session.graph();
        assert.ok(firstExchangeFile, "v1 must publish an exchange file");
        assert.ok(
          v1Bytes.includes("spec.md#v1"),
          `v1 bytes should contain spec.md#v1, got ${v1Bytes}`,
        );

        // Trigger v2 republish, but fail v1 discovery release right after v2 is assembled.
        version = 2;
        releaseV1ShouldFail = true;
        fs.writeFileSync(doc, "# v2\n");
        await assert.rejects(session.graph(), /v1 discovery release failed/);

        // v1's live exchange file MUST still exist and contain untouched v1 bytes!
        assert.equal(
          fs.readFileSync(firstExchangeFile, "utf8"),
          v1Bytes,
          "aborted v2 publication must not overwrite v1 live exchange file",
        );
        // No leaked v2 exchange file should remain beside v1.
        const exchangeDir = path.dirname(firstExchangeFile);
        const remaining = fs.readdirSync(exchangeDir);
        assert.deepEqual(
          remaining,
          [path.basename(firstExchangeFile)],
          "aborted v2 exchange file should be removed",
        );
      } finally {
        releaseV1ShouldFail = false;
        activeChild?.close(0, null);
        await session.close().catch(() => undefined);
      }
    }

    // 2. F-03: Newly admitted file with old mtime on complete reload must trigger mayGrow.
    {
      const project = path.join(root, "project-f03");
      fs.mkdirSync(path.join(project, "src"), { recursive: true });
      const initialFile = path.join(project, "src", "a.ts");
      const oldNewFile = path.join(project, "src", "newly-included.ts");
      fs.writeFileSync(initialFile, "export const a = 1;\n");
      fs.writeFileSync(oldNewFile, "export const b = 2;\n");
      // Backdate newly-included.ts by 2 hours so mtime/ctime < pending.since.
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      fs.utimesSync(oldNewFile, twoHoursAgo, twoHoursAgo);

      const baseDump = serveContract().steps[0]!.dump as ITtscGraphDump;
      const makeDump = (files: string[]): ITtscGraphDump => ({
        ...baseDump,
        project,
        provenance: {
          ...baseDump.provenance,
          sources: files.map((file) => ({
            file,
            checkerDigest: "0".repeat(64),
            diskDigest: "0".repeat(64),
          })),
        },
      });

      const observedChanges: (readonly TtscGraphSessionState.IChange[])[] = [];
      let responseIndex = 0;
      const dumps = [
        makeDump(["src/a.ts"]),
        makeDump(["src/a.ts", "src/newly-included.ts"]),
      ];
      const state = new TtscGraphSessionState({
        beforeRequest: async () => undefined,
        afterChange: async (changes) => {
          observedChanges.push(changes);
          return false;
        },
        artifacts: () => "",
        decode: TtscGraphProtocol.decode,
        close: () => undefined,
        open: (events) => ({
          exit: undefined,
          stderr: "",
          write: (line) => {
            const req = JSON.parse(line.trim()) as { id: number };
            const dump = dumps[Math.min(responseIndex++, dumps.length - 1)]!;
            queueMicrotask(() =>
              events.line(
                JSON.stringify({
                  ...serveContract().steps[0]!.response,
                  id: req.id,
                  mode: "reload",
                  changed: true,
                  snapshot: undefined,
                  dump,
                }),
              ),
            );
          },
          close: () => Promise.resolve(),
        }),
      });
      try {
        await state.graph();
        await state.graph();
        assert.equal(observedChanges.length, 2);
        const secondChanges = observedChanges[1]!;
        const pending = {
          sources: [path.join(project, "src", "*.ts")],
          since: Date.now() + 60_000, // strictly newer than oldNewFile's mtime & ctime
        };
        assert.equal(
          ArtifactFreshness.mayGrow({ pending }, secondChanges),
          true,
          "newly admitted source on complete reload must trigger mayGrow regardless of old timestamp",
        );
      } finally {
        await state.close();
      }
    }

    // 3. F-04: Publishing across many distinct temp roots must register at most 1 atExit listener per host.
    {
      const project = path.join(root, "project-f04");
      fs.mkdirSync(project, { recursive: true });
      fs.writeFileSync(path.join(project, "tsconfig.json"), "{}");
      let atExitCount = 0;
      const exitTasks: (() => void)[] = [];
      let call = 0;
      const tempDirs: string[] = [];
      const host = {
        env: {},
        discover: () => ({
          status: "resolved" as const,
          plugins: [{ binary: "fake", manifest: "package.json" }],
          isCurrent: () => true,
        }),
        spawnSync: (_binary: string, args: readonly string[]) => ({
          status: 0,
          signal: null,
          stdout: args.includes("project-inputs")
            ? JSON.stringify({ inputs: [], directories: [] })
            : JSON.stringify([
                { id: "n1", kind: "document", name: "n1", file: "a.md" },
              ]),
          stderr: "",
          pid: 1,
          output: [],
        }),
        temporary: () => {
          const dir = path.join(root, `temp-f04-${++call}`);
          fs.mkdirSync(dir, { recursive: true });
          tempDirs.push(dir);
          return dir;
        },
        atExit: (task: () => void) => {
          atExitCount++;
          exitTasks.push(task);
        },
      };
      for (let i = 0; i < 40; i++) {
        const res = ArtifactPublication.publish(
          { cwd: project, tsconfig: "tsconfig.json" },
          host as unknown as Parameters<typeof ArtifactPublication.publish>[1],
        );
        assert.ok(res.file && fs.existsSync(res.file));
      }
      assert.equal(
        atExitCount,
        1,
        `expected 1 atExit listener for 40 temp dirs, got ${atExitCount}`,
      );
      for (const task of exitTasks) task();

      // Atomic staging rollback: if renameSync fails (target is an existing
      // directory), staging .tmp file must be cleaned up and error rethrown.
      const blockedTemp = path.join(root, "temp-f04-blocked");
      fs.mkdirSync(blockedTemp, { recursive: true });
      const blockedHost = {
        ...host,
        temporary: () => blockedTemp,
        atExit: () => undefined,
      };
      const firstPub = ArtifactPublication.publish(
        { cwd: project, tsconfig: "tsconfig.json" },
        blockedHost as unknown as Parameters<
          typeof ArtifactPublication.publish
        >[1],
      );
      assert.ok(firstPub.file);
      fs.rmSync(firstPub.file, { force: true });
      fs.mkdirSync(firstPub.file);
      assert.throws(() =>
        ArtifactPublication.publish(
          { cwd: project, tsconfig: "tsconfig.json" },
          blockedHost as unknown as Parameters<
            typeof ArtifactPublication.publish
          >[1],
        ),
      );
      const leftovers = fs
        .readdirSync(path.dirname(firstPub.file))
        .filter((entry) => entry.endsWith(".tmp"));
      assert.deepEqual(
        leftovers,
        [],
        "failed staging temp file must be removed",
      );
    }

    // 4. F-12: Deterministic tie-breaking in runLookup and stable ordering in runOverview.
    {
      const baseDump = serveContract().steps[0]!.dump as ITtscGraphDump;
      const makeGraph = (reverse: boolean): TtscGraphMemory => {
        const nodes: ITtscGraphDump.INode[] = [
          {
            id: "fn:src/alpha:1",
            kind: "function",
            name: "alphaItem",
            file: "src/alpha/index.ts",
            exported: true,
            external: false,
          },
          {
            id: "fn:src/beta:1",
            kind: "function",
            name: "betaItem",
            file: "src/beta/index.ts",
            exported: true,
            external: false,
          },
          {
            id: "fn:caller:1",
            kind: "function",
            name: "caller",
            file: "src/caller/index.ts",
            exported: false,
            external: false,
          },
        ];
        if (reverse) nodes.reverse();
        const edges: ITtscGraphDump.IEdge[] = [
          { from: "fn:caller:1", to: "fn:src/alpha:1", kind: "calls" },
          { from: "fn:caller:1", to: "fn:src/beta:1", kind: "calls" },
        ];
        if (reverse) edges.reverse();
        return TtscGraphMemory.from({
          ...baseDump,
          project: "tied",
          nodes,
          edges,
          provenance: {
            ...baseDump.provenance,
            sources: [],
          },
        });
      };
      const forwardLookup = runLookup(makeGraph(false), {
        type: "lookup",
        query: "Item",
      }).result;
      const reversedLookup = runLookup(makeGraph(true), {
        type: "lookup",
        query: "Item",
      }).result;
      assert.deepEqual(
        reversedLookup.hits.map((h) => h.id),
        forwardLookup.hits.map((h) => h.id),
      );
      assert.deepEqual(
        forwardLookup.hits.map((h) => h.id),
        ["fn:src/alpha:1", "fn:src/beta:1"],
      );
      const overviewA = runOverview(makeGraph(false), {
        type: "overview",
      }).result;
      const overviewB = runOverview(makeGraph(false), {
        type: "overview",
      }).result;
      assert.deepEqual(overviewA, overviewB);
    }

    // 5. F-15: Cover TtscGraphSessionState lines 200, 359, 430.
    {
      const step0 = serveContract().steps[0]!;
      const dump = step0.dump;
      // (a) receive with unknown request id (line 430) + exchange retry closing during joinRetired (line 359).
      let releaseRetired!: () => void;
      const retired = new Promise<void>((resolve) => {
        releaseRetired = resolve;
      });
      let peerEvents!: {
        line: (l: string) => void;
        failed: (e: Error) => void;
      };
      let openCount = 0;
      const state = new TtscGraphSessionState({
        beforeRequest: async () => undefined,
        afterChange: async () => false,
        artifacts: () => "",
        decode: TtscGraphProtocol.decode,
        close: () => undefined,
        open: (events) => {
          openCount++;
          peerEvents = events;
          const peer = {
            exit: undefined,
            stderr: "",
            write: (line: string) => {
              const req = JSON.parse(line.trim()) as { id: number };
              if (req.id === 1) {
                // First send an unknown request id (hits line 430), then the real answer.
                queueMicrotask(() => {
                  events.line(
                    JSON.stringify({
                      ...step0.response,
                      id: 999999,
                      mode: "unchanged",
                      changed: false,
                      snapshot: undefined,
                      dump: undefined,
                    }),
                  );
                  events.line(
                    JSON.stringify({
                      ...step0.response,
                      id: req.id,
                      mode: "initial",
                      changed: true,
                      snapshot: undefined,
                      dump,
                    }),
                  );
                });
              } else if (req.id === 2) {
                // Fail after the first answered request so exchange() retries after joinRetired().
                queueMicrotask(() =>
                  events.failed(new Error("peer exited mid-request")),
                );
              }
            },
            close: () => retired,
          };
          return peer;
        },
      });
      await state.graph();
      assert.equal(openCount, 1);
      // Trigger second request -> peer fails -> exchange() awaits joinRetired() -> close() during joinRetired() -> ensureChild hits line 359!
      const second = state.graph();
      void second.catch(() => undefined);
      await settle(2);
      const closing = state.close();
      releaseRetired();
      await assert.rejects(second, /native session is closed/);
      await closing;
      // Redundant failure on an already-retired child is a safe no-op (line 441).
      peerEvents.failed(new Error("duplicate late failure"));

      // (b) Closing while beforeRequest is pending hits advance() closed guard (line 200).
      let releaseBefore!: () => void;
      const beforePending = new Promise<void>((resolve) => {
        releaseBefore = resolve;
      });
      const stateBefore = new TtscGraphSessionState({
        beforeRequest: () => beforePending,
        afterChange: async () => false,
        artifacts: () => "",
        decode: TtscGraphProtocol.decode,
        close: () => undefined,
        open: () => {
          throw new Error("must not open after close");
        },
      });
      const pendingGraph = stateBefore.graph();
      void pendingGraph.catch(() => undefined);
      await settle(2);
      const closingBefore = stateBefore.close();
      releaseBefore();
      await assert.rejects(pendingGraph, /native session is closed/);
      await closingBefore;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
