import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";

import { edgeRoles } from "../../../../packages/graph/src/server/edgeRoles";

/**
 * Verifies the edge kinds of each role that the graph operations ask for
 * (#3873).
 *
 * Details, entrypoints, lookup, overview, tour and trace each kept a list of
 * their own. One of them that misses a kind drops relations from its answers
 * without an error.
 *
 * 1. List the kinds of each role by hand, from what the producer records.
 * 2. Compare them with the kinds that the table gives this role.
 * 3. Require that the table names no other kind.
 *
 * @evidence contracts/testing.md#behavioral-verification The case reads the table that all operations read; what they do with a role is the subject of their own cases.
 * @evidence contracts/testing.md#independent-expectations The lists are written per role, the other way around from the table.
 * @evidence contracts/testing.md#distinguishing-cases A kind that is added to or missing from one role changes exactly the row of that role.
 * @evidence contracts/testing.md#execution-ownership The case reads a constant and starts nothing.
 */
export function test_ttscgraph_edge_roles_decide_every_kind(): void {
  const expected = {
    structure: ["contains", "exports"],
    execution: ["accesses", "calls", "dispatches", "instantiates", "renders"],
    invocation: ["calls", "instantiates", "renders"],
    type: ["extends", "implements", "overrides", "type_ref"],
    implementation: ["implements", "overrides"],
  };
  const failures = new TestFailureLedger();
  const table = Object.entries(edgeRoles);
  for (const [role, kinds] of Object.entries(expected))
    failures.row(role, () =>
      assert.deepEqual(
        table
          .filter(([, roles]) => role in roles)
          .map(([kind]) => kind)
          .sort(),
        kinds,
      ),
    );
  failures.row("a kind without a role", () =>
    assert.deepEqual(
      table
        .filter(([, roles]) => Object.keys(roles).length === 0)
        .map(([kind]) => kind),
      ["doc_ref"],
    ),
  );
  failures.throwIfFailed("an edge kind has another role");
}
