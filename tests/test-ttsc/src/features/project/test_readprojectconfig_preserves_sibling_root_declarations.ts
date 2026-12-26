import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { ProjectRootFiles } from "../../../../../packages/ttsc/src/compiler/internal/project/ProjectRootFiles";
import { DirectoryReadings } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryReadings";
import { IncludedDirectories } from "../../../../../packages/ttsc/src/launcher/internal/watch/IncludedDirectories";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";
import {
  assert,
  fs,
  path,
  readProjectConfig,
} from "../../internal/project-unit";

/**
 * Verifies a reset in a preset cannot hide another preset's sources (#3288).
 *
 * 1. Extend two presets. Reset the right branch's arrays and options.
 * 2. Check direct, inherited and local resets, including empty arrays.
 * 3. Add a JavaScript source beside the left preset and reopen the root store.
 * 4. Include literal files in the common source directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The watch walk, extension filter, root cache and referenced source root consume the resolved project.
 * @evidence contracts/testing.md#independent-expectations TypeScript-Go parseConfig forwards only arrays. mergeCompilerOptions applies explicit nulls from the current file. The authored compiler lists the left source directory independently.
 * @evidence contracts/testing.md#distinguishing-cases Empty arrays override a sibling. A local null suppresses both bases. Only a direct option reset can erase the left value. One source addition changes a stored answer.
 * @evidence contracts/testing.md#execution-ownership This unit owns the configs and source files. The command reader answers in process and the watch walk registers no native watcher.
 */
export function test_readprojectconfig_preserves_sibling_root_declarations(): void {
  const reset = { include: null, exclude: null, files: null };
  const extendsBoth = ["../left.json", "../branch.json"];
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "sources/main.ts": "export {};",
      "sources/skip/unused.ts": "export {};",
      "named.ts": "export {};",
      "left.json": JSON.stringify({
        include: ["sources"],
        exclude: ["sources/skip"],
        files: ["named.ts"],
        compilerOptions: {
          allowJs: true,
          types: ["*"],
          typeRoots: ["custom"],
          plugins: [{ transform: "./left.cjs" }],
        },
      }),
      "base.json": JSON.stringify({ include: ["other"] }),
      "right.json": JSON.stringify({
        extends: "./base.json",
        ...reset,
        compilerOptions: { allowJs: null, typeRoots: null },
      }),
      "branch.json": JSON.stringify({ extends: "./right.json" }),
      "app/tsconfig.json": JSON.stringify({ extends: extendsBoth }),
      "app/jsconfig.json": JSON.stringify({ extends: "./direct.json" }),
      "standalone/jsconfig.json": JSON.stringify({
        compilerOptions: { allowJs: null },
      }),
      "standalone/child.json": JSON.stringify({ extends: "./jsconfig.json" }),
      "app/direct.json": JSON.stringify({
        extends: ["../left.json", "../right.json"],
      }),
      "app/local.json": JSON.stringify({ extends: extendsBoth, ...reset }),
      "empty.json": JSON.stringify({ include: [], files: [] }),
      "app/empty.json": JSON.stringify({
        extends: ["../left.json", "../empty.json"],
      }),
      "app/literal.json": JSON.stringify({
        include: [
          "../sources/main.ts",
          "../sources/main.ts/**/*.ts",
          "../other/new.ts/**/*.ts",
          "../other/new.ts",
        ],
      }),
    }),
  );
  const at = (name: string) => path.join(root, name);
  const read = (name: string) =>
    readProjectConfig({ tsconfig: at("app/" + name + ".json") });
  const project = read("tsconfig");
  const ledger = new TestFailureLedger();
  const walk = (name: string) =>
    new IncludedDirectories([read(name)], () => false, new DirectoryReadings());
  ledger.row("watch", () => {
    const readings = new DirectoryReadings();
    const watch = new IncludedDirectories([project], () => false, readings);
    assert.deepEqual(watch.bases, [at("sources")]);
    assert.deepEqual(watch.named, [at("named.ts")]);
    assert.deepEqual(watch.typeRoots, [at("custom")]);
    assert.deepEqual(
      watch.next(readings).map((entry) => entry.directory),
      [at("sources")],
    );
    assert.deepEqual(walk("direct").bases, [at("sources")]);
    const local = walk("local");
    assert.deepEqual(local.bases, [at("app")]);
    assert.deepEqual(local.named, []);
    const empty = walk("empty");
    assert.deepEqual(empty.bases, []);
    assert.deepEqual(empty.named, []);
  });
  ledger.row("options", () => {
    for (const [current, expected] of [
      [project, true],
      [read("direct"), false],
      [read("jsconfig"), true],
    ] as const) {
      assert.equal(current.compilerOptions.allowJs === true, expected);
      assert.deepEqual(current.pluginBaseDirs, [root]);
      assert.equal(
        CompilerRootNames.extensions(
          current.configPaths,
          [],
          undefined,
          current.rootSelection,
        )?.includes(".js"),
        expected,
      );
    }
    const standalone = (name: string) =>
      readProjectConfig({ tsconfig: at("standalone/" + name + ".json") });
    assert.equal(standalone("jsconfig").compilerOptions.allowJs, true);
    assert.equal(standalone("child").compilerOptions.allowJs, undefined);
  });
  ledger.row("stored roots", () => {
    const compiler = new AuthoredCompiler(root);
    let listings = 0;
    const ask = () => {
      const store = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: at("node_modules/.cache/ttsc"),
        env: {},
      });
      const roots = answerCommands(
        ({ binary, args }) => {
          assert.equal(binary, compiler.binary);
          assert.deepEqual(args, ["-p", project.path, "--showConfig"]);
          listings++;
          const files = fs
            .readdirSync(at("sources"))
            .filter((name) => name !== "skip")
            .map((name) => at("sources/" + name));
          files.push(at("named.ts"));
          return { stdout: JSON.stringify({ files }) };
        },
        () => ProjectRootFiles.expand(project.path, undefined, {}, store),
      );
      assert.equal(roots.complete, true);
      return [listings, roots.files.has(at("sources/new.js"))];
    };
    assert.deepEqual(ask(), [1, false]);
    fs.writeFileSync(at("sources/skip/extra.ts"), "export {};");
    assert.deepEqual(ask(), [1, false]);
    fs.writeFileSync(at("sources/new.js"), "export {};");
    assert.deepEqual(ask(), [2, true]);
    assert.deepEqual(ask(), [2, true]);
  });
  ledger.row("source roots", () => {
    const infer = (current: typeof project) =>
      CompilerRootNames.sourceRoot(
        current.configPaths,
        (file) => current.configFiles!.get(file)!,
        current.rootSelection,
      );
    assert.equal(infer(project), root);
    const literals = read("literal");
    assert.equal(infer(literals), at("sources"));
    fs.mkdirSync(at("other"));
    fs.writeFileSync(at("other/new.ts"), "export {};");
    assert.equal(infer(literals), root);
  });
  ledger.throwIfFailed("a null branch hid a sibling root");
}
