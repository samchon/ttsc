import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { type WatchInputChange } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  deliverWatchEvent,
  recordWatchers,
} from "../../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the watch waits for the declarations of an untyped import that no
 * diagnostic names, and asks the compiler for no other import.
 *
 * The compiler reports an untyped module only under `noImplicitAny`, never for
 * `import "name"`, and nothing at all for a source it does not check. The watch
 * followed diagnostics alone, so `@types/name` installed later started no build
 * (samchon/ttsc#2449).
 *
 * 1. Report builds without a diagnostic under options and sources that import
 *    silently, and under the nearest ones that do not: only the former ask. A
 *    member at another entry of the package answers nothing
 *    (samchon/ttsc#2517), and a comment can suppress the report
 *    (samchon/ttsc#2541). A source written right after a report starts a build
 *    as any edit does, and is read as it is then, since the report waits for no
 *    reading.
 * 2. Report an edit that adds no import: nothing is asked again. One that adds a
 *    silent import asks once. Changing its importer asks again (#3072).
 * 3. Install the declarations: their event starts one build.
 * 4. Report the declarations as a member: the import is answered and the places
 *    are given up.
 *
 * @evidence contracts/testing.md#behavioral-verification The production topology reads real sources and configs, and an authored event reaches it through a watcher it holds.
 * @evidence contracts/testing.md#independent-expectations TypeScript's documented options fix which imports are reported.
 * @evidence contracts/testing.md#distinguishing-cases Each silent case differs from a reported or answered one in one option, extension, comment, import form or member.
 * @evidence contracts/testing.md#execution-ownership In-process topologies over test-owned directories with recorded subscriptions; the compiler's answer is authored and no process starts.
 */
export async function test_watch_topology_asks_for_imports_no_diagnostic_names(): Promise<void> {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-silent-import-"),
  );
  const installed = path.join(base, "node_modules");
  const write = (location: string, text: string): string => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, text, "utf8");
    return location;
  };
  write(path.join(installed, "untyped", "index.js"), "module.exports = 1;\n");
  const typed = write(
    path.join(installed, "typed", "index.d.ts"),
    "export {};\n",
  );
  const scoped = write(
    path.join(installed, "@types", "scope__typed", "index.d.ts"),
    "export {};\n",
  );
  const runtime = write(
    path.join(installed, "typed", "jsx-runtime.d.ts"),
    "export {};\n",
  );
  const react = write(
    path.join(installed, "react", "jsx-runtime.d.ts"),
    "export {};\n",
  );
  // Each has one member, which its manifest makes the entry or does not.
  const entries = Object.entries({
    "by-condition": { exports: { import: { types: "./d/entry.d.mts" } } },
    "by-exports": {
      exports: { ".": ["./d/entry.mjs"], "./sub": null },
      main: "./other.js",
    },
    "by-main.js": { main: "d/entry" },
    "by-types": { main: "./other.js", types: "./d/entry.d.mts" },
    "by-typings": { main: "./other.js", typings: "./d/entry.d.mts" },
    "sub-exported": {
      exports: { ".": "./other.js", "./sub": "./d/entry.mjs" },
    },
    "sub-only": { main: "./other.js" },
  }).map(([name, manifest]) => {
    const folder = path.join(installed, name);
    write(path.join(folder, "package.json"), JSON.stringify(manifest));
    // An extensionless main can find .d.ts but never .d.mts (#3409).
    const member = name === "by-main.js" ? "entry.d.ts" : "entry.d.mts";
    return write(path.join(folder, "d", member), "export {};\n");
  });
  // Where the authored compiler looked, in a directory nothing else watches.
  const declarations = path.join(base, "shared", "untyped.d.ts");
  fs.mkdirSync(path.dirname(declarations));

  const open = (
    name: string,
    compilerOptions: object,
    file: string,
    text: string,
    passthrough?: string[],
  ) => {
    const root = path.join(base, name);
    const main = write(path.join(root, "src", file), text);
    const own = write(path.join(root, "src", "own.ts"), "export {};\n");
    const tsconfig = write(
      path.join(root, "tsconfig.json"),
      JSON.stringify({ compilerOptions, include: ["src"] }),
    );
    const recorder = recordWatchers(watchDirectoryThroughFsWatch);
    const changes: WatchInputChange[] = [];
    let asked = 0;
    const members = [main, own, typed, runtime, react, scoped, ...entries];
    const topology = new WatchTopology(
      { cwd: root, files: [], passthrough, projectRoot: root, tsconfig },
      {
        onError: (location, error) => {
          throw new Error(`watch error on ${location}`, { cause: error });
        },
        onInputChange: (change) => changes.push(change),
        onTopologyChange: () => undefined,
      },
      recorder.openDirectoryWatch,
      recorder.openFileWatch,
      fs.readdirSync,
      () => members,
      undefined,
      undefined,
      undefined,
      async () => {
        ++asked;
        return {
          files: members,
          places: [{ kind: "file" as const, path: declarations }],
        };
      },
    );
    const settled = async (): Promise<WatchInputChange[]> => {
      await topology.whenIdle();
      return changes.splice(0);
    };
    topology.refresh(false);
    return {
      asked: () => asked,
      main,
      members,
      own,
      recorder,
      report: async (): Promise<WatchInputChange[]> => {
        topology.refresh(true, members, undefined, Date.now() + 5_000);
        topology.followUnresolvedImports("");
        return settled();
      },
      settled,
      topology,
    };
  };

  // 1.
  const binding = 'import value from "untyped";\nexport { value };\n';
  const rows: [
    message: string,
    asked: boolean,
    compilerOptions: object,
    file: string,
    text: string,
    passthrough?: string[],
  ][] = [
    ["reported by default", false, {}, "main.ts", binding],
    ...["ignore", "expect-error", "nocheck"].map(
      (comment): (typeof rows)[number] => [
        `suppressed by @ts-${comment}`,
        true,
        {},
        "main.ts",
        `// @ts-${comment}\n${binding}`,
      ],
    ),
    ["not strict", true, { strict: false }, "main.ts", binding],
    ["implicit any", true, { noImplicitAny: false }, "main.ts", binding],
    [
      "implicit any reported although not strict",
      false,
      { noImplicitAny: true, strict: false },
      "main.ts",
      binding,
    ],
    ["unchecked", true, { noCheck: true }, "main.ts", binding],
    [
      "strict on the command line",
      false,
      { strict: false },
      "main.ts",
      binding,
      ["--strict"],
    ],
    ...["js", "cjs", "mjs", "jsx"].map((extension): (typeof rows)[number] => [
      `an unchecked .${extension} script`,
      true,
      { allowJs: true },
      `main.${extension}`,
      binding,
    ]),
    [
      "a checked script",
      false,
      { allowJs: true, checkJs: true },
      "main.js",
      binding,
    ],
    ...["ts", "mts", "css.ts"].map((extension): (typeof rows)[number] => [
      `an unchecked .d.${extension} declaration`,
      true,
      { skipLibCheck: true },
      `main.d.${extension}`,
      binding,
    ]),
    ["a checked declaration", false, {}, "main.d.ts", binding],
    ["an import for its effect", true, {}, "main.ts", 'import "untyped";\n'],
    [
      "a dynamic import with a comment",
      true,
      { strict: false },
      "main.ts",
      'export const value = import(/* chunk */ "untyped");\n',
    ],
    ...["by-exports/sub", "sub-exported", "sub-only"].map(
      (specifier): (typeof rows)[number] => [
        `an entry of ${specifier} no member answers`,
        true,
        {},
        "main.ts",
        `import "${specifier}";\n`,
      ],
    ),
    // One of these that asked would show beside the others.
    [
      "entries the members answer",
      false,
      {},
      "main.ts",
      [
        "by-condition",
        "by-exports",
        "by-main.js",
        "by-types",
        "by-typings",
        "sub-exported/sub",
        "sub-only/d/entry.mjs",
      ]
        .map((specifier) => `import "${specifier}";\n`)
        .join(""),
    ],
    [
      "a script outside the Program",
      true,
      { strict: false },
      "main.ts",
      'export * from "../../elsewhere/script.js";\n',
    ],
    [
      "an untyped JSX runtime",
      true,
      { jsx: "react-jsx", jsxImportSource: "untyped", strict: false },
      "main.tsx",
      "export const value = <a />;\n",
    ],
    [
      "a development JSX runtime beside the typed one",
      true,
      { jsx: "react-jsxdev", jsxImportSource: "typed", strict: false },
      "main.tsx",
      "export const value = <a />;\n",
    ],
    [
      "the default JSX runtime",
      false,
      { jsx: "react-jsx", strict: false },
      "main.tsx",
      "export const value = <a />;\n",
    ],
    [
      "imports the members answer",
      false,
      { jsx: "react-jsx", jsxImportSource: "typed", strict: false },
      "main.tsx",
      [
        'import "typed";',
        'import scoped from "@scope/typed";',
        'import * as fs from "node:fs";',
        'import own from "./own.js";',
        "export { fs, own, scoped };",
        "",
      ].join("\n"),
    ],
  ];
  for (const [index, [message, asked, ...row]] of rows.entries()) {
    const watch = open(`row-${index}`, ...row);
    try {
      assert.deepEqual(await watch.report(), [], message);
      assert.equal(watch.asked(), asked ? 1 : 0, message);
    } finally {
      watch.topology.close();
    }
  }

  // The build is reported once the call returns, so no source is read before.
  const later = open("later", { strict: false }, "main.ts", "export {};\n");
  try {
    later.topology.refresh(true, later.members, undefined, Date.now() + 5_000);
    later.topology.followUnresolvedImports("");
    write(later.main, binding);
    // The watchers just opened announce nothing older than themselves, so their
    // registration reads each member once more, after this turn, and reports it.
    assert.deepEqual(await later.settled(), [
      { kind: "compiler", path: later.main },
    ]);
    assert.equal(later.asked(), 1, "the sources are read after the report");
  } finally {
    later.topology.close();
  }

  // 2.
  const effect = 'import "untyped";\n';
  const origins = open("origins", {}, "nested/main.ts", effect);
  try {
    assert.deepEqual(await origins.report(), []);
    assert.equal(origins.asked(), 1);
    const update = async (file: string, value: string): Promise<void> => {
      write(file, value);
      deliverWatchEvent(origins.recorder.watchers, file, "change");
      assert.equal((await origins.settled()).length, 1);
      assert.deepEqual(await origins.report(), []);
    };
    await update(origins.own, effect);
    assert.equal(origins.asked(), 2, "a second importer needs its own lookup");
    await update(origins.main, "export {};\n");
    assert.equal(origins.asked(), 3, "the first importer left");
    await update(origins.own, `${effect}export const n = 1;\n`);
    assert.equal(origins.asked(), 3, "a body edit keeps the same lookup");
  } finally {
    origins.topology.close();
  }

  const watch = open(
    "edits",
    { strict: false },
    "main.ts",
    'import "typed";\n',
  );
  const edit = async (text: string): Promise<void> => {
    write(watch.main, text);
    deliverWatchEvent(watch.recorder.watchers, watch.main, "change");
    assert.equal((await watch.settled()).length, 1, "an edit builds");
    assert.deepEqual(await watch.report(), []);
  };
  try {
    assert.deepEqual(await watch.report(), []);
    assert.equal(watch.asked(), 0);
    await edit('import "typed";\nexport const one = 1;\n');
    assert.equal(watch.asked(), 0);
    await edit(binding);
    assert.equal(watch.asked(), 1);
    await edit(`${binding}export const two = 2;\n`);
    assert.equal(watch.asked(), 1, "the same imports ask nothing");
    await edit(`${binding}import "another";\n`);
    assert.equal(watch.asked(), 2, "one more import asks beside the first");
    await edit(binding);
    assert.equal(watch.asked(), 3, "one import less asks for the rest");

    // 3.
    write(declarations, "declare const value: 1;\nexport default value;\n");
    deliverWatchEvent(watch.recorder.watchers, declarations, "rename");
    assert.deepEqual(await watch.settled(), [
      { invalidate: true, kind: "compiler", path: declarations },
    ]);

    // 4.
    watch.members.push(
      write(
        path.join(installed, "@types", "untyped", "index.d.ts"),
        "export {};\n",
      ),
    );
    assert.deepEqual(await watch.report(), []);
    assert.equal(watch.asked(), 3, "a member answers the import");
    assert.ok(
      watch.recorder.watchers.every(
        ({ active, location }) =>
          !active || location !== path.dirname(declarations),
      ),
      "nothing is left to wait for",
    );
  } finally {
    watch.topology.close();
  }
}
