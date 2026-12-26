import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CachePrunePolicy } from "../../../../../packages/ttsc/src/plugin/internal/source/CachePrunePolicy";
import type { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { SourceBuildCacheLayout } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCacheLayout";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { buildSourcePlugin } from "../../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";
import { goReplacementCommands } from "../../../../../packages/ttsc/src/plugin/internal/source/goReplacementCommands";
import { pluginModuleReplaceDirectories } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginModuleReplaceDirectories";
import { resolveSourceBuildCachePaths } from "../../../../../packages/ttsc/src/plugin/internal/source/resolveSourceBuildCachePaths";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a plugin build asks Go for exactly its keyed sources and publishes
 * nothing but the binary Go finished from them.
 *
 * The cache serves a published binary for as long as its key holds. A binary
 * from a half-finished build, from a source that moved under Go, or from
 * another toolchain would therefore be served for good.
 *
 * 1. Build a module with an overlay, a contributor and a replacement by its bare
 *    parent directory; compare every command and what Go finds on disk.
 * 2. Check build failures, selection lookups and contributor scans.
 * 3. Edit a source and exchange the toolchain while the build runs. Check
 *    replacements that name the original directory even after a copy.
 * 4. Refuse the layouts a contributor merge would overwrite. Refuse a cache inside
 *    a source, end a load's epoch, and compare what a compile, an adoption and
 *    a compile after a counted one remove from the cache.
 *
 * @evidence contracts/testing.md#behavioral-verification buildSourcePlugin keys, copies, locks, publishes and reuses real files. The authored build writes the workspace contents as the binary. Supplied contributors and selections count name reads and lookups.
 * @evidence contracts/testing.md#independent-expectations The commands, flags, variables and messages are literals. The parent module's text is written once in its source and expected in the binary.
 * @evidence contracts/testing.md#distinguishing-cases A bare dot stays inside the module while a bare parent leaves it; seven ends of `go build` and two of `go mod edit` against success; an edit before its copy against one after it; one exchange of the toolchain against a toolchain that never rests; a hard link to the tool against a tool of other bytes with its size and modification time kept and one with a written modification time, each before Go starts, while it builds and between two builds; one link against a link at every Go command.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers through the launch owner of the product. `test_go_commands_are_sent_exactly_and_their_failures_named` owns the queries before a build.
 */
export function test_buildsourceplugin_publishes_only_what_go_built_from_the_keyed_sources(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-build-asks-"));
  const parent = path.join(root, "parent");
  const source = path.join(parent, "child");
  const overlay = path.join(root, "overlay");
  const rule = path.join(root, "rule");
  const manifest =
    "module example.com/child\n\ngo 1.25\n\nrequire example.com/parent v0.0.0\n\nreplace example.com/parent => ..\n";
  TestProject.writeFiles(root, {
    "overlay/go.mod": "module example.com/overlay\n",
    "overlay/overlay.go": "package overlay\n",
    "parent/child/go.mod": manifest,
    "parent/child/main.go": "package main\n",
    "parent/go.mod": "module example.com/parent\n",
    "parent/message.go": "package parent\n",
    "rule/rule.go": "package rule\n",
  });
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  AuthoredGoTool.settle();
  const env: NodeJS.ProcessEnv = {
    CGO_ENABLED: "0",
    GOENV: "off",
    GOTOOLCHAIN: "local",
    KEPT: "from the caller",
    TMPDIR: "from the caller",
    TTSC_GO_BINARY: go.binary,
  };

  // What a build writes, unless a row says otherwise: the workspace it read.
  const output = (args: readonly string[]) => args[args.indexOf("-o") + 1]!;
  const compile = ({ args, cwd }: answerCommands.ICommand) => {
    const { Replace } = JSON.parse(
      AuthoredGoTool.manifest(fs.readFileSync(path.join(cwd, "go.mod")))
        .stdout as string,
    );
    const read = (...names: string[]) =>
      fs.readFileSync(path.resolve(cwd, ...names), "utf8");
    fs.writeFileSync(
      path.join(cwd, output(args)),
      JSON.stringify({
        imports: /import \(([^)]*)\)/.exec(read("ttsc_contributions.go"))![1],
        main: read("main.go"),
        parent: read(Replace[0].New.Path, "message.go"),
        rule: read("contrib", "rule", "rule.go"),
        workspace: read("go.work").includes("overlay"),
      }),
    );
    return {};
  };
  let commands: answerCommands.ICommand[] = [];
  let before: (command: answerCommands.ICommand) => void = () => {};
  let ending: { name: string; reply: answerCommands.IReply } | undefined;
  const step = ({ args }: answerCommands.ICommand) =>
    args[1]?.startsWith("edit") ? (args[2]!.split("=")[0] ?? "") : args[0]!;
  go.reply = (command) => {
    commands.push(command);
    before(command);
    if (ending !== undefined && ending.name === step(command))
      return ending.reply;
    return command.args[0] === "build" ? compile(command) : undefined;
  };
  const build = (
    cache: string,
    options: Partial<Parameters<typeof buildSourcePlugin>[0]> = {},
  ) => {
    commands = [];
    const digests = new Map<string, string>();
    const binary = go.run(() =>
      buildSourcePlugin({
        baseDir: root,
        cacheDir: path.join(root, cache),
        contributors: [{ name: "rule", source: rule }],
        env,
        overlayDirs: [overlay],
        packageOwnership: [
          { entry: ".", kind: "executable" },
          { entry: "./contrib/rule", kind: "linked" },
        ],
        pluginName: "asks",
        quiet: true,
        source,
        sourceDigests: digests,
        ttscVersion: "unit",
        tsgoVersion: "unit",
        ...options,
      }),
    );
    return { binary, digests };
  };
  const builds = () => commands.filter(({ args }) => args[0] === "build");
  const workspaces = () => commands.filter(({ args }) => args[0] === "work");
  const published = (cache: string) => {
    const { pluginRoot } = resolveSourceBuildCachePaths(
      root,
      path.join(root, cache),
      env,
    );
    return !fs.existsSync(pluginRoot)
      ? []
      : fs
          .readdirSync(pluginRoot, { encoding: "utf8", recursive: true })
          .filter((file) => /^plugin(\.exe)?$/.test(path.basename(file)));
  };
  /** No workspace of a finished build is left behind. */
  const released = () =>
    commands.forEach(({ args, cwd }) => {
      if (["build", "list", "work"].includes(args[0]!))
        assert.equal(fs.existsSync(cwd), false, args.join(" "));
    });

  // 1. A bare dot names the module itself; a bare parent is another source.
  const replacements = () =>
    go.run(() => pluginModuleReplaceDirectories(source, env, go.binary));
  fs.writeFileSync(
    path.join(source, "go.mod"),
    "module example.com/child\n\nreplace example.com/child => .\n",
  );
  assert.deepEqual(replacements(), []);
  fs.writeFileSync(path.join(source, "go.mod"), manifest);
  assert.deepEqual(replacements(), [
    { directory: parent, modulePath: "example.com/parent", spelled: ".." },
  ]);

  // One process takes as many replacements as its command line holds. Each of
  // these flags has 13 characters (samchon/ttsc#2815).
  const rows = ["a", "b", "c"].map((modulePath) => ({
    directory: "/d",
    modulePath,
  }));
  const edits = (limit?: number) =>
    goReplacementCommands(rows, limit).map(([mod, edit, ...flags]) => {
      assert.deepEqual([mod, edit], ["mod", "edit"]);
      return flags.map((flag) => flag.slice("-replace=".length));
    });
  assert.deepEqual(edits(), [["a=/d", "b=/d", "c=/d"]]);
  assert.deepEqual(edits(26), [["a=/d", "b=/d"], ["c=/d"]]);
  assert.deepEqual(edits(1), [["a=/d"], ["b=/d"], ["c=/d"]]);
  assert.deepEqual(goReplacementCommands([]), []);
  assert.deepEqual(
    goReplacementCommands([{ ...rows[0]!, version: "v1.0.0" }]),
    [["mod", "edit", "-replace=a@v1.0.0=/d"]],
  );

  const first = build("cache");
  const run = commands.filter(
    ({ args }) => args[0] !== "env" && !args.includes("-json"),
  );
  const scratch = run[0]!.cwd;
  assert.ok(path.relative(root, scratch).startsWith(".."));
  const copy = run[0]!.args[2]!.split("=")[2]!;
  assert.ok(
    copy.startsWith(path.join(scratch, ".ttsc", "external") + path.sep),
  );
  const name =
    process.platform === "win32" ? ".ttsc-plugin.exe" : ".ttsc-plugin";
  assert.deepEqual(
    run.map(({ args }) => args),
    [
      ["mod", "edit", `-replace=example.com/parent=${copy}`],
      ["work", "use"],
      [
        "list",
        "-trimpath",
        "-buildvcs=false",
        "-find",
        "-e",
        "-json=Dir,Name,GoFiles,CgoFiles,Error",
        ".",
        "./contrib/rule",
      ],
      ["build", "-trimpath", "-buildvcs=false", "-v", "-o", name, "."],
    ],
  );
  const { goBuildRoot } = resolveSourceBuildCachePaths(
    root,
    path.join(root, "cache"),
    env,
  );
  for (const { args, binary, cwd, env: sent } of run) {
    const { GOTMPDIR, TEMP, TMP, TMPDIR, ...rest } = sent;
    assert.equal(binary, go.binary);
    assert.equal(cwd, scratch);
    assert.equal(new Set([GOTMPDIR, TEMP, TMP, TMPDIR]).size, 1);
    assert.equal(fs.existsSync(GOTMPDIR!), false);
    assert.deepEqual(
      { ...rest },
      {
        CGO_ENABLED: "0",
        GOENV: "off",
        GOROOT: go.sdk,
        GOTOOLCHAIN: "local",
        GOWORK: "auto",
        KEPT: "from the caller",
        TTSC_GO_BINARY: go.binary,
        ...(["build", "list"].includes(args[0]!)
          ? { GOCACHE: goBuildRoot }
          : {}),
      },
    );
  }
  released();
  assert.deepEqual(JSON.parse(fs.readFileSync(first.binary, "utf8")), {
    imports: '\n\t_ "example.com/child/contrib/rule"\n',
    main: "package main\n",
    parent: "package parent\n",
    rule: "package rule\n",
    workspace: true,
  });
  for (const directory of [source, parent, overlay, rule])
    assert.ok(first.digests.has(directory), directory);
  assert.equal(
    fs.readFileSync(path.join(source, "go.mod"), "utf8"),
    manifest,
    "the user's manifest is never edited",
  );
  let witnessed = 0;
  const start = PluginBuildEnvironmentWitness.observations();
  const reused = build("cache", {
    onWorkspaceEnvironment: ({ witness }) => (witnessed = witness.size),
  });
  const observed = PluginBuildEnvironmentWitness.observations() - start;
  assert.equal(reused.binary, first.binary);
  assert.deepEqual(commands, [], "a published binary needs no Go");
  // The recorded reading and the finished key check these inputs once each; the
  // cache hit shares the key's observations, and a manifest whose syntax is
  // recorded needs no check. Its reader checks its own fewer inputs, the
  // toolchain files above the temporary folder, once more.
  assert.ok(
    observed < 3 * witnessed,
    `${observed} observations of ${witnessed} toolchain inputs`,
  );

  // A patch of ttsc moves its label alone, and may compose another build.
  assert.equal(build("cache", { buildLabel: "unit" }).binary, first.binary);
  const patched = build("cache", { buildLabel: "unit+patched" }).binary;
  assert.deepEqual([builds().length, patched === first.binary], [1, false]);

  // 2. An unfinished build publishes nothing and blocks no later one.
  const failed = "failed";
  const stopped = Object.assign(new Error("spawnSync go ETIMEDOUT"), {
    code: "ETIMEDOUT",
  });
  for (const [at, reply, message] of [
    ["build", { status: 1, stderr: "# child\nmain.go:1: bad\n" }, /main\.go:1/],
    ["build", { status: 2 }, /status 2 and printed nothing/],
    ["build", { signal: "SIGKILL" }, /go was ended by SIGKILL/],
    ["build", { signal: "SIGINT", stderr: "example.com/child\n" }, /SIGINT/],
    ["build", { error: stopped }, /failed to spawn .*ETIMEDOUT/],
    ["build", {}, /ENOENT/],
    ["-replace", { status: 1, stderr: "go: bad\n" }, /anchoring .*go: bad/],
    ["-replace", { error: stopped }, /anchoring .*ETIMEDOUT/],
    ["list", { stdout: "" }, /returned no package metadata/],
  ] as const) {
    ending = { name: at, reply };
    assert.throws(() => build(failed), message, String(message));
    assert.equal(builds().length, at === "build" ? 1 : 0);
    assert.deepEqual(published(failed), []);
    released();
  }
  ending = undefined;
  build(failed);
  assert.equal(builds().length, 1);
  assert.equal(published(failed).length, 1);

  // A selection of the load is taken for the content it was made from, and for
  // no other module, contributor or environment (samchon/ttsc#2779).
  const wanted: string[] = [];
  class Asked extends Map<string, NativeSourcePackages.Package> {
    public override get(key: string): NativeSourcePackages.Package | undefined {
      wanted.push(key);
      return wanted.length === 1
        ? { GoFiles: ["main.go"], Name: "main" }
        : undefined;
    }
  }
  const lists = (name: string, options: Parameters<typeof build>[1]) => {
    build(`selected-${name}`, options);
    return commands.filter(({ args }) => args[0] === "list").length;
  };
  assert.equal(lists("asked", { selections: new Asked() }), 1);
  assert.equal(wanted.length, 2);
  const selections = new Map(
    wanted.map((key, index) => [
      key,
      { GoFiles: ["any.go"], Name: ["main", "rule"][index]! },
    ]),
  );
  assert.equal(lists("same", { selections }), 0);
  // After the first miss the fallback lists every package together.
  let misses = 0;
  class Missing extends Map<string, NativeSourcePackages.Package> {
    public override get(): undefined {
      ++misses;
      return undefined;
    }
  }
  assert.equal(lists("missing", { selections: new Missing() }), 1);
  assert.equal(misses, 1, "selection lookup continued after a miss");

  // Count names only while consulting the selection, after copying and sorting.
  const names = ["rule", "second", "third", "fourth"];
  let lookups = 0;
  let rescans = 0;
  class Complete extends Map<string, NativeSourcePackages.Package> {
    public override get(): NativeSourcePackages.Package {
      ++lookups;
      return { GoFiles: ["any.go"], Name: lookups === 1 ? "main" : "rule" };
    }
  }
  const many = lists("many", {
    contributors: names.map((name) => ({
      source: rule,
      get name() {
        if (lookups > 0 && lookups <= names.length) ++rescans;
        return name;
      },
    })),
    packageOwnership: [
      { entry: ".", kind: "executable" },
      ...names.map((name) => ({
        entry: `./contrib/${name}`,
        kind: "linked" as const,
      })),
    ],
    selections: new Complete(),
  });
  assert.equal(many, 0);
  assert.equal(lookups, names.length + 1);
  assert.equal(rescans, 0, "contributors scanned between lookups");
  for (const changed of [
    path.join(source, "main.go"),
    path.join(rule, "rule.go"),
  ]) {
    const bytes = fs.readFileSync(changed);
    fs.appendFileSync(changed, "// other\n");
    const name = path.basename(changed, ".go");
    assert.equal(lists(name, { selections }), 1, name);
    fs.writeFileSync(changed, bytes);
  }
  const tagged = { ...env, GOFLAGS: "-tags=other" };
  assert.equal(lists("environment", { env: tagged, selections }), 1);

  // A package of the other kind than the host was composed for.
  assert.throws(
    () => build("kind", { packageOwnership: [{ entry: ".", kind: "linked" }] }),
    /selected executable, expected linked/,
  );
  assert.equal(builds().length, 0);

  // 3. An edit between the key and the copy is refused by name.
  const append = (file: string) => fs.appendFileSync(file, "// edited\n");
  const once = (at: string, change: () => void) => {
    let pending = true;
    before = (command) => {
      if (!pending || step(command) !== at) return;
      pending = false;
      change();
    };
  };
  // Every spelling must lead to the same frozen bytes, including the two
  // spellings that cannot follow the module to a new directory (#3093).
  const nested = path.join(source, "nested");
  const message = path.join(nested, "message.go");
  const mod = path.join(source, "go.mod");
  TestProject.writeFiles(source, {
    "nested/go.mod": "module example.com/parent\n",
    "nested/message.go": "package frozen\n",
  });
  for (const [index, target] of [
    nested,
    "../child/nested",
    "./nested",
  ].entries()) {
    const cache = `nested-${index}`;
    fs.writeFileSync(mod, manifest.replace("=> ..", `=> ${target}`));
    once("build", () => append(message));
    const frozen = build(cache);
    assert.equal(
      JSON.parse(fs.readFileSync(frozen.binary, "utf8")).parent,
      "package frozen\n",
      `replacement escaped the copied module via ${target}`,
    );
    assert.equal(frozen.digests.has(nested), false);
    assert.equal(
      commands.filter((command) => step(command) === "-replace").length,
      index === 2 ? 0 : 1,
    );
    fs.writeFileSync(message, "package frozen\n");
    assert.equal(build(cache).binary, frozen.binary);
    assert.deepEqual(commands, []);
  }
  fs.rmSync(nested, { recursive: true });
  // The ordinary module walk omits node_modules. A named local module
  // there therefore needs its own digest, watch root and copy.
  const modules = path.join(source, "node_modules");
  const local = path.join(modules, "local");
  TestProject.writeFiles(local, {
    "go.mod": "module example.com/parent\n",
    "message.go": "package installed\n",
  });
  fs.writeFileSync(mod, manifest.replace("=> ..", "=> ./node_modules/local"));
  assert.deepEqual(
    replacements().map((row) => row.directory),
    [local],
  );
  const installed = build("installed");
  assert.ok(installed.digests.has(local));
  assert.equal(
    JSON.parse(fs.readFileSync(installed.binary, "utf8")).parent,
    "package installed\n",
  );
  append(path.join(local, "message.go"));
  assert.notEqual(build("installed").binary, installed.binary);
  fs.rmSync(modules, { recursive: true });
  fs.writeFileSync(mod, manifest);

  // The key reads the original once. The next selection must come from
  // the proven copy even when a load already knows another source digest.
  const reader = SourcePluginWorkspace.createGoModReader(
    go.binary,
    "asks",
    env,
  );
  let originals = 0;
  const counted: SourcePluginWorkspace.GoModReader = {
    read(dir, plugin, check) {
      if (dir === source) ++originals;
      return reader.read(dir, plugin, check);
    },
  };
  build("manifest", { goModReaders: new Map([[go.binary, counted]]) });
  assert.equal(originals, 1, "read the original manifest after copying");
  const moving: SourcePluginWorkspace.GoModReader = {
    read(dir, plugin, check) {
      const info = reader.read(dir, plugin, check);
      if (dir !== source || info.directives.length === 0) return info;
      return {
        ...info,
        directives: [
          { Old: { Path: "example.com/parent" }, New: { Path: overlay } },
        ],
      };
    },
  };
  assert.throws(
    () =>
      build("moved", {
        goModReaders: new Map([[go.binary, moving]]),
        sourceDigests: first.digests,
      }),
    /replacements changed/,
  );
  assert.deepEqual([builds().length, published("moved")], [0, []]);
  once("-replace", () => append(path.join(rule, "rule.go")));
  assert.throws(
    () => build("edits"),
    (error: Error) =>
      /changed while it was being built/.test(error.message) &&
      error.message.includes(rule),
  );
  assert.deepEqual([builds().length, published("edits")], [0, []]);

  // After the copy the binary still belongs to the sources that were keyed.
  once("build", () => append(path.join(source, "main.go")));
  const held = build("edits").binary;
  assert.equal(
    JSON.parse(fs.readFileSync(held, "utf8")).main,
    "package main\n",
  );
  const edited = build("edits").binary;
  assert.notEqual(edited, held);
  assert.equal(
    JSON.parse(fs.readFileSync(edited, "utf8")).main,
    "package main\n// edited\n",
  );

  // A toolchain exchanged under the build costs one more build, not a refusal.
  once("build", () => append(go.binary));
  build("tools");
  assert.equal(builds().length, 2);
  assert.equal(published("tools").length, 1);
  // An installation elsewhere can link the tool from the same package store,
  // which moves nothing but its change time. That costs no build, neither a
  // running nor a finished one. A tool written in place with its size and
  // modification time kept looks the same until its content is read, and a
  // written modification time says the tool was touched while Go ran.
  const link = () => {
    const other = path.join(root, "elsewhere");
    const before = fs.statSync(go.binary, { bigint: true });
    AuthoredGoTool.settle();
    fs.linkSync(go.binary, other);
    fs.unlinkSync(other);
    const after = fs.statSync(go.binary, { bigint: true });
    assert.equal(after.mtimeNs, before.mtimeNs);
    assert.notEqual(after.ctimeNs, before.ctimeNs);
  };
  const replace = () => {
    const { atime, mtime, size } = fs.statSync(go.binary);
    fs.writeFileSync(go.binary, "x".repeat(size));
    fs.utimesSync(go.binary, atime, mtime);
  };
  const past = new Date("2020-01-01T00:00:00Z");
  const touch = () => fs.utimesSync(go.binary, new Date(), new Date());
  // The workspace of an automatic toolchain has a witness of its own.
  const automatic = { env: { ...env, GOTOOLCHAIN: "auto" } };
  for (const [name, change, whileBuilt, afterwards] of [
    ["linked", link, 1, 0],
    ["replaced", replace, 2, 1],
    ["touched", touch, 2, 0],
  ] as const) {
    fs.writeFileSync(go.binary, `the tool of ${name}`);
    fs.utimesSync(go.binary, past, past);
    // Of a settled tool the witness states no bytes, so only another reading
    // can tell what a moved change time stands for.
    AuthoredGoTool.settle();
    let qualified: ReadonlyMap<string, string> = new Map();
    once("build", change);
    const { binary } = build(name, {
      ...automatic,
      onWorkspaceEnvironment: ({ witness }) => (qualified = witness),
    });
    assert.equal(builds().length, whileBuilt, name);
    assert.equal(published(name).length, 1, name);
    assert.ok(PluginBuildEnvironmentWitness.holds(qualified), name);
    before = () => {};
    fs.writeFileSync(go.binary, `the tool after ${name}`);
    fs.utimesSync(go.binary, past, past);
    const later = build(name, automatic).binary;
    assert.notEqual(later, binary, name);
    change();
    const last = build(name, automatic).binary;
    assert.equal(last === later, afterwards === 0, name);
    assert.equal(builds().length, afterwards, name);
  }
  // A local toolchain gets its workspace after the build was announced, once
  // for each announcement. A link that lands then keeps the epoch, so the user
  // reads one start, and any other change begins a new one before Go compiled.
  for (const [name, change, epochs] of [
    ["linked", link, 1],
    ["replaced", replace, 2],
    ["touched", touch, 2],
  ] as const) {
    const cache = `announced-${name}`;
    fs.writeFileSync(go.binary, `the tool of ${cache}`);
    fs.utimesSync(go.binary, past, past);
    AuthoredGoTool.settle();
    once("work", change);
    build(cache);
    assert.deepEqual(
      [workspaces().length, builds().length],
      [epochs, 1],
      cache,
    );
    assert.equal(published(cache).length, 1, cache);
    released();
  }
  // Installations can go on linking for as long as the build lasts. A link then
  // lands within every reading of the toolchain, also while the key is made. No
  // byte changed, so the build is prepared, announced and published once, under
  // the key that a still toolchain has.
  for (const [name, options] of [
    ["local", {}],
    ["automatic", automatic],
  ] as const) {
    const cache = `linking-${name}`;
    fs.writeFileSync(go.binary, `the tool of ${cache}`);
    fs.utimesSync(go.binary, past, past);
    AuthoredGoTool.settle();
    before = link;
    const { binary } = build(cache, options);
    assert.deepEqual([workspaces().length, builds().length], [1, 1], cache);
    assert.equal(published(cache).length, 1, cache);
    released();
    before = () => {};
    assert.equal(build(cache, options).binary, binary, cache);
    assert.equal(builds().length, 0, cache);
  }

  // One exchanged while Go reports its settings is not asked for the manifest.
  once("env", () => append(go.binary));
  build("settings");
  assert.equal(
    commands.filter(
      ({ args }) =>
        args[2] === "-json" && args[3] === path.join(source, "go.mod"),
    ).length,
    1,
  );
  before = (command) => {
    if (step(command) === "build") append(go.binary);
  };
  assert.throws(
    () => build("restless"),
    /Go toolchain of plugin "asks" changed while it was being built/,
  );
  assert.equal(builds().length, 3);
  assert.deepEqual(published("restless"), []);
  released();
  before = () => {};

  // 4. A merge never overwrites what the host ships.
  for (const [file, text, message] of [
    [
      "parent/child/contrib/own.go",
      "package contrib\n",
      /already ships a contrib\//,
    ],
    [
      "parent/child/ttsc_contributions.go",
      "package main\n",
      /already ships ttsc_contributions\.go/,
    ],
    [
      "rule/go.mod",
      "module example.com/rule\n",
      /must ship Go source as a package/,
    ],
  ] as const) {
    TestProject.writeFiles(root, { [file]: text });
    assert.throws(() => build("layout"), message);
    assert.deepEqual([builds().length, published("layout")], [0, []]);
    released();
    fs.rmSync(
      path.join(root, file.includes("/contrib/") ? path.dirname(file) : file),
      { recursive: true },
    );
  }

  // The cache is no part of a source, whichever way the build reads it.
  for (const cache of ["parent/child/cache", "parent/cache"]) {
    assert.throws(() => build(cache), /lies inside the plugin source/, cache);
    assert.deepEqual([builds().length, published(cache)], [0, []], cache);
    fs.rmSync(path.join(root, cache), { force: true, recursive: true });
  }

  // An epoch that ended takes nothing over from the load it began with. The tool
  // file itself stays, since a reading that names another one is never taken.
  const load = {
    environmentDigests: new Map(),
    environmentWitnesses: new Map(),
    goModReaders: new Map(),
  };
  build("epochs", load);
  append(path.join(source, "main.go"));
  once("build", () =>
    fs.writeFileSync(path.join(go.sdk, "VERSION"), "go1.28.0\n"),
  );
  build("epochs", load);
  assert.deepEqual([builds().length, published("epochs").length], [2, 2]);

  // What this process left unpublished goes, and a live builder's stays.
  const pluginRoot = (project: string, cache?: string) =>
    resolveSourceBuildCachePaths(project, cache, env).pluginRoot;
  const entry = () => {
    const cache = pluginRoot(root, path.join(root, "pending"));
    return path.join(
      cache,
      fs.readdirSync(cache).find((name) => /^[0-9a-f]{32}$/.test(name))!,
    );
  };
  const file = process.platform === "win32" ? "plugin.exe" : "plugin";
  const foreign = `${file}.${process.pid + 1}.other.tmp`;
  once("build", () => {
    for (const name of [`${file}.${process.pid}.own.tmp`, foreign])
      fs.writeFileSync(path.join(entry(), name), "");
  });
  build("pending");
  assert.deepEqual(
    fs.readdirSync(entry()).filter((name) => name.endsWith(".tmp")),
    [foreign],
  );
  before = () => {};

  // Only a compile into ttsc's own cache removes what nobody uses there.
  const project = path.join(root, "project");
  fs.mkdirSync(path.join(project, "node_modules"), { recursive: true });
  const abandon = (cache: string): string => {
    const directory = path.join(cache, "0".repeat(32));
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, SourceBuildCacheLayout.CACHE_LAST_USED_FILE),
      "1\n",
    );
    // The daily pass before a build has been made.
    const marker = path.join(cache, CachePrunePolicy.GC_MARKER_FILE);
    if (!fs.existsSync(marker)) fs.writeFileSync(marker, `${Date.now()}\n`);
    return directory;
  };
  const other = build("own").binary;
  const managed = pluginRoot(project);
  const unused = abandon(managed);
  const adopted = path.join(managed, path.basename(path.dirname(other)));
  fs.mkdirSync(adopted);
  fs.copyFileSync(other, path.join(adopted, file));
  const standard = { baseDir: project, cacheDir: undefined };
  assert.equal(build("", standard).binary, path.join(adopted, file));
  assert.deepEqual([builds().length, fs.existsSync(unused)], [0, true]);
  append(path.join(rule, "rule.go"));
  build("", standard);
  assert.deepEqual([builds().length, fs.existsSync(unused)], [1, false]);
  // The next one adds what it stored to a known size and removes nothing.
  const idle = abandon(managed);
  append(path.join(rule, "rule.go"));
  let objects = "";
  before = (command) => {
    if (step(command) !== "build") return;
    objects = command.env.GOCACHE!;
    fs.mkdirSync(path.join(objects, "00"));
    fs.writeFileSync(path.join(objects, "00", "object"), "data");
  };
  build("", standard);
  before = () => {};
  assert.deepEqual([builds().length, fs.existsSync(idle)], [1, true]);
  assert.equal(fs.existsSync(path.join(objects, ".ttsc-gc-size")), true);
  const kept = abandon(pluginRoot(root, path.join(root, "own")));
  build("own");
  assert.deepEqual([builds().length, fs.existsSync(kept)], [1, true]);
}
