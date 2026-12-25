import { FileSystemIterator } from "../../../../utils/src/FileSystemIterator";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { assert, path, readProjectConfig } from "../../internal/project-unit";

/** One config chain and the options its reader must answer with. */
interface IRow {
  title: string;

  /** Files below the row's own directory. An object is written as JSON. */
  files: Record<string, string | object>;

  /** The selected config. */
  tsconfig: string;

  /** The expected value of each named option. */
  options: (at: (name: string) => string) => Record<string, unknown>;

  /** The directories the plugin entries are resolved from. */
  pluginBaseDirs?: string[];
}

/**
 * Verifies readProjectConfig answers with the options TypeScript would merge
 * from the files of an `extends` chain.
 *
 * Every row states the texts and the merged options. A path belongs to the
 * config that declares it, except below `${configDir}`, and `null` or an empty
 * list is a value rather than an omission.
 *
 * 1. Write each row's files into its own directory.
 * 2. Read the selected config.
 * 3. Require the named options and the plugin directories.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader reads real files, and every named option and plugin directory is compared as a whole value.
 * @evidence contracts/testing.md#independent-expectations Each expected value is written beside the texts that declare it. The merge order, the anchors, the template and the preset lookup are TypeScript's documented rules.
 * @evidence contracts/testing.md#distinguishing-cases Omission, replacement, an empty list and null differ in the child and in a later array entry, and options that are null as a whole have a row. Marked, commented and empty texts, both separators, a file beside a directory of its name, and a package with and without a manifest entry each have a row. The refusals belong to test_readprojectconfig_names_the_config_it_refuses.
 * @evidence contracts/testing.md#execution-ownership The reader runs in process over private temporary files. No compiler starts.
 */
export const test_readprojectconfig_merges_what_each_config_declares =
  async (): Promise<void> => {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-project-"));
    const ledger = new TestFailureLedger();
    for (const [index, row] of rows.entries())
      await ledger.rowAsync(row.title, async () => {
        const directory = path.join(root, String(index));
        const at = (name: string): string => path.join(directory, name);
        await FileSystemIterator.write(
          directory,
          Object.fromEntries(
            Object.entries(row.files).map(([name, value]) => [
              name,
              typeof value === "string" ? value : JSON.stringify(value),
            ]),
          ),
        );
        const parsed = readProjectConfig({ tsconfig: at(row.tsconfig) });
        const merged = parsed.compilerOptions as Record<string, unknown>;
        const expected = row.options(at);
        assert.deepEqual(
          {
            options: Object.fromEntries(
              Object.keys(expected).map((key) => [key, merged[key]]),
            ),
            pluginBaseDirs: row.pluginBaseDirs && parsed.pluginBaseDirs,
          },
          {
            options: expected,
            pluginBaseDirs: row.pluginBaseDirs?.map(at),
          },
        );
      });
    ledger.throwIfFailed("merged configs");
  };

const shared = {
  compilerOptions: {
    outDir: "../dist/shared",
    plugins: [{ transform: "./plugins/shared.cjs" }],
  },
};
const preset = {
  compilerOptions: {
    outDir: "../../dist/preset",
    plugins: [{ transform: "./plugins/preset.cjs" }],
  },
};

const rows: IRow[] = [
  {
    title: "a marked text with comments and trailing commas",
    files: {
      "tsconfig.json": `\uFEFF{
        // a line comment
        "compilerOptions": {
          "baseUrl": ".",
          "strict": true, /* a block comment */
          "plugins": [
            { "transform": "./plugins/jsonc.cjs" },
          ],
        },
      }\n`,
    },
    tsconfig: "tsconfig.json",
    options: (at) => ({
      baseUrl: at("."),
      strict: true,
      plugins: [{ transform: "./plugins/jsonc.cjs" }],
    }),
  },
  ...["", "// only a comment\n"].map((text) => ({
    title: `a file without a value: ${JSON.stringify(text)}`,
    files: { "tsconfig.json": text },
    tsconfig: "tsconfig.json",
    options: () => ({ outDir: undefined, plugins: [] }),
    pluginBaseDirs: [],
  })),
  {
    title: "a child inherits what it omits, from a marked ancestor",
    files: {
      "config/tsconfig.json": `\uFEFF${JSON.stringify({
        compilerOptions: {
          ...shared.compilerOptions,
          baseUrl: "..\\shared-base",
          rootDir: "../shared-src",
        },
      })}`,
      "project/tsconfig.json": {
        extends: "../config/tsconfig.json",
        compilerOptions: {},
      },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({
      baseUrl: at("shared-base"),
      rootDir: at("shared-src"),
      outDir: at("dist/shared"),
      plugins: [{ transform: "./plugins/shared.cjs" }],
    }),
    pluginBaseDirs: ["config"],
  },
  {
    title: "options that are null declare none, in an ancestor and in a child",
    files: {
      "config/base.json": { compilerOptions: null },
      "config/tsconfig.json": {
        ...shared,
        extends: "./base.json",
      },
      "project/tsconfig.json": {
        extends: "../config/tsconfig.json",
        compilerOptions: null,
      },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({
      outDir: at("dist/shared"),
      plugins: [{ transform: "./plugins/shared.cjs" }],
    }),
    pluginBaseDirs: ["config"],
  },
  {
    title: "a child replaces plugins and resets outDir",
    files: {
      "config/tsconfig.json": shared,
      "project/tsconfig.json": {
        extends: "../config/tsconfig.json",
        compilerOptions: {
          outDir: null,
          plugins: [{ transform: "./local.cjs" }],
        },
      },
    },
    tsconfig: "project/tsconfig.json",
    options: () => ({
      outDir: undefined,
      plugins: [{ transform: "./local.cjs" }],
    }),
    pluginBaseDirs: ["project"],
  },
  {
    title: "a later array entry wins only what it declares",
    files: {
      "config/a.json": {
        compilerOptions: { ...shared.compilerOptions, rootDir: "../src-a" },
      },
      "other/b.json": {
        compilerOptions: {
          outDir: "../dist/b",
          plugins: [{ transform: "./plugins/b.cjs" }],
        },
      },
      "project/tsconfig.json": {
        extends: ["../config/a.json", "../other/b.json"],
        compilerOptions: { declarationDir: "../types" },
      },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({
      declarationDir: at("types"),
      outDir: at("dist/b"),
      rootDir: at("src-a"),
      plugins: [{ transform: "./plugins/b.cjs" }],
    }),
    pluginBaseDirs: ["other"],
  },
  {
    title: "a later array entry clears plugins and resets outDir",
    files: {
      "config/a.json": shared,
      "config/b.json": { compilerOptions: { outDir: null, plugins: [] } },
      "project/tsconfig.json": {
        extends: ["../config/a.json", "../config/b.json"],
      },
    },
    tsconfig: "project/tsconfig.json",
    options: () => ({ outDir: undefined, plugins: [] }),
    pluginBaseDirs: [],
  },
  {
    title: "a relative target is a file, not the directory of its name",
    files: {
      "config/tsconfig.json": { compilerOptions: { outDir: "directory" } },
      "config.json": { compilerOptions: { outDir: "file" } },
      "project/tsconfig.json": { extends: "..\\config" },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({ outDir: at("file") }),
  },
  {
    title: "a file of a scoped package",
    files: {
      "node_modules/@scope/tsconfig/base.json": preset,
      "project/tsconfig.json": { extends: "@scope/tsconfig/base.json" },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({
      outDir: at("node_modules/dist/preset"),
      plugins: [{ transform: "./plugins/preset.cjs" }],
    }),
    pluginBaseDirs: ["node_modules/@scope/tsconfig"],
  },
  {
    title: "a package whose manifest names its config and no entry",
    files: {
      "node_modules/example-preset/package.json": {
        name: "example-preset",
        version: "1.0.0",
        tsconfig: ".\\base.json",
      },
      "node_modules/example-preset/base.json": preset,
      "project/tsconfig.json": { extends: "example-preset" },
    },
    tsconfig: "project/tsconfig.json",
    options: (at) => ({
      outDir: at("dist/preset"),
      plugins: [{ transform: "./plugins/preset.cjs" }],
    }),
    pluginBaseDirs: ["node_modules/example-preset"],
  },
  {
    title: "${configDir} is the directory of the selected config",
    files: {
      "presets/base.json": {
        compilerOptions: {
          baseUrl: "${configDir}base",
          declarationDir: "${configDir}/types",
          outDir: "${configDir}/dist",
          outFile: "${configDir}/bundle/output.js",
          rootDir: "${configDir}C:\\sources",
          tsBuildInfoFile: "${configDir}\\cache\\build.tsbuildinfo",
        },
      },
      "tsconfig.json": { extends: "./presets/base.json" },
    },
    tsconfig: "tsconfig.json",
    options: (at) => ({
      baseUrl: at("base"),
      declarationDir: at("types"),
      outDir: at("dist"),
      outFile: at("bundle/output.js"),
      rootDir: path.resolve(at("."), "./C:/sources"),
      tsBuildInfoFile: at("cache/build.tsbuildinfo"),
    }),
  },
  {
    // The compiler finds the template without regard to case and replaces only
    // the exact spelling.
    title: "another spelling of the template stays in the path",
    files: {
      "presets/base.json": {
        compilerOptions: { outDir: "${ConfigDir}/dist" },
      },
      "tsconfig.json": { extends: "./presets/base.json" },
    },
    tsconfig: "tsconfig.json",
    options: (at) => ({ outDir: at("${ConfigDir}/dist") }),
  },
];
