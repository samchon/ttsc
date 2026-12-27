import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { buildSourcePlugin } from "../../../../../packages/ttsc/src/plugin/internal/source/buildSourcePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a build whose toolchain Go may choose asks its generated workspace,
 * once for as long as the answer stands.
 *
 * Without `GOTOOLCHAIN=local`, which is how every project starts, an overlay
 * can make the workspace select another toolchain than the plugin's module. The
 * workspace is therefore generated before the key is known. It has to be the
 * one Go then builds in, has to disappear on every path, and must not be
 * generated again by the next launch.
 *
 * 1. Build, and build again. Move the settings file without and with an effect on
 *    the build. Count the SDK checks between workspace setup and compilation.
 * 2. Let the workspace select another toolchain, twice.
 * 3. Fail while the workspace is generated and while it is built.
 * 4. Build with two contributors given in the reverse order of their names. Put a
 *    link where a managed cache keeps the binary.
 *
 * @evidence contracts/testing.md#behavioral-verification buildSourcePlugin runs whole on real files, including its record store, its scratch folder and its publication.
 * @evidence contracts/testing.md#independent-expectations Only changed settings or another toolchain change what is built. Each new SDK file requires one check to qualify the workspace and one at the independent pre-build gate.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged against a commented and an effective settings file, a local against a delegated workspace, a failure before against one after the workspace answered, and an ordinary against a linked cache entry.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `AuthoredGoTool` answers through the launch owner of the product. The case that selects the local toolchain is `test_buildsourceplugin_publishes_only_what_go_built_from_the_keyed_sources`.
 */
export function test_a_build_under_automatic_toolchains_asks_its_workspace_once(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-auto-go-"));
  const source = path.join(root, "plugin");
  const settings = path.join(root, "settings");
  TestProject.writeFiles(root, {
    "alpha/alpha.go": "package alpha\n",
    "plugin/go.mod": "module example.com/plugin\n\ngo 1.25\n",
    "plugin/main.go": "package main\n",
    settings: "",
    "zeta/zeta.go": "package zeta\n",
  });
  fs.mkdirSync(path.join(root, "node_modules"));
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const other = path.join(root, "other");
  AuthoredGoTool.install(other);
  AuthoredGoTool.settle();
  const env: NodeJS.ProcessEnv = {
    GOENV: settings,
    TTSC_GO_BINARY: go.binary,
    TTSC_GO_CACHE_DIR: path.join(root, "go-cache"),
  };

  let commands: answerCommands.ICommand[] = [];
  let delegated = false;
  let failing: string | undefined;
  go.reply = (command) => {
    commands.push(command);
    const { args, cwd } = command;
    if (args[0] === failing) return { status: 1, stderr: "go: refused\n" };
    if (args[0] === "build") {
      const file = path.join(cwd, "ttsc_contributions.go");
      fs.writeFileSync(
        path.join(cwd, args[args.indexOf("-o") + 1]!),
        fs.existsSync(file) ? fs.readFileSync(file) : "built",
      );
      return {};
    }
    if (
      delegated &&
      args.includes("GOROOT") &&
      SidecarEnvironment.read(command.env, "GOTOOLCHAIN") !== "local" &&
      fs.existsSync(path.join(cwd, "go.work"))
    )
      return {
        stdout: JSON.stringify({
          ...JSON.parse(go.answer(command).stdout as string),
          GOROOT: other,
          GOVERSION: "go1.28.0",
        }),
      };
    return undefined;
  };

  type Options = Parameters<typeof buildSourcePlugin>[0];
  const build = (options: Partial<Options> = {}) => {
    commands = [];
    let matchesSource: boolean | undefined;
    const binary = go.run(() =>
      buildSourcePlugin({
        baseDir: root,
        cacheDir: path.join(root, "cache"),
        env,
        onWorkspaceEnvironment: (environment) => {
          matchesSource = environment.matchesSource;
        },
        overlayDirs: [],
        pluginName: "auto",
        quiet: true,
        source,
        tsgoVersion: "unit",
        ttscVersion: "unit",
        ...options,
      }),
    );
    return { asked: workspaces(), binary, matchesSource };
  };
  /** The commands run in a workspace, which is one folder and gone by now. */
  const workspaces = (): string[] => {
    const inside = commands.filter(({ args }) =>
      ["build", "work"].includes(args[0]!),
    );
    const folders = new Set(inside.map(({ cwd }) => cwd));
    assert.ok(folders.size <= 1, [...folders].join(" "));
    for (const folder of folders) assert.equal(fs.existsSync(folder), false);
    return inside.map(({ args }) => args[0]!);
  };
  const edit = (file: string, text: string) => {
    fs.appendFileSync(file, text);
    AuthoredGoTool.settle();
  };

  // 1. The workspace that answered is the one that is built.
  const first = build();
  assert.deepEqual(
    [first.asked, first.matchesSource],
    [["work", "build"], true],
  );
  const again = build();
  assert.equal(commands.length, 0, "a later launch asks Go nothing");
  assert.deepEqual([again.binary, again.matchesSource], [first.binary, true]);

  // A moved input is asked about; only a changed answer builds.
  edit(settings, "# a comment\n");
  const commented = build();
  assert.deepEqual(
    [commented.asked, commented.binary],
    [["work"], first.binary],
  );
  edit(settings, "GOFLAGS=-tags=written\n");
  const tagged = build();
  assert.deepEqual(tagged.asked, ["work", "build"]);
  assert.notEqual(tagged.binary, first.binary);

  // 2. Which toolchain Go selects next time is not known from this time.
  edit(path.join(source, "main.go"), "// delegated\n");
  delegated = true;
  const selected = build();
  assert.deepEqual(
    [selected.asked, selected.matchesSource],
    [["work", "build"], false],
  );
  const reselected = build();
  assert.deepEqual(
    [reselected.asked, reselected.binary],
    [["work"], selected.binary],
  );
  delegated = false;
  const local = build();
  assert.deepEqual(
    [local.asked, local.matchesSource],
    [["work", "build"], true],
  );
  assert.notEqual(local.binary, selected.binary);

  // 3. A failure leaves its inputs to the watcher and no folder to anybody.
  for (const [index, name] of ["work", "build"].entries()) {
    edit(path.join(source, "main.go"), `// failure ${index}\n`);
    failing = name;
    const reported: PluginBuildEnvironmentWitness.Record[] = [];
    const onWorkspaceFailure: Options["onWorkspaceFailure"] = (inputs) =>
      void reported.push(inputs);
    assert.throws(() => build({ onWorkspaceFailure }), /go: refused/);
    assert.deepEqual(workspaces(), ["work", "build"].slice(0, index + 1));
    const workspace = commands.find(({ args }) => args[0] === "work")!.cwd;
    assert.equal(reported.length, 1);
    const files = [...reported[0]!.keys()].map(
      (key) => PluginBuildEnvironmentWitness.pathOf(key)?.file ?? "",
    );
    assert.ok(files.includes(settings));
    assert.deepEqual(
      files.filter((file) => file.startsWith(workspace)),
      [],
    );
    failing = undefined;
    // What the failed attempt left on disk hinders no later one.
    assert.equal(build().asked.at(-1), "build");
  }

  // 4. One key names one order of the contributors' init functions.
  const contributed = (...names: string[]) =>
    fs.readFileSync(
      build({
        cacheDir: path.join(root, names.join("-")),
        contributors: names.map((name) => ({
          name,
          source: path.join(root, name),
        })),
      }).binary,
      "utf8",
    );
  const ordered = contributed("alpha", "zeta");
  assert.match(ordered, /contrib\/alpha"\n\t_ ".*contrib\/zeta"\n/);
  assert.equal(contributed("zeta", "alpha"), ordered);

  // A managed entry is a folder of the cache, never a way out of it.
  const managed = build({ cacheDir: undefined });
  const entry = path.dirname(managed.binary);
  assert.ok(entry.startsWith(path.join(root, "node_modules") + path.sep));
  const outside = path.join(root, "outside");
  fs.renameSync(entry, outside);
  fs.symlinkSync(
    outside,
    entry,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(
    () => build({ cacheDir: undefined }),
    /unsafe plugin cache entry/,
  );

  // A fresh key validates the workspace and checks it again when the build
  // takes its lock. Publication adds no third check of each SDK file (#3264).
  const answer = go.reply;
  const measure = () => {
    let start: number | undefined;
    let checks: number | undefined;
    go.reply = (command) => {
      if (command.args[0] === "work")
        start = PluginBuildEnvironmentWitness.observations();
      if (command.args[0] === "build") {
        assert.ok(start !== undefined);
        checks = PluginBuildEnvironmentWitness.observations() - start;
      }
      return answer(command);
    };
    edit(path.join(source, "main.go"), "// new key\n");
    assert.deepEqual(build().asked, ["work", "build"]);
    assert.ok(checks !== undefined);
    return checks;
  };
  const small = measure();
  const files = 64;
  for (let i = 0; i < files; ++i)
    fs.writeFileSync(path.join(go.sdk, "src/runtime", `x${i}.go`), "package x");
  assert.equal(
    measure() - small,
    2 * files,
    "repeated SDK observations before go build",
  );
}
