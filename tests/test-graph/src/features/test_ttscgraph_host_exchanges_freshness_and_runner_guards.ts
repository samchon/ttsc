import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCapabilityPlugin } from "ttsc";

import { ArtifactFreshness } from "../../../../packages/graph/src/model/ArtifactFreshness";
import { ArtifactPublication } from "../../../../packages/graph/src/model/ArtifactPublication";
import type { TtscGraphPeer } from "../../../../packages/graph/src/model/TtscGraphPeer";
import { TtscGraphSessionState } from "../../../../packages/graph/src/model/TtscGraphSessionState";
import { runDetails } from "../../../../packages/graph/src/server/runDetails";
import { runEntrypoints } from "../../../../packages/graph/src/server/runEntrypoints";
import { runOverview } from "../../../../packages/graph/src/server/runOverview";
import { runTour } from "../../../../packages/graph/src/server/runTour";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import { RenewedClaim } from "../../../../packages/ttsc/src/internal/RenewedClaim";
import { TestProject } from "../../../utils/src/TestProject";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";
import { serveContract } from "./internal/graphContract";
import { suppliedGraphHost } from "./internal/suppliedGraphHost";

/**
 * Verifies per-host artifact exchange isolation, ENOTDIR freshness handling,
 * merged enum/namespace member preservation, and runner work-count invariants.
 *
 * 1. Publish artifacts from two distinct hosts sharing one temporary directory and
 *    verify each owns its own exchange directory, exiting one preserves the
 *    other, and LRU eviction bounds per-host claims.
 * 2. Check ArtifactFreshness.mayGrow against a path traversing a regular file
 *    (ENOTDIR) and verify it returns false without throwing.
 * 3. Inspect a merged enum + namespace in runDetails and assert both enum members
 *    and contains-owned members appear under memberLimit.
 * 4. Verify work-count guards: runEntrypoints with default neighbors=0 stops after
 *    the first eligible edge (O(1)), runTour caches owner exportFanIn across M
 *    methods (O(1) owner checks), and runOverview(all) computes non-structural
 *    degree at most once per exported hotspot node.
 *
 * @evidence contracts/testing.md#behavioral-verification ArtifactPublication isolates exchange directories per host and releases claims on exit/eviction; ArtifactFreshness handles ENOTDIR; runDetails preserves merged enum + namespace members; runEntrypoints, runTour and runOverview preserve exact results while obeying O(1) short-circuit and single-computation bounds.
 * @evidence contracts/testing.md#independent-expectations Distinct host lifetimes must not delete another host's files; ENOTDIR means a file cannot exist beneath a regular file; TypeScript declaration merging permits an enum and namespace to share a symbol; work-count bounds come from algorithmic complexity of each operation.
 * @evidence contracts/testing.md#distinguishing-cases Two hosts on one temp root plus 34 distinct temp roots on one host; ENOTDIR vs existing file; merged enum with both enumMembers and contains members under unlimited and capped limits; N vs 2N hub edges, M vs 2M class methods, and exported hotspot overlap across overview facets.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test using supplied hosts, temporary directories under TestProject.tmpdir, and synthetic TtscGraphMemory graphs; zero external processes or network calls.
 */
export async function test_ttscgraph_host_exchanges_freshness_and_runner_guards(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-invariants-"),
  );
  try {
    await verifyPerHostExchanges(root);
    verifyFreshnessEnotdir(root);
    verifyMergedEnumNamespaceDetails();
    verifyEntrypointsZeroNeighborGuard();
    verifyTourOwnerExportFanInGuard();
    verifyOverviewSinglePassDegreeGuard();
    await verifySessionStateCloseAndUnknownReplyEdges();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function verifyPerHostExchanges(root: string): Promise<void> {
  const sharedTemp = path.join(root, "shared-tmp");
  fs.mkdirSync(sharedTemp, { recursive: true });
  const plugin: ITtscCapabilityPlugin = {
    binary: "/plugin/docs",
    manifest: "[]",
  };
  const makeHost = (temporary: string) =>
    suppliedGraphHost({
      temporary,
      plugins: () => [plugin],
      run: ({ args }) =>
        args[0] === "project-inputs"
          ? { status: 0, stdout: "{}" }
          : { status: 0, stdout: JSON.stringify([{ address: "docs/a.md" }]) },
    });

  const first = makeHost(sharedTemp);
  const second = makeHost(sharedTemp);
  const pub1 = ArtifactPublication.publish(
    { cwd: root, tsconfig: "tsconfig.json" },
    first.host,
  );
  const pub2 = ArtifactPublication.publish(
    { cwd: root, tsconfig: "tsconfig.json" },
    second.host,
  );
  assert.ok(pub1.file !== null && pub2.file !== null);
  assert.notEqual(
    path.dirname(pub1.file),
    path.dirname(pub2.file),
    "distinct hosts sharing one temporary dir must own distinct exchange dirs",
  );
  for (const exit of first.leaving) exit();
  assert.ok(!fs.existsSync(pub1.file), "host1 exit removes host1 exchange");
  assert.ok(
    fs.existsSync(pub2.file),
    "host1 exit must not remove host2 exchange file",
  );
  for (const exit of second.leaving) exit();
  assert.ok(!fs.existsSync(pub2.file), "host2 exit removes host2 exchange");

  // Null project-inputs snapshot with empty graph-nodes (undefined pendingSources)
  // treats readsDocuments("null") as false without throwing.
  const nullHost = suppliedGraphHost({
    temporary: sharedTemp,
    plugins: () => [plugin],
    run: ({ args }) =>
      args[0] === "project-inputs"
        ? { status: 0, stdout: "null" }
        : { status: 0, stdout: "[]" },
  });
  const nullResident = await ArtifactPublication.publishResident(
    { cwd: root, tsconfig: "tsconfig.json" },
    () => undefined,
    nullHost.host.resolver(),
    nullHost.host,
  );
  assert.equal(nullResident.file, null);
  assert.equal(nullResident.pending, undefined);
  await nullResident.discovery.release();

  // Staging rename failure cleans up its temporary file before rethrowing.
  const failHost = makeHost(sharedTemp);
  const firstFailPub = ArtifactPublication.publish(
    { cwd: root, tsconfig: "tsconfig.json" },
    failHost.host,
  );
  assert.ok(firstFailPub.file !== null);
  fs.rmSync(firstFailPub.file);
  fs.mkdirSync(firstFailPub.file);
  assert.throws(() =>
    ArtifactPublication.publish(
      { cwd: root, tsconfig: "tsconfig.json" },
      failHost.host,
    ),
  );
  const leftovers = fs
    .readdirSync(path.dirname(firstFailPub.file))
    .filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(leftovers, [], "failed assemble must remove staging .tmp");
  for (const exit of failHost.leaving) exit();

  // LRU eviction on one host across >32 distinct temp roots bounds claims.
  let activeTemp = path.join(root, "lru-0");
  fs.mkdirSync(activeTemp, { recursive: true });
  const lru = suppliedGraphHost({
    temporary: sharedTemp,
    plugins: () => [plugin],
    run: ({ args }) =>
      args[0] === "project-inputs"
        ? { status: 0, stdout: "{}" }
        : { status: 0, stdout: JSON.stringify([{ address: "docs/a.md" }]) },
  });
  const lruHost = { ...lru.host, temporary: () => activeTemp };
  const createdDirs: string[] = [];
  for (let i = 0; i < 34; i++) {
    activeTemp = path.join(root, `lru-${i}`);
    fs.mkdirSync(activeTemp, { recursive: true });
    const pub = ArtifactPublication.publish(
      { cwd: root, tsconfig: "tsconfig.json" },
      lruHost,
    );
    assert.ok(pub.file !== null);
    createdDirs.push(path.dirname(pub.file));
  }
  const activeBeforeExit: string[] = [];
  RenewedClaim.renew(Date.UTC(2099, 0, 1), (dir) => {
    if (createdDirs.includes(dir)) activeBeforeExit.push(dir);
  });
  assert.equal(
    activeBeforeExit.length,
    32,
    "per-host LRU must evict and forget claims beyond 32 directories",
  );
  for (const exit of lru.leaving) exit();
  const activeAfterExit: string[] = [];
  RenewedClaim.renew(Date.UTC(2099, 0, 1), (dir) => {
    if (createdDirs.includes(dir)) activeAfterExit.push(dir);
  });
  assert.deepEqual(
    activeAfterExit,
    [],
    "host exit releases all remaining per-host exchange claims",
  );
}

function verifyFreshnessEnotdir(root: string): void {
  const blocker = path.join(root, "regular-file.txt");
  fs.writeFileSync(blocker, "not a directory\n");
  const grew = ArtifactFreshness.mayGrow(
    { pending: { sources: ["regular-file.txt/*.md"], since: 0 } },
    [
      {
        project: root,
        sources: [path.join("regular-file.txt", "child.md")],
        complete: true,
      },
    ],
    fs.realpathSync.native,
    process.platform,
  );
  assert.equal(
    grew,
    false,
    "mayGrow must treat ENOTDIR on a path through a regular file as non-existent",
  );
}

function verifyMergedEnumNamespaceDetails(): void {
  const graph = createSyntheticGraph(
    [
      {
        id: "src/color.ts#Color:enum",
        name: "Color",
        kind: "enum",
        file: "src/color.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
        enumMembers: [
          { name: "Red", value: "'red'" },
          { name: "Blue", value: "'blue'" },
        ],
      },
      {
        id: "src/color.ts#Color.parse:function",
        name: "parse",
        qualifiedName: "Color.parse",
        kind: "function",
        file: "src/color.ts",
        external: false,
        exported: true,
        evidence: { startLine: 8 },
      },
    ],
    [],
  );
  const full = runDetails(graph, {
    type: "details",
    handles: ["src/color.ts#Color:enum"],
  });
  assert.equal(full.membersCapped, undefined);
  assert.deepEqual(
    full.result.nodes[0]?.members?.map((m) => m.name),
    ["Color.Red", "Color.Blue", "Color.parse"],
    "merged enum + namespace must retain both enumMembers and contains members",
  );

  const capped = runDetails(graph, {
    type: "details",
    handles: ["src/color.ts#Color:enum"],
    memberLimit: 2,
  });
  assert.equal(capped.membersCapped, true);
  assert.deepEqual(
    capped.result.nodes[0]?.members?.map((m) => m.name),
    ["Color.Red", "Color.Blue"],
  );
}

function verifyEntrypointsZeroNeighborGuard(): void {
  const runHub = (edgeCount: number) => {
    const nodes: ResolverGraphNode[] = [
      {
        id: "src/hub.ts#dispatchHub:function",
        name: "dispatchHub",
        kind: "function",
        file: "src/hub.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
      },
      ...Array.from({ length: edgeCount }, (_, i) => ({
        id: `src/t${i}.ts#target${i}:function`,
        name: `target${i}`,
        kind: "function" as const,
        file: `src/t${i}.ts`,
        external: false,
        exported: false,
        evidence: { startLine: i + 2 },
      })),
    ];
    const edges: ITtscGraphDump.IEdge[] = Array.from(
      { length: edgeCount },
      (_, i) => ({
        from: "src/hub.ts#dispatchHub:function",
        to: `src/t${i}.ts#target${i}:function`,
        kind: "calls",
      }),
    );
    const graph = createSyntheticGraph(nodes, edges);
    let targetLookups = 0;
    const counted = new Proxy(graph, {
      get(target, prop) {
        if (prop === "node") {
          return (id: string) => {
            if (id.startsWith("src/t")) targetLookups++;
            return target.node(id);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const out = runEntrypoints(counted, {
      type: "entrypoints",
      query: "dispatchHub",
    });
    return { out, targetLookups };
  };

  const small = runHub(12);
  const large = runHub(24);
  assert.equal(small.out.result.neighborhood[0]?.dependsOn.length, 0);
  assert.equal(small.out.result.truncated, true);
  assert.equal(
    small.targetLookups,
    1,
    "default neighbors=0 must stop at the first eligible outgoing edge",
  );
  assert.equal(
    large.targetLookups,
    1,
    "default neighbors=0 work must stay O(1) as incident edges double",
  );
}

function verifyTourOwnerExportFanInGuard(): void {
  const measure = (methodCount: number): number => {
    const ownerId = "src/service.ts#OrderService:class";
    const nodes: ResolverGraphNode[] = [
      {
        id: ownerId,
        name: "OrderService",
        kind: "class",
        file: "src/service.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
      },
      {
        id: "src/index.ts#index:module",
        name: "index",
        kind: "module",
        file: "src/index.ts",
        external: false,
      },
      {
        id: "src/worker.ts#doWork:function",
        name: "doWork",
        kind: "function",
        file: "src/worker.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
      },
      {
        id: "src/service.ts#OrderService.handler:variable",
        name: "handler",
        qualifiedName: "OrderService.handler",
        kind: "variable",
        file: "src/service.ts",
        external: false,
        evidence: { startLine: 2 },
      },
      {
        id: "src/service.ts#OrderService.label:variable",
        name: "label",
        qualifiedName: "OrderService.label",
        kind: "variable",
        file: "src/service.ts",
        external: false,
        evidence: { startLine: 2 },
      },
      ...Array.from({ length: methodCount }, (_, i) => ({
        id: `src/service.ts#OrderService.action${i}:method`,
        name: `action${i}`,
        qualifiedName: `OrderService.action${i}`,
        kind: "method" as const,
        file: "src/service.ts",
        external: false,
        evidence: { startLine: i + 3 },
      })),
    ];
    const edges: ITtscGraphDump.IEdge[] = [
      { from: "src/index.ts#index:module", to: ownerId, kind: "exports" },
      {
        from: "src/service.ts#OrderService.handler:variable",
        to: "src/worker.ts#doWork:function",
        kind: "calls",
      },
      ...Array.from({ length: methodCount }, (_, i) => ({
        from: `src/service.ts#OrderService.action${i}:method`,
        to: "src/worker.ts#doWork:function",
        kind: "calls" as const,
      })),
    ];
    const graph = createSyntheticGraph(nodes, edges);
    let ownerIncomingCalls = 0;
    const counted = new Proxy(graph, {
      get(target, prop) {
        if (prop === "incoming") {
          return (id: string) => {
            if (id === ownerId) ownerIncomingCalls++;
            return target.incoming(id);
          };
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    runTour(
      counted,
      { type: "tour", reinterpretations: ["OrderService"] },
      "how does OrderService run",
    );
    return ownerIncomingCalls;
  };

  const small = measure(15);
  const large = measure(30);
  assert.equal(
    large - small,
    0,
    `owner incoming lookups must not scale with method count (M=15: ${small}, M=30: ${large})`,
  );
}

function verifyOverviewSinglePassDegreeGuard(): void {
  const hubId = "src/hub.ts#Hub:class";
  const graph = createSyntheticGraph(
    [
      {
        id: hubId,
        name: "Hub",
        kind: "class",
        file: "src/hub.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
      },
      {
        id: "src/caller.ts#callHub:function",
        name: "callHub",
        kind: "function",
        file: "src/caller.ts",
        external: false,
        exported: true,
        evidence: { startLine: 1 },
      },
    ],
    [
      {
        from: "src/caller.ts#callHub:function",
        to: hubId,
        kind: "calls",
      },
    ],
  );
  let hubIncomingCalls = 0;
  let hubOutgoingCalls = 0;
  const counted = new Proxy(graph, {
    get(target, prop) {
      if (prop === "incoming") {
        return (id: string) => {
          if (id === hubId) hubIncomingCalls++;
          return target.incoming(id);
        };
      }
      if (prop === "outgoing") {
        return (id: string) => {
          if (id === hubId) hubOutgoingCalls++;
          return target.outgoing(id);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const out = runOverview(counted, { type: "overview", aspect: "all" }).result;
  assert.equal(out.hotspots?.[0]?.id, hubId);
  assert.equal(out.publicApi?.[0]?.id, hubId);
  assert.equal(
    hubIncomingCalls,
    1,
    "runOverview(all) must compute non-structural incoming degree once per node",
  );
  assert.equal(
    hubOutgoingCalls,
    1,
    "runOverview(all) must compute non-structural outgoing degree once per node",
  );
}

async function verifySessionStateCloseAndUnknownReplyEdges(): Promise<void> {
  const { steps } = serveContract();

  // 1. Closing during beforeRequest causes advance() to reject closed.
  {
    let state!: TtscGraphSessionState;
    state = new TtscGraphSessionState({
      open: () => {
        throw new Error(
          "should not open peer when closed during beforeRequest",
        );
      },
      decode: (line) => JSON.parse(line),
      beforeRequest: async () => {
        void state.close();
      },
      afterChange: async () => false,
      artifacts: () => "",
      close: async () => undefined,
    });
    await assert.rejects(state.graph(), /native session is closed/);
  }

  // 2. Closing while joining a retired peer after peer loss rejects inside
  //    ensureChild(), and an unknown response id is ignored by receive().
  {
    let releaseClose!: () => void;
    let peer!: TtscGraphPeer;
    let onLine!: (line: string) => void;
    let onFailed!: (error: Error) => void;
    let requestCount = 0;
    let state!: TtscGraphSessionState;
    state = new TtscGraphSessionState({
      open: (handlers) => {
        onLine = handlers.line;
        onFailed = handlers.failed;
        peer = {
          stderr: "",
          exit: undefined,
          write: (line) => {
            const req = JSON.parse(line) as { id: number };
            requestCount++;
            if (requestCount === 1) {
              // Unknown response id must be ignored cleanly.
              state.receive(peer, {
                protocolVersion: 1,
                id: 9999,
                mode: "unchanged",
                changed: false,
                capabilities: [],
              });
              onLine(JSON.stringify({ ...steps[0]!.response, id: req.id }));
            } else {
              onFailed(new Error("peer crashed"));
            }
          },
          close: () =>
            new Promise<void>((resolve) => {
              releaseClose = resolve;
            }),
        };
        return peer;
      },
      decode: (line) => JSON.parse(line),
      beforeRequest: async () => undefined,
      afterChange: async () => false,
      artifacts: () => "",
      close: async () => undefined,
    });
    await state.graph();
    const second = state.graph();
    await new Promise<void>((resolve) => setImmediate(resolve));
    const closing = state.close();
    releaseClose();
    await assert.rejects(second, /native session is closed/);
    await closing;
  }
}
