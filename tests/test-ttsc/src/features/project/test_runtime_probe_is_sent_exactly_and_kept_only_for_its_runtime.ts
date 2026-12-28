import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { TtsxNodeOptions } from "../../../../../packages/ttsc/src/internal/TtsxNodeOptions";
import { javascriptRuntimeCapabilities } from "../../../../../packages/ttsc/src/internal/javascriptRuntimeCapabilities";
import { resolveNodeBinary } from "../../../../../packages/ttsc/src/internal/resolveNodeBinary";
import { CapabilityResolutionFormat } from "../../../../../packages/ttsc/src/plugin/internal/CapabilityResolutionFormat";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies how a JavaScript runtime is asked what it is, what every answer
 * means, and that an answer is kept only for the executable that gave it.
 *
 * The probe costs a process start on every launch, so its answer is recorded. A
 * wrapper, a relative name or a startup file can select another runtime while
 * the probed file stays the same, so none of those may be recorded.
 *
 * 1. Compare the request and run its program against a supplied Node and Bun.
 * 2. Keep a proven answer in the process and, after the runtime was replaced and
 *    restored, from the record store.
 * 3. Answer with every failure and every foreign shape; none is kept. A probe that
 *    is stopped at its deadline is an error, not an answer. Probe runtimes no
 *    record can name, which must not even be read for one.
 * 4. Select the first candidate that is a Node with hooks. Ask no candidate twice,
 *    and select none when none qualifies.
 *
 * @evidence contracts/testing.md#behavioral-verification The production probe and selector run against real files and a real record store, and the probe's own program is executed.
 * @evidence contracts/testing.md#independent-expectations The request and features are literals. Each number of probes follows from what the row changed.
 * @evidence contracts/testing.md#distinguishing-cases Spawn errors, signals, statuses, malformed, empty and mistyped answers, a relative or foreign executable, a runtime replaced meanwhile, options that load no code, select files or preload a trusted module, a preload graph that differs, a preload edited under one name, a link led to a twin, bare and relative names in two folders, a candidate that appears later, one candidate under two names and no candidate at all.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder; every probe is answered here, so no process starts.
 */
export function test_runtime_probe_is_sent_exactly_and_kept_only_for_its_runtime(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-runtime-probe-"),
  );
  const cache = path.join(root, "cache");
  const consumer = path.join(root, "consumer");
  fs.mkdirSync(consumer);
  const write = (name: string, text: string): string => {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    return file;
  };
  const clean: NodeJS.ProcessEnv = {
    NODE_OPTIONS: undefined,
    TTSC_NODE_BINARY: undefined,
    [TtsxNodeOptions.RECORD]: undefined,
  };
  const opened = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir: cache,
    env: SidecarEnvironment.merge(process.env, clean),
  });
  assert.ok(opened);
  // Node can lie on a drive this store has no clock for, and each proof would
  // then read its hundred megabytes again. The case supplies that clock.
  const installed = fs.statSync(process.execPath, { bigint: true });
  const { ctimeNs, mtimeNs } = installed;
  const identities: PluginContentIdentities.Store = {
    ...opened,
    references: new Map([
      [installed.dev, (ctimeNs > mtimeNs ? ctimeNs : mtimeNs) + 1n],
      ...opened.references,
    ]),
  };
  const node = { bun: false, registerHooks: true };
  const healthy = ({ binary }: { binary: string }) =>
    AuthoredDescriptorEvaluator.runtime(binary);
  let reply: (command: answerCommands.ICommand) => answerCommands.IReply =
    healthy;
  const probe = (runtime: string, env: NodeJS.ProcessEnv = {}, cwd = root) => {
    const sent: answerCommands.ICommand[] = [];
    let proved: boolean | undefined;
    const answer = (command: answerCommands.ICommand) => {
      sent.push(command);
      return reply(command);
    };
    const value = answerCommands(
      answer,
      () =>
        javascriptRuntimeCapabilities(
          runtime,
          { ...clean, ...env },
          cwd,
          identities,
          (value) => (proved = value),
          [consumer],
        ),
      answer,
    );
    return { proved, sent, value };
  };

  // 1. The request.
  const runtime = write("runtime", "authored node");
  const other = write("other", "authored other");
  // One whole second for every version of a file whose size stays, too: only its
  // bytes then tell the versions apart.
  const stamp = new Date(1_700_000_000_000);
  fs.utimesSync(runtime, stamp, stamp);
  AuthoredGoTool.settle();
  const first = probe(runtime);
  assert.deepEqual(first.value, { ...node, executable: runtime });
  assert.equal(first.proved, true);
  assert.equal(first.sent.length, 1);
  const [command] = first.sent as [answerCommands.ICommand];
  assert.equal(command.binary, runtime);
  assert.equal(command.cwd, root);
  assert.equal(command.args.length, 2);
  assert.equal(command.args[0], "-e");
  assert.equal(command.env.NODE_OPTIONS, undefined);
  assert.deepEqual(command.options.additionalProjectRoots, [consumer]);
  assert.deepEqual(
    [
      command.options.encoding,
      command.options.timeout,
      command.options.windowsHide,
    ],
    ["utf8", 30_000, true],
  );
  /** Run a probe's program as another runtime would. */
  const answerOf = (
    program: string,
    host: { bun?: boolean; cache?: string[]; hooks?: boolean } = {},
  ): unknown => {
    let printed = "";
    const required = Object.assign(
      (name: string) =>
        name === "node:module"
          ? host.hooks === false
            ? {}
            : { registerHooks: () => undefined }
          : createRequire(import.meta.url)(name),
      {
        cache: Object.fromEntries(
          (host.cache ?? []).map((name) => [name, {}] as const),
        ),
      },
    );
    new Function("require", "process", "globalThis", program)(
      required,
      {
        execPath: "/runtime",
        stdout: { write: (text: string) => (printed += text) },
      },
      host.bun ? { Bun: {} } : {},
    );
    return JSON.parse(printed);
  };
  const program = command.args[1]!;
  assert.deepEqual(answerOf(program), { ...node, executable: "/runtime" });
  assert.deepEqual(answerOf(program, { bun: true, hooks: false }), {
    bun: true,
    executable: "/runtime",
    registerHooks: false,
  });

  // 2. A proven answer, in this process and across processes.
  const again = probe(runtime);
  assert.deepEqual([again.sent.length, again.proved], [0, true]);
  assert.deepEqual(again.value, first.value);
  again.value.registerHooks = false;
  assert.equal(probe(runtime).value.registerHooks, true, "answers are copies");
  assert.equal(
    probe(runtime, { NODE_OPTIONS: "  " }).sent.length,
    0,
    "empty options are no options",
  );
  const replace = (text: string): void => {
    fs.writeFileSync(runtime, text);
    fs.utimesSync(runtime, stamp, stamp);
    AuthoredGoTool.settle();
  };
  replace("authored NODE");
  assert.equal(probe(runtime).sent.length, 1, "the bytes changed");
  replace("authored node");
  const recorded = probe(runtime);
  assert.deepEqual([recorded.sent.length, recorded.proved], [0, true]);
  assert.deepEqual(recorded.value, first.value);

  // A link names whichever runtime it leads to now, however alike the two are.
  const link = path.join(root, "selected");
  const lead = (name: string, bytes: string): void => {
    const target = write(`${name}/runtime`, bytes);
    fs.utimesSync(target, stamp, stamp);
    if (fs.existsSync(link)) fs.unlinkSync(link);
    fs.symlinkSync(
      path.dirname(target),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );
    AuthoredGoTool.settle();
  };
  const linked = path.join(link, "runtime");
  for (const [name, bytes] of [
    ["linked/one", "abc"],
    ["linked/two", "abd"],
  ] as const) {
    lead(name, bytes);
    reply = () => AuthoredDescriptorEvaluator.runtime(linked);
    assert.equal(probe(linked).sent.length, 1, name);
    assert.equal(probe(linked).sent.length, 0, name);
  }
  reply = healthy;

  // 3. Answers that say nothing, or something about another executable.
  const unsupported = { bun: false, registerHooks: false };
  const text = (stdout: string): answerCommands.IReply => ({ stdout });
  const json = (value: unknown) => text(JSON.stringify(value));
  const rows: [
    name: string,
    reply: (file: string) => answerCommands.IReply,
    value: (file: string) => object,
    kept?: true,
  ][] = [
    [
      "a missing program",
      () => ({ error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) }),
      () => unsupported,
    ],
    ["a killed probe", () => ({ signal: "SIGKILL" }), () => unsupported],
    [
      "a refused option",
      (file) => ({
        ...AuthoredDescriptorEvaluator.runtime(file),
        status: 9,
        stderr: "bad option",
      }),
      () => unsupported,
    ],
    ["no output", () => ({}), () => unsupported],
    ["another program", () => text("not-json"), () => unsupported],
    ["a cut answer", () => text('{"bun":false'), () => unsupported],
    ["no record", () => text("null"), () => unsupported],
    [
      "mistyped features",
      (file) => json({ bun: "yes", executable: file, registerHooks: 1 }),
      (executable) => ({ ...unsupported, executable }),
      true,
    ],
    ["no executable", () => json(node), () => node],
    [
      "a relative executable",
      () => json({ ...node, executable: "node" }),
      () => node,
    ],
    [
      "a wrapper",
      () => AuthoredDescriptorEvaluator.runtime(other),
      () => ({ ...node, executable: other }),
    ],
    [
      "a runtime replaced meanwhile",
      (file) => {
        fs.appendFileSync(file, "x");
        return AuthoredDescriptorEvaluator.runtime(file);
      },
      (executable) => ({ ...node, executable }),
    ],
    [
      "Bun",
      (file) => json({ bun: true, executable: file, registerHooks: false }),
      (executable) => ({ bun: true, executable, registerHooks: false }),
      true,
    ],
  ];
  const ledger = new TestFailureLedger();
  for (const [index, [name, answer, value, kept = false]] of rows.entries())
    ledger.row(name, () => {
      const file = write(`rows/${index}`, name);
      reply = () => answer(file);
      try {
        for (const repeats of [1, kept ? 0 : 1]) {
          const { proved, sent, value: actual } = probe(file);
          assert.deepEqual(actual, value(file));
          assert.equal(proved, kept);
          assert.equal(sent.length, repeats);
        }
      } finally {
        reply = healthy;
      }
      if (kept) return;
      assert.deepEqual(probe(file).value, { ...node, executable: file });
      assert.equal(probe(file).sent.length, 0, "then a good answer");
    });

  // A runtime that did not answer in time is not one without features.
  const hanging = (): answerCommands.IReply => ({
    error: Object.assign(new Error("ETIMEDOUT"), { code: "ETIMEDOUT" }),
    signal: "SIGKILL",
  });
  const stopped = {
    name: "CommandDeadlineError",
    message: /did not answer within 30 seconds and was stopped$/,
  };
  const slow = write("slow", "a slow runtime");
  AuthoredGoTool.settle();
  reply = hanging;
  assert.throws(() => probe(slow), stopped);
  if (process.platform !== "win32") {
    // The pipes meet the descriptor limit, and a broker asks at once. The same
    // process would only be refused again with files.
    let asked = 0;
    let retry: typeof reply = hanging;
    reply = (command) =>
      ++asked === 1
        ? { error: Object.assign(new Error("EBADF"), { code: "EBADF" }) }
        : retry(command);
    assert.throws(() => probe(slow), stopped);
    assert.equal(asked, 2, "a refused probe is started once more");
    // The broker writes how the runtime ended and what it printed into files.
    const scarce = write("scarce", "a runtime without low descriptors");
    AuthoredGoTool.settle();
    asked = 0;
    retry = ({ args }) => {
      const answer = { ...node, executable: scarce };
      fs.writeFileSync(args[4]!, JSON.stringify(answer));
      fs.writeFileSync(args[3]!, '{"pid":1,"signal":null,"status":0}');
      return {};
    };
    assert.deepEqual(probe(scarce).value, { ...node, executable: scarce });
    assert.equal(asked, 2, "a refused probe is started once more");
  }
  reply = healthy;
  assert.deepEqual(probe(slow).value, { ...node, executable: slow });

  // No record can name these, so none reads the executable to make one.
  const records = (): string[] =>
    fs.readdirSync(cache, { encoding: "utf8", recursive: true }).sort();
  const unread = write("unread", "never fingerprinted");
  AuthoredGoTool.settle();
  const before = records();
  for (const [name, file, env, cwd] of [
    ["a bare name", "node", {}, root],
    ["a relative name", `.${path.sep}unread`, {}, root],
    ["a resolution option", unread, { NODE_OPTIONS: "--conditions=x" }, root],
    ["an untrusted file", unread, { NODE_OPTIONS: `--require=${other}` }, root],
  ] as const)
    for (const pass of [1, 2])
      ledger.row(`${name} (${pass})`, () => {
        const { proved, sent } = probe(file, env, cwd);
        assert.deepEqual([proved, sent.length], [false, 1]);
        assert.equal(sent[0]!.binary, file);
      });
  assert.deepEqual(records(), before);
  // With options the runtime must also say that it started without a module.
  const inert = { NODE_OPTIONS: "--no-warnings" };
  for (const [preloadGraph, kept] of [
    [undefined, false],
    [[other], false],
    [[], true],
  ] as const) {
    reply = ({ binary }) => json({ ...node, executable: binary, preloadGraph });
    const { proved, sent } = probe(runtime, inert);
    assert.deepEqual([proved, sent.length], [kept, 1], String(preloadGraph));
  }
  reply = healthy;
  assert.equal(probe(runtime, inert).sent.length, 0, "options have a key");
  // Inside a ttsx run the user's options count, not the preloads ttsx added.
  const nested = TtsxNodeOptions.give(inert, "--require=/ttsx/preload.js");
  assert.equal(probe(runtime, nested).sent.length, 0);
  assert.equal(
    probe(unread, nested).sent[0]!.env.NODE_OPTIONS,
    "--no-warnings",
  );

  // A trusted preload counts only as the same graph in parent and child.
  const helper = write("preload/helper.js", "module.exports = 1;\n");
  const preload = write("preload/index.cjs", 'require("./helper");\n');
  const loaded = createRequire(preload);
  loaded(preload);
  try {
    const trusted = {
      NODE_OPTIONS: `--require=${JSON.stringify(preload)}`,
      TTSC_CACHE_TRUSTED_PRELOADS: preload,
    };
    const graph = [helper, preload].sort();
    const report = (preloadGraph?: unknown) => {
      reply = () =>
        json({ ...node, executable: process.execPath, preloadGraph });
      const { proved, sent } = probe(process.execPath, trusted);
      return { proved, sent };
    };
    for (const [name, value] of [
      ["no graph", undefined],
      ["a smaller graph", [preload]],
      ["another file", [helper, other]],
      ["a larger graph", [...graph, runtime].sort()],
    ] as const)
      ledger.row(`a trusted preload with ${name}`, () => {
        const { proved, sent } = report(value);
        assert.deepEqual([proved, sent.length], [false, 1]);
        assert.deepEqual(
          answerOf(sent[0]!.args[1]!, { cache: [preload, helper] }),
          { ...node, executable: "/runtime", preloadGraph: graph },
        );
      });
    assert.deepEqual(report(graph).proved, true);
    assert.equal(report(undefined).sent.length, 0, "the proven graph is kept");

    // Only the graph's bytes tell the two preloads apart, and a preload can
    // change what a plugin declares.
    const recordFile = () =>
      CapabilityResolutionFormat.resolutionFile({
        cwd: root,
        tsconfig: "tsconfig.json",
        env: SidecarEnvironment.merge(process.env, {
          ...clean,
          ...trusted,
          TTSC_CACHE_DIR: cache,
        }),
        identities,
      });
    const record = recordFile();
    assert.notEqual(record, null);
    assert.equal(recordFile(), record);
    fs.writeFileSync(helper, "module.exports = 2;\n");
    const edited = recordFile();
    assert.notEqual(edited, null);
    assert.notEqual(edited, record, "a changed preload has its own answers");
  } finally {
    delete loaded.cache[preload];
    delete loaded.cache[helper];
  }

  // 4. The first candidate that is a Node with hooks.
  reply = healthy;
  const select = (candidate: string, cwd: string) =>
    answerCommands(
      reply,
      () =>
        resolveNodeBinary(
          { ...clean, TTSC_NODE_BINARY: candidate },
          cwd,
          identities,
        ),
      (command) => {
        const file = path.resolve(command.cwd, command.binary);
        return fs.existsSync(file)
          ? reply({ ...command, binary: file })
          : { error: Object.assign(new Error("ENOENT"), { code: "ENOENT" }) };
      },
    );
  const relative = `.${path.sep}candidate`;
  const candidate = write("first/candidate", "candidate");
  const second = path.join(root, "second");
  fs.mkdirSync(second);
  assert.equal(select(relative, path.dirname(candidate)), candidate);
  assert.notEqual(select(relative, second), path.join(second, "candidate"));
  const late = write("second/candidate", "late");
  assert.equal(select(relative, second), late);
  reply = ({ binary }) =>
    AuthoredDescriptorEvaluator.runtime(
      binary,
      binary === late ? { bun: true } : {},
    );
  assert.notEqual(select(relative, second), late, "Bun is no Node");
  reply = ({ binary }) =>
    AuthoredDescriptorEvaluator.runtime(
      binary,
      binary === late ? { registerHooks: false } : {},
    );
  assert.notEqual(select(relative, second), late, "a Node without hooks");
  reply = ({ binary }) => (binary === late ? {} : healthy({ binary }));
  assert.notEqual(select(relative, second), late, "a program that is no Node");
  reply = ({ binary }) => (binary === late ? hanging() : healthy({ binary }));
  assert.throws(
    () => select(relative, second),
    stopped,
    "a slow Node is not exchanged for another one",
  );
  const only = write("third/candidate", "third");
  const asked: string[] = [];
  const none = (command: answerCommands.ICommand): answerCommands.IReply => {
    asked.push(command.binary);
    return {};
  };
  assert.equal(
    answerCommands(
      none,
      () =>
        resolveNodeBinary(
          { ...clean, TTSC_NODE_BINARY: only },
          second,
          identities,
          undefined,
          only,
        ),
      none,
    ),
    undefined,
  );
  assert.equal(asked.filter((binary) => binary === only).length, 1);
  assert.equal(asked.at(-1), "node", "the search path is the last resort");
  ledger.throwIfFailed("Runtimes were probed or believed wrongly");
}
