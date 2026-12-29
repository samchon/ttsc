import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

type ExpectedReports = readonly [
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
  boolean,
];
type Profile = {
  name: string;
  configuredJsx?: string;
  passthrough: readonly string[];
  sourceMap: boolean;
  expected: ExpectedReports;
  targetCount?: 4 | 6;
};

const FILENAMES = [
  "view.jsx",
  "view.js",
  "view.jsx.map",
  "view.js.map",
  "view.d.ts",
  "view.d.ts.map",
] as const;
const PRESERVE: ExpectedReports = [false, true, false, true, true, true];
const NON_PRESERVE: ExpectedReports = [true, false, true, false, true, true];
const PRESERVE_WITHOUT_MAP: ExpectedReports = [
  false,
  true,
  true,
  true,
  true,
  true,
];

/**
 * Verifies CLI enum normalization and operand consumption in configured watch
 * output decisions without changing JSON's whitespace policy.
 *
 * The pinned native scalar CLI enum reader trims its IsWhiteSpaceLike set and
 * lowercases the value. JSON enum conversion lowercases without that trim.
 * Native scalar path options consume their next token even when it looks like
 * another flag. Those independently read rules determine the literal callback
 * expectations below; topology state never supplies an expected output.
 *
 * 1. Run a normal and a padded value through the CLI and JSON, and one CLI value
 *    padded outside the native trim set.
 * 2. Retain eight uppercase, raw-JSON and consumed-operand profiles.
 * 3. Retain configured preserve plus explicit-null and trimmed-empty clears.
 * 4. Edit declared output/non-output twins and collect every named failure.
 *
 * Native ordinary compile/build merge applies explicit null as SetZero, and CLI
 * trim-empty enum conversion produces nil without a diagnostic. Those rules
 * determine the effective source watch option decision; no native watcher raw
 * refresh or compiler execution is claimed. Plain TSX source excludes an
 * unrelated JSX-syntax diagnostic from these callback decisions.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual source WatchTopology consumes real configs, supplied absolute compiler membership and the source directory adapter. Public project callbacks must report the authored non-output twins and suppress the authored products for CLI enum, JSON enum, prior-path-operand and explicit-clear decisions.
 * @evidence contracts/testing.md#independent-expectations Literal JSX/map report vectors and six-file declaration controls follow pinned native commandlineparser.go scalar operand/enum conversion, stringutil/util.go's trimmed codepoints and tsconfigparsing.go's untrimmed enum caller. Files, bytes and compiler membership are authored independently of inferred topology products.
 * @evidence contracts/testing.md#distinguishing-cases The 16 profiles hold one codepoint that only the native trim removes and one that neither trim removes, normal controls, valid uppercase/mixed JSON, raw padded JSON, explicit-null and trimmed-empty CLI clears, and rootDir operands named --jsx, --noEmit, --declaration and --sourceMap. test_effective_compiler_values_preserve_native_frames_and_enum_origins owns every codepoint on every side. Invalid JSON enum profiles observe raw source prediction only; they do not claim native compiler acceptance, successful compilation or actual emitted bytes.
 * @evidence contracts/testing.md#execution-ownership One temporary project runs 16 recorded source topologies through the existing owned compiler-input operation and recordWatchers/source-adapter callbacks. Compiler children, listFilesOnly processes, native observer subscriptions and SDK producers are zero. Real native population and OS notification transport remain owned by the canonical E2E; this unit never inspects private topology state or invents native plugin query receipts.
 */
export async function test_watch_topology_preserves_native_cli_enum_and_operand_boundaries(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-native-enum-operands-"),
  );
  const source = path.join(root, "view.tsx");
  fs.writeFileSync(source, "export const view = 1;\n", "utf8");
  const inputs = [source];
  const allTargets = FILENAMES.map((name) => path.join(root, name));
  const ledger = new TestFailureLedger();
  const profiles = authorProfiles();
  assert.equal(profiles.length, 16);

  for (const [index, profile] of profiles.entries()) {
    const fail = (name: string, cause: unknown): void => {
      ledger.add(new Error(`${profile.name}: ${name}`, { cause }));
    };
    const targets = allTargets.slice(0, profile.targetCount ?? 4);
    const changes: WatchInputChange[] = [];
    const observed = recordWatchers(watchDirectoryThroughFsWatch);
    const topology = new WatchTopology(
      {
        cwd: root,
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
        files: [],
        emit: true,
        passthrough: profile.passthrough,
      },
      {
        onError: (location, error) => fail(`watch error on ${location}`, error),
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      observed.openDirectoryWatch,
      observed.openFileWatch,
      fs.readdirSync,
      (project, options) => {
        assert.equal(project.root, root, profile.name);
        assert.deepEqual(
          options.passthrough,
          profile.passthrough,
          profile.name,
        );
        return inputs;
      },
    );
    try {
      for (const target of targets)
        fs.writeFileSync(target, `initial:${index}`, "utf8");
      writeConfig(root, profile);
      topology.refresh(false);
      topology.setProjectInputs({ root, files: targets, globs: [] });
      await topology.whenIdle();

      for (const [targetIndex, target] of targets.entries()) {
        try {
          const previous = changes.length;
          fs.writeFileSync(
            target,
            `changed:${index}:${FILENAMES[targetIndex]}`,
            "utf8",
          );
          deliverWatchEvent(observed.watchers, target, "change");
          // The recorded adapter and this source lane have no native delayed
          // delivery. Flush their queued reconciliation before deciding a twin.
          await topology.whenIdle();
          const reports = changes
            .slice(previous)
            .filter((change) => change.kind === "project");
          assert.equal(
            reports.length !== 0,
            profile.expected[targetIndex],
            `${profile.name}: ${FILENAMES[targetIndex]}`,
          );
          if (profile.expected[targetIndex])
            assert.ok(
              reports.every((change) => change.path === target),
              `${profile.name}: callback names the authored changed path`,
            );
        } catch (error) {
          fail(FILENAMES[targetIndex]!, error);
        }
      }
      assert.deepEqual(
        inputs,
        [source],
        "compiler membership remains caller-owned",
      );
    } catch (error) {
      fail("setup or membership", error);
    } finally {
      topology.close();
      try {
        assert.ok(
          observed.watchers.every((watcher) => watcher.active === false),
        );
      } catch (error) {
        fail("observer retirement", error);
      }
    }
  }
  ledger.throwIfFailed("native CLI enum/operand watch matrix failed");
}

function authorProfiles(): Profile[] {
  const profiles: Profile[] = [
    {
      name: "normal CLI preserve",
      passthrough: ["--jsx", "preserve"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "normal JSON preserve",
      configuredJsx: "preserve",
      passthrough: [],
      sourceMap: true,
      expected: PRESERVE,
    },
  ];
  // U+0085 is in the native trim set and outside JavaScript's; U+180E is in
  // neither.
  profiles.push(
    {
      name: "CLI padded by U+0085",
      passthrough: ["--jsx", "\u0085preserve\u0085"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "raw JSON padded by U+0085",
      configuredJsx: "\u0085preserve\u0085",
      passthrough: [],
      sourceMap: true,
      expected: NON_PRESERVE,
    },
    {
      name: "CLI padded outside the native trim by U+180E",
      passthrough: ["--jsx", "\u180epreserve\u180e"],
      sourceMap: true,
      expected: NON_PRESERVE,
    },
  );
  profiles.push(
    {
      name: "uppercase CLI positive",
      targetCount: 6,
      passthrough: ["--jsx", "PRESERVE"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "uppercase JSON positive",
      targetCount: 6,
      configuredJsx: "PRESERVE",
      passthrough: [],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "mixed-case JSON positive",
      targetCount: 6,
      configuredJsx: "PrEsErVe",
      passthrough: [],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "padded uppercase JSON stays raw",
      targetCount: 6,
      configuredJsx: " PRESERVE ",
      passthrough: [],
      sourceMap: true,
      expected: NON_PRESERVE,
    },
    {
      name: "rootDir consumes JSX-shaped operand",
      targetCount: 6,
      configuredJsx: "preserve",
      passthrough: ["--rootDir", "--jsx", "--sourceMap"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "rootDir consumes noEmit-shaped operand",
      targetCount: 6,
      configuredJsx: "preserve",
      passthrough: ["--rootDir", "--noEmit", "--sourceMap"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "rootDir consumes declaration-shaped operand",
      targetCount: 6,
      configuredJsx: "preserve",
      passthrough: ["--rootDir", "--declaration", "--sourceMap"],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "rootDir consumes sourceMap-shaped operand",
      targetCount: 6,
      configuredJsx: "preserve",
      passthrough: ["--rootDir", "--sourceMap", "--jsx", "preserve"],
      sourceMap: false,
      expected: PRESERVE_WITHOUT_MAP,
    },
  );
  profiles.push(
    {
      name: "configured preserve clear baseline",
      configuredJsx: "preserve",
      passthrough: [],
      sourceMap: true,
      expected: PRESERVE,
    },
    {
      name: "explicit CLI null clears configured preserve",
      configuredJsx: "preserve",
      passthrough: ["--jsx", "null"],
      sourceMap: true,
      expected: NON_PRESERVE,
    },
    {
      name: "CLI trim-empty clears configured preserve",
      configuredJsx: "preserve",
      passthrough: ["--jsx", " "],
      sourceMap: true,
      expected: NON_PRESERVE,
    },
  );
  return profiles;
}

function writeConfig(root: string, profile: Profile): void {
  const text = JSON.stringify({
    compilerOptions: {
      sourceMap: profile.sourceMap,
      ...(profile.configuredJsx === undefined
        ? {}
        : { jsx: profile.configuredJsx }),
    },
    files: ["view.tsx"],
  });
  fs.writeFileSync(path.join(root, "tsconfig.json"), text, "utf8");
}
