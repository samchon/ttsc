import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import type { answerCommands } from "../../internal/answerCommands";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies `ttsc prepare` builds the plugins of its project and `ttsc clean`
 * removes them, and that neither does it when it must not.
 *
 * `clean` deletes whole directories. A refusal that comes after the first
 * removal, or a Go cache of the user inside a named directory, cannot be taken
 * back.
 *
 * 1. Prepare a project without a plugin, then with one, again, through a link to
 *    the project, once with a source Go refuses and once for another compiler.
 *    Compare the report, the builds and the files. An option or an argument that
 *    `prepare` does not know changes nothing.
 * 2. Give both commands a request for help, and `clean` an option it does not know
 *    and an argument. Clean with a project-wide Go cache directory and with the
 *    user's own cache inside the named directory. The prepared binary must
 *    stay.
 * 3. Clean the project and what bundler sessions kept for it in the temporary
 *    directory of the account, then clean again with nothing left.
 *
 * @evidence contracts/testing.md#behavioral-verification The command dispatcher runs whole over a real project and cache; the reported paths are read back from disk.
 * @evidence contracts/testing.md#independent-expectations The binary's bytes, the number of builds and the reports are written out here.
 * @evidence contracts/testing.md#distinguishing-cases No plugin, a cold, an unchanged and a failed build, a working directory in another spelling, an unknown option that one command refuses and the other ignores, a refused and a protected directory, a full and an empty cleanup.
 * @evidence contracts/testing.md#execution-ownership A unit over one private project; Go and the descriptor runtime are answered here, so no process starts.
 */
export function test_prepare_builds_what_clean_removes_and_neither_goes_further(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"files":[]}',
      "tsconfig.plugin.json": JSON.stringify({
        compilerOptions: { plugins: [{ transform: "./plugins/host.cjs" }] },
        files: [],
      }),
      "host/go.mod": "module example.com/host\n",
      "host/main.go": "package main\n",
      "plugins/host.cjs": "// host\n",
    }),
  );
  const temporary = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-prepare-temporary-"),
  );
  const file = (name: string): string => path.join(root, ...name.split("/"));
  fs.mkdirSync(file("node_modules"));
  fs.symlinkSync(
    fs.realpathSync.native(
      path.join(TestProject.WORKSPACE_ROOT, "node_modules", "typescript"),
    ),
    file("node_modules/typescript"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const evaluator = new AuthoredDescriptorEvaluator(() => ({
    hostInputHashes: {},
    name: "host",
    source: file("host"),
    stage: "transform",
  }));
  const go = new AuthoredGoTool(file("sdk"));
  go.authorOverlay();
  const node = go.authorNode();
  AuthoredGoTool.settle();
  let builds = 0;
  let failure: answerCommands.IReply | undefined;
  /** The compilers whose version a plugin build asked for. */
  const compilers = new Set<string>();
  go.reply = (query) => {
    if (query.args[0] === "--version") {
      compilers.add(query.binary);
      return { stdout: "Version 7.1.0\n" };
    }
    if (query.binary !== go.binary) return evaluator.answer(query);
    if (query.args[0] !== "build") return undefined;
    ++builds;
    if (failure !== undefined) return failure;
    fs.writeFileSync(
      path.join(query.cwd, query.args[query.args.indexOf("-o") + 1]!),
      "authored binary",
    );
    return {};
  };
  const ttsc = (
    argv: readonly string[],
    environment: Record<string, string> = {},
    cwd: string = root,
  ) => {
    builds = 0;
    const { status, stderr, stdout } = withCapturedTtscCacheCommand(
      root,
      [...argv, "--cwd", cwd],
      {
        environment: {
          CGO_ENABLED: "0",
          GOENV: "off",
          GOFLAGS: undefined,
          GOTOOLCHAIN: "local",
          TTSC_GO_BINARY: go.binary,
          TTSC_NODE_BINARY: node,
          TTSC_TSGO_BINARY: undefined,
          TTSC_TSGO_SOURCE: undefined,
          ...environment,
        },
        run: (command) => go.run(command),
        temporary,
      },
    );
    return { builds, status, stderr, stdout };
  };
  const plugin = ["--tsconfig", "tsconfig.plugin.json"];

  // 1. Prepare.
  assert.deepEqual(ttsc(["prepare"]), {
    builds: 0,
    status: 0,
    stderr: "",
    stdout: `ttsc: no source plugins found under ${root}\n`,
  });
  const cold = ttsc(["prepare", ...plugin]);
  assert.deepEqual([cold.status, cold.builds], [0, 1], cold.stderr);
  const reported = /^ttsc: prepared (.+)\n$/.exec(cold.stdout)?.[1];
  assert.ok(reported !== undefined, cold.stdout);
  assert.ok(!path.isAbsolute(reported), reported);
  const binary = path.resolve(root, reported);
  const cache = file("node_modules/.cache/ttsc");
  assert.ok(binary.startsWith(cache + path.sep), binary);
  const kept = (name: string): void =>
    assert.equal(fs.readFileSync(binary, "utf8"), "authored binary", name);
  kept("the prepared binary");
  AuthoredGoTool.settle();
  const linked = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-prepare-linked-")),
    "linked",
  );
  fs.symlinkSync(
    root,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  for (const cwd of [root, linked]) {
    const warm = ttsc(["prepare", ...plugin], {}, cwd);
    assert.deepEqual(
      [warm.status, warm.builds, warm.stdout],
      [0, 0, cold.stdout],
      `an unchanged plugin is prepared already, from ${cwd}`,
    );
  }
  fs.appendFileSync(file("host/main.go"), "// broken\n");
  AuthoredGoTool.settle();
  failure = { status: 1, stderr: "main.go:2: bad\n" };
  const refused = ttsc(["prepare", ...plugin]);
  assert.deepEqual([refused.status, refused.stdout], [2, ""]);
  assert.match(refused.stderr, /main\.go:2: bad/);

  failure = undefined;
  const compiler = file("compiler");
  fs.writeFileSync(compiler, "authored compiler\n", { mode: 0o755 });
  AuthoredGoTool.settle();
  compilers.clear();
  const chosen = ttsc(["prepare", ...plugin, "--binary", compiler]);
  assert.deepEqual([chosen.status, chosen.builds], [0, 1], chosen.stderr);
  assert.deepEqual([...compilers], [compiler], "the build ignores --binary");
  for (const unknown of [
    ["--cache-dirr", "elsewhere"],
    ["--require", "a.cjs", "--json"],
    ["."],
  ]) {
    const answered = ttsc([
      "prepare",
      ...plugin,
      "--binary",
      compiler,
      ...unknown,
    ]);
    assert.deepEqual(
      [answered.status, answered.builds, answered.stdout],
      [0, 0, chosen.stdout],
      `prepare does not ignore ${unknown[0]}`,
    );
  }

  // 2. What clean must not do.
  for (const [command, argv, status] of [
    ["clean", ["--cache-dirr", "elsewhere"], 2],
    ["clean", ["."], 2],
    ["clean", ["--help"], 0],
    ["prepare", ["--help"], 0],
  ] as const) {
    const answered = ttsc([command, ...plugin, ...argv]);
    assert.deepEqual([answered.status, answered.builds], [status, 0]);
    assert.doesNotMatch(answered.stdout, /ttsc: (?:prepared|removed)/);
    kept(`${command} ${argv[0]} does not start its work`);
  }
  const project = ttsc(["clean"], { TTSC_GO_CACHE_DIR: root });
  assert.deepEqual([project.status, project.stdout], [2, ""]);
  assert.match(project.stderr, /refusing to clean .* contains project root/);
  kept("a refused directory stops the whole cleanup");
  const own = ttsc(["clean", "--cache-dir", "node_modules/.cache/ttsc"], {
    GOCACHE: "node_modules/.cache/ttsc/own",
  });
  assert.equal(own.status, 0, own.stderr);
  kept("a directory with the user's Go cache stays");

  // 3. Clean.
  const user = path.join(temporary, unpluginState.userDirectoryName());
  const kinds = [
    path.join(unpluginState.fallbackHostDirectory(user, root), "records"),
    path.join(
      user,
      unpluginState.COMPILES,
      `${unpluginState.compilePrefix(root)}.json`,
    ),
  ];
  for (const kind of kinds) {
    fs.mkdirSync(path.dirname(kind), { recursive: true });
    fs.writeFileSync(kind, "{}");
  }
  const cleaned = ttsc(["clean"]);
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.equal(fs.existsSync(binary), false);
  assert.deepEqual(
    kinds.filter((kind) => fs.existsSync(kind)),
    [],
    "the state of the user is that of the given temporary directory",
  );
  const removed = [...cleaned.stdout.matchAll(/^ttsc: removed (.+)$/gm)].map(
    ([, name]) => path.resolve(root, name!),
  );
  assert.ok(
    removed.some((directory) => binary.startsWith(directory + path.sep)),
    cleaned.stdout,
  );
  for (const directory of removed)
    assert.ok(
      [cache, user].some((owned) => directory.startsWith(owned + path.sep)),
      directory,
    );
  assert.equal(fs.existsSync(file("host/main.go")), true);
  assert.equal(
    ttsc(["clean"]).stdout,
    `ttsc: no cache directories found under ${root}\n`,
  );
}
