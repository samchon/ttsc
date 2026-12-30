import assert from "node:assert/strict";
import path from "node:path";

import { projectReferenceConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/projectReferenceConfig";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { resolveCompilerOptionPath } from "../../../../../packages/ttsc/src/compiler/internal/project/resolveCompilerOptionPath";
import { TsconfigReadTransaction } from "../../../../../packages/unplugin/src/core/tsconfig/TsconfigReadTransaction";
import { absolutizePathsTarget } from "../../../../../packages/unplugin/src/core/tsconfig/absolutizePathsTarget";
import { findDeclaredFileSpecs } from "../../../../../packages/unplugin/src/core/tsconfig/findDeclaredFileSpecs";
import { readEffectiveTsconfigTemplateCompilerOptions } from "../../../../../packages/unplugin/src/core/tsconfig/readEffectiveTsconfigTemplateCompilerOptions";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { readTsconfigReferences } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigReferences";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** What one project declares. Every path is relative to the row's folder. */
interface IDeclared {
  outDir?: string;
  declarationDir?: string;
  allowJs?: boolean;
  resolveJsonModule?: boolean;
  module?: string;

  /** The targets of the alias `@/*`, where one of them has a template. */
  alias?: string[];
  files?: string[];
  include?: string[];
  exclude?: string[];
  references?: string[];
}

interface IRow {
  title: string;

  /** The configs below the row's own folder. */
  configs: Record<string, object>;

  /** The selected config, `tsconfig.json` when omitted. */
  tsconfig?: string;
  expected: IDeclared;
}

/**
 * Verifies the bundler adapter reads the same options, file lists and
 * references from a project as `ttsc` does.
 *
 * The adapter reads a config before the compiler answers, with a reader of its
 * own. Where the two disagree, it watches the wrong files, compiles twice, or
 * restates an option that the project does not have.
 *
 * 1. Write each chain of configs into its own folder.
 * 2. Read it with both readers, and turn what they give into the same form.
 * 3. Compare each with the written answer.
 *
 * @evidence contracts/testing.md#behavioral-verification Both readers parse the same real files, and no answer of one is an input of the other.
 * @evidence contracts/testing.md#independent-expectations Each answer is written beside its configs. It follows from TypeScript-Go's rules: a path belongs to the config that declares it, `mergeCompilerOptions` applies the nulls that a base itself declares, and `getDefaultCompilerOptions` lets `jsconfig.json` allow JavaScript.
 * @evidence contracts/testing.md#distinguishing-cases A null stands in the project, in a direct base and in a base of a base, each beside a sibling that declares the option, before it or after it. Options, file lists and references differ in what they inherit.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary folders. No compiler starts.
 */
export function test_the_adapter_reads_a_config_as_the_launcher_does(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject(
      Object.fromEntries(
        rows.flatMap((row, index) =>
          Object.entries(row.configs).map(([name, value]) => [
            `${index}/${name}`,
            JSON.stringify(value),
          ]),
        ),
      ),
    ),
  );
  rows.forEach((row, index) => {
    const at = (name: string): string => path.join(root, String(index), name);
    const tsconfig = at(row.tsconfig ?? "tsconfig.json");
    const expected = normalize(row.expected, at);
    ledger.row(`ttsc: ${row.title}`, () =>
      assert.deepEqual(readByLauncher(tsconfig), expected),
    );
    ledger.row(`the adapter: ${row.title}`, () =>
      assert.deepEqual(readByAdapter(tsconfig), expected),
    );
  });
  ledger.throwIfFailed("a config was read in two ways");
}

/** An answer whose absent members are written out and whose paths are native. */
function normalize(
  declared: IDeclared,
  at: (name: string) => string,
): Record<keyof IDeclared, unknown> {
  const all = (names: string[] | undefined) => names?.map(at);
  return {
    outDir: declared.outDir === undefined ? undefined : at(declared.outDir),
    declarationDir:
      declared.declarationDir === undefined
        ? undefined
        : at(declared.declarationDir),
    allowJs: declared.allowJs,
    resolveJsonModule: declared.resolveJsonModule,
    module: declared.module,
    alias: all(declared.alias),
    files: all(declared.files),
    include: all(declared.include),
    exclude: all(declared.exclude),
    references: all(declared.references) ?? [],
  };
}

function readByLauncher(tsconfig: string): Record<keyof IDeclared, unknown> {
  const directory = path.dirname(tsconfig);
  const restated: { paths?: Record<string, string[]> } = {};
  const project = readProjectConfig({ tsconfig }, restated);
  // A null that the project itself declares stays in the merged options.
  const option = (key: string): unknown =>
    (project.compilerOptions as Record<string, unknown>)[key] ?? undefined;
  const list = (key: "files" | "include" | "exclude") => {
    const declared = project.rootSelection![key];
    return declared?.entries.map((entry) =>
      resolveCompilerOptionPath(declared.directory, directory, String(entry)),
    );
  };
  const own = project.configFiles!.get(tsconfig) as { references?: unknown[] };
  return {
    outDir: option("outDir"),
    declarationDir: option("declarationDir"),
    allowJs: option("allowJs"),
    resolveJsonModule: option("resolveJsonModule"),
    module: option("module"),
    alias: restated.paths?.["@/*"]?.map((target) => path.resolve(target)),
    files: list("files"),
    include: list("include"),
    exclude: list("exclude"),
    references: (own.references ?? []).map((reference) =>
      projectReferenceConfig(directory, reference),
    ),
  };
}

function readByAdapter(tsconfig: string): Record<keyof IDeclared, unknown> {
  const directory = path.dirname(tsconfig);
  const policy = readProjectMembershipPolicy(tsconfig);
  const folders = policy.directoryExclusionOrigins!;
  const options = policy.extensionOptionOrigins!;
  const paths = readEffectiveTsconfigTemplateCompilerOptions(tsconfig).paths as
    | Record<string, string[]>
    | undefined;
  const list = (key: "files" | "include" | "exclude") => {
    const declared = findDeclaredFileSpecs(tsconfig, key);
    return declared?.specs.map((spec) =>
      path.resolve(absolutizePathsTarget(declared.baseDir, spec, directory)),
    );
  };
  return {
    outDir: folders.outDir,
    declarationDir: folders.declarationDir,
    allowJs: options.allowJs,
    resolveJsonModule: options.resolveJsonModule,
    module: options.module,
    alias: paths?.["@/*"]?.map((target) => path.resolve(target)),
    files: list("files"),
    include: list("include"),
    exclude: list("exclude"),
    references: readTsconfigReferences(tsconfig, new TsconfigReadTransaction()),
  };
}

/** A base that declares an option of every kind, and the answer it leads to. */
const base = {
  compilerOptions: {
    allowJs: true,
    declarationDir: "types",
    module: "node20",
    outDir: "dist",
    paths: { "@/*": ["${configDir}/src/*", "./own/*"] },
    resolveJsonModule: false,
  },
};
const inherited: IDeclared = {
  allowJs: true,
  declarationDir: "types",
  module: "node20",
  outDir: "dist",
  alias: ["src/*", "own/*"],
  resolveJsonModule: false,
};
const cleared = {
  compilerOptions: {
    allowJs: null,
    declarationDir: null,
    module: null,
    outDir: null,
    paths: null,
    resolveJsonModule: null,
  },
};

const rows: IRow[] = [
  {
    title: "a config without options",
    configs: { "tsconfig.json": {} },
    expected: {},
  },
  {
    title: "a path belongs to the config that declares it, except a template",
    configs: {
      "app/tsconfig.json": { extends: "../presets/base.json" },
      "presets/base.json": {
        compilerOptions: {
          declarationDir: "${configDir}/types",
          outDir: "..\\dist",
          paths: { "@/*": ["${configDir}/src/*", "./own/*"] },
        },
        exclude: ["${configDir}/skipped", "..\\generated"],
        files: ["..\\main.ts"],
        include: ["../src"],
      },
    },
    tsconfig: "app/tsconfig.json",
    expected: {
      alias: ["app/src/*", "presets/own/*"],
      declarationDir: "app/types",
      exclude: ["app/skipped", "generated"],
      files: ["main.ts"],
      include: ["src"],
      outDir: "dist",
    },
  },
  {
    title: "a later base wins what it declares, and the project wins over both",
    configs: {
      "first.json": base,
      "second.json": { compilerOptions: { allowJs: false, outDir: "second" } },
      "tsconfig.json": {
        extends: ["./first.json", "./second.json"],
        compilerOptions: { declarationDir: "own" },
      },
    },
    expected: {
      ...inherited,
      allowJs: false,
      declarationDir: "own",
      outDir: "second",
    },
  },
  {
    title: "a base that two others share",
    configs: {
      "base.json": base,
      "left.json": {
        extends: "./base.json",
        compilerOptions: { outDir: "left" },
      },
      // It brings the value of the shared base again, over the one of `left`.
      "right.json": { extends: "./base.json" },
      "tsconfig.json": { extends: ["./left.json", "./right.json"] },
    },
    expected: inherited,
  },
  {
    title: "options that are null as a whole declare none",
    configs: {
      "base.json": base,
      "tsconfig.json": { extends: "./base.json", compilerOptions: null },
    },
    expected: inherited,
  },
  {
    title: "a null of the project clears what it inherits",
    configs: {
      "base.json": base,
      "tsconfig.json": { ...cleared, extends: "./base.json" },
    },
    expected: {},
  },
  {
    title: "a null of a base clears the bases before it",
    configs: {
      "base.json": base,
      "cleared.json": cleared,
      "tsconfig.json": { extends: ["./base.json", "./cleared.json"] },
    },
    expected: {},
  },
  {
    title: "a null of a base leaves the bases after it",
    configs: {
      "base.json": base,
      "cleared.json": cleared,
      "tsconfig.json": { extends: ["./cleared.json", "./base.json"] },
    },
    expected: inherited,
  },
  {
    title: "a null that a base only inherited clears nothing",
    configs: {
      "base.json": base,
      "cleared.json": cleared,
      "shared.json": { extends: "./cleared.json" },
      "tsconfig.json": { extends: ["./base.json", "./shared.json"] },
    },
    expected: inherited,
  },
  {
    title: "a null between the project and the value",
    configs: {
      "base.json": base,
      "cleared.json": { ...cleared, extends: "./base.json" },
      "shared.json": { extends: "./cleared.json" },
      "tsconfig.json": { extends: "./shared.json" },
    },
    expected: {},
  },
  {
    title: "a list replaces the inherited one, also an empty one",
    configs: {
      "base.json": {
        exclude: ["skipped"],
        files: ["main.ts"],
        include: ["src"],
      },
      "tsconfig.json": {
        extends: "./base.json",
        exclude: [],
        include: ["own"],
      },
    },
    expected: { exclude: [], files: ["main.ts"], include: ["own"] },
  },
  {
    title: "a null list of the project inherits none",
    configs: {
      "base.json": { exclude: ["skipped"], include: ["src"] },
      "tsconfig.json": {
        extends: "./base.json",
        exclude: null,
        include: null,
      },
    },
    expected: {},
  },
  {
    title: "a null list of a base leaves the list of its sibling",
    configs: {
      "base.json": { exclude: ["skipped"], include: ["src"] },
      "other.json": { exclude: null, include: null },
      "tsconfig.json": { extends: ["./base.json", "./other.json"] },
    },
    expected: { exclude: ["skipped"], include: ["src"] },
  },
  {
    title: "jsconfig.json allows JavaScript",
    configs: { "jsconfig.json": {} },
    tsconfig: "jsconfig.json",
    expected: { allowJs: true },
  },
  {
    title: "jsconfig.json allows JavaScript over its base",
    configs: {
      "base.json": { compilerOptions: { allowJs: false } },
      "jsconfig.json": { extends: "./base.json" },
    },
    tsconfig: "jsconfig.json",
    expected: { allowJs: true },
  },
  {
    title: "jsconfig.json as a base",
    configs: {
      "jsconfig.json": {},
      "tsconfig.json": { extends: "./jsconfig.json" },
    },
    expected: { allowJs: true },
  },
  {
    title: "a null in jsconfig.json without a base",
    configs: { "jsconfig.json": { compilerOptions: { allowJs: null } } },
    tsconfig: "jsconfig.json",
    expected: { allowJs: true },
  },
  {
    title: "a null in jsconfig.json with a base",
    configs: {
      "base.json": {},
      "jsconfig.json": {
        extends: "./base.json",
        compilerOptions: { allowJs: null },
      },
    },
    tsconfig: "jsconfig.json",
    expected: {},
  },
  {
    title: "presets of a package, and a base without its extension",
    configs: {
      "local.json": { compilerOptions: { allowJs: false } },
      "node_modules/preset/package.json": { name: "preset", version: "1.0.0" },
      "node_modules/preset/strict.json": {
        compilerOptions: { module: "node20" },
      },
      "node_modules/preset/tsconfig.json": {
        compilerOptions: { allowJs: true, outDir: "dist" },
      },
      "tsconfig.json": {
        extends: ["preset", "preset/strict.json", "./local"],
      },
    },
    expected: {
      allowJs: false,
      module: "node20",
      outDir: "node_modules/preset/dist",
    },
  },
  {
    title: "references are the project's own",
    configs: {
      "base.json": { references: [{ path: "inherited" }] },
      "tsconfig.json": {
        extends: "./base.json",
        references: [
          { path: "lib" },
          { path: ".\\app\\tsconfig.build.json" },
          { path: "./absent/" },
        ],
      },
    },
    expected: {
      references: [
        "lib/tsconfig.json",
        "app/tsconfig.build.json",
        "absent/tsconfig.json",
      ],
    },
  },
];
