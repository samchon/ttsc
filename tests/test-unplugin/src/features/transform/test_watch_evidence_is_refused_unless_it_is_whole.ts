import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";

import type { TtscWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInputBaseline";
import type { TtscWatchInputEvidence } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInputEvidence";
import { captureWatchInputBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { captureWatchInputFileBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputFileBaseline";
import { isWatchInputKeyBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/isWatchInputKeyBaseline";
import { watchInputEvidenceMatchesBaseline } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { watchInputEvidenceMatchesDisk } from "../../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesDisk";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies what a watcher kept about a file is used only when every member of
 * it has the shape and the value that the file has.
 *
 * Baselines and evidence cross a process boundary as JSON, some of it written
 * by another version. A member that is read loosely would skip a rebuild.
 *
 * 1. Capture the baselines of a file, and pass each through JSON unchanged.
 * 2. Break one member at a time and require that it is no baseline any more.
 * 3. Compare evidence that holds, evidence with another target, and evidence
 *    without a readable state with the baseline and with the disk.
 *
 * @evidence contracts/testing.md#behavioral-verification The shape check and both comparisons run on baselines captured from a real file.
 * @evidence contracts/testing.md#independent-expectations The unit computes the digest and knows the path, so it decides which evidence holds.
 * @evidence contracts/testing.md#distinguishing-cases Every broken baseline differs from the accepted one in one member, and so does every refused evidence.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No watch opens.
 */
export function test_watch_evidence_is_refused_unless_it_is_whole(): void {
  const ledger = new TestFailureLedger();
  const text = "export {};\n";
  const root = TestProject.physicalPath(
    TestProject.createProject({ "main.ts": text, "other.ts": text }),
  );
  const file = path.join(root, "main.ts");
  const digest = createHash("sha256").update(text).digest("hex");
  const narrow = captureWatchInputFileBaseline(file)!;
  const broad = captureWatchInputBaseline(file)!;

  for (const baseline of [narrow, broad])
    ledger.row(`${Object.keys(baseline).length} members`, () =>
      assert.equal(
        isWatchInputKeyBaseline(JSON.parse(JSON.stringify(baseline))),
        true,
      ),
    );
  for (const broken of [
    null,
    [],
    "main.ts",
    new Map(),
    {},
    { ...narrow, identity: "main.ts" },
    { ...narrow, fileExists: 1 },
    { ...narrow, more: true },
  ])
    ledger.row(`no baseline ${JSON.stringify(broken)}`, () =>
      assert.equal(isWatchInputKeyBaseline(broken), false),
    );
  const members: Partial<Record<keyof TtscWatchInputBaseline, unknown>>[] = [
    { directoryExists: "no" },
    { directoryExists: true },
    { fileExists: false },
    { stat: "socket" },
    { graphHash: "short" },
    { graphReadHash: "short" },
    { hostHash: 1 },
    { realpath: file },
    { realpath: { ok: 1, path: file } },
    { realpath: { ok: true } },
    { realpath: { ok: true, path: "main.ts" } },
    { realpath: { ok: false, path: file } },
    { tree: "short" },
    { accessibleEntries: [] },
    { accessibleEntries: { directories: ["b", "a"], files: [] } },
    { nativePredicates: {} },
    { nativePredicates: { file: { digest } } },
  ];
  for (const member of members)
    ledger.row(`a baseline with ${JSON.stringify(member)}`, () =>
      assert.equal(isWatchInputKeyBaseline({ ...broad, ...member }), false),
    );
  ledger.row("a file without a target", () =>
    assert.equal(
      isWatchInputKeyBaseline({ ...broad, realpath: { ok: false } }),
      true,
    ),
  );

  const compare = (
    state: unknown,
    baseline: TtscWatchInputBaseline = broad,
  ): [boolean, boolean] => {
    const evidence = {
      identity: baseline.identity,
      missing: false,
      state,
    } as TtscWatchInputEvidence;
    return [
      watchInputEvidenceMatchesBaseline(evidence, baseline),
      watchInputEvidenceMatchesDisk(file, evidence),
    ];
  };
  const target = (value: unknown) => ({
    codec: "predicates",
    observation: { fileExists: true, realpath: value },
  });
  for (const [title, state, holds] of [
    ["the content", { codec: "host", hash: digest }, true],
    ["another content", { codec: "host", hash: "0".repeat(64) }, false],
    ["the target", target({ ok: true, path: file }), true],
    [
      "another target",
      target({ ok: true, path: path.join(root, "other.ts") }),
      false,
    ],
    ["no target", target({ ok: false }), false],
    ["no state", undefined, false],
    ["no observation", { codec: "predicates", observation: null }, false],
    ["the state of a project", { codec: "membership" }, false],
  ] as const)
    ledger.row(`evidence of ${title}`, () =>
      assert.deepEqual(compare(state), [holds, holds]),
    );
  ledger.throwIfFailed("broken watch evidence was accepted");
}
