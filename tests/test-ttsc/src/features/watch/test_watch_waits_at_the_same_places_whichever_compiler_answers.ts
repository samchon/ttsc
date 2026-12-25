import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { reportedLookups } from "../../../../../packages/ttsc/src/launcher/internal/watch/reportedLookups";
import { unresolvedImportPlaces } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportPlaces";
import { unresolvedImportsOf } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportsOf";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch waits at the same places whether a resident host or a
 * compiler process answers where the imports were looked for.
 *
 * A host checks its Program and names every missing reference. The process only
 * lists, so it leaves out the path references a source writes. The build's own
 * report supplies those, in whatever language it is written.
 *
 * 1. Lay the recorded trace and the recorded errors over a real tree. Read the
 *    host's answer, which holds all of them.
 * 2. Take the errors of sources away, as the process does: places are missing. Add
 *    what the report tells, in every wording the compiler has for a quoted
 *    path: the places are those of the host.
 * 3. Report files an import ended at, in several languages: exactly their absolute
 *    paths are read. A reference written with backslashes, one that is the end
 *    of another one, and a source that is gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production readers take the compiler's recorded lines and messages beside real files.
 * @evidence contracts/testing.md#independent-expectations The host's recorded answer is the expectation of the process's; the messages are the compiler's own localized sentences.
 * @evidence contracts/testing.md#distinguishing-cases Quoted, unquoted and reordered messages, both reference codes, and a reference contained in another. Without the report the places differ.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned tree; no compiler starts.
 */
export function test_watch_waits_at_the_same_places_whichever_compiler_answers(): void {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-answers-"),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  const write = (name: string, text: string): string => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
    return at(name);
  };
  const main = write(
    "project/src/main.ts",
    [
      '/// <reference path="../../shared/globals.d.ts" />',
      "/// <reference path='../../shared/plain' />",
      "export {};",
    ].join("\n"),
  );
  write("project/tsconfig.json", "{}");
  write("project/src/present.ts", "");
  write("shared/other.ts", "");
  write("node_modules/broken-package/package.json", "{}\n");
  write("node_modules/untyped-package/index.js", "module.exports = {};\n");
  write("node_modules/untyped-package/package.json", "{}\n");
  const recorded = (name: string): string[] =>
    fs
      .readFileSync(
        path.join(
          TestProject.WORKSPACE_ROOT,
          "packages/ttsc/test/fixtures/unit/compiler-output",
          name,
        ),
        "utf8",
      )
      .replaceAll("/ttsc-trace", base.split(path.sep).join("/"))
      .split(/\r?\n/);
  const since = Date.now() + 5_000;
  const read = (lines: readonly string[]): string[] =>
    unresolvedImportPlaces(lines, at("project"), since)
      .map((place) => JSON.stringify(place))
      .sort();

  // 1.
  const trace = recorded("resolution-trace.txt");
  const errors = recorded("missing-references.txt");
  const host = read([...trace, ...errors]);

  // 2.
  const listed = [
    ...trace,
    ...errors.filter((line) => !line.startsWith("src/")),
  ];
  assert.equal(host.length - read(listed).length, 8, "what a listing omits");
  const extensions =
    "'.ts', '.tsx', '.d.ts', '.cts', '.d.cts', '.mts', '.d.mts'";
  for (const [missing, unresolved] of [
    [
      "File '{0}' not found.",
      "Could not resolve the path '{0}' with the extensions: {1}.",
    ],
    [
      "파일 '{0}'을(를) 찾을 수 없습니다.",
      "{1} 확장이 포함된 '{0}' 경로를 확인할 수 없습니다.",
    ],
    [
      "Soubor {0} se nenašel.",
      "Nepovedlo se přeložit cestu {0} s příponami {1}.",
    ],
    [
      'Die Datei "{0}" wurde nicht gefunden.',
      'Der Pfad "{0}" mit den Erweiterungen konnte nicht aufgelöst werden: {1}.',
    ],
    ["找不到文件“{0}”。", "无法解析具有表达式的路径“{0}”: {1}。"],
  ] as const) {
    const reported = reportedLookups(
      unresolvedImportsOf([
        {
          category: "error",
          code: 6053,
          file: main,
          messageText: missing.replace("{0}", "../../shared/globals.d.ts"),
        },
        {
          category: "error",
          code: 6231,
          file: main,
          messageText: unresolved
            .replace("{0}", "../../shared/plain")
            .replace("{1}", extensions),
        },
      ]),
    );
    assert.deepEqual(reported.files, []);
    assert.deepEqual(read([...listed, ...reported.lines]), host, missing);
  }

  // 3.
  const script = at("node_modules", "untyped-package", "index.js");
  const spelled = script.split(path.sep).join("/");
  for (const [code, messageText] of [
    [
      7016,
      `Could not find a declaration file for module 'untyped-package/lib.js'. '${spelled}' implicitly has an 'any' type.`,
    ],
    [
      7016,
      `모듈 'untyped-package'에 대한 선언 파일을 찾을 수 없습니다. '${spelled}'에는 암시적으로 'any' 형식이 포함됩니다.`,
    ],
    [6142, `模块“./view.js”已解析为“${spelled}”，但尚未设置 "--jsx"。`],
  ] as const)
    assert.deepEqual(
      reportedLookups(
        unresolvedImportsOf([
          { category: "error", code, file: main, messageText },
        ]),
      ),
      { files: [script], lines: [] },
      messageText,
    );

  const nested = write(
    "project/src/nested.ts",
    [
      '/// <reference path="a.d.ts" />',
      '/// <reference path="deep\\a.d.ts" />',
    ].join("\n"),
  );
  assert.deepEqual(
    reportedLookups(
      unresolvedImportsOf(
        [nested, at("project", "src", "gone.ts")].map((file) => ({
          category: "error",
          code: 6053,
          file,
          messageText: "File 'deep/a.d.ts' not found.",
        })),
      ),
    ),
    {
      files: [],
      lines: [`${nested}(1,1): error TS6053: File 'deep/a.d.ts' not found.`],
    },
  );
}
