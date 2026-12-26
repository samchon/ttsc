import { CompilerRootNames } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerRootNames";
import { compilerIncludeDirectories } from "../../../../../packages/ttsc/src/compiler/internal/input/compilerIncludeDirectories";
import { ProjectRootFiles } from "../../../../../packages/ttsc/src/compiler/internal/project/ProjectRootFiles";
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
 * Verifies the last branch of a diamond decides which roots can change a stored
 * list. Keeping the first visit to a shared base hid new JavaScript roots that
 * the last branch inherited (samchon/ttsc#3274).
 *
 * 1. Extend one preset twice, overriding it on the left only.
 * 2. Check the directory and extension selections in both branch orders.
 * 3. Reopen the root store after adding a file under each branch and after
 *    removing the new root.
 *
 * @evidence contracts/testing.md#behavioral-verification The project reader feeds the production include and extension selectors. The stored root list must survive an irrelevant addition and refresh on a new JavaScript root.
 * @evidence contracts/testing.md#independent-expectations The preset names src and permits JavaScript. The left config names other and forbids it. The compiler reply lists the actual files under the winning src directory independently of either selector.
 * @evidence contracts/testing.md#distinguishing-cases Reversing the branches changes the winning declaration. Adding a TypeScript file under the losing directory and a JavaScript file under the winning one separates needless refresh from stale reuse.
 * @evidence contracts/testing.md#execution-ownership One private project holds its own package and cache. The command owner answers the root listing in process without starting a compiler.
 */
export function test_readprojectconfig_preserves_diamond_root_precedence(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "preset/base.json": JSON.stringify({
        include: ["src"],
        compilerOptions: { allowJs: true },
      }),
      "preset/src/main.ts": "export {};",
      "other/main.ts": "export {};",
      "left.json": JSON.stringify({
        extends: "./preset/base.json",
        include: ["other"],
        compilerOptions: { allowJs: false },
      }),
      "right.json": JSON.stringify({ extends: "./preset/base.json" }),
      "tsconfig.json": JSON.stringify({
        extends: ["./left.json", "./right.json"],
      }),
      "reverse.json": JSON.stringify({
        extends: ["./right.json", "./left.json"],
      }),
    }),
  );
  const ledger = new TestFailureLedger();
  const src = path.join(root, "preset", "src");
  const other = path.join(root, "other");
  for (const [name, base, allowJs] of [
    ["tsconfig.json", src, true],
    ["reverse.json", other, false],
  ] as const)
    ledger.row(name, () => {
      const project = readProjectConfig({ tsconfig: path.join(root, name) });
      const read = (file: string) => project.configFiles!.get(file)!;
      const paths = project.configPaths;
      const groups = compilerIncludeDirectories(paths, [], read);
      assert.deepEqual(groups?.includes, [{ base, recursive: true }]);
      assert.equal(project.compilerOptions.allowJs, allowJs);
      assert.equal(
        CompilerRootNames.extensions(paths, [], read)?.includes(".js"),
        allowJs,
      );
    });

  ledger.row("stored root list", () => {
    const compiler = new AuthoredCompiler(root);
    const config = path.join(root, "tsconfig.json");
    const cacheDir = path.join(root, "node_modules", ".cache", "ttsc");
    let listings = 0;
    const ask = () => {
      const store = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir,
        env: {},
      });
      const roots = answerCommands(
        ({ binary, args }) => {
          assert.equal(binary, compiler.binary);
          assert.deepEqual(args, ["-p", config, "--showConfig"]);
          listings++;
          const files = fs.readdirSync(src).map((name) => path.join(src, name));
          return { stdout: JSON.stringify({ files }) };
        },
        () => ProjectRootFiles.expand(config, undefined, {}, store),
      );
      assert.equal(roots.complete, true);
      return [listings, ...[...roots.files].sort()];
    };
    const main = path.join(src, "main.ts");
    const added = path.join(src, "new.js");
    const observations = [ask()];
    fs.writeFileSync(path.join(other, "extra.ts"), "export {};");
    observations.push(ask());
    fs.writeFileSync(added, "export {};");
    observations.push(ask(), ask());
    fs.rmSync(added);
    observations.push(ask());
    assert.deepEqual(observations, [
      [1, main],
      [1, main],
      [2, main, added],
      [2, main, added],
      [2, main],
    ]);
  });
  ledger.throwIfFailed("shared base lost root precedence");
}
