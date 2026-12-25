import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the build names each wrong field of a published `package.json`.
 *
 * A lost export, file or `sideEffects` module showed in the packed installation
 * of E2E, or only in a release (samchon/ttsc#2891).
 *
 * 1. Judge a sound package, then that package with one change of its files or its
 *    manifest: the answer names the field and the path.
 * 2. Judge every published package of the repository: none has a wrong field.
 * 3. Remove each export, shipped file, `typesVersions` path and `sideEffects`
 *    module of them, one at a time: each is named by package and field.
 *
 * @evidence contracts/testing.md#behavioral-verification The operation that `config/build.mjs` runs before a release judges real files, and every manifest of the repository in a sound and in a damaged form.
 * @evidence contracts/testing.md#independent-expectations The faults of the small package are written out, and a removed entry of a real manifest is its own expectation.
 * @evidence contracts/testing.md#distinguishing-cases A lost and a gone name in each field, a new entry, a new module that acts, a new folder, a Go test, and every removable entry of every package.
 * @evidence contracts/testing.md#execution-ownership One in-process unit reads the checkout and a test-owned folder; it starts no process and no build.
 */
export function test_package_manifests_name_what_their_package_ships(): void {
  const { readPackages } = createRequire(import.meta.url)(
    fileURLToPath(
      new URL("../../../../../config/package-manifests.cjs", import.meta.url),
    ),
  ) as { readPackages(directory: string): IPublished[] };
  const ledger = new TestFailureLedger();

  // 1. One change at a time to a package that is sound.
  const judge = (change: IChange): string[] => {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-manifest-"));
    TestProject.writeFiles(path.join(root, "demo"), {
      ...FILES,
      ...change.files,
      "package.json": JSON.stringify({ ...MANIFEST, ...change.manifest }),
    });
    return readPackages(root).flatMap((published) => published.faults());
  };
  for (const { faults, name, ...change } of CHANGES)
    ledger.row(name, () =>
      assert.deepEqual(
        judge(change),
        faults.map((fault) => `@ttsc/demo: ${fault}`),
      ),
    );
  ledger.throwIfFailed("a changed package is judged wrongly");

  // 2. Every published package is sound.
  const packages = readPackages(
    fileURLToPath(new URL("../../../../../packages", import.meta.url)),
  );
  for (const name of ["ttsc", "@ttsc/unplugin", "@ttsc/vscode"])
    assert.ok(packages.some((published) => published.name === name));
  assert.deepEqual(
    packages.flatMap((published) => published.faults()),
    [],
  );

  // 3. No entry of their manifests can go without a word.
  for (const { faults, manifest, name } of packages)
    for (const { entry, field, without } of removals(manifest))
      ledger.row(`${name} without ${entry} in ${field}`, () => {
        const found = faults(without);
        assert.ok(
          found.some((fault) => fault.startsWith(`${name}: ${field}: `)),
          `the answer was ${JSON.stringify(found)}`,
        );
      });
  ledger.throwIfFailed("a lost entry of a manifest is not named");
}

/** Every manifest that lacks one entry of `manifest`. */
function removals(manifest: IManifest): IRemoval[] {
  const { exports, files, publishConfig, sideEffects, typesVersions } =
    manifest;
  const drop = <T>(record: Record<string, T>, key: string): Record<string, T> =>
    Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
  const removal = (
    field: string,
    entry: string,
    change: IManifest,
  ): IRemoval => ({ entry, field, without: { ...manifest, ...change } });

  const found: IRemoval[] = [];
  for (const entry of Object.keys(exports ?? {})) {
    const own: IManifest = { exports: drop(exports!, entry) };
    found.push(removal("exports", entry, own));
    if (publishConfig?.exports === undefined) continue;
    const published: IManifest = {
      publishConfig: {
        ...publishConfig,
        exports: drop(publishConfig.exports, entry),
      },
    };
    found.push(removal("exports", entry, published));
    found.push(removal("exports", entry, { ...own, ...published }));
  }
  for (const entry of files ?? [])
    // npm ships `package.json` whether "files" names it or not.
    if (entry !== "package.json")
      found.push(
        removal("files", entry, { files: files!.filter((f) => f !== entry) }),
      );
  for (const entry of Object.keys(typesVersions?.["*"] ?? {}))
    found.push(
      removal("typesVersions", entry, {
        typesVersions: { "*": drop(typesVersions!["*"], entry) },
      }),
    );
  for (const entry of sideEffects || [])
    found.push(
      removal("sideEffects", entry, {
        sideEffects: (sideEffects || []).filter((file) => file !== entry),
      }),
    );
  return found;
}

const FILES = {
  "README.md": "",
  "driver/run.go": "package driver",
  "driver/run_test.go": "package driver",
  "src/acts.ts": "globalThis.name = 'acts';",
  "src/extra.ts": "export const extra = 1;",
  "src/index.ts": "export * from './internal/helper';",
  "src/internal/helper.ts": "export const helper = 1;",
  "tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: "src" } }),
};

const MANIFEST = {
  name: "@ttsc/demo",
  main: "lib/index.js",
  types: "lib/index.d.ts",
  typesVersions: {
    "*": {
      "lib/*": ["lib/*"],
      "package.json": ["package.json"],
      "*": ["lib/*"],
    },
  },
  exports: {
    ".": { types: "./lib/index.d.ts", default: "./lib/index.js" },
    "./acts": { types: "./lib/acts.d.ts", default: "./lib/acts.js" },
    "./extra": { types: "./lib/extra.d.ts", default: "./lib/extra.js" },
    "./package.json": "./package.json",
  },
  files: ["README.md", "driver", "lib", "src", "!**/*_test.go"],
  scripts: { build: "tsc" },
  sideEffects: ["./lib/acts.js"],
};

/** One change of the sound package, and the faults that name it. */
const CHANGES: (IChange & { faults: string[]; name: string })[] = [
  { faults: [], name: "no change" },
  {
    faults: ["exports: lacks src/added.ts, which nothing else reaches"],
    files: { "src/added.ts": "export const added = 1;" },
    name: "a new entry source",
  },
  {
    faults: ["sideEffects: lacks lib/internal/helper.js, which acts on import"],
    files: { "src/internal/helper.ts": "export {}; globalThis.close();" },
    name: "a module that begins to act",
  },
  {
    faults: ["sideEffects: lacks lib/index.js, which acts on import"],
    files: { "src/index.ts": 'import "./internal/helper";' },
    name: "a module imported for its effect",
  },
  {
    faults: ["files: ships no data/"],
    files: { "data/deep/table.json": "{}" },
    name: "a new folder",
  },
  {
    faults: ["main: names lib/gone.js, which is no source and no build output"],
    manifest: { main: "lib/gone.js" },
    name: "a gone main",
  },
  {
    faults: [
      "bin: names lib/gone.js, which is no source and no build output",
      'bin: names tsconfig.json, which "files" does not ship',
    ],
    manifest: { bin: { gone: "lib/gone.js", kept: "tsconfig.json" } },
    name: "a gone program and one that stays",
  },
  {
    faults: [
      "exports: ./extra lacks lib/extra.d.ts",
      "typesVersions: leads ./extra to lib/extra",
    ],
    manifest: {
      exports: { ...MANIFEST.exports, "./extra": "./lib/extra.js" },
    },
    name: "an export without its declarations",
  },
  {
    faults: [
      "files: names gone, which is no source and no build output",
      "files: ships tsconfig.json, which stays in the repository",
    ],
    manifest: { files: [...MANIFEST.files, "gone", "tsconfig.json"] },
    name: "a gone file and one that stays",
  },
  {
    faults: [
      "files: ships driver/run_test.go, which stays in the repository",
      "files: lacks !**/*_test.go in a package with Go sources",
    ],
    manifest: { files: MANIFEST.files.slice(0, -1) },
    name: "Go tests that ship",
  },
  {
    faults: [
      "typesVersions: leads . to lib/lib/index.d.ts",
      "typesVersions: leads ./package.json to lib/package.json",
    ],
    manifest: { typesVersions: { "*": { "*": ["lib/*"] } } },
    name: "types that lead nowhere",
  },
  {
    faults: [
      "sideEffects: names lib/gone.js, which is no source and no build output",
    ],
    manifest: { sideEffects: ["./lib/acts.js", "./lib/gone.js"] },
    name: "a gone module that acted",
  },
  {
    faults: ["sideEffects: lacks lib/acts.js, which acts on import"],
    manifest: { sideEffects: false },
    name: "no module that acts",
  },
];

interface IChange {
  files?: Record<string, string>;
  manifest?: object;
}

/** A published package, as the build reads it. */
interface IPublished {
  name: string;
  manifest: IManifest;
  faults(manifest?: IManifest): string[];
}

interface IManifest {
  exports?: Record<string, unknown>;
  files?: string[];
  publishConfig?: { exports?: Record<string, unknown> };
  sideEffects?: false | string[];
  typesVersions?: { "*": Record<string, string[]> };
}

interface IRemoval {
  entry: string;
  field: string;
  without: IManifest;
}
