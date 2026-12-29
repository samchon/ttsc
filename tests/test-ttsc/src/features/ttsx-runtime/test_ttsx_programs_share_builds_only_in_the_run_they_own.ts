import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { isPathWithin } from "../../../../../packages/ttsc/src/plugin/internal/source/isPathWithin";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies where the processes of a run build what they load, when the project
 * offers no place for a cache and the run lies in system temp.
 *
 * Others write to that folder too. A program that trusted it without a look
 * would write into, or run from, a folder that became somebody's project. One
 * that never trusted it would build every dependency again in each process.
 *
 * 1. Run a program in a project whose cache folder is a file. It loads a source
 *    that the project of a package compiles and one that this project leaves
 *    out, and each once more.
 * 2. Run the program again in the same run, as a second process of it does.
 * 3. Run it again and let it turn the folder of the run into a project. It then
 *    loads the first source again and one that no process loaded before.
 *
 * @evidence contracts/testing.md#behavioral-verification The real launcher claims the folder, and the real hooks build, reuse and serve under Node's loader. The case reads the values the program got and the folders its compiler was sent to.
 * @evidence contracts/testing.md#independent-expectations The values are written in the sources, and the target comes from the package's own config. A `go.mod` marks a project by definition.
 * @evidence contracts/testing.md#distinguishing-cases A source of the project build and one built alone go through both lanes. A first process compiles, a second one compiles nothing, and a marked run compiles elsewhere.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: each process of the run is a thread that has ended when its result is read. The case removes the system cache of its project in finally.
 */
export async function test_ttsx_programs_share_builds_only_in_the_run_they_own(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-managed-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(
      at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  write("package.json", { name: "app", type: "module" });
  write("tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2022" },
    include: ["src"],
  });
  write(
    "src/main.ts",
    `import { writeFileSync } from "node:fs";
for (const name of JSON.parse(process.argv[2])) {
  if (name === "mark")
    writeFileSync(process.env.TTSX_RUNTIME_RUN_DIR + "/go.mod", "module marked");
  else {
    const { text, under } = await import("../node_modules/owned/" + name);
    report([name, text, under]);
  }
}
`,
  );
  write("node_modules/owned/package.json", { name: "owned", type: "module" });
  write("node_modules/owned/tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2020" },
    files: ["index.ts"],
  });
  for (const name of ["index", "extra", "later"])
    write(
      `node_modules/owned/${name}.ts`,
      `export const text = "${name}";\nexport const under = COMPILED_UNDER;\n`,
    );
  write("node_modules/.cache", "no directory");
  compiler.settle();
  const files = (): string[] =>
    fs.readdirSync(root, { encoding: "utf8", recursive: true }).sort();
  const before = files();

  const all = ["index.ts", "extra.ts", "index.ts?again", "extra.ts?again"];
  const results: AuthoredProgram.IResult[] = [];
  const hints: string[][] = [];
  let runDir = "";
  let cacheDir = "";
  try {
    const system = new AuthoredLauncherSystem(async (request) => {
      runDir = request.options.env!.TTSX_RUNTIME_RUN_DIR!;
      cacheDir = request.options.env!.TTSX_RUNTIME_CACHE_DIR!;
      for (const names of [
        all,
        all,
        ["index.ts", "mark", "index.ts?again", "later.ts"],
      ]) {
        results.push(
          await AuthoredProgram.run(root, {
            ...request,
            args: [...request.args, JSON.stringify(names)],
          }),
        );
        hints.push(
          ["dependency-compiles.txt", "dependency-projects.txt"].map((name) =>
            // A program that failed leaves none, and its error is told below.
            fs.existsSync(path.join(runDir, name))
              ? fs.readFileSync(path.join(runDir, name), "utf8")
              : "",
          ),
        );
      }
      return { code: results.at(-1)!.code };
    });
    const code = await compiler.run(() =>
      runTtsx(
        ["--cwd", root, "--binary", compiler.binary, "src/main.ts"],
        system,
      ),
    );
    assert.equal(results.length, 3, system.printed.stderr);
    assert.equal(code, 0);
    assert.deepEqual(
      results.map(({ error }) => error),
      [undefined, undefined, undefined],
    );
    assert.equal(isPathWithin(runDir, root), false);
    assert.equal(isPathWithin(runDir, cacheDir), true);

    const loaded = (name: string): unknown[] => [
      name,
      name.split(".")[0],
      ["es2020", null],
    ];
    /** The folders the compiler of a process was told to write to. */
    const places = ({ commands }: AuthoredProgram.IResult): string[] =>
      commands
        .filter((args) => args.includes("--listEmittedFiles"))
        .map((args) => AuthoredCompiler.parse(args).get("--outDir")!);
    const [first, second, third] = results as [
      AuthoredProgram.IResult,
      AuthoredProgram.IResult,
      AuthoredProgram.IResult,
    ];

    // 1. The project of the package compiles once and the other source alone.
    assert.deepEqual(first.reports, all.map(loaded));
    assert.equal(places(first).length, 2, JSON.stringify(first.commands));
    for (const place of places(first))
      assert.equal(isPathWithin(place, cacheDir), true, place);

    // 2. The second process takes both builds from the run.
    assert.deepEqual(second.reports, all.map(loaded));
    assert.deepEqual(places(second), []);

    // 3. No process may write there or run from there any more. The program
    // builds for itself, and what it built goes with it.
    assert.deepEqual(
      third.reports,
      ["index.ts", "index.ts?again", "later.ts"].map(loaded),
    );
    assert.equal(places(third).length, 2, JSON.stringify(third.commands));
    for (const place of places(third)) {
      assert.equal(isPathWithin(place, cacheDir), false, place);
      assert.equal(isPathWithin(place, root), false, place);
      assert.equal(fs.existsSync(place), false, place);
    }

    // One process asked for a compile, and each named the project it reached
    // while the folder was the run's.
    const project = `${at("node_modules/owned/tsconfig.json")}\n`;
    assert.deepEqual(hints, [
      [project, project],
      [project, project.repeat(2)],
      [project, project.repeat(3)],
    ]);
    // The launcher keeps a folder that became a project, and no process wrote
    // into the user's own.
    assert.equal(
      fs.readFileSync(path.join(runDir, "go.mod"), "utf8"),
      "module marked",
    );
    assert.deepEqual(files(), before);
  } finally {
    if (cacheDir !== "")
      for (const directory of [cacheDir, `${cacheDir}.lock`])
        fs.rmSync(directory, { force: true, recursive: true });
  }
}
