import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";

import { LexicalResolverThread } from "../../../../../packages/ttsc/src/compiler/internal/project/LexicalResolverThread";
import { observeLexicalPackagePath } from "../../../../../packages/ttsc/src/compiler/internal/project/observeLexicalPackagePath";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the thread that looks up a package path keeps the conditions of its
 * process and runs none of its preloads.
 *
 * The thread starts with the process's options by default. A preload it ran
 * again would execute the user's code twice, and a dropped condition would name
 * another file than the one the process loads.
 *
 * 1. Project startup options from the environment and the command line, in each
 *    spelling Node admits, and conditions a hook reported, for both generations
 *    of the `require(esm)` switch.
 * 2. Build the options of the thread from an environment that carries preloads.
 * 3. Ask the real thread for one package under two condition sets, and for one
 *    behind a link.
 *
 * @evidence contracts/testing.md#behavioral-verification The projection and options are the ones the observer starts its thread with, and Node's own resolver answers in that thread.
 * @evidence contracts/testing.md#independent-expectations Each argument list is a literal from OptionsParser::Parse in Node's src/node_options-inl.h (v22.15.0 and v24.0.0), and each condition selects its own authored file.
 * @evidence contracts/testing.md#distinguishing-cases Environment and command line, joined and separate values, quoted and unterminated text, preloads before and after a condition, present and absent default conditions, and either variable spelling.
 * @evidence contracts/testing.md#execution-ownership A unit with one worker thread in one temporary project; no process starts.
 */
export function test_lexical_package_worker_keeps_conditions_without_replaying_preloads(): void {
  // 1. The arguments.
  const modern = new Set(["--no-require-module"]);
  const project = (
    nodeOptions: string | undefined,
    execArgv: string[],
    conditions?: string[],
    allowed: ReadonlySet<string> = modern,
  ) =>
    LexicalResolverThread.options(conditions, {
      allowed,
      execArgv,
      nodeOptions,
    });
  const ledger = new TestFailureLedger();
  for (const [nodeOptions, execArgv, expected] of [
    [undefined, [], []],
    [
      '--conditions="env condition" --require="/preload one.cjs"',
      ["--max-old-space-size=512", "--conditions=cli", "--import", "file:///x"],
      ["--conditions=env condition", "--conditions=cli"],
    ],
    [
      "-r /preload.cjs -C env",
      ["-C", "cli", "--require", "/preload.cjs"],
      ["--conditions=env", "--conditions=cli"],
    ],
    [
      "--no_addons",
      ["--experimental-require-module", "--no-warnings"],
      ["--no-addons", "--experimental-require-module"],
    ],
    // A short option takes no joined value, and a switch ignores its own.
    [
      "--no-addons=1",
      ["-C=cli", "--conditions=a,b"],
      ["--no-addons", "--conditions=a,b"],
    ],
    // A hyphen is escaped in a value of its own, not in a joined one.
    [
      "-C \\-env",
      ["--conditions=\\-cli"],
      ["--conditions=-env", "--conditions=\\-cli"],
    ],
    ['--conditions="open', ["--conditions"], []],
  ] as const)
    ledger.row(`${nodeOptions} ${execArgv.join(" ")}`, () =>
      assert.deepEqual(project(nodeOptions, [...execArgv]), expected),
    );
  for (const [conditions, allowed, expected] of [
    [["node", "require", "module-sync", "node-addons"], modern, []],
    [
      ["require", "custom", "node", "module-sync"],
      modern,
      ["--conditions=custom", "--no-addons"],
    ],
    [["node", "node-addons"], modern, ["--no-require-module"]],
    [
      ["node", "node-addons"],
      new Set<string>(),
      ["--no-experimental-require-module"],
    ],
  ] as const)
    ledger.row(`${conditions.join(" ")} of ${allowed.size} switches`, () =>
      assert.deepEqual(
        project(
          "--conditions=ignored",
          ["-C", "ignored"],
          [...conditions],
          allowed,
        ),
        expected,
      ),
    );
  ledger.throwIfFailed("a startup option was projected wrong");

  // 2. The thread's options.
  const environment = { KEPT: "1", NODE_OPTIONS: "--require=/preload.cjs" };
  assert.deepEqual(
    LexicalResolverThread.workerOptions(["--conditions=cli"], environment),
    {
      env: { KEPT: "1" },
      eval: true,
      execArgv: ["--preserve-symlinks", "--conditions=cli"],
    },
  );
  assert.equal(environment.NODE_OPTIONS, "--require=/preload.cjs");

  // 3. The real thread.
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "node_modules/preset/default.json": "{}",
      "node_modules/preset/one.json": "{}",
      "node_modules/preset/package.json": JSON.stringify({
        exports: {
          "./context": {
            "request-one": "./one.json",
            "request-two": "./two.json",
            default: "./default.json",
          },
        },
      }),
      "node_modules/preset/two.json": "{}",
      "store/linked/index.json": "{}",
      "store/linked/package.json": '{"main":"index.json"}',
    }),
  );
  const from = path.join(root, "tsconfig.json");
  fs.symlinkSync(
    path.join(root, "store", "linked"),
    path.join(root, "node_modules", "linked"),
    "junction",
  );
  // Node versions whose hooks never see `require.resolve` apply no condition.
  let hooked = false;
  const hook = registerHooks({
    resolve: (specifier, context, next) => {
      hooked = true;
      return next(specifier, context);
    },
  });
  try {
    createRequire(from).resolve("preset/context");
  } finally {
    hook.deregister();
  }
  const base = ["node", "require", "node-addons", "module-sync"];
  for (const [conditions, file] of [
    [["request-one"], "preset/one.json"],
    [["request-two"], "preset/two.json"],
    [[], "preset/default.json"],
    // A link keeps its own spelling.
    [[], "linked/index.json"],
  ] as const)
    ledger.row(file, () => {
      const observed = observeLexicalPackagePath(
        from,
        file.startsWith("linked") ? "linked" : "preset/context",
        [...base, ...conditions],
      );
      // Without the hook, only the conditions the thread started with answer.
      if (hooked || observed !== undefined)
        assert.equal(observed, path.join(root, "node_modules", file));
    });
  ledger.throwIfFailed("the thread named another file");
  assert.equal(observeLexicalPackagePath(from, "absent", base), undefined);
}
