import assert from "node:assert/strict";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import type { TtscHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/TtscHostInputValidation";
import { restrictNotificationCoverageToProvenInputs } from "../../../../../packages/unplugin/src/core/transform/validation/restrictNotificationCoverageToProvenInputs";
import { silentTrackerCoverage } from "../../../../../packages/unplugin/src/core/transform/validation/uncoveredWatchInputs";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the silence of a watch stands for the inputs it covered, was proven
 * to deliver for and heard nothing about, and for no other input.
 *
 * Silence replaces reading a file. An input counted without its watch keeps an
 * edit out of every later build.
 *
 * 1. Ask a quiet watch, then withdraw one directory after another from it.
 * 2. Take away its authority in each way that a watch can lose it.
 * 3. Leave out of a new watch each input that the generation did not find.
 *
 * @evidence contracts/testing.md#behavioral-verification The two functions that decide what silence covers run on authored watch states.
 * @evidence contracts/testing.md#independent-expectations Each covered path is written out, and lies below the withdrawn directory or does not.
 * @evidence contracts/testing.md#distinguishing-cases A new set with the same members keeps the answer, and one of the same size with another member does not. A plugin tree and a blocking file stay, although both look like the inputs that are dropped.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The paths are compared as text and no watch opens.
 */
export function test_quiet_watch_stands_only_for_what_it_covered(): void {
  type HostEntry =
    TtscHostInputValidation["entries"] extends Map<string, infer T> ? T : never;
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(TestProject.createProject({}));
  const at = (name: string): string => path.join(root, name);
  const quiet = (covered: string[]): TtscProjectMutationTracker => ({
    changes: new Set<string>(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set(covered.map(at)),
    failed: false,
    membershipChanged: false,
    unverified: false,
  });
  const inputs = ["a.ts", "lib/b.ts", "src/c.ts"];

  ledger.row("directories withdrawn from the watch", () => {
    const tracker = quiet(inputs);
    const covered = (names?: string[]): string[] => {
      tracker.unproven =
        names === undefined ? undefined : new Set(names.map(at));
      return [...silentTrackerCoverage(tracker)!];
    };
    assert.deepEqual(covered(), inputs.map(at));
    assert.deepEqual(covered([]), inputs.map(at));
    assert.deepEqual(covered(["lib"]), [at("a.ts"), at("src/c.ts")]);
    const kept = silentTrackerCoverage(tracker);
    assert.deepEqual(covered(["lib"]), [at("a.ts"), at("src/c.ts")]);
    assert.equal(silentTrackerCoverage(tracker), kept, "the same members");
    assert.deepEqual(covered(["src"]), [at("a.ts"), at("lib/b.ts")]);
    assert.deepEqual(covered(["src", "lib"]), [at("a.ts")]);
    tracker.changes.add(at("a.ts"));
    assert.deepEqual(covered(["src", "lib"]), []);
    assert.deepEqual(covered(), [at("lib/b.ts"), at("src/c.ts")]);
  });
  for (const lost of [
    { changesOmitted: true },
    { contentAuthoritative: false },
    { covered: undefined },
    { failed: true },
    { membershipChanged: true },
    { unverified: true },
  ] satisfies Partial<TtscProjectMutationTracker>[])
    ledger.row(`a watch with ${JSON.stringify(Object.keys(lost))} moved`, () =>
      assert.equal(
        silentTrackerCoverage({ ...quiet(inputs), ...lost }),
        undefined,
      ),
    );
  ledger.row("no watch", () =>
    assert.equal(silentTrackerCoverage(undefined), undefined),
  );

  ledger.row("inputs that were not found", () => {
    const tracker = quiet([
      "plugin",
      "a.ts",
      "found.json",
      "blocker.json",
      "absent.json",
      "unreadable.json",
      "missing.d.ts",
      "unread.d.ts",
      "directory.d.ts",
    ]);
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: {},
      membershipPolicy: PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      projectRoot: root,
      result: { type: "success", typescript: {} },
      tsconfig: at("tsconfig.json"),
    };
    cached.externalInputHashes = {
      [derivationIdentity(envelopeDerivation(cached), at("missing.d.ts"))]:
        MISSING_INPUT_STATE,
    };
    cached.externalInputObservations = {
      [at("unread.d.ts")]: { readFile: { ok: false } },
      [at("directory.d.ts")]: { fileExists: false },
    };
    const entry = (name: string, readable: boolean, strict?: true) =>
      [
        at(name),
        {
          path: at(name),
          readable,
          realpath: at(name),
          signature: undefined,
          ...(strict === undefined ? {} : { strict }),
        },
      ] as const;
    const validation: TtscHostInputValidation = {
      entries: new Map<string, HostEntry>([
        entry("found.json", true),
        entry("blocker.json", false, true),
        entry("unreadable.json", false),
      ]),
      covered: new Set(
        [
          "plugin",
          "found.json",
          "blocker.json",
          "absent.json",
          "unreadable.json",
        ].map(at),
      ),
      missing: new Map(),
      trees: new Map([[at("plugin"), "digest"]]),
    };
    restrictNotificationCoverageToProvenInputs(tracker, cached, validation);
    assert.deepEqual(
      [...tracker.covered!],
      ["plugin", "a.ts", "found.json", "blocker.json"].map(at),
    );
    const unknown = { ...quiet(inputs), covered: undefined };
    restrictNotificationCoverageToProvenInputs(unknown, cached, validation);
    assert.equal(unknown.covered, undefined, "a watch that covers nothing");
  });
  ledger.throwIfFailed("a quiet watch stood for the wrong inputs");
}
