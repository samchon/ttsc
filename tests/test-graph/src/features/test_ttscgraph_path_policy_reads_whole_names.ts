import assert from "node:assert/strict";

import {
  isDeclarationFile,
  isExternalNode,
  isPublicApiNoisePath,
  isSupportPath,
  isTestPath,
} from "../../../../packages/graph/src/server/pathPolicy";

/**
 * Verifies which paths the graph takes for tests, support files, declarations
 * and dependencies.
 *
 * Every ranking asks these rules, so a name that only contains one of the words
 * must stay authored code: `src/latest` is not a test folder.
 *
 * 1. Ask all five rules about each folder at the root, below it, inside a longer
 *    name and as a file name.
 * 2. Ask them about each test suffix, in TypeScript and JavaScript, and about the
 *    remaining special files.
 *
 * @evidence contracts/testing.md#behavioral-verification The five exported predicates answer every row, and one row compares all five.
 * @evidence contracts/testing.md#independent-expectations The folders and suffixes are the conventions of common test runners and build tools, written out with the rules each is expected to meet.
 * @evidence contracts/testing.md#distinguishing-cases Each folder contrasts with the same letters before and after it and with a file of that name; each suffix with a name that lacks its dot; a declared external node contrasts with one a path gives away.
 * @evidence contracts/testing.md#execution-ownership Pure string rules in this process.
 */
export function test_ttscgraph_path_policy_reads_whole_names(): void {
  const rows: [file: string, rules: string][] = [
    ["src/latest/x.ts", ""],
    ["src/contest/x.ts", ""],
    ["", "support noise"],
    ["bundled:///libs/lib.es5.d.ts", "external declaration support noise"],
    ["bundled:///libs/lib.ts", "external support noise"],
    ["src/bundled:/x.ts", ""],
    ["src/ad.ts", ""],
    ["src/a.d.ts.ts", ""],
    ["typings.ts", "support noise"],
    ["src/typings.mts", "support noise"],
    ["src/orm.typings.ts", "noise"],
    ["src/mytypings.ts", ""],
  ];
  for (const [folders, rules] of [
    [["test", "tests", "__tests__", "spec"], "support test noise"],
    [
      [
        ...["sample", "samples", "example", "examples"],
        ...["fixture", "fixtures", "__fixtures__"],
        ...["dist", "build", "coverage", "generated", "__generated__"],
      ],
      "support noise",
    ],
    [["node_modules"], "external support noise"],
    [["internal"], "noise"],
  ] as const)
    for (const folder of folders)
      rows.push(
        [`${folder}/x.ts`, rules],
        [`src/${folder}/deep/x.ts`, rules],
        [`src/my${folder}/x.ts`, ""],
        [`src/${folder}Kit/x.ts`, ""],
        [`src/${folder}.ts`, ""],
      );
  for (const extension of [
    "ts",
    "tsx",
    "mts",
    "cts",
    "js",
    "jsx",
    "mjs",
    "cjs",
  ])
    for (const suffix of ["test", "spec"])
      rows.push(
        [`src/x.${suffix}.${extension}`, "support test noise"],
        [`src/x${suffix}.${extension}`, ""],
        [`src/x.${suffix}.more.${extension}`, ""],
      );
  for (const extension of ["d.ts", "d.mts", "d.cts"])
    rows.push([`src/x.${extension}`, "declaration support noise"]);

  for (const [file, rules] of rows)
    assert.equal(rulesOf(file, false).join(" "), rules, JSON.stringify(file));
  assert.deepEqual(rulesOf("src/x.ts", true), ["external"]);
}

/** The names of the rules one path meets. */
function rulesOf(file: string, external: boolean): string[] {
  return Object.entries({
    external: isExternalNode({
      id: `${file}#x:function`,
      name: "x",
      kind: "function",
      file,
      external,
    }),
    declaration: isDeclarationFile(file),
    support: isSupportPath(file),
    test: isTestPath(file),
    noise: isPublicApiNoisePath(file),
  })
    .filter(([, met]) => met)
    .map(([rule]) => rule);
}
