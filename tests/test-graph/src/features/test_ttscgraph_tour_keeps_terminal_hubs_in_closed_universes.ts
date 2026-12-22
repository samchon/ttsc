import assert from "node:assert/strict";

import { runTour } from "../../../../packages/graph/src/server/runTour";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import { createSyntheticGraph } from "../internal/resolverGraph";

/**
 * Verifies closed-universe tours retain terminal and intermediate hub actions.
 *
 * A sole hop into a twelve-caller leaf must survive demotion when there is no
 * other moving flow. A hub followed by downstream work must retain its inbound
 * hop. Separate authored graph generations preserve these different decisions;
 * adding unrelated moving flows would change the terminal-only premise.
 *
 * 1. Build a closed auditWrite universe with eleven callers and Service.handle,
 *    then require the sole terminal action and its literal step to survive.
 * 2. Build a separate commitTx universe with eleven callers, Service.report and
 *    flushBuffer, then require both literal steps of that named chain.
 * 3. Check every returned step's source name belongs to its flow's start/reached
 *    handles, retaining the original source-endpoint coherence control.
 * 4. Fan one call out to eight and nine callees, as ordinary steps and as hubs,
 *    and require only the flow that lost its ninth step to say it is
 *    truncated.
 * 5. Reach a twelve-caller function at the end of the traced depth, and require its
 *    step only when it calls more than one thing (samchon/ttsc#2816).
 *
 * @evidence contracts/testing.md#behavioral-verification Actual runTour over TtscGraphMemory retains auditWrite in the terminal-only twelve-caller universe and the inbound Service.report-to-commitTx step before flushBuffer in the separate intermediate-hub universe. The named flows assert literal steps and reached handles; every returned flow additionally checks its step source against retained start/reached names.
 * @evidence contracts/testing.md#independent-expectations Authored nodes, module exports and call edges specify eleven callers plus the named Service method, exactly twelve incoming calls, and the optional downstream flushBuffer. Literal expected action IDs and call-step strings follow those topologies, not another tour's output. The source-name coherence check intentionally covers source endpoints; it does not claim a general target-endpoint check.
 * @evidence contracts/testing.md#distinguishing-cases The terminal-only graph has no non-hub-moving chain and must tell its demoted sole hop; the intermediate hub has one downstream call and must keep the entering hop. Each universe is constructed independently and both scenarios collect failures. Eight steps are the limit and nine exceed it, for a flow told directly and for one held back. One and two callees part a leaf from a branch where the trace ends. Other native call extraction and the logger hub beside unrelated moving flows are not established here.
 * @evidence contracts/testing.md#execution-ownership This exported unit entry calls createSyntheticGraph, the actual memory/index operations, runTour and runTrace directly from authored source in-process. It starts no compiler Program, native producer, process, MCP host or build. Synthetic edges establish portable tour decisions, not native parser/extraction, transport or producer provenance, which remain separate E2E connections.
 */
export function test_ttscgraph_tour_keeps_terminal_hubs_in_closed_universes(): void {
  const file = "src/terminal-tour.ts";
  const id = (name: string, kind = "function"): string =>
    `${file}#${name}:${kind}`;
  const failures: unknown[] = [];
  for (const scenario of [
    {
      label: "terminal-only audit",
      action: "auditWrite",
      handler: "Service.handle",
      caller: "auditCaller",
      downstream: undefined,
    },
    {
      label: "intermediate commit",
      action: "commitTx",
      handler: "Service.report",
      caller: "commitCaller",
      downstream: "flushBuffer",
    },
  ] as const) {
    try {
      const declarations: ITtscGraphDump.INode[] = [
        {
          id: id(scenario.action),
          name: scenario.action,
          kind: "function",
          file,
          external: false,
          exported: true,
          evidence: { startLine: 1 },
        },
        ...Array.from({ length: 11 }, (_, index) => ({
          id: id(`${scenario.caller}${index}`),
          name: `${scenario.caller}${index}`,
          kind: "function" as const,
          file,
          external: false,
          exported: true,
          evidence: { startLine: index + 2 },
        })),
        {
          id: id("Service", "class"),
          name: "Service",
          kind: "class",
          file,
          external: false,
          exported: true,
          evidence: { startLine: 13 },
        },
        {
          id: id(scenario.handler, "method"),
          name: scenario.handler.split(".")[1]!,
          qualifiedName: scenario.handler,
          kind: "method",
          file,
          external: false,
          evidence: { startLine: 14 },
        },
      ];
      if (scenario.downstream !== undefined)
        declarations.push({
          id: id(scenario.downstream),
          name: scenario.downstream,
          kind: "function",
          file,
          external: false,
          exported: true,
          evidence: { startLine: 15 },
        });
      const module = {
        id: `${file}#module:module`,
        name: file,
        kind: "module" as const,
        file,
        external: false,
      };
      const edges: ITtscGraphDump.IEdge[] = [
        ...declarations
          .filter((node) => node.kind !== "method")
          .map((node) => ({
            from: module.id,
            to: node.id,
            kind: "exports" as const,
          })),
        ...Array.from({ length: 11 }, (_, index) => ({
          from: id(`${scenario.caller}${index}`),
          to: id(scenario.action),
          kind: "calls" as const,
        })),
        {
          from: id(scenario.handler, "method"),
          to: id(scenario.action),
          kind: "calls",
        },
      ];
      if (scenario.downstream !== undefined)
        edges.push({
          from: id(scenario.action),
          to: id(scenario.downstream),
          kind: "calls",
        });
      const graph = createSyntheticGraph([module, ...declarations], edges);
      assert.equal(
        graph
          .incoming(id(scenario.action))
          .filter((edge) => edge.kind === "calls").length,
        12,
      );
      const tour = runTour(
        graph,
        { type: "tour", reinterpretations: [scenario.handler] },
        `Show what ${scenario.handler} does.`,
      ).result;
      const flow = tour.primaryFlow.find(
        (candidate) => candidate.start.id === id(scenario.handler, "method"),
      );
      assert.ok(
        flow !== undefined,
        `${scenario.label}: the named Service flow is retained`,
      );
      if (scenario.downstream === undefined) {
        assert.deepEqual(flow.steps, ["Service.handle -[calls]-> auditWrite"]);
        assert.deepEqual(
          flow.reached.map((node) => [node.id, node.name]),
          [["src/terminal-tour.ts#auditWrite:function", "auditWrite"]],
        );
      } else {
        assert.deepEqual(flow.steps, [
          "Service.report -[calls]-> commitTx",
          "commitTx -[calls]-> flushBuffer",
        ]);
        assert.deepEqual(
          flow.reached.map((node) => [node.id, node.name]),
          [
            ["src/terminal-tour.ts#commitTx:function", "commitTx"],
            ["src/terminal-tour.ts#flushBuffer:function", "flushBuffer"],
          ],
        );
      }
      for (const candidate of tour.primaryFlow) {
        const reached = new Set([
          candidate.start.name,
          ...candidate.reached.map((node) => node.name),
        ]);
        for (const step of candidate.steps) {
          const [lhs] = step.split(" -[");
          const short = (lhs ?? "").split(".").pop() ?? "";
          assert.ok(
            [...reached].some((name) => name.endsWith(short)),
            `step starts at an unretained symbol: ${step}`,
          );
        }
      }
    } catch (error) {
      failures.push(new Error(scenario.label, { cause: error }));
    }
  }
  // A flow tells at most eight steps, and one that lost a step says so. Twelve
  // callers make every callee a hub, so the flow is held back and told last.
  for (const callers of [1, 12])
    for (const callees of [8, 9])
      try {
        const names = (prefix: string, length: number): string[] =>
          Array.from({ length }, (_, index) => `${prefix}${index}`);
        const sources = ["dispatch", ...names("peer", callers - 1)];
        const targets = names("step", callees);
        const tour = runTour(
          createSyntheticGraph(
            [...sources, ...targets].map((name, index) => ({
              id: id(name),
              name,
              kind: "function" as const,
              file,
              external: false,
              evidence: { startLine: index + 1 },
            })),
            sources.flatMap((from) =>
              targets.map((to) => ({
                from: id(from),
                to: id(to),
                kind: "calls" as const,
              })),
            ),
          ),
          { type: "tour", reinterpretations: ["dispatch"] },
          "Show what dispatch does.",
        ).result;
        const flow = tour.primaryFlow.find(
          (candidate) => candidate.start.id === id("dispatch"),
        );
        assert.deepEqual(
          flow?.steps,
          targets.slice(0, 8).map((name) => `dispatch -[calls]-> ${name}`),
        );
        assert.equal(flow?.reached.length, callees);
        assert.equal(flow?.truncated, callees > 8 ? true : undefined);
        if (callees > 8) assert.equal(tour.truncated, true);
      } catch (error) {
        failures.push(
          new Error(`${callees} steps, ${callers} callers`, { cause: error }),
        );
      }
  // A flow is traced six hops deep. A function with twelve callers there is
  // left out when it calls one thing, and is a step when it calls two.
  for (const callees of [1, 2])
    try {
      const chain = Array.from({ length: 6 }, (_, index) => `hop${index}`);
      const peers = Array.from({ length: 11 }, (_, index) => `peer${index}`);
      const leaves = ["left", "right"].slice(0, callees);
      const calls = [
        ...chain.slice(1).map((to, index) => [chain[index]!, to]),
        ...["hop5", ...peers].map((from) => [from, "hub"]),
        ...leaves.map((to) => ["hub", to]),
      ] as [string, string][];
      const tour = runTour(
        createSyntheticGraph(
          [...chain, ...peers, "hub", ...leaves].map((name, index) => ({
            id: id(name),
            name,
            kind: "function" as const,
            file,
            external: false,
            evidence: { startLine: index + 1 },
          })),
          calls.map(([from, to]) => ({
            from: id(from),
            to: id(to),
            kind: "calls" as const,
          })),
        ),
        { type: "tour", reinterpretations: ["hop0"] },
        "Show what hop0 does.",
      ).result;
      assert.deepEqual(
        tour.primaryFlow.find(({ start }) => start.id === id("hop0"))?.steps,
        calls
          .slice(0, callees === 1 ? 5 : 6)
          .map(([from, to]) => `${from} -[calls]-> ${to}`),
      );
    } catch (error) {
      failures.push(new Error(`a hub of ${callees} callees`, { cause: error }));
    }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "closed-universe terminal tour scenarios failed",
    );
}
