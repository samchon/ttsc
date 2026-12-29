import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies that a program pays for the project of its modules once, not once
 * per module.
 *
 * The runtime asks for every module which config owns it, what the config
 * references, which build serves it and what its package states. Each answer is
 * kept for the process. Without one of them a program still runs correctly, but
 * a large one starts slower with every module (samchon/ttsc#1747,
 * samchon/ttsc#1852, samchon/ttsc#2499).
 *
 * 1. Run a program without a cache. It loads two modules of one folder and two of
 *    a folder below it, all owned through a solution config.
 * 2. Require the first module to look for configs and manifests, to read the
 *    solution and to identify the compiler.
 * 3. Require the second one to only check the solution's metadata.
 * 4. Require the first module of the new folder to look into that folder, and the
 *    second one to add nothing again.
 * 5. Require one compile, and one listing of each config.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher and hooks serve the modules under Node's loader. The program records the synchronous file calls that each load makes in its own thread.
 * @evidence contracts/testing.md#independent-expectations The folders and configs of the fixture say which questions are new for a module. One about a folder that was answered before is not.
 * @evidence contracts/testing.md#distinguishing-cases A second module in the same folder separates each kept answer from a repeated question. A new folder has questions of its own, so a recorder that sees nothing fails. Without a cache no earlier process answers.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process starts, the recorder ends with the program's thread, and calls are counted instead of time.
 */
export async function test_ttsx_program_asks_about_a_project_once(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-asks-once-"));
  const compiler = new AuthoredCompiler(root);
  const write = (name: string, value: unknown): void => {
    const file = path.join(root, ...name.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  const compilerOptions = { module: "nodenext", target: "es2022" };
  write("package.json", { name: "app", type: "commonjs" });
  write("tsconfig.json", { compilerOptions, include: ["src"] });
  write("library/tsconfig.json", {
    files: [],
    references: [{ path: "./tsconfig.lib.json" }],
  });
  write("library/tsconfig.lib.json", { compilerOptions, include: ["src"] });
  const modules = ["first", "second", "deep/first", "deep/second"];
  for (const name of modules)
    write(`library/src/${name}.ts`, `export const name = "${name}";\n`);
  write(
    "src/main.ts",
    `const fs = require("node:fs");
let calls = [];
for (const name of ["existsSync", "lstatSync", "openSync", "readFileSync", "statSync"]) {
  const native = fs[name];
  fs[name] = function (file) {
    calls.push([name, String(file)]);
    return native.apply(this, arguments);
  };
}
for (const name of ${JSON.stringify(modules)}) {
  calls = [];
  const loaded = require("../library/src/" + name + ".ts").name;
  report([loaded, calls]);
}
`,
  );

  let result: AuthoredProgram.IResult | undefined;
  const system = new AuthoredLauncherSystem(async (request) => {
    result = await AuthoredProgram.run(root, request);
    return { code: result.code };
  });
  compiler.settle();
  await compiler.run(() =>
    runTtsx(
      ["--cwd", root, "--binary", compiler.binary, "--no-cache", "src/main.ts"],
      system,
    ),
  );
  if (result === undefined) throw new Error(system.printed.stderr);
  assert.equal(result.error, undefined);
  const reports = result.reports as [string, [string, string][]][];
  assert.deepEqual(
    reports.map(([name]) => name),
    modules,
  );
  // What each load asked about configs, manifests and the compiler.
  const [first, second, deepFirst, deepSecond] = reports.map(([, calls]) => {
    const asked = new Set<string>();
    for (const [name, file] of calls) {
      const place = path.relative(root, file).split(path.sep).join("/");
      const verb = /^(open|read)/.test(name) ? "read" : "stat";
      if (path.relative(compiler.binary, file) === "")
        asked.add(`${verb} compiler`);
      else if (
        /(^|\/)(package|tsconfig[^/]*)\.json$/.test(place) &&
        !/(^|\/)(\.\.|node_modules)\//.test(place)
      )
        asked.add(`${verb} ${place}`);
    }
    return asked;
  });

  for (const question of [
    "stat library/src/tsconfig.json",
    "stat library/src/package.json",
    "read library/tsconfig.json",
    "stat compiler",
  ])
    assert.ok(first!.has(question), `${question}: ${[...first!].join(", ")}`);
  assert.deepEqual([...second!], ["stat library/tsconfig.json"]);

  for (const question of [
    "stat library/src/deep/tsconfig.json",
    "stat library/src/deep/package.json",
  ])
    assert.ok(
      deepFirst!.has(question),
      `${question}: ${[...deepFirst!].join(", ")}`,
    );
  assert.deepEqual(
    [...deepFirst!].filter((question) => /^read|compiler$/.test(question)),
    [],
    "a new folder of a known project",
  );
  assert.deepEqual([...deepSecond!], ["stat library/tsconfig.json"]);

  assert.equal(
    result.commands.filter((args) => args.includes("--listEmittedFiles"))
      .length,
    1,
  );
  const listed = result.commands
    .filter((args) => args.includes("--showConfig"))
    .map((args) =>
      path
        .relative(root, args[args.indexOf("-p") + 1]!)
        .split(path.sep)
        .join("/"),
    )
    .sort();
  assert.deepEqual(listed, [
    "library/tsconfig.json",
    "library/tsconfig.lib.json",
  ]);
}
