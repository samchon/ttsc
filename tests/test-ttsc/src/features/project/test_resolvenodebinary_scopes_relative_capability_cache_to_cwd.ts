import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { resolveNodeBinary } from "../../../../../packages/ttsc/src/internal/resolveNodeBinary";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies the Node that runs ttsc's helpers is a runtime that proved it can,
 * asked again whenever its name or bytes can mean another program.
 *
 * A relative name selects one program per directory, and a runtime can be
 * replaced in place. An answer kept too long ran helpers with a program that
 * cannot load them.
 *
 * 1. Resolve one relative name in two directories, and a name whose file appears
 *    later.
 * 2. Resolve an absolute name twice, then after its bytes changed.
 * 3. Give a candidate every answer that proves nothing: the next candidate is
 *    asked, and none is left when all refuse.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual resolver over real candidate files; the launch owner answers each probe and records its order.
 * @evidence contracts/testing.md#independent-expectations Candidate paths, probe answers and the order of the four candidates are authored.
 * @evidence contracts/testing.md#distinguishing-cases One relative name under two directories, an unchanged, a replaced and a late file, and Bun, an old Node, a failure, a signal, cut text and a relative executable.
 * @evidence contracts/testing.md#execution-ownership A unit in one temporary directory; no candidate starts.
 */
export function test_resolvenodebinary_scopes_relative_capability_cache_to_cwd(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "first/runtime": "usable",
      "second/notes.txt": "",
    }),
  );
  const first = path.join(root, "first");
  const second = path.join(root, "second");
  const candidate = path.join(first, "runtime");
  const usable = (executable: string) => ({
    stdout: JSON.stringify({ bun: false, executable, registerHooks: true }),
  });
  const resolve = (
    selected: string,
    cwd: string,
    answer?: (file: string) => answerCommands.IReply,
    env: NodeJS.ProcessEnv = {},
  ) => {
    const asked: string[] = [];
    const binary = answerCommands(
      (command) => assert.fail(`${command.binary} is no probe`),
      () => resolveNodeBinary({ ...env, TTSC_NODE_BINARY: selected }, cwd),
      (command) => {
        assert.equal(command.args[0], "-e");
        assert.equal(command.args.length, 2);
        assert.equal(command.cwd, cwd);
        assert.equal(command.env.TTSC_NODE_BINARY, selected);
        assert.equal(command.options.timeout, 30_000);
        const file = path.resolve(cwd, command.binary);
        asked.push(command.binary);
        if (answer !== undefined) return answer(file);
        if (command.binary === process.execPath) return usable(file);
        if (!fs.existsSync(file))
          return { error: new Error(`spawnSync ${command.binary} ENOENT`) };
        return fs.readFileSync(file, "utf8") === "usable"
          ? usable(file)
          : { status: 126, stderr: "cannot execute binary file" };
      },
    );
    return { asked, binary };
  };

  // 1. A relative name.
  assert.deepEqual(resolve("./runtime", first), {
    asked: ["./runtime"],
    binary: candidate,
  });
  assert.equal(resolve("./runtime", second).binary, process.execPath);
  fs.writeFileSync(path.join(second, "runtime"), "usable");
  assert.equal(
    resolve("./runtime", second).binary,
    path.join(second, "runtime"),
    "a name that appeared is asked again",
  );

  // 2. An absolute name.
  assert.deepEqual(resolve(candidate, first), {
    asked: [candidate],
    binary: candidate,
  });
  assert.deepEqual(resolve(candidate, second), { asked: [], binary: candidate });
  fs.writeFileSync(candidate, "not a runtime");
  const replaced = resolve(candidate, first);
  assert.equal(replaced.asked[0], candidate);
  assert.equal(replaced.binary, process.execPath);

  // 3. Answers that prove nothing. The option is untrusted, so no answer is
  // kept, and the ambient candidates are asked as well.
  const env = { NODE_OPTIONS: "--conditions=unit" };
  const text = JSON.stringify({
    bun: false,
    executable: candidate,
    registerHooks: true,
  });
  for (const [name, reply] of [
    ["Bun", { stdout: text.replace("false", "true") }],
    ["a Node without hooks", { stdout: text.replace(/true/, "false") }],
    ["no executable", { stdout: '{"bun":false,"registerHooks":true}' }],
    [
      "a relative executable",
      { stdout: '{"executable":"node","registerHooks":true}' },
    ],
    ["a failure", { status: 1, stdout: text }],
    ["a signal", { signal: "SIGKILL", stdout: text }],
    ["a failed start", { error: new Error("spawnSync EACCES") }],
    ["cut text", { stdout: text.slice(0, -1) }],
    ["silence", {}],
  ] as const) {
    const next = resolve(
      candidate,
      first,
      (file) => (file === candidate ? { ...reply } : usable(process.execPath)),
      env,
    );
    assert.equal(next.binary, process.execPath, name);
    assert.deepEqual(next.asked, [candidate, process.execPath], name);
    const none = resolve(candidate, first, () => ({ ...reply }), env);
    assert.equal(none.binary, undefined, name);
    assert.deepEqual(none.asked, [candidate, process.execPath, "node"], name);
  }
}
