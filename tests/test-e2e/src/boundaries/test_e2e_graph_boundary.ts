import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ITtscGraphApplication } from "../../../../packages/graph/src/structures/ITtscGraphApplication";
import { case_ttscgraph_view_owns_http_server_lifecycle } from "../features/graph/scenes/case_ttscgraph_view_owns_http_server_lifecycle";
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
 * 3. Break and restore the populated compiler config through the same producer.
 * 4. Join MCP and give its project to the HTTP viewer.
 *
 * @evidence contracts/testing.md#behavioral-verification One real MCP client exchanges JSON-RPC with the built launcher and selected native producer. The actual viewer handles occupied and ephemeral ports on the same fixture.
 * @evidence contracts/testing.md#independent-expectations The installed package manifest and literal declarations define handshake, member signatures, literal values and citation expectations. One observed native start through the source and config edits establishes producer reuse.
 * @evidence contracts/testing.md#distinguishing-cases Escape, details, renamed identity, a comment-only citation edit and broken config have distinct wire outcomes. The viewer checks occupied and listening ports separately.
 * @evidence contracts/testing.md#execution-ownership The candidate boundary runner invokes this graph entry. Direct graph traversal, citation limits, artifact state and compiler facts have their own unit suites.
 * @evidence contracts/e2e.md#necessary-boundary Actual stdio, native Program startup, file freshness through the resident protocol and HTTP listening are connections direct graph calls cannot certify.
 * @evidence contracts/e2e.md#shared-execution MCP uses one resident native producer through the source and config revisions. The viewer borrows the same inputs after native join; occupied and listening HTTP states require distinct viewer launches.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The owned project and spawn receipts stay in one temporary root. The viewer may borrow it only after actual MCP process, stdio and native-child close. Unresolved closure retains the original root and blocks further input mutation.
 * @evidence contracts/e2e.md#preserved-coverage This is the compact Graph producer and live refresh witness. The migration inventory tracks the original query assertions, installed-target, cold artifact cancellation, and other independent owners.
 */
export async function test_e2e_graph_boundary(target?: {
  launcher: string;
  binary: string;
}): Promise<void> {
  const config =
    '{"compilerOptions":{"module":"commonjs","strict":true,"target":"ES2022"},"include":["src"]}\n';
  const originalCitation = "manual/ackinitial.md#ackinitial";
  const replacementCitation = "manual/acklatest.md#acklatest";
  const source = (name: string, citation = originalCitation) =>
    [
      'export enum Colors { Red = "red", Blue = "blue" }',
      `/** @evidence ${citation} Names the color-selection contract. */`,
      `export function ${name}(): Colors { return Colors.Red; }`,
      "",
    ].join("\n");
  const root = TestProject.createProject({
    "package.json": '{"name":"graph-boundary-fixture","private":true}\n',
    "tsconfig.json": config,
    "src/index.ts": source("readColor"),
  });
  const configFile = path.join(root, "tsconfig.json");
  const sourceFile = path.join(root, "src", "index.ts");
  const launcher = target?.launcher ?? resolveGraphLauncher();
  const manifest = JSON.parse(
    fs.readFileSync(
      path.resolve(path.dirname(launcher), "../package.json"),
      "utf8",
    ),
  ) as { version: string };
  const client = TtsgraphClient.start(root, path.join(root, "native.jsonl"), {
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
      if (!joined)
        TestProject.retainTemporaryDirectory(
          root,
          "Graph MCP or native closure is unconfirmed",
        );
    }
  }
  if (joined) {
    try {
      fs.writeFileSync(configFile, config);
      await case_ttscgraph_view_owns_http_server_lifecycle({
        ...target,
        root,
        retainUnjoined: (reason) =>
          TestProject.retainTemporaryDirectory(root, reason),
        preventReuse: (reason) =>
          TestProject.retainTemporaryDirectory(root, reason),
      });
    } catch (cause) {
      failures.push(new Error("Graph HTTP viewer", { cause }));
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, "Graph boundary failures");
}
