import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies that `require.resolve` finds the source of a program in a Node
 * release that asks no loader hook for it.
 *
 * Such a release knows no TypeScript source. It names a stale script beside the
 * source, or throws, and a tool that resolves its workers or plugins by path
 * gets the wrong file or none.
 *
 * 1. Run a CommonJS program where `require.resolve` passes over the hooks.
 * 2. Resolve a source beside a stale script, one without a script, an absolute
 *    path, one through a list of folders, and one by the `require` that Node's
 *    module API creates.
 * 3. Resolve the same source from a JavaScript module that the program requires,
 *    from one that an ES module imports, and from the ES module itself.
 * 4. Resolve a missing file and a builtin: Node's own answers stand.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher and hooks run the program under Node's loader, and the program states what each call returned.
 * @evidence contracts/testing.md#independent-expectations The files of the fixture say which source each name means. A missing file has Node's documented error code.
 * @evidence contracts/testing.md#distinguishing-cases A stale script gives a wrong answer and an absent one an error, a list of folders finds the file in its last one, and each kind of module gets its `require` by another way.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: the program is a thread of this process, and its preload hides the hooks from `require.resolve`. The boundary cell of the oldest Node release runs one that has no such hooks.
 */
export async function test_ttsx_program_resolves_sources_where_node_asks_no_hook(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-no-hook-"));
  const compiler = new AuthoredCompiler(root);
  const write = (name: string, value: unknown): void => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  write("package.json", { name: "app", type: "commonjs" });
  write("tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2022" },
    include: ["src"],
  });
  // 1.
  write(
    "src/main.ts",
    `const path = require("node:path");
const { createRequire } = require("node:module");
const found = (ask) => {
  try {
    return path.relative(__dirname, ask()).split(path.sep).join("/");
  } catch (error) {
    return error.code;
  }
};
report({
  stale: found(() => require.resolve("./value.js")),
  alone: found(() => require.resolve("./only.js")),
  absolute: found(() => require.resolve(path.join(__dirname, "only.js"))),
  folders: found(() => require.resolve("./deep.js", { paths: [__dirname, path.join(__dirname, "folder")] })),
  created: found(() => createRequire(__filename).resolve("./only.js")),
  script: found(() => require("./script.cjs").only()),
  missing: found(() => require.resolve("./absent.js")),
  builtin: require.resolve("node:fs"),
});
import("./module.mjs").then(({ created, script }) =>
  report({ created: found(() => created), script: found(() => script) }),
);
`,
  );
  write("src/value.ts", 'export const value = "source";\n');
  write("src/value.js", 'exports.value = "stale";\n');
  write("src/only.ts", 'export const only = "source";\n');
  write("src/folder/deep.ts", 'export const deep = "source";\n');
  const script = 'exports.only = () => require.resolve("./only.js");\n';
  write("src/script.cjs", script);
  write("src/imported.cjs", script);
  write(
    "src/module.mts",
    `import { createRequire } from "node:module";
import imported from "./imported.cjs";
export const created = createRequire(import.meta.url).resolve("./only.js");
export const script = imported.only();
`,
  );

  let result: AuthoredProgram.IResult | undefined;
  const system = new AuthoredLauncherSystem(async (request) => {
    result = await AuthoredProgram.run(root, request, "", true);
    return { code: result.code };
  });
  compiler.settle();
  await compiler.run(() =>
    runTtsx(
      ["--cwd", root, "--binary", compiler.binary, "src/main.ts"],
      system,
    ),
  );
  if (result === undefined) throw new Error(system.printed.stderr);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.reports, [
    {
      // 2.
      stale: "value.ts",
      alone: "only.ts",
      absolute: "only.ts",
      folders: "folder/deep.ts",
      created: "only.ts",
      // 3.
      script: "only.ts",
      // 4.
      missing: "MODULE_NOT_FOUND",
      builtin: "node:fs",
    },
    { created: "only.ts", script: "only.ts" },
  ]);
}
