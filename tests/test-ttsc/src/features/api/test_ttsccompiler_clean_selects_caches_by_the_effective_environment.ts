import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscCompiler } from "../../../../../packages/ttsc/src/TtscCompiler";
import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { cleanCompilerCaches } from "../../../../../packages/ttsc/src/internal/cleanCompilerCaches";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies clean removes exactly the caches its instance selected and never a
 * directory the caller owns.
 *
 * Each row seeds the same tree, so a wrong selection removes a directory that
 * the row expects to survive.
 *
 * 1. Clean under inherited, overridden, unset, blank and relative selectors.
 * 2. Clean an explicit directory, with the caller's GOCACHE beside and inside it.
 *    Add a machine-wide directory, which only a clean without one removes.
 * 3. Clean two instances whose environment objects change after construction.
 * 4. Clean through a linked project and compare the reported spellings.
 * 5. Clean a directory that has no config, and refuse a named config that is
 *    missing.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscCompiler.clean and the operation it delegates to run on seeded directories; the reported paths and the complete list of surviving directories are asserted.
 * @evidence contracts/testing.md#independent-expectations The rows name the removed directories by the documented ownership: plugins and recorded answers of any selected root, go-build and package-artifacts only of a default root or one named ttsc, a dedicated Go cache, the legacy directories, the recorded answers of the installation, and never GOCACHE or what a process owns beside those answers.
 * @evidence contracts/testing.md#distinguishing-cases Every selector absent, inherited, overriding, undefined, blank, relative and in another letter case; an explicit directory against a conflicting environment; GOCACHE as off, outside, equal to and inside a target; captured environments; absolute and relative spellings through a link.
 * @evidence contracts/testing.md#execution-ownership A unit over private directories that starts no process and changes no variable. Refused directories belong to test_ttsccompiler_clean_refuses_project_containing_cache_directories, and runtime directories to the ttsx-runtime cases.
 */
export function test_ttsccompiler_clean_selects_caches_by_the_effective_environment(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-clean-environment-"),
  );
  const project = path.join(root, "project");
  const at = (relative: string): string => path.join(project, relative);
  const defaults = "node_modules/.cache/ttsc";
  // The legacy caches, and the answers and configs whose place no selector
  // moves.
  const always = [
    "node_modules/.ttsc",
    ".ttsc",
    `${defaults}/ttsx-configs`,
    `${defaults}/temp/ttsc-evidence-answers`,
    `${defaults}/temp/ttsc-formats`,
    `${defaults}/temp/ttsc-graphs`,
    `${defaults}/temp/ttsc-lint-config-cache`,
  ];
  // What only ttsc writes, so clean removes it from any selected root.
  const parts = [
    "plugins",
    "descriptors",
    "capabilities",
    "identities",
    "answers",
    "ttsx-orphan",
    "runtime-builds",
  ].map((name) => `${defaults}/${name}`);
  // A shared root may hold these for someone else.
  const unsafe = ["go-build", "package-artifacts"];
  const byDefault = [...parts, ...unsafe.map((name) => `${defaults}/${name}`)];
  const inherited = ["ambient/plugins", "ambient-go"];
  const selected = [
    "selected/plugins",
    "selected/descriptors",
    "selected/ttsx-configs",
    "selected-go",
  ];
  const named = ["owned/ttsc/plugins"].concat(
    unsafe.map((name) => `owned/ttsc/${name}`),
  );
  const seeded = [
    `${defaults}/temp/ttsc-owned-p1-00000000-aaaaaa`,
    ...byDefault,
    ...inherited,
    "ambient/go-build",
    ...selected,
    ...unsafe.map((name) => `selected/${name}`),
    ...named,
    "user-go",
    "machine/ttsc",
    "src",
    ...always,
  ];
  TestProject.writeFiles(project, {
    "package.json": '{"private":true}',
    "tsconfig.json": "{}",
  });
  const surviving = (): string[] =>
    seeded.filter((name) => fs.existsSync(at(`${name}/seed`)));
  const seed = (): void => {
    const present = new Set(surviving());
    TestProject.writeFiles(
      project,
      Object.fromEntries(
        seeded
          .filter((name) => !present.has(name))
          .map((name) => [`${name}/seed`, "kept\n"]),
      ),
    );
  };
  const failures: Error[] = [];
  const check = (name: string, run: () => void): void => {
    try {
      seed();
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const requireRemoved = (
    removed: readonly string[],
    expected: readonly string[],
    reported: readonly string[] = expected.map(at),
  ): void => {
    assert.deepEqual([...removed].sort(), [...reported].sort());
    assert.deepEqual(
      surviving(),
      seeded.filter(
        (name) =>
          !expected.some(
            (target) => name === target || name.startsWith(`${target}/`),
          ),
      ),
    );
  };

  const ambient: NodeJS.ProcessEnv = {
    TTSC_CACHE_DIR: at("ambient"),
    TTSC_GO_CACHE_DIR: at("ambient-go"),
    GOCACHE: at("user-go"),
  };
  const own: NodeJS.ProcessEnv = {
    TTSC_CACHE_DIR: at("selected"),
    TTSC_GO_CACHE_DIR: at("selected-go"),
  };
  const none: NodeJS.ProcessEnv = {
    TTSC_CACHE_DIR: undefined,
    TTSC_GO_CACHE_DIR: undefined,
  };
  const rows: [
    name: string,
    layers: NodeJS.ProcessEnv[],
    removed: string[],
    cacheDir?: string,
  ][] = [
    ["nothing is set", [], byDefault],
    ["inherited values", [ambient], inherited],
    ["own values", [ambient, own], selected],
    ["undefined values", [ambient, none], byDefault],
    [
      "blank values",
      [ambient, { TTSC_CACHE_DIR: "", TTSC_GO_CACHE_DIR: "" }],
      byDefault,
    ],
    [
      "own values in lower case",
      [
        ambient,
        Object.fromEntries(
          Object.entries(own).map(([name, value]) => [
            name.toLowerCase(),
            value,
          ]),
        ),
      ],
      process.platform === "win32" ? selected : inherited,
    ],
    [
      "relative values",
      [{ TTSC_CACHE_DIR: "selected", TTSC_GO_CACHE_DIR: "selected-go" }],
      selected,
    ],
    ["a root named ttsc", [{ TTSC_CACHE_DIR: "owned/ttsc" }], named],
    ["GOCACHE turned off", [{ GOCACHE: "off" }], byDefault],
    [
      "GOCACHE in the owned root",
      [{ GOCACHE: at(`${defaults}/go-build`) }],
      byDefault.filter((name) => !name.endsWith("/go-build")),
    ],
    ["an explicit directory", [ambient], ["selected"], "selected"],
    [
      "an explicit directory with GOCACHE inside",
      [{ GOCACHE: at("selected/go-build") }],
      [],
      "selected",
    ],
    [
      "an explicit directory with a relative GOCACHE inside",
      [{ GOCACHE: "selected/go-build" }],
      [],
      "selected",
    ],
  ];
  for (const [name, layers, removed, cacheDir] of rows)
    check(name, () =>
      requireRemoved(
        cleanCompilerCaches({
          projectRoot: project,
          cacheDir: cacheDir === undefined ? undefined : at(cacheDir),
          env: SidecarEnvironment.merge(...layers),
        }).removed,
        [...removed, ...always],
      ),
    );

  // What the command adds for someone who upgraded.
  for (const cacheDir of [undefined, "selected"])
    check(`a machine-wide directory beside ${cacheDir ?? "the default"}`, () =>
      requireRemoved(
        cleanCompilerCaches({
          projectRoot: project,
          cacheDir: cacheDir === undefined ? undefined : at(cacheDir),
          env: {},
          others: () => {
            assert.equal(cacheDir, undefined, "asked only without a directory");
            return [at("machine/ttsc")];
          },
        }).removed,
        [
          ...(cacheDir === undefined
            ? [...byDefault, "machine/ttsc"]
            : [cacheDir]),
          ...always,
        ],
      ),
    );

  // Every variable that clean reads is named, so none is inherited.
  check("instances keep the environment they were given", () => {
    const first = { ...ambient, ...own };
    const second = { ...ambient };
    const instances = [first, second].map(
      (env) => new TtscCompiler({ cwd: project, env }),
    );
    Object.assign(first, ambient);
    Object.assign(second, own);
    requireRemoved(instances[0]!.clean(), [...selected, ...always]);
    seed();
    requireRemoved(instances[1]!.clean(), [...inherited, ...always]);
  });
  check("an instance's own directory wins and is relative to its cwd", () => {
    const env = { ...ambient };
    requireRemoved(
      new TtscCompiler({ cwd: project, cacheDir: "selected", env }).clean(),
      ["selected", ...always],
    );
  });
  check("a linked project keeps the requested spelling", () => {
    const link = path.join(root, "link");
    fs.symlinkSync(
      project,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    const clean = (cache: string, go: string): string[] =>
      new TtscCompiler({
        cwd: link,
        env: {
          TTSC_CACHE_DIR: cache,
          TTSC_GO_CACHE_DIR: go,
          GOCACHE: path.join(link, "user-go"),
        },
      }).clean();
    requireRemoved(
      clean(path.join(link, "selected"), path.join(link, "selected-go")),
      [...selected, ...always],
      [
        ...selected.map((name) => path.join(link, name)),
        ...always.map((name) => at(name)),
      ],
    );
    seed();
    requireRemoved(clean("selected", "selected-go"), [...selected, ...always]);
  });
  check("a directory without a config is its own project", () => {
    const bare = path.join(root, "bare");
    const kept = path.join(bare, "node_modules", ".cache", "ttsc", "plugins");
    const clean = (tsconfig?: string): string[] =>
      new TtscCompiler({ cwd: bare, env: none, tsconfig }).clean();
    fs.mkdirSync(kept, { recursive: true });
    assert.throws(() => clean("absent.json"), /absent\.json/);
    assert.equal(fs.existsSync(kept), true);
    assert.deepEqual(clean(), [kept]);
  });
  if (failures.length !== 0)
    throw new AggregateError(failures, "Clean selected other caches");
}
