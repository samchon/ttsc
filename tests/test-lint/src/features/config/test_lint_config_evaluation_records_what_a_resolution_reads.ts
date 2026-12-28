import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describeLintPlugin } from "../../../../../packages/lint/src/createTtscPlugin";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { LintConfigCase } from "../internal/LintConfigCase";

/**
 * Verifies that a config evaluation records what its module resolutions read,
 * and nothing beside it.
 *
 * A name that is missing from the record lets a stale config stand, and a
 * directory that counts whole evaluates the config again for a log file
 * (samchon/ttsc#1955, samchon/ttsc#2146). Node resolves a `#` import and a
 * package's own name through the importer's package scope, a legacy `main`
 * outside its package, conditional and wildcard `exports`, and a linked package
 * by its target. Windows PowerShell 5 starts a manifest with a byte order mark.
 * A config that catches a failed request depends on the places where that
 * search found nothing.
 *
 * 1. Evaluate one authored tree per kind of resolution in this process.
 * 2. Supply the result to the factory, which keeps it while its records hold.
 * 3. Change every entry that no resolver reads. Require no other evaluation.
 * 4. Change one entry at a time that a resolver reads or probes, and undo it.
 *    Require another evaluation for each.
 *
 * @evidence contracts/testing.md#behavioral-verification The evaluation the loader processes run evaluates real modules, and the factory's own freshness check judges its records after each file system change.
 * @evidence contracts/testing.md#independent-expectations Node's PACKAGE_IMPORTS_RESOLVE, PACKAGE_SELF_RESOLVE, PACKAGE_EXPORTS_RESOLVE and LOAD_AS_DIRECTORY define which entries decide each authored request.
 * @evidence contracts/testing.md#distinguishing-cases Every directory holds an unread file and an entry that would win. A created, an edited and a retargeted entry are separate, as are a watched module and an installed one.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process over trees of its own and starts nothing.
 */
export async function test_lint_config_evaluation_records_what_a_resolution_reads(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const [name, tree] of [
    ["a package scope", judgeScope],
    ["a main outside its package", judgeOuterMains],
    ["a legacy main", judgeLegacyMains],
    ["exports", judgeExports],
    ["a linked package", judgeLink],
    ["a caught request", judgeCaughtRequests],
    ["an input that moves", judgeMovingInput],
    ["the encoding", judgeEncoding],
  ] as const)
    await failures.rowAsync(name, () => tree(failures));
  failures.throwIfFailed("Resolutions were recorded wrongly.");
}

const exported = (value: string): string =>
  `module.exports = { source: ${JSON.stringify(value)} };\n`;

/** A package scope settles `#` imports and the package's own name. */
async function judgeScope(failures: TestFailureLedger): Promise<void> {
  const manifest = (directory: string) =>
    JSON.stringify({
      name: "shared",
      imports: {
        "#cfg/*": { import: "./esm/*.mjs", require: `./${directory}/*.cjs` },
        "#*": "./unused/*.cjs",
        "#dep": "dep",
      },
      exports: { ".": "./index.cjs", "./self": "./self.cjs" },
    });
  const scope = LintConfigCase.tree({
    "first/entry.txt": "",
    "workspace/project/package.json": "{}\n",
    "workspace/project/lint.config.cjs":
      'module.exports = require("../shared/index.cjs");\n',
    "workspace/shared/package.json": manifest("cfg"),
    "workspace/shared/index.cjs": [
      'const { source } = require("#cfg/rules");',
      'require("#dep");',
      'require("shared/self");',
      "module.exports = { plugins: { demo: { source } } };",
    ].join("\n"),
    "workspace/shared/self.cjs": "module.exports = {};\n",
    "workspace/shared/alt/rules.cjs": exported("unused"),
    "workspace/shared/node_modules/dep/package.json": '{"name":"dep"}\n',
    "workspace/shared/node_modules/dep/index.js": 'require("./inner.js");\n',
    "workspace/shared/node_modules/dep/inner.js": "module.exports = {};\n",
  });
  fs.mkdirSync(path.join(scope, "workspace/shared/cfg"));
  fs.writeFileSync(
    path.join(scope, "workspace/shared/cfg/rules.cjs"),
    exported(path.join(scope, "first")),
  );
  const scoped = await judge(
    failures,
    path.join(scope, "workspace/project/lint.config.cjs"),
    [{ namespace: "demo", source: path.join(scope, "first") }],
    {
      unread: [
        create(scope, "workspace/unrelated.txt"),
        create(scope, "workspace/project/unrelated.txt"),
        create(scope, "workspace/shared/unrelated.txt"),
        create(scope, "workspace/shared/cfg/unrelated.cjs"),
        create(scope, "workspace/shared/node_modules/unrelated/index.js"),
      ],
      read: [
        edit(scope, "workspace/shared/package.json", manifest("alt")),
        edit(scope, "workspace/shared/cfg/rules.cjs", exported("elsewhere")),
        edit(scope, "workspace/shared/node_modules/dep/index.js", "// v2\n"),
        edit(
          scope,
          "workspace/shared/node_modules/dep/package.json",
          '{"name":"dep","main":"other.js"}',
        ),
        edit(scope, "workspace/shared/self.cjs", "module.exports = 2;\n"),
        create(scope, "workspace/shared/index.js"),
        create(scope, "workspace/shared/cfg/rules.ts"),
        // A nearer manifest can give a module another format.
        create(scope, "workspace/shared/cfg/package.json"),
      ],
    },
  );
  const recorded = (relative: string) =>
    scoped.dependencies!.filter(
      (dependency) => dependency.path === path.join(scope, relative),
    );
  for (const [relative, watched] of [
    ["index.cjs", "watch"],
    ["cfg/rules.cjs", "watch"],
    ["node_modules/dep/index.js", "cache"],
    ["node_modules/dep/inner.js", "cache"],
  ] as const)
    assert.equal(
      recorded(`workspace/shared/${relative}`).find(
        (dependency) => dependency.kind === "file",
      )?.scope,
      watched,
      relative,
    );
  for (const dependency of scoped.dependencies!)
    if (dependency.kind === "directory")
      assert.ok(
        ["project", "shared"].some((name) =>
          `${dependency.path}${path.sep}`.startsWith(
            path.join(scope, "workspace", name) + path.sep,
          ),
        ),
        `a directory above the package scope was recorded: ${dependency.path}`,
      );
}

/**
 * A marked manifest names a `main` outside its package that does not exist yet,
 * so Node falls back to `index.js`. An absolute one leads to the root of the
 * volume, whose listing no evaluation may read.
 */
async function judgeOuterMains(failures: TestFailureLedger): Promise<void> {
  const marked = LintConfigCase.tree({
    "first/entry.txt": "",
    "project/package.json": "{}\n",
    "project/lint.config.cjs":
      'module.exports = { plugins: { root: require("contributor"), sub: require("contributor/sub"), rooted: require("rooted") } };\n',
    "project/node_modules/rooted/package.json":
      '{"main":"/ttsc-absent/entry.cjs"}\n',
    "project/node_modules/contributor/package.json":
      '\uFEFF{"main":"../../vendor/root/entry.cjs"}\n',
    "project/node_modules/contributor/sub/package.json":
      '\uFEFF{"main":"../../../vendor/sub/entry.cjs"}\n',
    "project/vendor/root/readme.txt": "",
    "project/vendor/sub/readme.txt": "",
  });
  for (const directory of ["contributor", "contributor/sub", "rooted"])
    fs.writeFileSync(
      path.join(marked, "project/node_modules", directory, "index.js"),
      exported(path.join(marked, "first")),
    );
  const fallen = await judge(
    failures,
    path.join(marked, "project/lint.config.cjs"),
    ["root", "sub", "rooted"].map((namespace) => ({
      namespace,
      source: path.join(marked, "first"),
    })),
    {
      unread: [
        create(marked, "project/vendor/unrelated.cjs"),
        create(marked, "project/vendor/root/unrelated.cjs"),
      ],
      read: [
        create(marked, "project/vendor/root/entry.cjs"),
        create(marked, "project/vendor/sub/entry.cjs"),
      ],
    },
  );
  const volume = path.parse(marked).root;
  assert.deepEqual(
    fallen
      .dependencies!.filter(
        (dependency) =>
          dependency.path === volume ||
          dependency.path === path.join(volume, "ttsc-absent"),
      )
      .map(({ digest, kind, path }) => ({ digest, kind, path })),
    [
      {
        digest: LintConfigCase.sha256("missing\0"),
        kind: "entry",
        path: path.join(volume, "ttsc-absent"),
      },
    ],
  );
}

/**
 * A nearer package without an entry is passed over until it gets one. A
 * relative request names a directory, whose `main` does not exist yet. An
 * absolute request, which starts with a drive on Windows, probes its own path.
 * A `main` may leave out its extension or name a directory; the package's own
 * index has no say while that `main` leads somewhere.
 */
async function judgeLegacyMains(failures: TestFailureLedger): Promise<void> {
  const mains = {
    script: ["./lib/entry", "lib/entry.js"],
    data: ["./data", "data.json"],
    folder: ["./folder", "folder/index.js"],
    records: ["./records", "records/index.json"],
  };
  const legacy = LintConfigCase.tree({
    "first/entry.txt": "",
    "project/package.json": "{}\n",
    "project/nested/lint.config.cjs": `module.exports = { plugins: { near: require("near"), local: require("./helper"), bare: require("./bare"), absolute: require(__dirname + "/absolute/index"), ${Object.keys(
      mains,
    )
      .map((name) => `${name}: require("${name}")`)
      .join(", ")} } };\n`,
    "project/nested/helper/package.json": '{"main":"./main.cjs"}\n',
    "project/nested/bare/package.json": '{"main":"./entry"}\n',
    ...Object.fromEntries(
      Object.entries(mains).map(([name, [main]]) => [
        `project/node_modules/${name}/package.json`,
        JSON.stringify({ name, main }),
      ]),
    ),
  });
  for (const [name, [, file]] of Object.entries(mains)) {
    const location = path.join(legacy, "project/node_modules", name, file!);
    const source = path.join(legacy, "first");
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(
      location,
      file!.endsWith(".json") ? JSON.stringify({ source }) : exported(source),
    );
  }
  for (const directory of [
    "node_modules/near",
    "nested/helper",
    "nested/bare",
    "nested/absolute",
  ]) {
    fs.mkdirSync(path.join(legacy, "project", directory), { recursive: true });
    fs.writeFileSync(
      path.join(legacy, "project", directory, "index.js"),
      exported(path.join(legacy, "first")),
    );
  }
  fs.mkdirSync(path.join(legacy, "project/nested/node_modules/near"), {
    recursive: true,
  });
  await judge(
    failures,
    path.join(legacy, "project/nested/lint.config.cjs"),
    ["near", "local", "bare", "absolute", ...Object.keys(mains)].map(
      (namespace) => ({
        namespace,
        source: path.join(legacy, "first"),
      }),
    ),
    {
      unread: [
        create(legacy, "project/nested/helper/unrelated.cjs"),
        create(legacy, "project/nested/node_modules/far/index.js"),
        ...Object.keys(mains).map((name) =>
          create(legacy, `project/node_modules/${name}/index.js`),
        ),
      ],
      read: [
        ...[".js", ".json", ".node"].map((extension) =>
          create(legacy, `project/nested/node_modules/near/index${extension}`),
        ),
        // Outside an installation a TypeScript source or declaration answers for
        // the name as well.
        ...[
          "",
          ".js",
          ".json",
          ".node",
          ".ts",
          ".tsx",
          ".mts",
          ".cts",
          ".d.ts",
          ".d.mts",
          ".d.cts",
          ".jsx",
          ".mjs",
          ".cjs",
        ].map((extension) =>
          create(legacy, `project/nested/bare/entry${extension}`),
        ),
        create(legacy, "project/nested/node_modules/near/package.json"),
        create(legacy, "project/nested/absolute/index"),
        create(legacy, "project/nested/helper.js"),
        create(legacy, "project/nested/helper/main.cjs"),
        edit(legacy, "project/nested/helper/package.json", "{}\n"),
      ],
    },
  );
}

/**
 * Conditions, the longest wildcard and the first valid item of a list select
 * the target of a scoped package's exports. Each target passes a link of its
 * own inside the package, so a target the evaluation misjudges goes unseen when
 * that link moves.
 */
async function judgeExports(failures: TestFailureLedger): Promise<void> {
  const selected = {
    listed: "@scope/pack/feature/one",
    later: "@scope/pack/feature/deep/one",
    earlier: "@scope/pack/plain/deep/one",
    // A key may continue after its wildcard, for exports and for imports.
    bare: "@scope/pack/suffix/other",
    trailed: "@scope/pack/suffix/one.js",
    own_bare: "#local/other",
    own_trailed: "#local/one.js",
    // `default` always holds, a target is a URL, and a list goes on after a
    // target that leaves the package or enters an installation.
    fallback: "@scope/pack/conditional",
    spaced: "@scope/pack/escaped",
    outside: "@scope/pack/outside",
    nested: "@scope/pack/nested",
    // A manifest without subpaths exports its root alone.
    text: "@scope/text",
    list: "@scope/list",
    conditions: "@scope/conditions",
  };
  const exports = LintConfigCase.tree({
    "first/entry.txt": "",
    "project/package.json": JSON.stringify({
      imports: {
        "#local/*": "./own-bare/*.cjs",
        "#local/*.js": "./own-trailed/*.cjs",
      },
    }),
    "project/nested/lint.config.cjs": `module.exports = { plugins: { ${Object.entries(
      selected,
    )
      .map(([name, request]) => `"${name}": require("${request}")`)
      .join(", ")} } };\n`,
    ...Object.fromEntries(
      Object.entries({
        text: "./dist/index.cjs",
        list: ["./dist/index.cjs"],
        conditions: { import: "./index.mjs", require: "./dist/index.cjs" },
      }).map(([name, exports]) => [
        `project/node_modules/@scope/${name}/package.json`,
        JSON.stringify({ name: `@scope/${name}`, exports }),
      ]),
    ),
    "project/node_modules/@scope/pack/package.json": JSON.stringify({
      name: "@scope/pack",
      exports: {
        "./feature/*": {
          import: "./esm/*.mjs",
          require: ["not-relative", "./cjs/*.cjs"],
        },
        "./feature/deep/*": "./later/*.cjs",
        "./feature/internal/*": null,
        "./plain/deep/*": "./earlier/*.cjs",
        "./plain/*": "./unused/*.cjs",
        "./suffix/*": "./bare/*.cjs",
        "./suffix/*.js": "./trailed/*.cjs",
        "./conditional": {
          import: "./esm/one.mjs",
          default: "./fallback/one.cjs",
        },
        "./escaped": "./a%20b/one.cjs",
        "./outside": ["./../out/one.cjs", "./outside/one.cjs"],
        "./nested": ["./node_modules/x.cjs", "./nested/one.cjs"],
      },
    }),
    "project/node_modules/@scope/pack/esm/one.mjs": "export default {};\n",
  });
  const pack = path.join(exports, "project/node_modules/@scope/pack");
  for (const build of ["one", "two"]) {
    fs.mkdirSync(path.join(pack, "builds", build), { recursive: true });
    for (const name of ["one", "other", "index"])
      fs.writeFileSync(
        path.join(pack, "builds", build, `${name}.cjs`),
        exported(path.join(exports, "first")),
      );
  }
  const builds = [
    ...[
      "cjs",
      "later",
      "earlier",
      "bare",
      "trailed",
      "fallback",
      "a b",
      "outside",
      "nested",
    ].map((name) => path.join(pack, name)),
    ...["own-bare", "own-trailed"].map((name) =>
      path.join(exports, "project", name),
    ),
    ...["text", "list", "conditions"].map((name) =>
      path.join(exports, "project/node_modules/@scope", name, "dist"),
    ),
  ].map((location) =>
    retarget(
      location,
      path.join(pack, "builds/one"),
      path.join(pack, "builds/two"),
    ),
  );
  await judge(
    failures,
    path.join(exports, "project/nested/lint.config.cjs"),
    Object.keys(selected).map((namespace) => ({
      namespace,
      source: path.join(exports, "first"),
    })),
    {
      unread: [
        edit(exports, "project/node_modules/@scope/pack/esm/one.mjs", "//\n"),
        create(exports, "project/node_modules/@scope/other/index.js"),
        create(exports, "project/node_modules/pack/index.js"),
      ],
      read: [
        edit(
          exports,
          "project/node_modules/@scope/pack/package.json",
          '{"exports":{}}',
        ),
        edit(
          exports,
          "project/node_modules/@scope/pack/builds/one/one.cjs",
          "//\n",
        ),
        ...builds,
        // A nearer installation starts winning with its directory.
        create(exports, "project/nested/node_modules/@scope/pack/index.js"),
      ],
    },
  );
}

/** A linked package is its target, whatever the bytes of another one are. */
async function judgeLink(failures: TestFailureLedger): Promise<void> {
  const linked = LintConfigCase.tree({
    "first/entry.txt": "",
    "project/package.json": "{}\n",
    "project/lint.config.cjs":
      'module.exports = { plugins: { demo: require("linked") } };\n',
    "store/one/package.json": '{"name":"linked"}\n',
    "store/two/package.json": '{"name":"linked"}\n',
  });
  for (const store of ["one", "two"])
    fs.writeFileSync(
      path.join(linked, "store", store, "index.js"),
      exported(path.join(linked, "first")),
    );
  const link = path.join(linked, "project/node_modules/linked");
  fs.mkdirSync(path.dirname(link));
  const relinked = retarget(
    link,
    path.join(linked, "store/one"),
    path.join(linked, "store/two"),
  );
  const workspace = await judge(
    failures,
    path.join(linked, "project/lint.config.cjs"),
    [{ namespace: "demo", source: path.join(linked, "first") }],
    {
      unread: [create(linked, "store/unrelated/index.js")],
      read: [relinked, edit(linked, "store/one/index.js", "//\n")],
    },
  );
  assert.deepEqual(
    workspace.dependencies!.find(
      (dependency) =>
        dependency.kind === "file" &&
        dependency.path === path.join(linked, "store/one/index.js"),
    )?.scope,
    "watch",
    "a linked workspace package is a watched input",
  );
}

/**
 * A config may go on without a module it asked for. What the search passed is
 * read as well: a missing file, a folder without an index, a package with a
 * `main` that does not exist, and one that no level up to the root holds.
 */
async function judgeCaughtRequests(failures: TestFailureLedger): Promise<void> {
  const optional = LintConfigCase.tree({
    "first/entry.txt": "",
    "project/package.json": JSON.stringify({
      name: "own",
      exports: { "./self": "./self.cjs" },
      imports: { "#own": "./own/entry.cjs", "#dep": "mapped" },
    }),
    "project/nested/lint.config.cjs": [
      'for (const request of ["./lint.local.cjs", "./folder", "absent/sub", "@scope/absent", "partial", "#own", "#dep", "own/self"])',
      "  try {",
      "    require(request);",
      "  } catch {}",
      'module.exports = { plugins: { demo: require("./contributor.cjs") } };',
    ].join("\n"),
    "project/nested/folder/readme.txt": "",
    "project/node_modules/partial/package.json": '{"main":"./main.cjs"}\n',
  });
  fs.writeFileSync(
    path.join(optional, "project/nested/contributor.cjs"),
    exported(path.join(optional, "first")),
  );
  await judge(
    failures,
    path.join(optional, "project/nested/lint.config.cjs"),
    [{ namespace: "demo", source: path.join(optional, "first") }],
    {
      unread: [
        create(optional, "unrelated.txt"),
        create(optional, "project/unrelated.txt"),
        create(optional, "project/nested/unrelated.txt"),
        create(optional, "project/nested/folder/unrelated.cjs"),
        create(optional, "project/node_modules/unrelated/index.js"),
        create(optional, "project/node_modules/partial/unrelated.js"),
      ],
      read: [
        create(optional, "project/nested/lint.local.cjs"),
        create(optional, "project/nested/folder/index.js"),
        create(optional, "project/nested/node_modules/absent/sub.js"),
        create(optional, "project/node_modules/absent/sub.js"),
        create(optional, "project/node_modules/@scope/absent/index.js"),
        create(optional, "project/node_modules/partial/main.cjs"),
        create(optional, "project/node_modules/partial/index.js"),
        create(optional, "project/node_modules/mapped/index.js"),
        create(optional, "project/own/entry.cjs"),
        create(optional, "project/self.cjs"),
        // A failed search went on above the project.
        create(optional, "node_modules/absent/sub.js"),
      ],
    },
  );
}

/** What moves while the config runs is recorded, and proves nothing. */
async function judgeMovingInput(): Promise<void> {
  const moving = LintConfigCase.tree({
    "package.json": "{}\n",
    "helper.cjs": "module.exports = {};\n",
    "lint.config.cjs": [
      'const helper = require.resolve("./helper.cjs");',
      "require(helper);",
      'require("node:fs").writeFileSync(helper, "module.exports = 2;\\n");',
      "module.exports = { rules: {} };",
    ].join("\n"),
  });
  const helper = path.join(moving, "helper.cjs");
  const moved = await LintConfigCase.evaluate(
    path.join(moving, "lint.config.cjs"),
  );
  assert.deepEqual(
    moved.dependencies!.find(
      (dependency) => dependency.kind === "file" && dependency.path === helper,
    ),
    {
      ...LintConfigCase.fileRecord(helper),
      digest: "",
      entries: undefined,
      identityStable: false,
    },
  );
}

/**
 * The native host compares each record with a digest of its own, so their
 * encoding is a protocol, which TestConfigCachePortableDependencyPolicies holds
 * as well. A directory is its entries, and a probed name its kind.
 */
async function judgeEncoding(): Promise<void> {
  const encoded = LintConfigCase.tree({
    "project/lint.config.cjs": "",
    "project/node_modules/dep/index.js": "",
    "project/node_modules/notes.txt": "",
    "store/index.js": "",
  });
  const asker = path.join(encoded, "project/lint.config.cjs");
  const modules = path.join(encoded, "project/node_modules");
  const alias = path.join(modules, "linked");
  fs.symlinkSync(path.join(encoded, "store"), alias, "junction");
  const target = `symlink\0${fs.readlinkSync(alias)}`;
  const graph = LintConfigCase.graph(asker);
  for (const [request, file] of [
    ["dep", path.join(modules, "dep/index.js")],
    ["linked", path.join(encoded, "store/index.js")],
  ] as const)
    graph.resolve(
      request,
      {
        conditions: ["node", "require"],
        parentURL: pathToFileURL(asker).href,
      },
      () => ({ url: pathToFileURL(file).href }),
    );
  const written = graph.finalizeDependencies();
  const record = (kind: string, file: string) => {
    const found = written.find(
      (dependency) => dependency.kind === kind && dependency.path === file,
    );
    return { digest: found?.digest, entries: found?.entries };
  };
  const missing = LintConfigCase.sha256("missing\0");
  assert.deepEqual(record("directory", modules), {
    digest: LintConfigCase.sha256(
      ["dep\0directory\0", `linked\0${target}`, "notes.txt\0file\0"].join("\0"),
    ),
    entries: {
      dep: LintConfigCase.sha256("directory\0"),
      "dep.js": missing,
      "dep.json": missing,
      "dep.node": missing,
      linked: LintConfigCase.sha256(target),
      "linked.js": missing,
      "linked.json": missing,
      "linked.node": missing,
    },
  });
  assert.equal(
    record("directory", path.join(modules, "dep")).entries?.["index.js"],
    LintConfigCase.sha256("file\0"),
  );
  assert.deepEqual(
    record("optional-file", path.join(encoded, "project/package.json")),
    { digest: missing, entries: undefined },
  );
}

interface IChange {
  name: string;
  apply: () => void;
  undo: () => void;
}

/**
 * Evaluates a config once, then asks after each change whether it stands. One
 * change is enough to refuse a result, so those nobody reads are judged
 * together. Every other change is a row, which is undone when it fails too.
 */
async function judge(
  failures: TestFailureLedger,
  config: string,
  entries: LintConfigCase.Result["entries"],
  changes: { read: IChange[]; unread: IChange[] },
): Promise<LintConfigCase.Result> {
  const result = await LintConfigCase.evaluate(config);
  assert.deepEqual(result.entries, entries);
  const describe = (evaluate: () => LintConfigCase.Result): void =>
    assert.deepEqual(
      describeLintPlugin(LintConfigCase.context(config), {
        cached: true,
        evaluate,
      }).contributors,
      entries!.map((entry) => ({
        name: (entry as { namespace: string }).namespace,
        source: (entry as { source: string }).source,
      })),
    );
  const refused = new Error("the kept result was refused");
  const stands = (): boolean => {
    try {
      describe(() => {
        throw refused;
      });
      return true;
    } catch (error) {
      if (error !== refused) throw error;
      return false;
    }
  };
  let evaluations = 0;
  describe(() => (++evaluations, result));
  assert.equal(evaluations, 1, `${config} does not stand by its own records`);
  assert.ok(stands(), `${config} was evaluated again unchanged`);
  failures.row(`${config}: what nobody reads`, () => {
    for (const change of changes.unread) change.apply();
    try {
      assert.ok(
        stands(),
        `an input nobody reads: ${changes.unread.map((change) => change.name).join(", ")}`,
      );
    } finally {
      for (const change of changes.unread.reverse()) change.undo();
    }
    assert.ok(stands(), "undoing what nobody reads left a change");
  });
  for (const change of changes.read)
    failures.row(`${config}: ${change.name}`, () => {
      change.apply();
      try {
        assert.ok(!stands(), `no input: ${change.name}`);
      } finally {
        change.undo();
      }
      assert.ok(stands(), `undoing ${change.name} left a change`);
    });
  return result;
}

/** Creates a file, with the directories it needs, and removes both again. */
function create(root: string, relative: string): IChange {
  const file = path.join(root, relative);
  let first: string | undefined;
  return {
    name: relative,
    apply: () => {
      first = fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "module.exports = {};\n");
    },
    undo: () => fs.rmSync(first ?? file, { recursive: true }),
  };
}

/** Links a directory to one target, and moves the link to another and back. */
function retarget(link: string, from: string, to: string): IChange {
  const point = (target: string) => (): void => {
    if (fs.lstatSync(link, { throwIfNoEntry: false }) !== undefined)
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    fs.symlinkSync(target, link, "junction");
  };
  point(from)();
  return { name: link, apply: point(to), undo: point(from) };
}

function edit(root: string, relative: string, text: string): IChange {
  const file = path.join(root, relative);
  const before = fs.readFileSync(file);
  return {
    name: relative,
    apply: () => fs.writeFileSync(file, text),
    undo: () => fs.writeFileSync(file, before),
  };
}
