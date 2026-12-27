import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { runtimeCompileEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/build/runtimeCompileEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a project is keyed by the variables its processes read only when
 * every native plugin declares that it reads variables through the recorded
 * read; one undeclared host keeps the complete environment in the key.
 *
 * A native host may call `os.Getenv`, which nothing records. Dropping the whole
 * environment from such a project's key would reuse an emit compiled under
 * another value of a variable the host reads (samchon/ttsc#1852). What ttsx
 * itself adds for its program is no such value: keying it compiled one project
 * once per nesting depth (samchon/ttsc#2201).
 *
 * 1. Take the build identity of one project under a baseline environment.
 * 2. Vary an unread variable, the compiler's color setting and the case of a
 *    runtime channel under declared and undeclared hosts.
 * 3. Take it under the environment of a ttsx program, whose options are first
 *    ttsx's and then the program's own.
 * 4. Take it for an emit-only build, whose missing check must not pass for one.
 *
 * @evidence contracts/testing.md#behavioral-verification The production proof factory computes real build identities from an actual execution context; equality or inequality of two identities is the observable keying decision.
 * @evidence contracts/testing.md#independent-expectations An undeclared host can read any user variable. Only Windows treats a differently cased prefix as the same runtime channel. A declared host ignores unread variables.
 * @evidence contracts/testing.md#distinguishing-cases A declared host with an unread variable, the same host with a compiler-read variable, and an undeclared host with the unread variable separate a read-based key from a complete one; a mixed pair of hosts follows its undeclared member. Options ttsx gave and options the program set separate an inherited channel from a user's choice.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export. The resolvers and the proof factory run directly over an owned temporary project whose compiler, Node and host are small authored files; identities are computed without starting a compiler or building a native artifact.
 */
export function test_runtimebuildinputs_keys_undeclared_plugin_hosts_by_the_complete_environment(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"compilerOptions":{},"include":["src"]}',
      "src/main.ts": "export const value = 1;\n",
    }),
  );
  // Every identity reads its executables whole, so small files stand for the
  // compiler, Node and the native host.
  const compiler = new AuthoredCompiler(root);
  const [node, native] = ["authored-node", "authored-host"].map((name) => {
    const file = path.join(root, name);
    fs.writeFileSync(file, name, { mode: 0o755 });
    return file;
  }) as [string, string];
  const selected = BuildExecution.resolveExecutionContext({
    cwd: root,
    plugins: false,
    env: { TTSC_TSGO_BINARY: undefined },
  });
  assert.equal(selected.tsgo.binary, compiler.binary);
  // Only the declaration of the host's descriptor differs between the cases.
  const host = (declared: boolean): ITtscLoadedNativePlugin =>
    ({
      binary: native,
      capabilities: {
        emitObservations: true,
        ...(declared ? { environmentInputs: true as const } : {}),
      },
      config: {},
      kind: "executable",
      name: declared ? "declared" : "undeclared",
      source: root,
      stage: "transform",
    }) as unknown as ITtscLoadedNativePlugin;
  const identity = (
    plugins: ITtscLoadedNativePlugin[],
    env: NodeJS.ProcessEnv,
    unchecked = false,
  ): string => {
    const text = answerCommands(
      (command) => {
        throw new Error(`An unexpected command: ${command.binary}`);
      },
      () =>
        RuntimeBuildInputs.create(
          {
            emit: true,
            env: {
              NO_COLOR: undefined,
              FORCE_COLOR: undefined,
              E2E_UNREAD_VARIABLE: undefined,
              ...env,
              TTSC_NODE_BINARY: node,
            },
            forceEmitProvenance: true,
            skipDiagnosticsCheck: unchecked,
            isolateOutputsTo: path.join(root, "private-emit"),
            runtimeCacheDir: path.join(root, "cache/runtime-builds"),
          },
          { ...selected, nativePlugins: plugins },
        )?.identity(),
      (command) => AuthoredDescriptorEvaluator.runtime(command.binary),
    );
    assert.equal(typeof text, "string", "the build has a replayable identity");
    return text!;
  };
  const unread = { E2E_UNREAD_VARIABLE: "another invocation" };

  assert.equal(
    identity([host(true)], unread),
    identity([host(true)], {}),
    "a declared host ignores a variable nobody reads",
  );
  assert.notEqual(
    identity([host(true)], { FORCE_COLOR: "1" }),
    identity([host(true)], {}),
    "and follows one the compiler reads",
  );
  assert.notEqual(
    identity([host(false)], unread),
    identity([host(false)], {}),
    "an undeclared host follows every variable",
  );
  assert.notEqual(
    identity([host(true), host(false)], unread),
    identity([host(true), host(false)], {}),
    "one undeclared host decides for the project",
  );

  assert.notEqual(
    identity([host(true)], {}, true),
    identity([host(true)], {}),
    "an emit-only build is not the checked one",
  );

  // Only on Windows do these spellings all name a runtime channel (#3002).
  for (const name of [
    "TTSX_RUNTIME_MODE",
    "ttsx_runtime_mode",
    "Ttsx_Runtime_Mode",
  ]) {
    const first = { [name]: "first" };
    const second = { [name]: "second" };
    const channel =
      process.platform === "win32" || name === "TTSX_RUNTIME_MODE";
    assert.equal(
      identity([host(false)], first) === identity([host(false)], second),
      channel,
      name,
    );
    assert.equal(identity([host(true)], first), identity([host(true)], second));
  }

  // What a ttsx program's processes inherit, on top of this process's own.
  const program = {
    ...TtsxNodeOptions.give(process.env, "--require given-by-ttsx.js"),
    TTSC_TSGO_BINARY: selected.tsgo.binary,
    TTSX_RUNTIME_MANIFEST: path.join(root, "runtime-manifest.json"),
  };
  for (const declared of [true, false]) {
    assert.equal(
      identity([host(declared)], runtimeCompileEnvironment(program)!),
      identity([host(declared)], {}),
      "a build started by a ttsx program is the direct run's build",
    );
    assert.notEqual(
      identity(
        [host(declared)],
        runtimeCompileEnvironment({
          ...program,
          NODE_OPTIONS: "--no-deprecation",
        })!,
      ),
      identity([host(declared)], {}),
      "options the program set itself stay in the key",
    );
  }
  assert.equal(
    runtimeCompileEnvironment(undefined, { NODE_OPTIONS: "--user" }),
    undefined,
    "outside a ttsx program the caller's overlay is used as it is",
  );
}
