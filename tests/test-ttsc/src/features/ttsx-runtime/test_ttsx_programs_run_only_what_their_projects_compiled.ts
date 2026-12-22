import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import { AuthoredProgram } from "../../internal/AuthoredProgram";

/**
 * Verifies that a running program gets each module from the project that owns
 * it, checked where it is the user's, and Node's own error where there is
 * none.
 *
 * The hooks decide this for every module a program loads, between Node's
 * resolver and the builds. A wrong decision runs a stale file, a neighbour's
 * output or unchecked code, and the run still succeeds (samchon/ttsc#2350).
 *
 * 1. Load a stale JavaScript twin, two spellings of one stem, files outside
 *    `include`, a file the program writes, a referenced project's file, a
 *    workspace package and installed sources in one ES module program. Take the
 *    exports of CommonJS modules through others, and the line of an error from
 *    each kind of owner.
 * 2. Load what does not exist, what does not compile, and what the compiler
 *    answers with no output or two.
 * 3. Edit the workspace package and run again, then run without a cache.
 * 4. Run a CommonJS program through a link, under other preloads and with a
 *    forwarded module kind, and a JavaScript program.
 *
 * @evidence contracts/testing.md#distinguishing-cases Every row names the text, the options or the error that only the right owner gives: a stale twin, a neighbour of the same stem, the entry project's options or a type strip would each print another value.
 * @evidence contracts/testing.md#independent-expectations Values and options are written in the sources and configs of the case, and error codes are Node's own.
 * @evidence contracts/testing.md#behavioral-verification The real launcher, hooks and builds run under Node's real module loader in a thread; the compiler alone is answered.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process starts, the runner removes the project, and each program thread has ended when its result is read.
 */
export async function test_ttsx_programs_run_only_what_their_projects_compiled(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-programs-"));
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const write = (name: string, value: unknown): void => {
    fs.mkdirSync(path.dirname(at(name)), { recursive: true });
    fs.writeFileSync(
      at(name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  };
  const launch = async (
    argv: readonly string[],
    nodeOptions?: string,
  ): Promise<
    AuthoredProgram.IResult & { compiled: number; requested: string[] }
  > => {
    let result: AuthoredProgram.IResult | undefined;
    let requested: string[] = [];
    const system = new AuthoredLauncherSystem(async (request) => {
      result = await AuthoredProgram.run(root, request, nodeOptions);
      // The run's folder goes when its program has ended. A JavaScript entry
      // has none.
      const compiles = path.join(
        request.options.env!.TTSX_RUNTIME_RUN_DIR ?? root,
        "dependency-compiles.txt",
      );
      if (fs.existsSync(compiles))
        requested = fs.readFileSync(compiles, "utf8").trim().split("\n");
      return { code: result.code };
    });
    compiler.settle();
    compiler.taken();
    const options = ["--cwd", root, "--binary", compiler.binary];
    const code = await compiler.run(() =>
      runTtsx([...options, ...argv], system),
    );
    if (result === undefined) throw new Error(system.printed.stderr);
    assert.equal(code, result.code, String(result.error));
    return {
      ...result,
      compiled: compiler
        .taken()
        .filter(({ args }) => args.includes("--listEmittedFiles")).length,
      requested,
    };
  };

  // 1. One ES module program loads every kind of module.
  write("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
  write("package.json", { name: "app", type: "module" });
  write("tsconfig.json", {
    compilerOptions: {
      module: "nodenext",
      outDir: "${configDir}/dist",
      strict: true,
      target: "es2022",
      typeRoots: ["${configDir}/types", "./more"],
    },
    include: ["src"],
  });
  write(
    "src/main.ts",
    `import { writeFileSync } from "node:fs";
import { value } from "./value.js";
report({ value, url: import.meta.url, under: COMPILED_UNDER });
for (const [name, text] of JSON.parse(process.argv[2])) {
  if (text) writeFileSync(new URL(name, import.meta.url), text);
  try {
    const loaded = Object.entries(await import(name));
    report([name, Object.fromEntries(loaded.filter(([key]) => /^[a-z]+$/.test(key) && key !== "default"))]);
  } catch (error) {
    report([name, error.code ?? error.message]);
  }
}
`,
  );
  write("src/value.ts", 'export const value = "source";\n');
  write("src/value.js", 'export const value = "stale";\n');
  write("src/twin.ts", 'export const twin = "ts";\n');
  write("src/twin.tsx", 'export const twin = "tsx";\n');
  // Node finds none of these under the name the program gives.
  for (const [file, text] of [
    ["esm.mts", "mts"],
    ["common.cts", "cts"],
    ["view.tsx", "view"],
    ["folder/index.ts", "index"],
    ["dotted.name.ts", "dotted"],
    ["both.ts", "file"],
    ["both/index.ts", "folder"],
    ["data.json.ts", "json"],
  ] as const)
    write(`src/${file}`, `export const found = "${text}";\n`);
  // A query is part of a module's name, whichever way its source is found.
  const named = 'export const name = import.meta.url.split("/").at(-1);\n';
  write("src/keyed.ts", named);
  write("src/twice.ts", named);
  write("src/twice.js", 'export const name = "stale";\n');
  write("tools/plain.ts", "export const under = COMPILED_UNDER;\n");
  // No build compiled this source, so Node's choice of the script stands.
  write("tools/side.ts", 'export const side = "source";\n');
  write("tools/side.js", 'export const side = "script";\n');
  const wrong = 'report("ran"); export const wrong: number = "text";\n';
  write("tools/wrong.ts", wrong);
  write("solution/tsconfig.json", {
    files: [],
    references: [{ path: "./tsconfig.nested.json" }],
  });
  write("solution/tsconfig.nested.json", {
    files: [],
    references: [{ path: "." }, { path: "./tsconfig.lib.json" }],
  });
  write("solution/tsconfig.lib.json", {
    compilerOptions: { module: "nodenext", target: "es2023" },
    include: ["lib"],
  });
  write("solution/lib/part.ts", "export const under = COMPILED_UNDER;\n");
  // The workspace package is CommonJS and the entry's project is not.
  write("packages/shared/package.json", {
    name: "shared",
    main: "./src/index.ts",
    types: "./src/index.ts",
  });
  write("packages/shared/tsconfig.json", {
    compilerOptions: { module: "commonjs", target: "es2021" },
    include: ["src"],
  });
  write(
    "packages/shared/src/index.ts",
    `import { inner } from "./inner";
export const shared = inner;
export const under = COMPILED_UNDER;
`,
  );
  write("packages/shared/src/inner.ts", "export const inner = 1;\n");
  write("packages/shared/src/inner.js", 'exports.inner = "stale";\n');
  fs.symlinkSync(at("packages/shared"), at("node_modules/shared"), "junction");
  // Installed sources are run, not checked.
  write("node_modules/raw/package.json", { name: "raw", main: "./index.ts" });
  write(
    "node_modules/raw/index.ts",
    'export const raw: number = "text";\nexport const under = COMPILED_UNDER;\n',
  );
  write("node_modules/owned/package.json", {
    name: "owned",
    type: "module",
    exports: "./index.ts",
  });
  write("node_modules/owned/tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2020" },
  });
  write(
    "node_modules/owned/index.ts",
    'export const owned: number = "text";\nexport const under = COMPILED_UNDER;\n',
  );
  // Its own option would withhold its output for the type it cannot find.
  write("node_modules/broken/package.json", {
    name: "broken",
    type: "module",
    exports: "./index.ts",
  });
  write("node_modules/broken/tsconfig.json", {
    compilerOptions: {
      module: "nodenext",
      noEmitOnError: true,
      target: "es2016",
    },
  });
  write(
    "node_modules/broken/index.ts",
    'import type { Absent } from "absent";\nexport const broken = "text";\nexport const under = COMPILED_UNDER;\n',
  );
  // Its own project does not select it, so it is compiled alone.
  write("node_modules/aside/package.json", {
    name: "aside",
    type: "module",
    exports: "./index.ts",
  });
  write("node_modules/aside/tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2017" },
    include: ["none"],
  });
  write(
    "node_modules/aside/index.ts",
    'export const aside: number = "text";\nexport const under = COMPILED_UNDER;\n',
  );
  // No config owns this one, so it is lowered alone.
  write("node_modules/loose/package.json", {
    name: "loose",
    type: "module",
    exports: "./index.ts",
  });
  write("node_modules/loose/index.ts", 'export const loose = "one";\n');
  // A compiler that gives nothing for such a source leaves it to Node, and one
  // that gives two outputs proves neither of them.
  for (const [name, count] of [
    ["bare", 0],
    ["split", 2],
  ] as const) {
    write(`node_modules/${name}/package.json`, {
      name,
      type: "module",
      exports: "./index.ts",
    });
    write(
      `node_modules/${name}/index.ts`,
      `// emits ${count} files\nexport const ${name}: number = 3;\n`,
    );
  }
  // An imported CommonJS module names its exports before it runs, also those it
  // takes from another module: of the entry's project as CommonJS and as an ES
  // module, of another project, of no project, and of JavaScript.
  write("node_modules/free/package.json", { name: "free", main: "./index.ts" });
  write("node_modules/free/index.ts", 'export const free = "one";\n');
  write("packages/shared/src/names.ts", 'export const first = "one";\n');
  write(
    "packages/shared/src/barrel.ts",
    'module.exports = require("./names");\n',
  );
  for (const [file, target] of [
    ["gate.cts", "./common.cjs"],
    ["turn.cts", "./esm.mjs"],
    ["free.cts", "free"],
    ["again.cjs", "./legacy.cjs"],
  ] as const)
    write(`src/${file}`, `module.exports = require("${target}");\n`);
  write("src/only.ts", 'export const only = "source";\n');
  write(
    "src/legacy.cjs",
    'exports.cached = typeof require.cache;\nexports.only = require("./only").only;\n',
  );
  // The look ahead for names leaves a failure to the statement that meets it.
  write(
    "src/late.cts",
    'report("reached");\nmodule.exports = require("../tools/wrong.ts");\n',
  );
  // The authored compiler maps all it writes to the first line of the source,
  // which holds no code here. A map names its source from the folder of the
  // output, which is not the folder the program runs the module from.
  const line = `// one
// two
const frame = /at (?:.*\\()?(.+):(\\d+):\\d+\\)?$/m.exec(new Error().stack);
export const file = frame[1];
export const line = Number(frame[2]);
`;
  const lines = ["src", "tools", "packages/shared/src", "node_modules/loose"];
  for (const folder of lines) write(`${folder}/line.ts`, line);
  // This project selects nothing, so it has no output of its own.
  write("empty/tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2018" },
    include: ["none"],
  });
  write("empty/main.ts", "export const under = COMPILED_UNDER;\n");
  // The config that names this file alone is kept below its dependencies.
  fs.mkdirSync(at("empty/node_modules"));
  const lowered = ({ commands }: AuthoredProgram.IResult): number =>
    commands.filter((args) => args[0] === at("node_modules/loose/index.ts"))
      .length;
  // What `new URL(name, import.meta.url)` gives to an import or a worker.
  const url = (name: string): string => pathToFileURL(at(name)).href;
  const escaped = `${new URL(url("src")).pathname}/es%6D.mjs`;
  const names = [
    ["./es%6D.mjs"],
    [escaped],
    [`${url("src/esm.mjs")}?url`],
    [url("src/folder")],
    [url("src/absent.js")],
    ["./a%2Fb.js"],
    ["./keyed.js?again"],
    ["./twice.js?again"],
    ["./both"],
    ["./data.json"],
    ["./value"],
    ["./value.js"],
    ["./twin.ts"],
    ["./twin.tsx"],
    ["./esm.mjs"],
    ["./esm.mjs?again"],
    ["./common.cjs"],
    ["./view.jsx"],
    ["./folder"],
    ["./dotted.name"],
    ["../tools/plain"],
    ["../tools/side.js"],
    ["../tools/made.ts", 'export const made = "first";\n'],
    ["../tools/made.ts?again", 'export const made = "second";\n'],
    ["../tools/made.ts?wrong", wrong],
    ["../tools/wrong.ts"],
    ["../solution/lib/part.ts"],
    ["shared"],
    ["raw"],
    ["owned"],
    ["broken"],
    ["aside"],
    ["loose"],
    ["bare"],
    ["split"],
    ["../packages/shared/src/barrel.ts"],
    ["./gate.cjs"],
    ["./turn.cjs"],
    ["./free.cjs"],
    ["./legacy.cjs"],
    ["./again.cjs"],
    ["./late.cjs"],
    ...lines.map((folder) => [`../${folder}/line.ts`]),
    ["../empty/main.ts"],
    ["absent-package"],
    ["./absent"],
    ["./absent.js"],
    ["./absent.ts"],
  ];
  const first = await launch(["src/main.ts", JSON.stringify(names)]);
  const refused = (file: string): string =>
    [
      `ttsx: root check failed for ${at(file)}`,
      `${file}(1,29): error TS2322: Type 'string' is not assignable to type 'number'.`,
      "",
    ].join("\n");
  const expected = [
    {
      value: "source",
      url: pathToFileURL(at("src/main.ts")).href,
      under: ["es2022", true],
    },
    ["./es%6D.mjs", { found: "mts" }],
    [escaped, { found: "mts" }],
    [`${url("src/esm.mjs")}?url`, { found: "mts" }],
    [url("src/folder"), { found: "index" }],
    [url("src/absent.js"), "ERR_MODULE_NOT_FOUND"],
    ["./a%2Fb.js", "ERR_INVALID_MODULE_SPECIFIER"],
    ["./keyed.js?again", { name: "keyed.ts?again" }],
    ["./twice.js?again", { name: "twice.ts?again" }],
    ["./both", { found: "file" }],
    ["./data.json", "ERR_MODULE_NOT_FOUND"],
    ["./value", { value: "source" }],
    ["./value.js", { value: "source" }],
    ["./twin.ts", { twin: "ts" }],
    ["./twin.tsx", { twin: "tsx" }],
    ["./esm.mjs", { found: "mts" }],
    ["./esm.mjs?again", { found: "mts" }],
    ["./common.cjs", { found: "cts" }],
    ["./view.jsx", { found: "view" }],
    ["./folder", { found: "index" }],
    ["./dotted.name", { found: "dotted" }],
    ["../tools/plain", { under: ["es2022", true] }],
    ["../tools/side.js", { side: "script" }],
    ["../tools/made.ts", { made: "first" }],
    ["../tools/made.ts?again", { made: "second" }],
    ["../tools/made.ts?wrong", refused("tools/made.ts")],
    ["../tools/wrong.ts", refused("tools/wrong.ts")],
    ["../solution/lib/part.ts", { under: ["es2023", null] }],
    ["shared", { shared: 1, under: ["es2021", null] }],
    ["raw", { raw: "text", under: ["es2022", null] }],
    ["owned", { owned: "text", under: ["es2020", null] }],
    ["broken", { broken: "text", under: ["es2016", null] }],
    ["aside", { aside: "text", under: ["es2017", null] }],
    ["loose", { loose: "one" }],
    ["bare", { bare: 3 }],
    [
      "split",
      `ttsx: isolated emit of ${at("node_modules/split/index.ts")} produced 2 executable outputs; single-input ownership cannot be established`,
    ],
    ["../packages/shared/src/barrel.ts", { first: "one" }],
    ["./gate.cjs", { found: "cts" }],
    ["./turn.cjs", { found: "mts" }],
    ["./free.cjs", { free: "one" }],
    ["./legacy.cjs", { cached: "object", only: "source" }],
    ["./again.cjs", { cached: "object", only: "source" }],
    "reached",
    ["./late.cjs", refused("tools/wrong.ts")],
    ...lines.map((folder) => [
      `../${folder}/line.ts`,
      { file: at(`${folder}/line.ts`), line: 1 },
    ]),
    ["../empty/main.ts", { under: ["es2018", null] }],
    ["absent-package", "ERR_MODULE_NOT_FOUND"],
    ["./absent", "ERR_MODULE_NOT_FOUND"],
    ["./absent.js", "ERR_MODULE_NOT_FOUND"],
    ["./absent.ts", "ERR_MODULE_NOT_FOUND"],
  ];
  assert.equal(first.error, undefined);
  assert.deepEqual(first.reports, expected);
  assert.equal(first.compiled, 1);
  assert.equal(lowered(first), 1);
  // The project itself gave that output, not a second compile of the file.
  assert.equal(
    first.commands.filter(
      (args) =>
        args.includes("--listEmittedFiles") &&
        args.some((arg) => arg.startsWith(at("node_modules/owned"))),
    ).length,
    1,
  );
  // A file outside `include` is compiled by a config kept elsewhere, where the
  // paths of the project's own config must still lead to the project.
  const configs = at("node_modules/.cache/ttsc/ttsx-configs");
  const kept = fs
    .readdirSync(configs)
    .filter((name) => name.endsWith(".tsconfig.json"))
    .map(
      (name) =>
        JSON.parse(fs.readFileSync(path.join(configs, name), "utf8")) as {
          compilerOptions: { typeRoots: string[] };
        },
    );
  assert.notEqual(kept.length, 0);
  for (const { compilerOptions } of kept)
    assert.deepEqual(
      compilerOptions.typeRoots.map((root) => path.resolve(root)),
      [at("types"), at("more")],
    );
  assert.equal(fs.existsSync(at("dist")), false, "a run writes no outDir");

  // 3. An edited package is compiled again, and nothing else of the program.
  write("packages/shared/src/inner.ts", "export const inner = 2;\n");
  fs.rmSync(at("tools/made.ts"));
  const later = ["shared", "owned", "../solution/lib/part.ts", "loose"];
  const second = await launch([
    "src/main.ts",
    JSON.stringify(later.map((name) => [name])),
  ]);
  assert.deepEqual(second.reports, [
    expected[0],
    ["shared", { shared: 2, under: ["es2021", null] }],
    ["owned", { owned: "text", under: ["es2020", null] }],
    ["../solution/lib/part.ts", { under: ["es2023", null] }],
    ["loose", { loose: "one" }],
  ]);
  assert.equal(second.compiled, 0);
  assert.equal(lowered(second), 0, "a lowered file outlives its run");
  assert.equal(
    second.commands.filter((args) => args.includes("--listEmittedFiles"))
      .length,
    1,
    JSON.stringify(second.commands),
  );
  // The solution's root lists outlive the run too (samchon/ttsc#2455).
  const listed = ({ commands }: AuthoredProgram.IResult): number =>
    commands.filter((args) => args.includes("--showConfig")).length;
  assert.notEqual(listed(first), 0);
  assert.equal(listed(second), 0);
  // The program tells the launcher what it compiles, and the next run which
  // projects it reached.
  const projects = [
    "node_modules/owned/tsconfig.json",
    "packages/shared/tsconfig.json",
    "solution/tsconfig.lib.json",
  ].map(at);
  assert.deepEqual(second.requested, projects.slice(1, 2));
  const store = at("node_modules/.cache/ttsc/runtime-builds");
  assert.deepEqual(
    fs
      .readdirSync(store)
      .filter((name) => name.endsWith(".dependencies.json"))
      .map((name) => fs.readFileSync(path.join(store, name), "utf8")),
    [JSON.stringify(projects)],
  );

  // A run without a cache takes nothing from the store and leaves nothing. Each
  // project compiles once: one that withheld its output for an error would have
  // its file compiled again alone.
  const stored = fs.readdirSync(store).sort();
  const uncached = await launch([
    "--no-cache",
    "src/main.ts",
    '[["owned"],["broken"],["../solution/lib/part.ts"]]',
  ]);
  assert.deepEqual(uncached.reports, [
    expected[0],
    ["owned", { owned: "text", under: ["es2020", null] }],
    ["broken", { broken: "text", under: ["es2016", null] }],
    ["../solution/lib/part.ts", { under: ["es2023", null] }],
  ]);
  assert.equal(uncached.compiled, 1);
  assert.notEqual(listed(uncached), 0);
  assert.equal(
    uncached.commands.filter((args) => args.includes("--listEmittedFiles"))
      .length,
    3,
  );
  assert.deepEqual(fs.readdirSync(store).sort(), stored);

  // An edited source is lowered again. One saved while it is lowered runs once
  // and is not kept under the text it had before. Nor does a compiler replaced
  // during a build, which the second run adds, answer for the earlier one.
  const installed = fs.readFileSync(compiler.binary);
  write(
    "node_modules/owned/index.ts",
    '// upgraded meanwhile\nexport const owned = "text";\n',
  );
  for (const names of [["loose"], ["loose", "owned"]]) {
    write(
      "node_modules/loose/index.ts",
      '// saved meanwhile: export const loose = "newer";\nexport const loose = "older";\n',
    );
    const moved = await launch([
      "src/main.ts",
      JSON.stringify(names.map((name) => [name])),
    ]);
    assert.deepEqual(
      moved.reports,
      [
        expected[0],
        ["loose", { loose: "newer" }],
        [
          "owned",
          `ttsx: compiler changed while building ${at("node_modules/owned/tsconfig.json")}; the runtime generation was not published`,
        ],
      ].slice(0, 1 + names.length),
    );
    assert.equal(lowered(moved), 1);
  }
  fs.writeFileSync(compiler.binary, installed);

  // A project owns what its `files` name, also outside its own folder. The
  // compiler emits an imported workspace package with it, which still runs under
  // the options of its own project.
  write("config/tsconfig.json", {
    compilerOptions: { module: "nodenext", target: "es2019" },
    files: ["../place/main.ts"],
  });
  write(
    "place/main.ts",
    'import { near } from "./near.js";\nimport { under } from "shared";\nreport([near, COMPILED_UNDER, under]);\n',
  );
  write("place/near.ts", 'export const near = "source";\n');
  write("place/near.js", 'export const near = "stale";\n');
  const outside = await launch(["-P", "config/tsconfig.json", "place/main.ts"]);
  assert.deepEqual(outside.reports, [
    ["source", ["es2019", null], ["es2021", null]],
  ]);
  assert.equal(outside.compiled, 1);

  // 4. A CommonJS entry is the main module of its program. Its format comes
  // from the package the link leads to. A `require` reads `%75` as text, and
  // `#` too (samchon/ttsc#2758).
  const unnamed = ["absent-package", "./absent", "./absent.js", "./val%75e"];
  const main = `const path = require("node:path");
const attempt = (name) => {
  try {
    return require(name);
  } catch (error) {
    return [error.code, error.message.split("\\n")[0]];
  }
};
report({
  main: require.main === module,
  file: __filename,
  argv: process.argv.slice(1),
  cached: typeof require.cache[__filename],
  value: require("./value").value,
  resolved: path.basename(require.resolve("./value.js")),
  plain: require("./plain.cjs").parent,
  sharp: ["./c#", path.join(__dirname, "c#.js")].map((name) => require(name).name),
  missing: ${JSON.stringify(unnamed)}.map(attempt),
});
if (process.argv[2] === "remapped")
  report([require("node:sqlite").source, require("node:custom").source]);
process.exitCode = 7;
`;
  for (const [name, type] of [
    ["common", "commonjs"],
    ["forced", "module"],
  ] as const) {
    write(`${name}/package.json`, { name, type });
    write(`${name}/tsconfig.json`, {
      compilerOptions: { module: "nodenext" },
      include: ["src"],
    });
    write(`${name}/src/main.ts`, main);
    write(`${name}/src/value.ts`, 'export const value = "source";\n');
    write(`${name}/src/value.js`, 'exports.value = "stale";\n');
    write(`${name}/src/c.ts`, 'export const name = "c";\n');
    write(`${name}/src/c#.ts`, 'export const name = "c#";\n');
    // A module that asks its `require` for nothing but modules keeps Node's.
    write(
      `${name}/src/plain.cjs`,
      'exports.parent = require("./leaf.cjs") === module;\n',
    );
    write(`${name}/src/leaf.cjs`, "module.exports = module.parent;\n");
  }
  const identity = (name: string, argv: readonly string[]) => ({
    main: true,
    file: at(`${name}/src/main.ts`),
    argv,
    cached: "object",
    value: "source",
    resolved: "value.ts",
    plain: true,
    sharp: ["c#", "c#"],
    missing: unnamed.map((missing) => [
      "MODULE_NOT_FOUND",
      `Cannot find module '${missing}'`,
    ]),
  });
  write("linked/package.json", { type: "module" });
  fs.symlinkSync(at("common"), at("linked/app"), "junction");
  write(
    "remap.cjs",
    `require("node:module").registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "node:sqlite"
      ? { format: "commonjs", shortCircuit: true, url: "custom:sqlite" }
      : specifier === "node:custom"
        ? { format: "commonjs", shortCircuit: true, url: "custom" }
        : next(specifier, context),
  load: (url, context, next) =>
    url.startsWith("custom")
      ? { format: "commonjs", shortCircuit: true, source: "exports.source = " + JSON.stringify(url) }
      : next(url, context),
});
`,
  );
  const linked = await launch(
    ["linked/app/src/main.ts", "remapped", "--flag"],
    `--require ${JSON.stringify(at("remap.cjs"))}`,
  );
  assert.equal(linked.error, undefined);
  assert.deepEqual(linked.reports, [
    identity("common", [at("linked/app/src/main.ts"), "remapped", "--flag"]),
    ["custom:sqlite", "custom"],
  ]);
  assert.equal(linked.code, 7);

  // An `--import` preload makes Node open the entry by its ESM loader.
  write("forced/module.rsp", "--module\ncommonjs\n");
  const forced = await launch(
    [`@${at("forced/module.rsp")}`, "forced/src/main.ts"],
    "--import data:text/javascript,",
  );
  assert.equal(forced.error, undefined);
  assert.deepEqual(forced.reports, [
    identity("forced", [at("forced/src/main.ts")]),
  ]);
  assert.equal(forced.code, 7);

  // A JavaScript entry reaches its TypeScript through the registered runtime.
  // No compiler checked its own imports, so Node's choice of a twin stands. A
  // project with dependencies of its own keeps the config of a file outside
  // `include` below them.
  fs.mkdirSync(at("common/node_modules"));
  write("common/src/only.ts", 'export const only = "source";\n');
  write(
    "common/bin.js",
    `report([require.main === module, process.argv.slice(2), require("./src/value").value, require("./src/only").only]);
try {
  require("./wrong.ts");
} catch (error) {
  report(error.message);
}
throw new TypeError("the program failed");
`,
  );
  write("common/wrong.ts", wrong);
  const script = await launch(["common/bin.js", "--flag"]);
  assert.deepEqual(script.reports, [
    [true, ["--flag"], "stale", "source"],
    [
      `ttsx: entry check failed for ${at("common/wrong.ts")}`,
      "wrong.ts(1,29): error TS2322: Type 'string' is not assignable to type 'number'.",
      "",
    ].join("\n"),
  ]);
  assert.equal(script.code, 1);
  assert.equal(script.error?.name, "TypeError");
  assert.equal(script.error?.message, "the program failed");
}
