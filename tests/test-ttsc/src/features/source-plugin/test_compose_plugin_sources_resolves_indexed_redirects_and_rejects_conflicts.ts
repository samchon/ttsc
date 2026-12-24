import assert from "node:assert/strict";

import type { ProjectPluginEntries } from "../../../../../packages/ttsc/src/plugin/internal/load/ProjectPluginEntries";
import { composePluginSources } from "../../../../../packages/ttsc/src/plugin/internal/load/composePluginSources";
import type { ITtscPlugin } from "../../../../../packages/ttsc/src/structures/ITtscPlugin";

/**
 * Verifies `composePluginSources` redirects one hop and rejects conflicts.
 *
 * An aggregate builds its members into its own binary. Two owners of one
 * member, or a member with contributors of its own, have no one binary to run.
 *
 * 1. Redirect a member that one aggregate lists twice, and keep a chain to one
 *    hop.
 * 2. Reject a cycle, two owners, a member with contributors and a blank target.
 * 3. Keep the source of an aggregate that lists itself, and return a list without
 *    aggregates unchanged.
 *
 * @evidence contracts/testing.md#behavioral-verification Invokes composePluginSources directly with original plugin descriptors and entry configs, asserting exact redirected sources, capabilities, non-transitivity and diagnostic errors.
 * @evidence contracts/testing.md#independent-expectations Literal plugin names, transform specifiers, sources and capabilities define expected redirect outcomes and rejection cases independently of internal index structures.
 * @evidence contracts/testing.md#distinguishing-cases Single-aggregate multi-alias matches and one-hop chains contrast with multi-aggregate conflicts, reciprocal cycles, an aggregate listing itself, target contributors, invalid composes entries and a list without aggregates.
 * @evidence contracts/testing.md#execution-ownership Pure in-memory unit invokes composePluginSources without filesystem, compiler or subprocess execution.
 */
export function test_compose_plugin_sources_resolves_indexed_redirects_and_rejects_conflicts(): void {
  const entry = (
    transform: string,
  ): ProjectPluginEntries.ProjectPluginEntry => ({
    baseDir: "/project",
    config: { transform },
  });

  // 1. One-hop redirect (non-transitive) and duplicate alias on one aggregate.
  const aggA: ITtscPlugin = {
    name: "agg-a",
    source: "/src/agg-a",
    composes: ["agg-b", "pkg-b/transform"],
    capabilities: { lsp: true },
  };
  const aggB: ITtscPlugin = {
    name: "agg-b",
    source: "/src/agg-b",
    composes: ["leaf-c"],
    capabilities: { threadingArgs: true },
  };
  const leafC: ITtscPlugin = {
    name: "leaf-c",
    source: "/src/leaf-c",
  };
  const composed = composePluginSources(
    [entry("pkg-a/transform"), entry("pkg-b/transform"), entry("pkg-c")],
    [aggA, aggB, leafC],
  );
  assert.equal(composed[0]!.source, "/src/agg-a");
  assert.equal(
    composed[1]!.source,
    "/src/agg-a",
    "single aggregate listing both name and transform specifier must redirect once without conflict",
  );
  assert.deepEqual(composed[1]!.capabilities, { lsp: true });
  assert.equal(
    composed[2]!.source,
    "/src/agg-b",
    "composition must remain one hop only and inherit agg-b's original source",
  );
  assert.deepEqual(composed[2]!.capabilities, { threadingArgs: true });

  // 2. A reciprocal cycle detected via name and transform specifier.
  const cycleA: ITtscPlugin = {
    name: "cycle-a",
    source: "/src/a",
    composes: ["pkg-cycle-b/transform"],
  };
  const cycleB: ITtscPlugin = {
    name: "cycle-b",
    source: "/src/b",
    composes: ["cycle-a"],
  };
  assert.throws(
    () =>
      composePluginSources(
        [entry("pkg-cycle-a"), entry("pkg-cycle-b/transform")],
        [cycleA, cycleB],
      ),
    /plugin composes cycle detected between "cycle-a" and "cycle-b"/,
  );

  // Multiple distinct aggregates composing the same target rejected.
  const ownerOne: ITtscPlugin = {
    name: "owner-one",
    source: "/src/one",
    composes: ["shared-target"],
  };
  const ownerTwo: ITtscPlugin = {
    name: "owner-two",
    source: "/src/two",
    composes: ["pkg-shared/transform"],
  };
  const sharedTarget: ITtscPlugin = {
    name: "shared-target",
    source: "/src/shared",
  };
  assert.throws(
    () =>
      composePluginSources(
        [entry("owner-one"), entry("owner-two"), entry("pkg-shared/transform")],
        [ownerOne, ownerTwo, sharedTarget],
      ),
    /composed by multiple aggregate plugins/,
  );

  // Target declaring its own contributors rejected.
  const contribTarget: ITtscPlugin = {
    name: "shared-target",
    source: "/src/shared",
    contributors: [{ name: "contrib_c", source: "/src/c" }],
  };
  assert.throws(
    () =>
      composePluginSources(
        [entry("owner-one"), entry("pkg-shared")],
        [ownerOne, contribTarget],
      ),
    /declares its own "contributors"/,
  );

  // Blank composes target rejected.
  const invalid: ITtscPlugin = {
    name: "bad",
    source: "/src/bad",
    composes: ["   "],
  };
  assert.throws(
    () => composePluginSources([entry("bad")], [invalid]),
    /invalid "composes" target/,
  );

  // 3. An aggregate that lists itself keeps its own source and is no cycle.
  const own: ITtscPlugin = {
    name: "own",
    source: "/src/own",
    composes: ["own", "pkg-own", "leaf-c"],
  };
  const entries = [entry("pkg-own"), entry("pkg-c")];
  const reflexive = composePluginSources(entries, [own, leafC]);
  assert.equal(reflexive[0], own);
  assert.equal(reflexive[1]!.source, "/src/own");

  // Without any aggregate the records return unchanged in a new list.
  const plain = [leafC];
  const copied = composePluginSources([entry("pkg-c")], plain);
  assert.notEqual(copied, plain);
  assert.equal(copied[0], leafC);
}
