import { FileSystemIterator } from "../../../../utils/src/FileSystemIterator";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import {
  assert,
  fs,
  path,
  readProjectConfig,
} from "../../internal/project-unit";

/** One config chain the reader must refuse. */
interface IRow {
  title: string;
  files: Record<string, string>;

  /** The directory that the link `alias` leads to. */
  alias?: string;

  /** The selected config, `tsconfig.json` unless named. */
  tsconfig?: string;

  /** The file at fault, which the message must name. */
  fault: string;
  message: RegExp;

  /** What the message must not name. */
  silent?: string[];

  /** A text of the file at fault that the next read must accept. */
  repair?: string;
}

/**
 * Verifies readProjectConfig refuses a broken config in ttsc's own words and
 * names the file at fault.
 *
 * A chain reads many files, so an unnamed parse error leaves the user to search
 * them. An error of a fallback lookup names a file that was never the problem.
 *
 * 1. Write each row's files into its own directory.
 * 2. Read the selected config.
 * 3. Require an ordinary error with the row's words and file, and without the
 *    innocent ones.
 * 4. Repair a refused ancestor and require its value from the next read.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader reads real files and must throw. The class, words and named file of its error are asserted.
 * @evidence contracts/testing.md#independent-expectations The broken text, its line and the missing file are authored in each row. TypeScript reports TS5092 for a root that is no object and accepts neither a directory nor a doubled suffix.
 * @evidence contracts/testing.md#distinguishing-cases The fault stands in the selected config, in the last of three, in a package manifest or in a lookup. Text that is no JSON differs from a value that is no object. A config that extends itself, through two others or through a link stands beside ancestors that another branch finished, and an unreadable directory keeps its native error. Accepted texts belong to test_readprojectconfig_merges_what_each_config_declares.
 * @evidence contracts/testing.md#execution-ownership The reader runs in process over private temporary files. No compiler starts.
 */
export const test_readprojectconfig_names_the_config_it_refuses =
  async (): Promise<void> => {
    const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-project-"));
    const ledger = new TestFailureLedger();
    for (const [index, row] of rows.entries())
      await ledger.rowAsync(row.title, async () => {
        const directory = path.join(root, String(index));
        await FileSystemIterator.write(directory, row.files);
        const at = (name: string): string => path.join(directory, name);
        if (row.alias !== undefined)
          fs.symlinkSync(
            at(row.alias),
            at("alias"),
            process.platform === "win32" ? "junction" : "dir",
          );
        assert.throws(
          () =>
            readProjectConfig({
              tsconfig: at(row.tsconfig ?? "tsconfig.json"),
            }),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.equal(error.constructor, Error);
            assert.match(error.message, row.message);
            assert.ok(error.message.includes(at(row.fault)), error.message);
            for (const name of row.silent ?? [])
              assert.ok(!error.message.includes(name), error.message);
            return true;
          },
        );
        if (row.repair === undefined) return;
        fs.writeFileSync(at(row.fault), row.repair);
        const { compilerOptions, configPaths } = readProjectConfig({
          tsconfig: at("tsconfig.json"),
        });
        assert.equal(compilerOptions.strict, false);
        assert.deepEqual(configPaths, Object.keys(row.files).map(at));
      });
    // A directory of the config's name is selected, and the native error of its
    // read is no verdict about a text.
    ledger.row("a directory in place of the selected config", () => {
      fs.mkdirSync(path.join(root, "unreadable", "tsconfig.json"), {
        recursive: true,
      });
      assert.throws(
        () => readProjectConfig({ tsconfig: path.join(root, "unreadable") }),
        { code: "EISDIR" },
      );
    });
    ledger.throwIfFailed("refused configs");
  };

const project = (...specifiers: string[]): string =>
  JSON.stringify({
    extends: specifiers.length === 1 ? specifiers[0] : specifiers,
  });

const rows: IRow[] = [
  // An ancestor that another branch completed is reused, and one that is still
  // being read is a cycle.
  {
    title: "a config that extends itself after a finished ancestor",
    files: {
      "base.json": "{}",
      "tsconfig.json": project("./base.json", "./base.json", "./tsconfig.json"),
    },
    fault: "tsconfig.json",
    message: /^ttsc: circular tsconfig extends detected: /,
  },
  {
    title: "a cycle of three below a finished ancestor",
    files: {
      "base.json": "{}",
      "branch.json": project("./base.json", "./nested.json"),
      "nested.json": project("./tsconfig.json"),
      "tsconfig.json": project("./base.json", "./branch.json"),
    },
    fault: "tsconfig.json",
    message: /^ttsc: circular tsconfig extends detected: /,
  },
  {
    title: "a cycle through another path of the same config",
    files: {
      "base.json": "{}",
      "cycle/tsconfig.json": project("../base.json", "../alias/tsconfig.json"),
    },
    alias: "cycle",
    tsconfig: "cycle/tsconfig.json",
    fault: "cycle/tsconfig.json",
    message: /^ttsc: circular tsconfig extends detected: /,
  },
  {
    title: "a broken ancestor beside a finished one",
    files: {
      "base.json": "{}",
      "broken.json": "{ invalid",
      "tsconfig.json": project("./base.json", "./broken.json"),
    },
    fault: "broken.json",
    message: /^ttsc: failed to parse /,
    silent: ["base.json"],
    repair: '{"compilerOptions":{"strict":false}}',
  },
  {
    title: "a text that ends on line 6, behind comments",
    files: {
      "tsconfig.json": [
        "// a leading line comment",
        "/* a block comment",
        "   spanning two lines */",
        "{",
        `  "compilerOptions": { "strict": true`,
        "",
      ].join("\n"),
    },
    fault: "tsconfig.json",
    message: /^ttsc: failed to parse .*\bline 6\b/,
  },
  {
    title: "a broken ancestor of two sound configs",
    files: {
      "tsconfig.json": project("./middle.json"),
      "middle.json": project("./base.json"),
      "base.json": `{ "compilerOptions": \n`,
    },
    fault: "base.json",
    message: /^ttsc: failed to parse /,
    silent: ["tsconfig.json", "middle.json"],
  },
  ...["null", "[]", '"text"', "1"].map((text) => ({
    title: `the root ${text}`,
    files: { "tsconfig.json": text },
    fault: "tsconfig.json",
    message:
      /^ttsc: failed to parse .*: The root value of a 'tsconfig\.json' file must be an object\.$/,
  })),
  {
    title: "a jsconfig.json that ends too early",
    files: { "jsconfig.json": `{ "compilerOptions": \n` },
    tsconfig: "jsconfig.json",
    fault: "jsconfig.json",
    message: /^ttsc: failed to parse .*\bline 2\b/,
  },
  {
    title: "the root of a jsconfig.json",
    files: { "jsconfig.json": "null" },
    tsconfig: "jsconfig.json",
    fault: "jsconfig.json",
    message:
      /^ttsc: failed to parse .*: The root value of a 'jsconfig\.json' file must be an object\.$/,
  },
  {
    title: "the root of an ancestor",
    files: { "tsconfig.json": project("./null.json"), "null.json": "null" },
    fault: "null.json",
    message: /^ttsc: failed to parse .* must be an object\.$/,
  },
  {
    title: "a broken manifest of a preset",
    files: {
      "node_modules/example-preset/package.json": `{ "name": "example-preset", "tsconfig": "base.json"\n`,
      "node_modules/example-preset/base.json": "{}",
      "project/tsconfig.json": project("example-preset"),
    },
    tsconfig: "project/tsconfig.json",
    fault: "node_modules/example-preset/package.json",
    message: /^ttsc: failed to parse /,
    silent: ["example-preset.json"],
  },
  {
    title: "a manifest that names an absent config",
    files: {
      "node_modules/broken-preset/package.json": JSON.stringify({
        name: "broken-preset",
        version: "1.0.0",
        tsconfig: "missing.json",
      }),
      "project/tsconfig.json": project("broken-preset"),
    },
    tsconfig: "project/tsconfig.json",
    fault: "node_modules/broken-preset/missing.json",
    message: /^ttsc: extended tsconfig not found: .*missing\.json$/,
  },
  {
    title: "a directory",
    files: {
      "config/tsconfig.json": "{}",
      "project/tsconfig.json": project("../config"),
    },
    tsconfig: "project/tsconfig.json",
    fault: "config",
    message: /^ttsc: extended tsconfig not found: /,
  },
  {
    title: "a doubled suffix",
    files: {
      "explicit.json.json": "{}",
      "tsconfig.json": project("./explicit.json"),
    },
    fault: "explicit.json",
    message: /^ttsc: extended tsconfig not found: /,
  },
];
