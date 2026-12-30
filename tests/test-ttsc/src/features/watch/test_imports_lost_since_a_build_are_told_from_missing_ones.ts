import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { importsLostSince } from "../../../../../packages/ttsc/src/launcher/internal/watch/importsLostSince";
import { locateUnresolvedImports } from "../../../../../packages/ttsc/src/launcher/internal/watch/locateUnresolvedImports";
import { unresolvedImportsOf } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportsOf";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import { recordWatchers } from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitPastFileTimeSlack } from "../../internal/waitPastFileTimeSlack";

/**
 * Verifies the watch notices an untyped file that goes before the compiler is
 * asked where the imports of the build ended.
 *
 * Without `noImplicitAny` the build says nothing about such an import. The
 * compiler's listing then found the file missing, as if it had always been, and
 * the watch went on with a Program no build had checked.
 *
 * 1. Read traces of imports the listing cannot resolve. Only one the build did not
 *    report, looked for in a directory that changed since, is lost: a file, a
 *    package or a directory above it.
 * 2. Report a silent build and delete the file before the listing runs: one build
 *    starts. The report of that build starts none, whether it names the import
 *    or not.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader, listing and topology run over real directories; the compiler's output and the watchers are authored.
 * @evidence contracts/testing.md#independent-expectations The authored deletion happens between the build and the listing, so one build is due, and the untouched directories say that nothing else moved.
 * @evidence contracts/testing.md#distinguishing-cases A reported import against a silent one, two reported ones of one source, one of another source, a missing file outside every import, a changed directory against an old one, a missing `node_modules`, a resolved import, and a build that stays silent against one that reports.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over test-owned folders; no compiler, thread or native watcher starts.
 */
export async function test_imports_lost_since_a_build_are_told_from_missing_ones(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-lost-import-"),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  TestProject.writeFiles(root, {
    "src/main.ts": 'import "untyped";\n',
    "tsconfig.json": '{"files":["src/main.ts"]}',
    "node_modules/untyped/index.js": "exports.one = 1;\n",
    "node_modules/removed/index.js": "",
    "old/kept.js": "",
  });
  const main = at("src", "main.ts");
  const spelled = (location: string): string => location.replaceAll("\\", "/");
  const trace = (
    name: string,
    missing: readonly string[],
    from = main,
  ): string[] => [
    `======== Resolving module '${name}' from '${spelled(from)}'. ========`,
    ...missing.map((file) => `File '${spelled(file)}' does not exist.`),
    `======== Module name '${name}' was not resolved. ========`,
  ];
  const reported = (name: string, file = main): string =>
    unresolvedImportsOf([
      {
        category: "error",
        code: 2307,
        file,
        messageText: `'${name}' 모듈을 찾을 수 없습니다.`,
      },
    ]);

  // 1.
  await waitPastFileTimeSlack(root);
  const startedAt = Date.now();
  const script = at("node_modules", "untyped", "index.js");
  fs.rmSync(script);
  fs.rmSync(at("node_modules", "removed"), { recursive: true });
  const old = at("old", "gone.js");
  const inside = at("node_modules", "removed", "lib", "index.js");
  for (const [message, lines, report, expected] of [
    ["a silent import", trace("untyped", [script]), "", [script]],
    ["a reported one", trace("untyped", [script]), reported("untyped"), []],
    [
      "one another source reports",
      trace("untyped", [script]),
      reported("untyped", at("src", "other.ts")),
      [script],
    ],
    [
      "one beside a reported one",
      trace("untyped", [script]),
      reported("missing"),
      [script],
    ],
    [
      "two of one source, both reported",
      [...trace("untyped", [script]), ...trace("removed", [inside])],
      unresolvedImportsOf(
        ["untyped", "removed"].map((name) => ({
          category: "error",
          code: 2307,
          file: main,
          messageText: `'${name}' 모듈을 찾을 수 없습니다.`,
        })),
      ),
      [],
    ],
    [
      "lines of no import and of no missing file",
      [
        `File '${spelled(inside)}' does not exist.`,
        ...trace("untyped", [script]).toSpliced(1, 0, "Loading module."),
      ],
      "",
      [script],
    ],
    ["a directory above it", trace("removed", [inside]), "", [inside]],
    ["an old directory", trace("../old/gone.js", [old]), "", []],
    [
      "a missing node_modules",
      trace("untyped", [at("node_modules", "untyped", "node_modules")]),
      "",
      [],
    ],
    [
      "a resolved import",
      [
        `======== Resolving module 'untyped' from '${spelled(main)}'. ========`,
        `File '${spelled(script)}' does not exist.`,
        `======== Module name 'untyped' was successfully resolved to '${spelled(at("old", "kept.js"))}'. ========`,
      ],
      "",
      [],
    ],
  ] as const)
    assert.deepEqual(
      importsLostSince(lines, report, startedAt),
      expected,
      message,
    );

  // 2.
  for (const later of ["", reported("untyped")]) {
    fs.writeFileSync(script, "exports.one = 1;\n");
    await waitPastFileTimeSlack(root);
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    let beforeListing: (() => void) | undefined = () => fs.rmSync(script);
    const topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig: at("tsconfig.json"),
      },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => [main],
      undefined,
      undefined,
      async () => [main],
      async (project, options, built) => {
        beforeListing?.();
        beforeListing = undefined;
        return locateUnresolvedImports(
          project,
          options,
          () => ({ files: [main], lines: trace("untyped", [script]) }),
          built,
        );
      },
    );
    const build = async (report: string): Promise<WatchInputChange[]> => {
      const began = Date.now();
      topology.refresh(true, [main], undefined, began, began);
      topology.followUnresolvedImports(report);
      await topology.whenIdle();
      return changes.splice(0);
    };
    try {
      topology.refresh(false, undefined, "reportFollows");
      assert.deepEqual(await build(""), [
        { invalidate: true, kind: "compiler", path: script },
      ]);
      assert.deepEqual(await build(later), [], "that build read it");
      assert.deepEqual(await build(later), []);
    } finally {
      topology.close();
    }
  }
}
