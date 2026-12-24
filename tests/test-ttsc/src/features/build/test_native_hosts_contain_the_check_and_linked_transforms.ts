import assert from "node:assert/strict";

import { selectNativeTransform } from "../../../../../packages/ttsc/src/compiler/internal/selectNativeTransform";
import { composeNativeHosts } from "../../../../../packages/ttsc/src/plugin/internal/load/composeNativeHosts";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies which packages each native host of a project contains, and which
 * host then answers an in-memory transform.
 *
 * A check that shares the transform's host saves a second Program. Sharing it
 * with a host that changes the sources first would report on text the user did
 * not write, so every transform has to declare that it preserves them.
 *
 * 1. Compose a check with a linked transform, an executable transform, both, two
 *    executables and none. Require the exact contributor list of each host.
 * 2. Withhold each condition of sharing. The check must stay in its own binary.
 * 3. Select the transform host from the loaded plugins. Only a utility host that
 *    holds nothing but the check is asked for the authored source.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader's composition and the transform launcher's selection run on plain descriptors.
 * @evidence contracts/testing.md#independent-expectations Literal contributor names and their order state what Go must initialize, transforms before the check and its rules.
 * @evidence contracts/testing.md#distinguishing-cases Every transform population appears with a shareable check, which brings no rule package, one, or two whose names sort against the manifest. A missing adapter, a second check, a transform without the capability, a workspace owner and a caller that does not transform each withhold sharing.
 * @evidence contracts/testing.md#execution-ownership In-process decisions without a file, a process or Go. `test_transform_async_shares_the_linked_lint_program` builds and runs the utility host, and the Go unit `TestTransformReturnsCheckOnlySourceVerbatim` proves its answer to a check alone.
 */
export function test_native_hosts_contain_the_check_and_linked_transforms(): void {
  const capabilities = { preservesCheckSources: true as const };
  const check = {
    contributors: [{ name: "evidence", source: "rules" }],
    kind: "executable" as const,
    linkedCheckSource: "check/_linked",
    source: "check/cmd",
    stage: "check" as const,
  };
  const linked = {
    capabilities,
    kind: "linked" as const,
    linkedContributorName: "linked_000001",
    source: "banner",
    stage: "transform" as const,
  };
  const executable = {
    capabilities,
    kind: "executable" as const,
    source: "typia",
    stage: "transform" as const,
  };
  type Options = Parameters<typeof composeNativeHosts>[1];
  type Selected = Parameters<typeof composeNativeHosts>[0][number];
  const compose = (
    records: readonly Selected[],
    options: Omit<Options, "resolveSource"> = {},
  ) =>
    composeNativeHosts(records, {
      ...options,
      resolveSource: (source) => `/project/${source}`,
    });
  const names = (contributors: readonly { name: string }[]) =>
    contributors.map(({ name }) => name);
  const checkPackages = [
    "zz_linked_check",
    "zz_linked_check_contrib_000000_evidence",
  ];

  // 1. The hosts of each population.
  const utility = compose([check, linked]);
  assert.equal(utility.utility, true);
  assert.equal(utility.sharedCheck, check);
  assert.equal(utility.sharedTransformHost, undefined);
  assert.deepEqual(utility.sharedLinkedContributors, [
    { name: "linked_000001", source: "banner" },
    { name: checkPackages[0], source: "/project/check/_linked" },
    { name: checkPackages[1], source: "rules" },
  ]);

  const own = compose([check, executable]);
  assert.equal(own.utility, false);
  assert.equal(own.sharedTransformHost, executable);
  assert.deepEqual(names(own.sharedLinkedContributors), checkPackages);
  assert.deepEqual(own.linkedContributors, []);

  const both = compose([check, linked, executable]);
  assert.equal(both.utility, false);
  assert.equal(both.sharedTransformHost, executable);
  assert.deepEqual(names(both.sharedLinkedContributors), [
    "linked_000001",
    ...checkPackages,
  ]);

  // Go initializes the rule packages by name, so the names keep their order.
  assert.deepEqual(
    names(
      compose([
        {
          ...check,
          contributors: ["zeta", "alpha"].map((name) => ({
            name,
            source: name,
          })),
        },
        linked,
      ]).sharedLinkedContributors,
    ),
    [
      "linked_000001",
      "zz_linked_check",
      "zz_linked_check_contrib_000000_zeta",
      "zz_linked_check_contrib_000001_alpha",
    ],
  );
  assert.deepEqual(
    names(
      compose([{ ...check, contributors: undefined }, linked])
        .sharedLinkedContributors,
    ),
    ["linked_000001", "zz_linked_check"],
  );

  // Two executables have no single Program the check could share, whether the
  // caller transforms or not.
  for (const sourceTransform of [false, true]) {
    const several = compose([check, linked, executable, { ...executable }], {
      sourceTransform,
    });
    assert.equal(several.transformHosts.length, 2);
    assert.equal(several.sharedCheck, undefined);
    assert.deepEqual(names(several.sharedLinkedContributors), [
      "linked_000001",
    ]);
  }

  const alone = compose([check], { sourceTransform: true });
  assert.equal(alone.utility, true);
  assert.equal(alone.hasTransform, false);
  assert.deepEqual(names(alone.sharedLinkedContributors), checkPackages);

  // 2. Each withheld condition keeps the check in its own binary.
  const ledger = new TestFailureLedger();
  for (const [label, records, options] of [
    ["the caller only checks", [check], {}],
    [
      "the check has no linkable adapter",
      [{ ...check, linkedCheckSource: undefined }, linked],
      {},
    ],
    ["a second check", [check, { ...check }, linked], {}],
    [
      "a transform may change the sources",
      [check, linked, { ...executable, capabilities: undefined }],
      {},
    ],
    ["the caller owns a workspace", [check, linked], { workspaceOwner: true }],
  ] as [string, Selected[], Omit<Options, "resolveSource">][])
    ledger.row(label, () => {
      const separate = compose(records, options);
      assert.equal(separate.sharedCheck, undefined);
      assert.equal(separate.adapter, undefined);
      assert.equal(separate.sharedTransformHost, undefined);
      assert.deepEqual(
        separate.sharedLinkedContributors,
        separate.linkedContributors,
      );
    });

  // 3. The host that answers a transform.
  const loaded = (
    plugin: Pick<ITtscLoadedNativePlugin, "kind" | "stage"> &
      Partial<ITtscLoadedNativePlugin>,
  ): ITtscLoadedNativePlugin => ({
    binary: "host",
    config: {},
    source: "source",
    ...plugin,
  });
  const sharing = loaded({
    kind: "executable",
    linkedCheck: true,
    stage: "check",
  });
  const separate = loaded({ kind: "executable", stage: "check" });
  const first = loaded({ kind: "linked", stage: "transform" });
  const host = loaded({ kind: "executable", stage: "transform" });

  const source = selectNativeTransform([separate, sharing]);
  assert.equal(source.host, sharing);
  assert.deepEqual(source.args, ["--source-only", "--noEmit"]);
  assert.deepEqual(source.standaloneChecks, [separate]);

  const printed = selectNativeTransform([sharing, first]);
  assert.equal(printed.host, first);
  assert.equal(printed.linkedCheck, sharing);
  assert.deepEqual(printed.args, []);
  assert.deepEqual(printed.standaloneChecks, []);

  // An executable host publishes no check proof, so the check runs before it.
  const executed = selectNativeTransform([sharing, first, host]);
  assert.equal(executed.host, host);
  assert.equal(executed.linkedCheck, undefined);
  assert.equal(executed.multipleExecutables, false);
  assert.deepEqual(executed.standaloneChecks, [sharing]);
  assert.equal(
    selectNativeTransform([host, { ...host }]).multipleExecutables,
    true,
  );

  const builtin = selectNativeTransform([separate]);
  assert.equal(builtin.host, undefined);
  assert.deepEqual(builtin.args, []);
  ledger.throwIfFailed("A withheld condition still shared the check");
}
