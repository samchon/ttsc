import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ITtscGraphApplication } from "../../../../packages/graph/src/structures/ITtscGraphApplication";
import { assertGraphDispatchCorpus } from "../batch/graphDispatchCorpus";
import {
  assertGraphEncodedCorpus,
  writeGraphEncodedInputs,
} from "../batch/graphEncodedCorpus";
import {
  assertGraphIdentityCorpus,
  prepareGraphIdentityCorpus,
} from "../batch/graphIdentityCorpus";
import { assertGraphMcpCorpus } from "../batch/graphMcpCorpus";
import { assertGraphNativeShapeCorpus } from "../batch/graphNativeShapeCorpus";
import { assertGraphReverseCorpus } from "../batch/graphReverseCorpus";
import { assertGraphTourInputCorpus } from "../batch/graphTourInputCorpus";
import { case_ttscgraph_view_owns_http_server_lifecycle } from "../features/graph/scenes/case_ttscgraph_view_owns_http_server_lifecycle";
import { FixtureFiles } from "../internal/FixtureFiles";
import { Scenarios } from "../internal/Scenarios";
import {
  TtsgraphClient,
  resolveGraphLauncher,
} from "../internal/graph/internal/ttsgraph";

const GRAPH_TOOL = "inspect_typescript_graph";
const REQUEST_TIMEOUT = 60_000;

/**
 * Verifies built Graph connects its native producer to MCP and HTTP.
 *
 * 1. Check the MCP manifest and answer escape without starting a producer.
 * 2. Inspect the authored declaration, then change its name and citation.
 * 3. Observe native dispatch, object, package and encoding facts in that session.
 * 4. Join MCP before transferring its restored project to the HTTP viewer.
 *
 * @evidence contracts/testing.md#behavioral-verification One real MCP client exchanges JSON-RPC with the built launcher and selected native producer. The viewer handles occupied and ephemeral ports using that project after closure.
 * @evidence contracts/testing.md#independent-expectations The installed package manifest and literal declarations define handshake, member signatures, literal values and citation expectations. One observed native start through the source and config edits establishes producer reuse.
 * @evidence contracts/testing.md#distinguishing-cases Graph-free escape, exact declarations and dispatch, source and citation changes, broken/recovered config, encoded input edits and linked package removal each preserve distinct outcomes. The viewer checks occupied and listening ports separately.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this graph entry. Direct graph traversal, citation limits, artifact state and compiler facts have their own unit suites.
 * @evidence contracts/e2e.md#necessary-boundary Actual stdio, native Program startup, file freshness through the resident protocol and HTTP listening are connections direct graph calls cannot certify.
 * @evidence contracts/e2e.md#shared-execution Graph query, byte and link transitions use one resident native producer and upfront authored population. Both viewer lifetimes borrow the same restored project after MCP joins.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The owned project and spawn receipts stay in one temporary root. The viewer may borrow it only after actual MCP process, stdio and native-child close. Unresolved closure retains the original root and blocks further input mutation.
 * @evidence contracts/e2e.md#preserved-coverage Reuses the original native query corpora. The Graph unit runner owns portable ranking, documentation traversal and omission decisions. Cold publication and native lifetime verdicts have separate entries.
 */
export async function test_e2e_graph_boundary(target?: {
  launcher: string;
  binary: string;
  project?: string;
  retain?(reason: string): void;
}): Promise<void> {
  const originalCitation = "manual/ackinitial.md#ackinitial";
  const replacementCitation = "manual/acklatest.md#acklatest";
  const source = (name: string, citation = originalCitation) =>
    [
      'export enum Colors { Red = "red", Blue = "blue" }',
      `/** @evidence ${citation} Names the color-selection contract. */`,
      `export function ${name}(): Colors { return Colors.Red; }`,
      "",
    ].join("\n");
  const root = TestProject.tmpdir("graph-transport-", target?.project);
  const fixture = (file: string): string =>
    fs.readFileSync(
      new URL(`../../fixtures/shared/src/${file}`, import.meta.url),
      "utf8",
    );
  TestProject.writeFiles(root, {
    ...FixtureFiles.read("shared/graph-stage"),
    "package.json":
      '{"name":"graph-boundary-fixture","private":true,"type":"commonjs"}\n',
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        strict: true,
        target: "ES2022",
        paths: {},
      },
      include: ["src"],
    }),
    "src/index.ts": source("readColor"),
    ...Object.fromEntries(
      [
        "abstract-dispatch.ts",
        "addresses.ts",
        "body-facts.ts",
        "document-links.ts",
        "graph-citations.ts",
        "graph-dispatch-corpus.ts",
        "graph-identity.ts",
      ].map((file) => [`src/${file}`, fixture(file)]),
    ),
  });
  const configFile = path.join(root, "tsconfig.json");
  const sourceFile = path.join(root, "src", "index.ts");
  writeGraphEncodedInputs(root);
  const restoreIdentity = prepareGraphIdentityCorpus(root);
  const config = fs.readFileSync(configFile);
  const retain = (reason: string): void => {
    TestProject.retainTemporaryDirectory(root, reason);
    target?.retain?.(reason);
  };
  const launcher = target?.launcher ?? resolveGraphLauncher();
  const manifest = JSON.parse(
    fs.readFileSync(
      path.resolve(path.dirname(launcher), "../package.json"),
      "utf8",
    ),
  ) as { version: string };
  const trace = process.env.TTSC_E2E_TRACE;
  const nativeTrace = path.join(
    trace && path.isAbsolute(trace) ? trace : root,
    `${path.basename(root)}-native.jsonl`,
  );
  const client = TtsgraphClient.start(root, nativeTrace, {
    ...target,
    launcher,
    goBuildCacheDir: TestProject.sharedGoBuildCache(),
  });
  const failures: Error[] = [];
  const send = async (request: ITtscGraphApplication.IProps["request"]) =>
    (await client.request(
      "tools/call",
      {
        name: GRAPH_TOOL,
        arguments: {
          question: "Which authored facts does the live project hold?",
          draft: { type: request.type, reason: "Read the existing graph." },
          review: "Keep the requested operation.",
          request,
        },
      },
      REQUEST_TIMEOUT,
    )) as {
      isError?: boolean;
      structuredContent?: ITtscGraphApplication.IOutput;
      content: { type: string; text: string }[];
    };
  const call = async (request: ITtscGraphApplication.IProps["request"]) => {
    const response = await send(request);
    assert.equal(response.isError, undefined, JSON.stringify(response));
    assert.ok(response.structuredContent, JSON.stringify(response));
    assert.deepEqual(response.content, []);
    assert.deepEqual(Object.keys(response.structuredContent), [
      "audit",
      "next",
      "result",
    ]);
    return response.structuredContent;
  };
  const citations = async (query: string) => {
    const { result } = await call({ type: "lookup", query });
    if (result.type !== "lookup") assert.fail("expected citation lookup");
    return result.hits.map(({ name }) => name);
  };

  let joined = false;
  try {
    const initialized = (await client.request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "candidate-graph-boundary", version: "1" },
      },
      REQUEST_TIMEOUT,
    )) as {
      protocolVersion?: string;
      serverInfo?: { name: string; version: string };
      instructions?: string;
    };
    assert.equal(initialized.protocolVersion, "2025-06-18");
    assert.equal(initialized.serverInfo?.name, "ttsc-graph");
    assert.equal(initialized.serverInfo?.version, manifest.version);
    assert.ok(initialized.instructions);
    client.notify("notifications/initialized", {});
    client.assertInputMutationAllowed();
    fs.writeFileSync(configFile, "{ invalid compiler configuration");
    const listed = (await client.request(
      "tools/list",
      {},
      REQUEST_TIMEOUT,
    )) as {
      tools: { name: string }[];
    };
    assert.deepEqual(
      listed.tools.map(({ name }) => name),
      [GRAPH_TOOL],
    );
    const escape = await call({
      type: "escape",
      reason: "Read the external specification.",
    });
    assert.deepEqual(escape.result, {
      type: "escape",
      reason: "Read the external specification.",
      skipped: true,
    });
    assert.equal(escape.next.action, "outside");
    assert.equal(client.nativeSpawnCount(), 0);
    client.assertInputMutationAllowed();
    fs.writeFileSync(configFile, config);

    const { result: initial } = await call({
      type: "details",
      handles: ["Colors", "readColor"],
    });
    assert.equal(initial.type, "details");
    if (initial.type !== "details") assert.fail("expected details");
    assert.deepEqual(initial.unknown, []);
    const colors = initial.nodes.find(({ name }) => name === "Colors");
    assert.deepEqual(
      colors?.members?.map(({ name, signature }) => ({ name, signature })),
      [
        { name: "Colors.Red", signature: 'Red = "red"' },
        { name: "Colors.Blue", signature: 'Blue = "blue"' },
      ],
    );
    assert.deepEqual(colors?.literals, ['"red"', '"blue"']);
    const original = initial.nodes.find(({ name }) => name === "readColor");
    assert.equal(original?.id, "src/index.ts#readColor:function");
    assert.deepEqual(original?.docTags, [
      {
        name: "evidence",
        text: `${originalCitation} Names the color-selection contract.`,
      },
    ]);
    assert.equal(client.nativeSpawnCount(), 1);

    client.assertInputMutationAllowed();
    fs.writeFileSync(sourceFile, source("selectColor"));
    const { result: edited } = await call({
      type: "details",
      handles: ["readColor", "selectColor"],
    });
    assert.equal(edited.type, "details");
    if (edited.type !== "details") assert.fail("expected details after edit");
    assert.deepEqual(edited.unknown, ["readColor"]);
    assert.deepEqual(
      edited.nodes.map(({ id }) => id),
      ["src/index.ts#selectColor:function"],
    );

    assert.deepEqual(await citations(originalCitation), ["selectColor"]);
    client.assertInputMutationAllowed();
    fs.writeFileSync(sourceFile, source("selectColor", replacementCitation));
    assert.deepEqual(await citations(replacementCitation), ["selectColor"]);
    assert.deepEqual(await citations(originalCitation), []);

    client.assertInputMutationAllowed();
    fs.writeFileSync(configFile, "{ invalid compiler configuration");
    const refused = await send({ type: "lookup", query: "selectColor" });
    assert.equal(refused.isError, true, JSON.stringify(refused));
    assert.match(refused.content[0]?.text ?? "", /invalid project/i);
    client.assertInputMutationAllowed();
    fs.writeFileSync(configFile, config);
    assert.deepEqual(await citations(replacementCitation), ["selectColor"]);
    assert.equal(client.nativeSpawnCount(), 1);

    await Scenarios.collect("Graph transport native facts", [
      ["dispatch", () => assertGraphDispatchCorpus(client)],
      ["native-declaration-bodies", () => assertNativeDispatchFacts(call)],
      ["citation-projection", () => assertNativeCitationFacts(call)],
      ["reverse-and-impact", () => assertGraphReverseCorpus(client)],
      ["mcp-query-contract", () => assertGraphMcpCorpus(client, initialized)],
      ["tour-inputs", () => assertGraphTourInputCorpus(client)],
      ["object-outline", () => assertGraphNativeShapeCorpus(client, root)],
      [
        "root-membership",
        async () => {
          const original = path.join(root, "src", "original.ts");
          const originalBytes = fs.readFileSync(original);
          const added = path.join(root, "src", "added-root.ts");
          const present = async (name: string) =>
            (await citations(name)).includes(name);
          assert.equal(await present("OriginalRoot"), true);
          assert.equal(await present("AddedRootControl"), false);
          client.assertInputMutationAllowed();
          fs.writeFileSync(added, "export class AddedRootControl {}\n", {
            flag: "wx",
          });
          try {
            assert.equal(await present("AddedRootControl"), true);
            client.assertInputMutationAllowed();
            fs.unlinkSync(original);
            try {
              assert.equal(await present("OriginalRoot"), false);
              assert.equal(await present("AddedRootControl"), true);
            } finally {
              client.assertInputMutationAllowed();
              fs.writeFileSync(original, originalBytes, { flag: "wx" });
            }
          } finally {
            client.assertInputMutationAllowed();
            fs.unlinkSync(added);
          }
          assert.equal(await present("AddedRootControl"), false);
          assert.equal(await present("OriginalRoot"), true);
        },
      ],
      ["encoding", () => assertGraphEncodedCorpus(client, root)],
      [
        "linked-and-aliased-sources",
        () => assertGraphIdentityCorpus(client, root),
      ],
      [
        "documentation-link",
        async () => {
          const { result } = await call({
            type: "trace",
            from: "DocLinkedNotice",
            focus: "all",
            maxDepth: 1,
          });
          if (result.type !== "trace")
            assert.fail("expected documentation trace");
          assert.ok(result.hops.some(({ kind }) => kind === "doc_ref"));
          assert.ok(result.reached.some(({ name }) => name === "ICited"));
        },
      ],
      ["resident-producer", () => assert.equal(client.nativeSpawnCount(), 1)],
    ]);
  } catch (cause) {
    failures.push(new Error("Graph MCP producer and refresh", { cause }));
  } finally {
    try {
      client.endStdin();
      const status = await client.waitForExit(10_000);
      client.assertNativeChildrenJoined();
      joined = true;
      assert.equal(status, 0, client.stderrText());
    } catch (cause) {
      failures.push(new Error("Graph MCP shutdown", { cause }));
      if (!joined) retain("Graph MCP or native closure is unconfirmed");
    }
  }
  if (joined) {
    try {
      restoreIdentity();
      await case_ttscgraph_view_owns_http_server_lifecycle({
        ...target,
        root,
        retainUnjoined: retain,
        preventReuse: retain,
      });
    } catch (cause) {
      failures.push(new Error("Graph HTTP viewer", { cause }));
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, "Graph boundary failures");
}

async function assertNativeCitationFacts(
  call: (
    request: ITtscGraphApplication.IProps["request"],
  ) => Promise<ITtscGraphApplication.IOutput>,
): Promise<void> {
  const address = "인용명세/할인정책#쿠폰중첩";
  const operation = "POST:/orders/{orderId}/coupons";
  const sharedTag = {
    name: "evidence",
    text: `${address} Identifies the isolated shared lookup population.`,
  };
  const operationTag = {
    name: "evidence",
    text: `${operation} Explains the rejection.`,
  };
  const { result: shared } = await call({ type: "lookup", query: address });
  if (shared.type !== "lookup") assert.fail("expected shared citation lookup");
  assert.deepEqual(shared.hits.map(({ name }) => name).sort(), [
    "applyCoupons",
    "renderNotice",
  ]);
  for (const hit of shared.hits) assert.deepEqual(hit.docTags, [sharedTag]);

  const { result: exact } = await call({ type: "lookup", query: operation });
  if (exact.type !== "lookup")
    assert.fail("expected operation citation lookup");
  assert.equal(exact.hits[0]?.name, "renderNotice");
  assert.deepEqual(
    exact.hits
      .filter(({ docTags }) => docTags !== undefined)
      .map(({ name, docTags }) => [name, docTags]),
    [["renderNotice", [operationTag]]],
  );

  const { result: details } = await call({
    type: "details",
    handles: [
      "renderNotice",
      "applyCoupons",
      "untagged",
      "bootstrap",
      "nonAscii",
    ],
  });
  if (details.type !== "details") assert.fail("expected citation details");
  assert.deepEqual(details.unknown, []);
  const node = (name: string) =>
    details.nodes.find((entry) => entry.name === name);
  assert.deepEqual(node("nonAscii")?.docTags, [
    {
      name: "evidence",
      text: "문서/가격.md#할인 A non-Latin address with a Markdown suffix.",
    },
    {
      name: "evidence",
      text: "문서/가격#할인 An address with no ASCII searchable terms.",
    },
  ]);
  assert.deepEqual(node("renderNotice")?.docTags, [
    {
      name: "evidence",
      text: "docs/discount.md#coupon-stacking States the per-issuer stacking limit this section defines.",
    },
    sharedTag,
    operationTag,
  ]);
  assert.equal(node("renderNotice")?.doc, "Renders the stacking notice.");
  assert.deepEqual(node("applyCoupons")?.docTags, [
    {
      name: "evidence",
      text: "docs/discount.md#coupon-stacking Enforces the same limit.",
    },
    sharedTag,
  ]);
  assert.equal(node("untagged")?.docTags, undefined);
  assert.ok(node("bootstrap")?.docTags?.length);

  const { result: lookup } = await call({
    type: "lookup",
    query: "docs/boot.md#start",
  });
  if (lookup.type !== "lookup")
    assert.fail("expected bootstrap citation lookup");
  assert.ok(lookup.hits.some(({ docTags }) => docTags !== undefined));
  const { result: entrypoints } = await call({
    type: "entrypoints",
    query: "docs/boot.md#start",
  });
  if (entrypoints.type !== "entrypoints")
    assert.fail("expected entrypoint selection");
  assert.ok(entrypoints.hits.length > 0);
  assert.ok(entrypoints.hits.every((hit) => !Object.hasOwn(hit, "docTags")));
}

async function assertNativeDispatchFacts(
  call: (
    request: ITtscGraphApplication.IProps["request"],
  ) => Promise<ITtscGraphApplication.IOutput>,
): Promise<void> {
  await Scenarios.collect("Native declaration-body dispatch", [
    ...(
      [
        {
          from: "AbstractRunner.run",
          implementations: [
            "TransformAbstractPipeline.execute",
            "PersistAbstractPipeline.execute",
          ],
          reaches: ["AbstractPipeline.start", "transform", "persistAbstract"],
        },
        {
          from: "InheritedRunner.run",
          implementations: ["ConcreteWorker.process"],
          reaches: ["persistInherited"],
        },
        { from: "callBodyPipeline", implementations: ["Empty.execute"] },
        {
          from: "callReader",
          implementations: ["Constant.read", "Computed.read", "Refusing.read"],
        },
        { from: "Task.start", implementations: ["QuietTask.perform"] },
        {
          from: "callShape",
          reaches: ["Shape.area"],
          excludesImplementations: ["BaseShape.area"],
        },
        { from: "BaseShape.area", implementations: ["Square.area"] },
        { from: "callTwice", exactImplementations: ["OnlyOnce.emit"] },
        { from: "callNative", implementations: ["RealNative.handle"] },
        {
          from: "callBase",
          exactImplementations: [],
          excludes: ["Derived.run", "derivedOnly"],
        },
        {
          from: "callLoud",
          exactImplementations: [],
          reaches: ["bodyAccepted"],
        },
        {
          from: "callFormatter",
          exactImplementations: [],
          reachesOnce: "Formatter.format",
        },
      ] satisfies readonly {
        from: string;
        implementations?: string[];
        exactImplementations?: string[];
        reaches?: string[];
        excludes?: string[];
        excludesImplementations?: string[];
        reachesOnce?: string;
      }[]
    ).map(
      (expected) =>
        [
          expected.from,
          async () => {
            const { result } = await call({
              type: "trace",
              from: expected.from,
              direction: "forward",
              focus: "execution",
              maxDepth: 6,
              maxNodes: 16,
            });
            if (result.type !== "trace") assert.fail("expected dispatch trace");
            const implementations = result.hops
              .filter(({ kind }) => kind === "dispatches")
              .map(
                ({ to }) =>
                  result.reached.find(({ id }) => id === to)?.name ?? to,
              );
            const reached = result.reached.map(({ name }) => name);
            for (const implementation of expected.implementations ?? [])
              assert.ok(
                implementations.includes(implementation),
                JSON.stringify(implementations),
              );
            if (expected.exactImplementations)
              assert.deepEqual(implementations, expected.exactImplementations);
            for (const name of expected.excludesImplementations ?? [])
              assert.ok(
                !implementations.includes(name),
                JSON.stringify(implementations),
              );
            for (const name of expected.reaches ?? [])
              assert.ok(reached.includes(name), JSON.stringify(reached));
            for (const name of expected.excludes ?? [])
              assert.ok(!reached.includes(name), JSON.stringify(reached));
            if (expected.reachesOnce)
              assert.equal(
                reached.filter((name) => name === expected.reachesOnce).length,
                1,
              );
          },
        ] as const,
    ),
    [
      "types-focus",
      async () => {
        const { result } = await call({
          type: "trace",
          from: "callBodyPipeline",
          focus: "types",
        });
        if (result.type !== "trace") assert.fail("expected types trace");
        assert.ok(result.hops.every(({ kind }) => kind !== "dispatches"));
      },
    ],
    [
      "declaration-body-path",
      async () => {
        const { result } = await call({
          type: "trace",
          from: "callBodyPipeline",
          to: "Empty.execute",
          focus: "execution",
          maxDepth: 4,
        });
        if (result.type !== "trace") assert.fail("expected dispatch path");
        assert.deepEqual(
          result.path?.map(({ name }) => name),
          ["callBodyPipeline", "BodyPipeline.execute", "Empty.execute"],
        );
      },
    ],
  ]);
}
