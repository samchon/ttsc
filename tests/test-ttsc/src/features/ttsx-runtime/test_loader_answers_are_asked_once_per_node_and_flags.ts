import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that Node is asked once how its loader treats an imported CommonJS
 * module, and again as soon as Node or its flags are others.
 *
 * The question costs a worker thread that runs every preload again. Each
 * process and thread of a program asked it (samchon/ttsc#2519). An answer kept
 * too long would hand modules a `require` without the TypeScript hooks.
 *
 * 1. Ask twice for each answer and count the questions.
 * 2. Change each fact about Node alone and count again. Under a preload of the
 *    user nothing is kept (samchon/ttsc#2724).
 * 3. End a question without an answer, keep nothing, and lose the executable.
 *
 * @evidence contracts/testing.md#distinguishing-cases Each fact changes alone, both answers are kept, and a question without an answer is told from the answer `false`.
 * @evidence contracts/testing.md#independent-expectations Every row states how often Node must be asked.
 * @evidence contracts/testing.md#behavioral-verification The real store keeps the answers on disk between calls that share nothing in memory.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no thread or process starts, and the runner removes the directory.
 */
export function test_loader_answers_are_asked_once_per_node_and_flags(): void {
  const root = TestProject.tmpdir("loader-answers-");
  const store = {
    root,
    version: "1.0.0",
    references: new Map<bigint, bigint>(),
    listings: new Set<bigint>(),
  };
  const executable = path.join(root, "node");
  fs.writeFileSync(executable, "one");
  fs.utimesSync(executable, 1_000, 1_000);
  const node = {
    arch: "x64",
    env: { NODE_OPTIONS: "--max-old-space-size=4096" },
    execArgv: ["--flag"],
    execPath: executable,
    platform: "linux",
    versions: { ...process.versions, node: "24.0.0" },
  } satisfies Parameters<typeof RuntimeLoaderCapabilities.identity>[0];

  let asked = 0;
  const ask = (
    process: Parameters<typeof RuntimeLoaderCapabilities.identity>[0],
    answer: boolean | undefined,
    keeps = true,
  ): boolean =>
    RuntimeLoaderCapabilities.recall(
      () =>
        keeps
          ? {
              read: (identity) =>
                PluginLoadAnswers.read(store, "loader", identity),
              write: (identity, value) =>
                PluginLoadAnswers.write(store, "loader", identity, value),
            }
          : undefined,
      () => RuntimeLoaderCapabilities.identity(process),
      () => {
        asked++;
        return answer;
      },
    );
  const questions = (task: () => void): number => {
    asked = 0;
    task();
    return asked;
  };

  // 1. The second asker reads what the first one learned.
  assert.equal(
    questions(() => {
      assert.equal(ask(node, true), true);
      assert.equal(ask(node, false), true);
    }),
    1,
  );

  // 2. Any other Node is asked itself, and its `false` is kept as well.
  const others = {
    arch: { ...node, arch: "arm64" as const },
    flags: { ...node, execArgv: [] },
    options: { ...node, env: {} },
    platform: { ...node, platform: "darwin" as const },
    version: { ...node, versions: { ...node.versions, node: "22.0.0" } },
    component: { ...node, versions: { ...node.versions, v8: "other" } },
  };
  for (const [name, other] of Object.entries(others))
    assert.equal(
      questions(() => {
        assert.equal(ask(other, false), false, name);
        assert.equal(ask(other, true), false, name);
      }),
      1,
      name,
    );
  // The executable is another one after an upgrade in place.
  for (const [text, time] of [
    ["longer", 1_000],
    ["longer", 2_000],
  ] as const) {
    fs.writeFileSync(executable, text);
    fs.utimesSync(executable, time, time);
    assert.equal(
      questions(() => ask(node, true)),
      1,
      `${text} ${time}`,
    );
  }

  // A preload can change the answer, and its flag does not name its content.
  const launcher = path.resolve(
    fileURLToPath(new URL(".", import.meta.url)),
    "../../../../../packages/ttsc/src/launcher/internal",
  );
  for (const [flags, times] of [
    [["-r", "a.js"], 2],
    [["--require", "a.js"], 2],
    [["--require=a.js"], 2],
    [["--import", "a.mjs"], 2],
    [["--import=a.mjs"], 2],
    [["--loader", "a.mjs"], 2],
    [["--experimental-loader=a.mjs"], 2],
    [["--experimental_loader=a.mjs"], 2],
    [["--experimental-config-file=a.json"], 2],
    [["--experimental-default-config-file"], 2],
    [["--require", "ttsc/register", "--import", "a.mjs"], 2],
    // The package's own preloads change only with its version.
    [["--require", "ttsc/register"], 1],
    [["-r", path.resolve(launcher, "../../register.ts")], 1],
    [[`--require=${path.join(launcher, "runtimeOwnerPreload.js")}`], 1],
    [["--require", path.join(launcher, "runtimeHookPreload.js")], 1],
    [["--requires", "a.js"], 1],
  ] as const) {
    const quoted = flags.map((flag) => JSON.stringify(flag)).join(" ");
    for (const [name, other] of [
      ["execArgv", { ...node, execArgv: [...flags] }],
      ["NODE_OPTIONS", { ...node, env: { NODE_OPTIONS: quoted } }],
    ] as const)
      assert.equal(
        questions(() => {
          assert.equal(ask(other, true), true);
          // Only a kept answer hides that Node would now say otherwise.
          assert.equal(ask(other, false), times === 1);
        }),
        times,
        `${name} ${quoted}`,
      );
  }
  assert.equal(
    questions(() => {
      ask({ ...node, env: { NODE_OPTIONS: '"open' } }, true);
      ask({ ...node, env: { NODE_OPTIONS: '"open' } }, true);
    }),
    2,
    "options that Node refuses",
  );

  // 3. What is no answer is asked again.
  const silent = { ...node, execArgv: ["--silent"] };
  assert.equal(
    questions(() => {
      assert.equal(ask(silent, undefined), false);
      assert.equal(ask(silent, true), true);
    }),
    2,
  );
  assert.equal(
    questions(() => {
      assert.equal(ask(node, false, false), false);
      assert.equal(ask(node, true, false), true);
    }),
    2,
    "a run without a cache",
  );
  fs.rmSync(executable);
  assert.equal(
    questions(() => {
      assert.equal(ask(node, false), false);
      assert.equal(ask(node, true), true);
    }),
    2,
    "an executable that cannot be observed",
  );
}
