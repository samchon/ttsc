import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GoEnvironmentReading } from "../../../../../packages/ttsc/src/plugin/internal/source/GoEnvironmentReading";
import { NativeSourcePackages } from "../../../../../packages/ttsc/src/plugin/internal/source/NativeSourcePackages";
import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { spawnGoTool } from "../../../../../packages/ttsc/src/plugin/internal/source/spawnGoTool";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies what ttsc asks of Go outside a build, word for word, and what it
 * makes of every way Go can answer.
 *
 * Go is another program: a wrong flag, a variable that switches its toolchain,
 * or an answer read as if it were complete turns into a plugin built from the
 * wrong files. A command that a signal ended printed nothing, and its caller
 * reported a failure without a cause.
 *
 * 1. Send each query and compare the executable, arguments, directory and
 *    environment.
 * 2. Answer each one with every kind of failure, then with malformed output.
 * 3. Launch a Windows batch wrapper, a native tool and a missing wrapper under
 *    the rules of each system.
 *
 * @evidence contracts/testing.md#behavioral-verification GoEnvironmentReading.read, a go.mod reader, NativeSourcePackages.read, SourcePluginWorkspace.writeGoWork and spawnGoTool run whole; the launch owner of the product receives what a process would have received.
 * @evidence contracts/testing.md#independent-expectations The arguments, variables and messages are literals. The switches of cmd.exe and the quoting of its arguments follow the Windows command line rules.
 * @evidence contracts/testing.md#distinguishing-cases Refusal on either stream, a silent status, a signal with and without output, a timeout, a vanished directory, and per query each malformed shape of its own format; wrapper against native tool, found against missing, Windows against POSIX.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process and passes the platform in, so each system checks the rules of both. The build itself belongs to `test_buildsourceplugin_publishes_only_what_go_built_from_the_keyed_sources`.
 */
export function test_go_commands_are_sent_exactly_and_their_failures_named(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-go-asks-"));
  const module = path.join(root, "module");
  TestProject.writeFiles(module, {
    "a/a.go": "package a\n",
    "b/b.go": "package main\n",
    "go.mod": "module example.com/module\n",
  });
  const go = new AuthoredGoTool(path.join(root, "sdk"));
  const env: NodeJS.ProcessEnv = {
    GOENV: "off",
    HOME: root,
    KEPT: "from the caller",
    TMPDIR: "from the caller",
  };
  const requests: answerCommands.ICommand[] = [];
  let failing: { name: string; reply: answerCommands.IReply } | undefined;
  go.reply = (command) => {
    requests.push(command);
    return failing !== undefined && failing.name === command.args[0]
      ? failing.reply
      : undefined;
  };
  const queries = {
    env: () =>
      GoEnvironmentReading.read(go.binary, module, env, ["GOFLAGS"], undefined)
        ?.values,
    list: () =>
      NativeSourcePackages.read({
        cwd: module,
        entries: ["./a", "./b", "./a"],
        env,
        goBinary: go.binary,
        pluginName: "asks",
        projectRoot: root,
      }),
    mod: () =>
      SourcePluginWorkspace.createGoModReader(
        go.binary,
        "asks",
        env,
        undefined,
        undefined,
        root,
      ).read(module),
    work: () =>
      SourcePluginWorkspace.writeGoWork(
        module,
        [],
        go.binary,
        "asks",
        env,
        undefined,
        undefined,
        root,
      ),
  };

  // 1. The exact request, without the scratch variables ttsc replaces.
  const send = (task: () => unknown, name?: string) => {
    requests.length = 0;
    go.run(task);
    return requests
      .filter(({ args }) => name === undefined || args[0] === name)
      .map((request) => {
        const { GOTMPDIR, TEMP, TMP, TMPDIR, ...rest } = request.env;
        assert.equal(request.binary, go.binary);
        assert.equal(new Set([GOTMPDIR, TEMP, TMP, TMPDIR]).size, 1);
        assert.ok(path.isAbsolute(GOTMPDIR!));
        assert.equal(fs.existsSync(GOTMPDIR!), false, "released with the call");
        return { args: request.args, cwd: request.cwd, env: { ...rest } };
      });
  };
  const caller = { GOENV: "off", HOME: root, KEPT: "from the caller" };
  const effective = { ...caller, GOROOT: go.sdk, GOWORK: "auto" };
  assert.deepEqual(send(queries.env), [
    {
      args: ["env", "-json", "GOFLAGS", "GOROOT", "GOVERSION", "GOENV"],
      cwd: module,
      env: effective,
    },
    {
      args: ["env", "-json", "GOVERSION"],
      cwd: module,
      env: { ...effective, GOTOOLCHAIN: "local", GOWORK: "off" },
    },
  ]);
  assert.deepEqual(send(queries.list), [
    {
      args: [
        "list",
        "-trimpath",
        "-buildvcs=false",
        "-find",
        "-e",
        "-json=Dir,Name,GoFiles,CgoFiles,Error",
        "./a",
        "./b",
      ],
      cwd: module,
      env: caller,
    },
  ]);
  assert.deepEqual(send(queries.work, "work"), [
    { args: ["work", "use"], cwd: module, env: effective },
  ]);
  const [manifest, ...others] = send(queries.mod, "mod");
  assert.deepEqual(others, []);
  assert.deepEqual(
    { args: manifest!.args, env: manifest!.env },
    {
      args: ["mod", "edit", "-json", path.join(module, "go.mod")],
      env: effective,
    },
  );
  assert.ok(
    path.relative(root, manifest!.cwd).startsWith(".."),
    "a deep module cannot make the working directory too long",
  );

  // A refused toolchain is located by the launcher alone, then asked again.
  const { GOENV: _, ...unnamed } = env;
  const refused = { ...unnamed, APPDATA: root, GOTOOLCHAIN: "invalid" };
  const recovery = send(() =>
    GoEnvironmentReading.withRecoveryObservations(
      () => {},
      () =>
        assert.equal(
          GoEnvironmentReading.read(go.binary, module, refused, [], new Map()),
          undefined,
        ),
    ),
  );
  const question = ["env", "-json", "GOROOT", "GOVERSION", "GOENV"];
  assert.deepEqual(
    recovery.map(({ args }) => args),
    [question, ["env", "-json", "GOENV"], question],
  );
  assert.deepEqual(
    [recovery[1]!.env.GOTOOLCHAIN, recovery[1]!.env.GOWORK],
    ["local", "off"],
  );
  assert.equal(recovery[1]!.env.GOFLAGS, " ");

  // 2. Each failure keeps its cause; an environment query has no answer.
  const native = (code: string) =>
    Object.assign(new Error(`spawnSync go ${code}`), { code });
  const failures: [answerCommands.IReply, RegExp][] = [
    [{ status: 1, stderr: "go: refused\n" }, /asks" failed:\ngo: refused$/],
    [{ status: 2, stdout: "printed\n" }, /asks" failed:\nprinted$/],
    [{ status: 3 }, /asks" failed:\ngo exited with status 3 and printed noth/],
    [{ signal: "SIGKILL" }, /asks" failed:\ngo was ended by SIGKILL$/],
    [
      { signal: "SIGTERM", stderr: "go: downloading\n" },
      /asks" failed:\ngo: downloading\ngo was ended by SIGTERM$/,
    ],
    [{ error: native("ETIMEDOUT") }, /failed to spawn .*ETIMEDOUT/],
    [{ error: native("ENOENT") }, /failed to spawn .*ENOENT/],
  ];
  for (const name of ["env", "list", "mod", "work"] as const)
    for (const [reply, message] of failures) {
      failing = { name, reply };
      if (name === "env")
        assert.equal(go.run(queries.env), undefined, String(message));
      else assert.throws(() => go.run<unknown>(queries[name]), message, name);
      if (name === "work")
        assert.throws(
          () => go.run<unknown>(queries.work),
          /setting the Go workspace version for plugin "asks"/,
        );
    }

  // An answer of another shape is not an empty answer.
  const dir = JSON.stringify(path.join(module, "a"));
  for (const [name, message, answers] of [
    ["env", undefined, ["", "{", "null", "[]", "42"]],
    ["mod", /returned invalid JSON/, ["", '{"Module":', "go: hint\n{}"]],
    [
      "mod",
      /returned no module record/,
      [
        "null",
        "[]",
        "42",
        '{"Module":{"Path":7}}',
        '{"Replace":{}}',
        '{"Replace":[null]}',
        '{"Replace":[{"Old":{"Path":"m"},"New":{"Path":1}}]}',
      ],
    ],
    ["list", /returned no package metadata/, ["", `{"Dir":${dir}}`]],
    ["list", /invalid Go package metadata stream/, ["go: hint", "[]"]],
    ["list", /incomplete Go package metadata/, ["{", `{"Dir":${dir}`]],
    [
      "list",
      /invalid Go package metadata fields/,
      ['{"Dir":7}', '{"Name":[]}', '{"GoFiles":[1]}', '{"Error":{}}'],
    ],
    ["list", /ENOENT/, [JSON.stringify({ Dir: path.join(module, "gone") })]],
  ] as const)
    for (const stdout of answers) {
      failing = { name, reply: { stdout } };
      if (message === undefined)
        assert.equal(go.run(queries.env), undefined, stdout);
      else assert.throws(() => go.run<unknown>(queries[name]), message, stdout);
    }
  failing = undefined;
  assert.equal(go.run(queries.mod).modulePath, "example.com/module");

  // 3. cmd.exe runs a batch wrapper from placeholders it expands once.
  const wrapper = path.join(root, "tool", "go.cmd");
  TestProject.writeFiles(root, { "tool/go.cmd": "@echo off\n" });
  const launch = (binary: string, platform: NodeJS.Platform) => {
    let request: answerCommands.ICommand | undefined;
    const result = answerCommands(
      (command) => {
        request = command;
        return { status: 5, stderr: "said", stdout: "\u00e9" };
      },
      () =>
        spawnGoTool(binary, ["build", 'a "b" %PATH% !x!', "C:\\dir\\"], {
          cwd: module,
          encoding: "utf8",
          env: { ...env, COMSPEC: "C:\\cmd.exe", PATHEXT: ".EXE;.CMD" },
          platform,
          projectRoot: root,
        }),
    );
    return { request, result };
  };
  for (const binary of [wrapper, path.join(root, "tool", "go")]) {
    const { request, result } = launch(binary, "win32");
    assert.equal(request!.binary, "C:\\cmd.exe");
    assert.deepEqual(request!.args.slice(0, 4), ["/d", "/v:off", "/s", "/c"]);
    assert.equal(request!.args.length, 5);
    assert.match(
      request!.args[4]!,
      /^"%(\w+_ARG_)0% %\1(?:1)% %\1(?:2)% %\1(?:3)%"$/,
    );
    assert.deepEqual(
      [...request!.args[4]!.matchAll(/%(\w+)%/g)].map(
        ([, name]) => request!.env[name!],
      ),
      [`"${wrapper}"`, '"build"', '"a \\"b\\" %PATH% !x!"', '"C:\\dir\\\\"'],
    );
    assert.equal(request!.env.KEPT, "from the caller");
    assert.equal(request!.options.windowsVerbatimArguments, true);
    assert.equal(request!.options.shell, false);
    assert.deepEqual(
      [result.status, result.stdout, result.stderr],
      [5, "\u00e9", "said"],
    );
  }
  const absent = launch(path.join(root, "tool", "absent.cmd"), "win32");
  assert.equal(absent.request, undefined);
  const error = absent.result.error as NodeJS.ErrnoException;
  assert.equal(error.code, "ENOENT");
  assert.ok(error.errno! < 0);
  for (const [binary, platform] of [
    [go.binary, "win32"],
    [go.binary, "linux"],
    [wrapper, "darwin"],
  ] as const) {
    const { request } = launch(binary, platform);
    assert.equal(request!.binary, binary);
    assert.deepEqual(request!.args, [
      "build",
      'a "b" %PATH% !x!',
      "C:\\dir\\",
    ]);
    assert.notEqual(request!.options.windowsVerbatimArguments, true);
  }
}
