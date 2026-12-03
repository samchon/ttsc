import { TestProject } from "@ttsc/testing";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  observeColdMcpEof,
  observeColdPublicSessionCancellation,
} from "../features/graph/scenes/case_ttscgraph_cold_artifact_preparation_owns_cancel_and_eof";
import { Scenarios } from "../internal/Scenarios";

/**
 * Verifies cold Go publisher retirement through the installed Graph entry
 * points.
 *
 * 1. Prepare the authored Markdown claim with the real lint and Evidence modules.
 * 2. Send MCP EOF after observing active Go work and verify the original closure.
 * 3. Cancel another cold public Session, recover in that queue and join it.
 *
 * @evidence contracts/testing.md#behavioral-verification The original native observation bodies run against the packed Graph launcher and library. They observe live Go, original process and pipe joins, no late publication, actual recovery and unchanged reuse.
 * @evidence contracts/testing.md#independent-expectations The authored accepted-value address and installed producer path are given before either actor starts. OS observations verify that each actual Go generation starts and then retires.
 * @evidence contracts/testing.md#distinguishing-cases Transport EOF closes the MCP actor without publishing. Explicit AbortSignal retires a public Session generation and permits a queued recovery before terminal close.
 * @evidence contracts/testing.md#execution-ownership The candidate awaits both actors against the verified 7.0 SDK. This case selects the configured real publisher and requires both receipts.
 * @evidence contracts/e2e.md#necessary-boundary Actual stdio, child closure, abort and Go source preparation cannot be recovered from scripted discovery order.
 * @evidence contracts/e2e.md#shared-execution Both lifetimes borrow the same immutable project and linked lint/Evidence dependencies as well as the ordinary Go object cache. Each needs an empty source cache and a distinct terminal actor.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity A failed join retains the actor allocation, project and enclosing installed SDK. The next actor requires input authority. Successful rows do not mutate their shared fixture.
 * @evidence contracts/e2e.md#preserved-coverage Both legacy actor implementations retain the original readiness, no-late-work and recovery assertions. The compact fixture supplies the same claim address and configured publisher without unrelated batch plugins.
 */
export async function test_e2e_graph_publisher_lifetimes(options: {
  project: string;
  launcher: string;
  binary: string;
  retain(reason: string): void;
}): Promise<void> {
  const graphRoot = TestProject.tmpdir(
    "graph-cold-publisher-",
    options.project,
  );
  const fixture = (file: string): string =>
    fs.readFileSync(
      new URL(`../../fixtures/shared/${file}`, import.meta.url),
      "utf8",
    );
  TestProject.writeFiles(graphRoot, {
    "package.json": JSON.stringify({
      name: "graph-cold-publisher-fixture",
      private: true,
      type: "commonjs",
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        module: "NodeNext",
        strict: true,
        target: "ES2022",
        plugins: [{ transform: "@ttsc/lint" }],
      },
      include: ["src"],
    }),
    "src/contract.ts":
      "/** @evidence docs/contract.md#accepted-value Returns the accepted value. */\n" +
      "export function acceptedValue(): number { return 42; }\n",
    "docs/contract.md": fixture("docs/contract.md"),
    "lint.config.cjs": fixture("lint.config.cjs"),
  });
  const require = createRequire(import.meta.url);
  const scope = path.join(graphRoot, "node_modules", "@ttsc");
  fs.mkdirSync(scope, { recursive: true });
  for (const packageName of ["lint", "evidence"])
    fs.symlinkSync(
      path.dirname(require.resolve(`@ttsc/${packageName}/package.json`)),
      path.join(scope, packageName),
      "junction",
    );

  let unavailable: string | undefined;
  const workspace = {
    graphRoot,
    launcher: options.launcher,
    binary: options.binary,
    assertAvailable: () => {
      if (unavailable) throw new Error(unavailable);
    },
    retain: (reason: string) => {
      unavailable = reason;
      TestProject.retainTemporaryDirectory(graphRoot, reason);
      options.retain(reason);
    },
  };
  await Scenarios.collect("Graph cold publisher lifetimes", [
    ["mcp-eof", () => observeColdMcpEof(workspace)],
    [
      "public-cancellation",
      () => observeColdPublicSessionCancellation(workspace),
    ],
  ]);
}
