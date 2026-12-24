import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerLine } from "../../../../../packages/ttsc/src/plugin/internal/source/CompilerLine";
import { CompilerTarget } from "../../../../../packages/ttsc/src/plugin/internal/source/CompilerTarget";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a project gets the compiler target of the compiler it installed, and
 * a custom compiler is asked for its version once per content.
 *
 * Every launch is a new process, and each one used to ask a custom compiler
 * again after its bytes were proven unchanged (samchon/ttsc#1852).
 *
 * 1. Classify versions: older ones are refused, newer ones fall back.
 * 2. Change the installed manifest and collect the warnings.
 * 3. Ask a custom compiler: the exact request and every kind of answer.
 * 4. Keep its answer in a record store until its bytes move.
 *
 * @evidence contracts/testing.md#behavioral-verification CompilerTarget.resolve reads real manifests and custom compiler files, with a fresh record store per call as separate launches have.
 * @evidence contracts/testing.md#independent-expectations Literal versions, warnings and requests specify the minimum, the fallback and the query. The authored answers alternate between two lines, so a reused answer shows which run gave it.
 * @evidence contracts/testing.md#distinguishing-cases Older, supported, newer and unreadable versions; an absent compiler and a missing override; a script against a native custom compiler; a refused, killed, unstartable and garbled answer; unchanged against rewritten bytes, and bytes that move while the compiler answers.
 * @evidence contracts/testing.md#execution-ownership A unit that starts no process: `answerCommands` answers for the custom compiler and the warnings go to the case. One temporary project owns every file.
 */
export function test_compilertarget_selects_the_line_of_the_installed_compiler(): void {
  // 1. The line of a version text.
  for (const version of ["6.0.3", "7.0.0", "7.0.2", "7.0.1-rc"])
    assert.throws(() => CompilerLine.of(version), /requires TypeScript 7\.1/);
  for (const [version, line, newer] of [
    ["7.1.0", "7.1", false],
    ["7.1.0-dev.20261019.1", "7.1", false],
    ["Version 7.1.0-dev.20261020.3", "7.1", false],
    ["7.2.0", "7.1", true],
    ["8.0.0", "7.1", true],
    ["custom", "7.1", false],
    ["", "7.1", false],
  ] as const)
    assert.deepEqual(
      CompilerLine.of(version),
      { line, newer },
      JSON.stringify(version),
    );

  // 2. The installed package, which needs no command.
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-compiler-target-"),
  );
  const platform = `typescript-${process.platform}-${process.arch}`;
  const executable = process.platform === "win32" ? "tsc.exe" : "tsc";
  TestProject.writeFiles(path.join(root, "node_modules"), {
    [`@typescript/${platform}/lib/${executable}`]: "",
    [`@typescript/${platform}/package.json`]: JSON.stringify({
      name: `@typescript/${platform}`,
      version: "0.0.0",
    }),
  });
  const env: NodeJS.ProcessEnv = { PATH: root };
  const warnings: string[] = [];
  const requests: answerCommands.ICommand[] = [];
  let reply: answerCommands.IReply = {};
  let during = () => {};
  const resolve = (
    selected: NodeJS.ProcessEnv,
    store?: PluginContentIdentities.Store,
  ) =>
    answerCommands(
      (command) => {
        requests.push(command);
        during();
        return reply;
      },
      () =>
        CompilerTarget.resolve(root, selected, store, undefined, (text) =>
          warnings.push(text),
        ),
    );
  const install = (version: string) =>
    TestProject.writeFiles(root, {
      "node_modules/typescript/package.json": JSON.stringify({
        name: "typescript",
        version,
      }),
    });
  // The build itself reports a compiler that cannot be found.
  assert.equal(resolve(env), "7.1", "no installed compiler");
  install("7.0.2");
  assert.throws(() => resolve(env), /requires TypeScript/);
  assert.equal(
    resolve({ ...env, TTSC_TSGO_BINARY: path.join(root, "missing") }),
    "7.1",
    "a missing override is not replaced by the installed compiler",
  );
  for (const version of ["7.1.0-dev.20261020.3", "7.2.0", "7.2.0", "8.0.0"]) {
    install(version);
    assert.equal(resolve(env), "7.1");
  }
  assert.deepEqual(
    warnings,
    ["7.2.0", "8.0.0"].map(
      (version) =>
        `ttsc: TypeScript ${version} is newer than every compiler target this ttsc supports; using the TypeScript 7.1 compiler target.\n`,
    ),
    "each newer version warns once",
  );
  assert.equal(requests.length, 0);

  // 3. A custom compiler: a script runs under this Node, a binary by itself.
  const script = path.join(root, "custom-tsc.cjs");
  const native = path.join(root, "custom-tsc");
  for (const file of [script, native]) fs.writeFileSync(file, "custom");
  for (const [file, binary, args] of [
    [script, process.execPath, [script, "--version"]],
    [native, native, ["--version"]],
  ] as const) {
    const selected = { ...env, TTSC_TSGO_BINARY: file };
    requests.length = 0;
    reply = { stdout: "Version 7.1.0-dev.20261020.3\n" };
    assert.equal(resolve(selected), "7.1");
    assert.deepEqual(
      requests.map((request) => ({
        args: request.args,
        binary: request.binary,
        cwd: request.cwd,
        env: { ...request.env },
      })),
      [{ args, binary, cwd: root, env: selected }],
    );
  }
  const custom = { ...env, TTSC_TSGO_BINARY: script };
  reply = { stdout: "Version 7.0.0\n" };
  assert.throws(() => resolve(custom), /requires TypeScript/);
  // A compiler that cannot say its version is not refused for it.
  for (const answer of [
    { status: 1, stdout: "Version 7.0.0\n" },
    { signal: "SIGKILL", stdout: "Version 7.0.0\n" },
    { error: new Error("spawnSync ENOENT") },
    { stdout: "" },
    { stdout: "\u0000garbled" },
  ] satisfies answerCommands.IReply[]) {
    reply = answer;
    assert.equal(resolve(custom), "7.1", JSON.stringify(answer));
  }

  // 4. An answer is kept for the bytes that gave it.
  const asks = (stdout: string, status = 0) => {
    const start = requests.length;
    reply = { status, stdout };
    AuthoredGoTool.settle();
    let line: string | undefined;
    try {
      line = resolve(
        custom,
        PluginContentIdentities.open({
          cacheDir: path.join(root, "cache"),
          env: custom,
          projectRoot: root,
        }),
      );
    } catch (error) {
      assert.match(String(error), /requires TypeScript/);
    }
    return { asked: requests.length - start, line };
  };
  assert.deepEqual(asks("", 1), { asked: 1, line: "7.1" });
  assert.deepEqual(
    asks("Version 7.1.0\n"),
    { asked: 1, line: "7.1" },
    "a failed query is no answer to keep",
  );
  assert.deepEqual(asks("Version 7.0.0\n"), { asked: 0, line: "7.1" });
  fs.appendFileSync(script, " rebuilt");
  assert.deepEqual(
    asks("Version 7.0.0\n"),
    { asked: 1, line: undefined },
    "new bytes are asked again",
  );
  assert.deepEqual(
    asks("Version 7.1.0\n"),
    { asked: 0, line: undefined },
    "a kept version is checked like a fresh one",
  );
  during = () => fs.appendFileSync(script, " during");
  assert.equal(asks("Version 7.1.0\n").asked, 0);
  fs.appendFileSync(script, " again");
  assert.equal(asks("Version 7.1.0\n").asked, 1);
  during = () => {};
  assert.equal(asks("Version 7.0.0\n").asked, 1, "bytes moved under the query");

  const base = { GOFLAGS: "-tags=netgo -trimpath" };
  assert.equal(CompilerTarget.buildEnv(base, "7.1", root), base);
}
