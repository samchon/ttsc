import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import * as mod from "../../../../../packages/vscode/src/serverResolution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the VS Code extension plans and stops client roots so that every
 * document has one owner and no server is left behind.
 *
 * A document selector is recursive and cannot exclude a nested project, so two
 * overlapping clients would both claim its files. A client that the current
 * plan does not name has no open document and must end.
 *
 * 1. Plan a root and a nested root in both orders, with and without the root as
 *    the preferred one.
 * 2. Ask which clients a new target, a plan and a removed workspace folder stop.
 *
 * @evidence contracts/testing.md#behavioral-verification planNonOverlappingClientRoots, rootsToStopForTarget, rootsToStopForPlan and rootsInsideRemovedWorkspace return the literal root list of each row.
 * @evidence contracts/testing.md#independent-expectations Every list follows from the stated rule: one owner per path, a preferred root wins, and a running root outside the plan or below a removed folder stops.
 * @evidence contracts/testing.md#distinguishing-cases Both input orders, two roots of one depth given out of order, a target above and below a running client, a plan that is empty, one that names a running root and one that only contains it, and a removed folder beside a sibling.
 * @evidence contracts/testing.md#execution-ownership This unit calls the planner over paths that do not exist below one temporary directory. That directory holds one entry, from whose name the default identity context reads the case rule without a process; no language client starts.
 */
export function test_vscode_server_resolution_keeps_one_owner_per_document() {
  const parent = TestProject.tmpdir("vscode-missing-roots-");
  const root = path.join(parent, "repo");
  const nested = path.join(root, "packages", "demo");
  const tools = path.join(root, "tools");
  const other = path.join(parent, "other");
  // An empty directory shows no case rule, so Windows would start fsutil.
  fs.mkdirSync(path.join(parent, "present"));
  for (const entry of [root, nested, tools, other])
    assert.equal(fs.existsSync(entry), false);

  const rows: [name: string, actual: string[], expected: string[]][] = [
    [
      "nested roots win",
      mod.planNonOverlappingClientRoots([root, nested]),
      [nested],
    ],
    [
      "in either order",
      mod.planNonOverlappingClientRoots([nested, root]),
      [nested],
    ],
    [
      "a preferred root wins",
      mod.planNonOverlappingClientRoots([root, nested], root),
      [root],
    ],
    [
      "also in either order",
      mod.planNonOverlappingClientRoots([nested, root], root),
      [root],
    ],
    [
      "roots of one depth are ordered by name",
      mod.planNonOverlappingClientRoots([root, other]),
      [other, root],
    ],
    [
      "a parent target stops the nested client",
      mod.rootsToStopForTarget([nested], root),
      [nested],
    ],
    [
      "a nested target stops the parent and keeps its sibling",
      mod.rootsToStopForTarget([root, tools], nested),
      [root],
    ],
    [
      "an empty plan stops every client",
      mod.rootsToStopForPlan([nested, other], []),
      [nested, other],
    ],
    [
      "containing a running root is not naming it",
      mod.rootsToStopForPlan([nested, other], [root]),
      [nested, other],
    ],
    [
      "an unrelated client outside the plan stops",
      mod.rootsToStopForPlan([root, other], [root]),
      [other],
    ],
    [
      "a removed folder stops the clients below it",
      mod.rootsInsideRemovedWorkspace([nested, other], root),
      [nested],
    ],
  ];
  assert.deepEqual(
    rows.map(([name, actual]) => [
      name,
      actual.map((entry) => path.normalize(entry)),
    ]),
    rows.map(([name, , expected]) => [name, expected]),
  );
}
