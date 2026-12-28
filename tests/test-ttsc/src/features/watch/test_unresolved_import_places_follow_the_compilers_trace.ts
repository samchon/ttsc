import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnresolvedImportPlace } from "../../../../../packages/ttsc/src/launcher/internal/watch/UnresolvedImportPlace";
import { WatchFileSnapshot } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import { unresolvedImportPlaces } from "../../../../../packages/ttsc/src/launcher/internal/watch/unresolvedImportPlaces";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the places a watch waits at are read from the trace the pinned
 * compiler really writes.
 *
 * The recorded trace is held against the compiler by the Go unit
 * `resolution_trace_keeps_its_sentences`, so a sentence that a new compiler
 * words differently fails there, and this case fails with the updated record
 * until the reader follows it (samchon/ttsc#2231).
 *
 * 1. Lay the recorded trace over a real tree of the same shape. Require the
 *    missing files, directories and manifest of the unresolved imports, the
 *    script one of them ended at, and nothing of the resolved one or above the
 *    project's tree.
 * 2. Read an unresolved type reference directive beside a directory of its name:
 *    the directory counts only when it came after the run began, and never when
 *    the trace looked in it. A manifest changed 60 ms before the run was read
 *    as it is, and one changed during it was not. An edit and a removal of the
 *    former move it. Read a missing extended config.
 * 3. Require the declarations a JavaScript package lacks, unless its script is a
 *    member of the Program.
 * 4. Read the recorded errors of missing references, printed from the project's
 *    directory and from the one above: exactly the named files are awaited, the
 *    listed extensions of a bare name, and the configuration a directory would
 *    hold (samchon/ttsc#2395).
 * 5. Read searches that name no place, as those of a file in a missing package, of
 *    a missing scope and of an ES module's import are: the directories of the
 *    package and of its declarations are awaited, unless the package stands. An
 *    import of a file or of the package's own names no package
 *    (samchon/ttsc#2906).
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader reads a whole trace beside the files it names.
 * @evidence contracts/testing.md#independent-expectations The places follow from the authored tree: what a developer would create to repair each import.
 * @evidence contracts/testing.md#distinguishing-cases A resolved import, a missing file, a missing directory, a missing package, a package without an entry and one without declarations; a missing package and a missing scope the trace says nothing of. On the unrepaired code the last two are awaited nowhere.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned tree; no compiler starts.
 */
export function test_unresolved_import_places_follow_the_compilers_trace(): void {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-trace-"),
  );
  const at = (...parts: string[]): string => path.join(base, ...parts);
  for (const [name, text] of [
    ["project/tsconfig.json", "{}"],
    ["project/src/main.ts", ""],
    ["project/src/present.ts", ""],
    ["shared/other.ts", ""],
    ["node_modules/broken-package/package.json", "{}\n"],
    ["node_modules/untyped-package/index.js", "module.exports = {};\n"],
    ["node_modules/untyped-package/package.json", "{}\n"],
  ] as const) {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(at(name), text);
  }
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
  const lines = recorded("resolution-trace.txt");
  const places = unresolvedImportPlaces(
    lines,
    at("project"),
    Date.now() + 5_000,
  );
  const named = (kind: string): string[] =>
    places
      .filter((place) => place.kind === kind)
      .map((place) =>
        path.relative(base, place.path).split(path.sep).join("/"),
      );

  assert.deepEqual(named("manifest"), [
    "node_modules/broken-package/package.json",
    "node_modules/untyped-package/package.json",
  ]);
  assert.deepEqual(
    named("found"),
    ["node_modules/untyped-package/index.js"],
    "the script that lacks declarations",
  );
  const files = named("file");
  for (const file of [
    "shared/value.ts",
    "shared/value.d.ts",
    "node_modules/absent-package.ts",
    "node_modules/broken-package/index.d.ts",
    "node_modules/untyped-package/index.d.ts",
  ])
    assert.ok(files.includes(file), `${file} is awaited: ${files.join(", ")}`);
  assert.ok(named("directory").includes("generated/deep"));
  for (const place of [...files, ...named("directory")]) {
    assert.doesNotMatch(place, /present/, "a resolved import waits nowhere");
    assert.doesNotMatch(place, /^\.\./, "nothing above the tree is awaited");
  }

  assert.ok(named("directory").includes("node_modules/absent-package"));
  assert.ok(
    named("directory").includes("node_modules/@absent/scoped"),
    "a package whose scope is missing, of which the trace names nothing",
  );
  assert.ok(named("directory").includes("project/node_modules"));

  // A directory beside the missing file was entered in vain, unless it came
  // while the compiler ran. Lines before a section belong to none.
  fs.mkdirSync(at("shared", "entered"));
  const directive = [
    `File '${at("shared", "stray.ts")}' does not exist.`,
    `======== Resolving type reference directive 'entered', containing file '${at("project", "src", "main.ts")}', root directory '${at("shared")}'. ========`,
    `File '${at("shared", "entered.d.ts")}' does not exist.`,
    `Directory '${at("types")}' does not exist, skipping all lookups in it.`,
    "======== Type reference directive 'entered' was not resolved. ========",
  ];
  for (const [since, directories] of [
    [Date.now() + 5_000, [at("types")]],
    [0, [at("types"), at("shared", "entered")]],
  ] as const)
    assert.deepEqual(unresolvedImportPlaces(directive, at("project"), since), [
      ...directories.map((location) => ({
        kind: "directory",
        path: location,
      })),
      { kind: "file", path: at("shared", "entered.d.ts") },
    ]);

  // What the trace looked in stood, although it changed since the run began.
  const packaged = directive.toSpliced(
    3,
    1,
    `Found 'package.json' at '${at("shared", "entered", "package.json")}'.`,
  );
  const manifest = at("shared", "entered", "package.json");
  fs.writeFileSync(manifest, "{}\n");
  const changedAt = WatchFileSnapshot.changedAt(
    WatchFileSnapshot.stat(manifest),
  )!;
  for (const [since, stands] of [
    [changedAt + 60, true],
    [changedAt - 1, false],
  ] as const) {
    const [missing, read, ...others] = unresolvedImportPlaces(
      packaged,
      at("project"),
      since,
    );
    assert.deepEqual(missing, {
      kind: "file",
      path: at("shared", "entered.d.ts"),
    });
    assert.ok(read?.kind === "manifest" && read.path === manifest);
    // A change that started a build came the 60 ms before it that a batch waits.
    assert.equal(UnresolvedImportPlace.moved(read), !stands);
    assert.deepEqual(others, []);
  }
  for (const [name, change] of [
    [
      "an edit",
      () => fs.writeFileSync(manifest, '{ "main": "index.ts" }\n', "utf8"),
    ],
    ["a removal", () => fs.rmSync(manifest)],
  ] as const) {
    const [, standing] = unresolvedImportPlaces(
      packaged,
      at("project"),
      Date.now() + 5_000,
    );
    assert.equal(UnresolvedImportPlace.moved(standing!), false, name);
    change();
    assert.equal(UnresolvedImportPlace.moved(standing!), true, name);
  }
  assert.deepEqual(
    unresolvedImportPlaces(
      ["error TS6053: File '../base/tsconfig.json' not found."],
      at("project"),
      0,
    ),
    [{ kind: "file", path: at("base", "tsconfig.json") }],
    "a config that is extended and missing",
  );

  // With `allowJs` the same file is a member and needs no declarations.
  for (const place of unresolvedImportPlaces(
    lines,
    at("project"),
    Date.now() + 5_000,
    [at("node_modules", "untyped-package", "index.js")],
  ))
    assert.doesNotMatch(place.path, /untyped/, "a member waits for nothing");

  // References are named by errors, from the directory the compiler ran in.
  const errors = recorded("missing-references.txt");
  const awaited = [
    "library",
    "library/tsconfig.json",
    "shared/globals.d.ts",
    "shared/listed.ts",
    "shared/plain.ts",
    "shared/plain.tsx",
    "shared/plain.d.ts",
    "shared/plain.cts",
    "shared/plain.d.cts",
    "shared/plain.mts",
    "shared/plain.d.mts",
  ]
    .map((name) => ({ kind: "file", path: at(name) }))
    .sort((x, y) => (x.path < y.path ? -1 : 1));
  for (const [cwd, reported] of [
    [undefined, errors],
    [
      base,
      errors.map((line) => line.replace(/^(?=src\/|tsconfig)/, "project/")),
    ],
  ] as const)
    assert.deepEqual(
      unresolvedImportPlaces(reported, at("project"), 0, [], cwd).sort(
        (x, y) => (x.path < y.path ? -1 : 1),
      ),
      awaited,
    );

  // 5.
  const packages = at("node_modules");
  fs.mkdirSync(path.join(packages, "@types"));
  for (const [specifier, names] of [
    ["absent", ["absent", "@types/absent"]],
    ["absent/file.js", ["absent", "@types/absent"]],
    ["@absent/scoped", ["@absent/scoped", "@types/absent__scoped"]],
    ["@absent/scoped/file", ["@absent/scoped", "@types/absent__scoped"]],
    ["broken-package", ["@types/broken-package"]],
    ["#absent", []],
    ["./absent", []],
  ] as const) {
    const searched = [
      `======== Resolving module '${specifier}' from '${at("project", "main.ts")}'. ========`,
      "Searching all ancestor node_modules directories for preferred extensions: TypeScript, Declaration.",
      `======== Module name '${specifier}' was not resolved. ========`,
    ];
    const search = (trace: readonly string[]): string[] =>
      unresolvedImportPlaces(trace, at("project"), Date.now() + 5_000)
        .map(({ kind, path: location }) => {
          assert.equal(kind, "directory");
          return path.relative(packages, location).split(path.sep).join("/");
        })
        // The disk may hold packages above the authored tree.
        .filter((name) => !name.startsWith("../"));
    assert.deepEqual(search(searched), names, specifier);
    assert.deepEqual(search(searched.toSpliced(1, 1)), [], "no search");
  }
}
