import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { selectReferencedProject } from "../../../../../packages/unplugin/src/core/tsconfig/selectReferencedProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a file's default project is selected through a solution config's
 * `references`, the way TypeScript's project service selects it
 * (samchon/ttsc#1397).
 *
 * The create-vite `react-ts` template puts `"files": []` in `tsconfig.json` and
 * the real projects under `references`. Compiling the nearest config produced
 * an empty program, so every module was left untransformed with advice to add
 * an `include` that would break the `tsc -b` graph.
 *
 * Every config the search read besides the selected one is reported as
 * consulted, because editing any of them can re-route the file: a solution's
 * `references`, the `include` of a project searched earlier, or a referenced
 * config that does not exist yet. A reference is spelled the way TypeScript-Go
 * spells it, by its `.json` suffix rather than by what is on disk, so a missing
 * config is consulted under the name it will appear with. What a config selects
 * is remembered by its content, since an edit that keeps its size and lands
 * within the clock tick of the previous write leaves its metadata as it was.
 *
 * 1. Select sources and the Vite config of the create-vite layout, and assert each
 *    reaches its referenced project with every config searched before it as
 *    consulted.
 * 2. Select through a nested solution, a reference cycle, a reference to a missing
 *    directory, and a missing `.json` reference that later appears and is then
 *    rewritten with its size and modification time kept.
 * 3. Assert a config that admits the file itself keeps it despite its
 *    `references`, and a file no project admits keeps the nearest config with
 *    every searched config consulted.
 * 4. Select files that one reference includes and excludes, by a directory and by
 *    each form of wildcard, and assert the reference that includes them wins
 *    unless the first lists the file. The first had kept every file an
 *    `exclude` wildcard names (samchon/ttsc#2920).
 *
 * @evidence contracts/testing.md#behavioral-verification selectReferencedProject selects the admitting referenced config and returns every earlier routing candidate, including content changes whose size/mtime remain fixed.
 * @evidence contracts/testing.md#independent-expectations Literal tsconfig references/include/files/exclude and expected consulted arrays independently define depth-first routing, rather than replaying resolver output.
 * @evidence contracts/testing.md#distinguishing-cases Own-admission, nested solutions, a missing directory reference, a missing .json reference that appears and is then rewritten with unchanged size and modification time, a reference cycle, the nearest-config fallback for a file no project admits, and a files entry overriding exclude are each asserted with an expected selected config and consulted list. Exclude wildcards name a file, a directory, everything below one, a hidden folder and one character; names that miss each by a character stay with the first reference.
 * @evidence contracts/testing.md#execution-ownership The named source unit calls authored selectReferencedProject on private config/source files; no CLI, native compiler or consumer install runs.
 */
export async function test_default_project_follows_solution_references(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-solution-"));
  const at = (...segments: string[]) => path.join(root, ...segments);
  const config = (file: string, body: object) =>
    TestProject.writeFiles(root, { [file]: JSON.stringify(body) });
  TestProject.writeFiles(root, {
    "src/App.tsx": "export {};\n",
    "vite.config.ts": "export {};\n",
    "scripts/tool.ts": "export {};\n",
    "packages/lib/src/index.ts": "export {};\n",
    "own/src/main.ts": "export {};\n",
    "cycle/src/main.ts": "export {};\n",
    "split/src/main.ts": "export {};\n",
    "split/src/legacy/old.ts": "export {};\n",
    "split/src/legacy/pinned.ts": "export {};\n",
    "late/src/main.ts": "export {};\n",
  });
  config("tsconfig.json", {
    files: [],
    references: [
      { path: "./tsconfig.app.json" },
      { path: "./tsconfig.node.json" },
      { path: "./missing" },
      { path: "./packages" },
    ],
  });
  config("tsconfig.app.json", { include: ["src"] });
  config("tsconfig.node.json", { include: ["vite.config.ts"] });
  config("packages/tsconfig.json", {
    files: [],
    references: [{ path: "./lib" }],
  });
  config("packages/lib/tsconfig.json", { include: ["src"] });
  config("own/tsconfig.json", {
    include: ["src"],
    references: [{ path: "../tsconfig.app.json" }],
  });
  config("cycle/tsconfig.json", {
    files: [],
    references: [{ path: "./tsconfig.a.json" }],
  });
  config("split/tsconfig.json", {
    files: [],
    references: [
      { path: "./tsconfig.app.json" },
      { path: "./tsconfig.legacy.json" },
    ],
  });
  config("split/tsconfig.app.json", {
    exclude: [
      "src/legacy",
      "**/*.spec.ts",
      "**/generated",
      "src/drafts/**/*",
      "src/v?/**",
      "**/hidden.ts",
    ],
    files: ["src/legacy/pinned.ts", "src/pinned.spec.ts"],
    include: ["src", "src/.cache/hidden.ts"],
  });
  config("split/tsconfig.legacy.json", {
    include: ["src", "src/.cache/hidden.ts"],
  });
  config("cycle/tsconfig.a.json", {
    files: [],
    references: [{ path: "./tsconfig.json" }],
  });
  config("late/tsconfig.json", {
    files: [],
    references: [{ path: "./tsconfig.later.json" }],
  });

  const ledger = new TestFailureLedger();
  const routes = (
    file: string,
    nearest: string,
    reason: string,
    expected: ReturnType<typeof selectReferencedProject>,
  ): void =>
    ledger.row(reason, () =>
      assert.deepEqual(selectReferencedProject(file, nearest), expected),
    );

  const solution = at("tsconfig.json");
  routes(at("src", "App.tsx"), solution, "the first reference", {
    consulted: [solution],
    tsconfig: at("tsconfig.app.json"),
  });
  routes(
    at("vite.config.ts"),
    solution,
    "a project searched before the selected one is consulted",
    {
      consulted: [solution, at("tsconfig.app.json")],
      tsconfig: at("tsconfig.node.json"),
    },
  );
  routes(
    at("packages", "lib", "src", "index.ts"),
    solution,
    "a nested solution is followed depth-first",
    {
      consulted: [
        solution,
        at("tsconfig.app.json"),
        at("tsconfig.node.json"),
        at("missing", "tsconfig.json"),
        at("packages", "tsconfig.json"),
      ],
      tsconfig: at("packages", "lib", "tsconfig.json"),
    },
  );
  routes(
    at("scripts", "tool.ts"),
    solution,
    "a file no project admits keeps the nearest config and consults every other",
    {
      consulted: [
        at("tsconfig.app.json"),
        at("tsconfig.node.json"),
        at("missing", "tsconfig.json"),
        at("packages", "tsconfig.json"),
        at("packages", "lib", "tsconfig.json"),
      ],
      tsconfig: solution,
    },
  );
  const late = at("late", "tsconfig.json");
  const later = at("late", "tsconfig.later.json");
  const lateFile = at("late", "src", "main.ts");
  routes(
    lateFile,
    late,
    "a missing .json reference is consulted under its own spelling",
    { consulted: [later], tsconfig: late },
  );
  // A pinned modification time lets the rewrite below restore it exactly.
  const pinned = 1_700_000_000;
  config("late/tsconfig.later.json", { include: ["src"] });
  fs.utimesSync(later, pinned, pinned);
  for (const round of ["once it appears", "and again"])
    routes(lateFile, late, `the reference selects the file ${round}`, {
      consulted: [late],
      tsconfig: later,
    });
  config("late/tsconfig.later.json", { include: ["lib"] });
  fs.utimesSync(later, pinned, pinned);
  routes(
    lateFile,
    late,
    "an edit that keeps the size and modification time still re-routes",
    { consulted: [later], tsconfig: late },
  );
  routes(
    at("own", "src", "main.ts"),
    at("own", "tsconfig.json"),
    "a config that admits the file keeps it despite its references",
    { consulted: [], tsconfig: at("own", "tsconfig.json") },
  );
  routes(
    at("cycle", "src", "main.ts"),
    at("cycle", "tsconfig.json"),
    "a reference cycle terminates",
    {
      consulted: [at("cycle", "tsconfig.a.json")],
      tsconfig: at("cycle", "tsconfig.json"),
    },
  );
  const split = at("split", "tsconfig.json");
  for (const [file, selected, earlier, reason] of [
    [
      "main.ts",
      "tsconfig.app.json",
      [],
      "an included file stays with its project",
    ],
    [
      "legacy/old.ts",
      "tsconfig.legacy.json",
      [at("split", "tsconfig.app.json")],
      "an excluded file belongs to the reference that includes it",
    ],
    [
      "legacy/pinned.ts",
      "tsconfig.app.json",
      [],
      "a `files` entry is taken despite `exclude`",
    ],
    ...(
      [
        ["main.spec.ts", "a wildcard names the file"],
        ["deep/main.spec.ts", "`**` spans directories"],
        ["generated/api.ts", "a match of a directory holds for its files"],
        ["deep/generated/v1/api.ts", "also far below it"],
        ["drafts/deep/a.ts", "a directory with every file below it"],
        ["v1/a.ts", "a trailing `**` is valid in `exclude`"],
        [".cache/hidden.ts", "wildcards of `exclude` match hidden names"],
      ] as const
    ).map(
      ([file, reason]) =>
        [
          file,
          "tsconfig.legacy.json",
          [at("split", "tsconfig.app.json")],
          reason,
        ] as const,
    ),
    ...(
      [
        ["pinned.spec.ts", "a listed file is taken despite a wildcard"],
        ["main.spec.tsx", "the wildcard names another extension"],
        ["generated.ts", "the wildcard names a directory, not this file"],
        ["v12/a.ts", "`?` is one character"],
      ] as const
    ).map(([file, reason]) => [file, "tsconfig.app.json", [], reason] as const),
  ] as const)
    routes(at("split", "src", ...file.split("/")), split, reason, {
      consulted: [split, ...earlier],
      tsconfig: at("split", selected),
    });
  ledger.throwIfFailed("the project of a file below a solution");
}
