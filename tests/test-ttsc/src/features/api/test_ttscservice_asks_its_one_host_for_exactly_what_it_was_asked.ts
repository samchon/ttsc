import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TtscService } from "../../../../../packages/ttsc/src/TtscService";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredDescriptorEvaluator } from "../../internal/AuthoredDescriptorEvaluator";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies that a service starts one host for its project, names files as that
 * host does, and passes each answer on as the host gave it.
 *
 * The service holds no state of its own, so a wrong name, a split batch or an
 * answer it makes up shows as a stale module in a bundler
 * (samchon/ttsc#2350).
 *
 * 1. Start a service over a supplied plugin and read the host's request.
 * 2. Transform and update files inside and outside the project.
 * 3. Answer with a refusal, a wrong shape and the end of the host.
 * 4. Use a cancelled request and a disposed service.
 *
 * @evidence contracts/testing.md#distinguishing-cases Each request line is compared whole, a refusal stays apart from a failure and an absent file from a wrong answer.
 * @evidence contracts/testing.md#independent-expectations The lines and answers are the serve protocol written out by hand.
 * @evidence contracts/testing.md#behavioral-verification The public service runs whole; the plugin build and the host process are supplied.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process starts, every host ends in the case and the runner removes the project.
 */
export async function test_ttscservice_asks_its_one_host_for_exactly_what_it_was_asked(): Promise<void> {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-service-"));
  const root = path.join(parent, "app");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  const compiler = new AuthoredCompiler(root);
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, "{}");
  const main = path.join(root, "src", "main.ts");
  const outside = path.join(parent, "outside.ts");
  for (const file of [main, outside]) fs.writeFileSync(file, "");
  // Every service reads its Node whole, so a small file stands for it.
  const node = path.join(parent, "authored-node");
  fs.writeFileSync(node, "authored node", { mode: 0o755 });

  const lines: unknown[] = [];
  let answer = "";
  const starter = AuthoredHostProcess.starter({
    line: (line, host) => {
      lines.push(JSON.parse(line));
      if (answer === "end") {
        host.stderr.write("panic: out of memory\n");
        host.exit(2);
      } else if (answer !== "") host.stdout.write(`${answer}\n`);
    },
  });
  const plugins = (() => ({
    project: readProjectConfig({ cwd: root, tsconfig }),
    nativePlugins: [
      {
        binary: "/host",
        config: { transform: "probe", depth: 2 },
        kind: "executable",
        name: "probe",
        source: "/source",
        stage: "transform",
      },
    ],
  })) as unknown as typeof loadProjectPlugins;
  const open = (): TtscService =>
    compiler.run(
      () =>
        new TtscService(
          {
            cwd: root,
            env: {
              TTSC_BATCH: "1",
              TTSC_NODE_BINARY: node,
              TTSC_PROBE: "given",
            },
          },
          { plugins, start: starter.start },
        ),
      (command) => {
        assert.equal(command.binary, node);
        return AuthoredDescriptorEvaluator.runtime(node);
      },
    );
  const said = async <T>(reply: unknown, ask: () => Promise<T>): Promise<T> => {
    answer = typeof reply === "string" ? reply : JSON.stringify(reply);
    return ask();
  };

  // 1. The host's command.
  const service = open();
  assert.equal(starter.hosts.length, 1);
  const { args, binary, options } = starter.hosts[0]!.command;
  assert.equal(binary, "/host");
  assert.deepEqual(args, [
    "serve",
    `--tsconfig=${tsconfig}`,
    '--plugins-json=[{"config":{"transform":"probe","depth":2},"name":"probe","stage":"transform"}]',
    `--cwd=${root}`,
  ]);
  assert.equal(options.cwd, root);
  assert.equal(options.env!.TTSC_PROBE, "given");
  assert.equal(options.env!.TTSC_TSGO_BINARY, compiler.binary);
  assert.equal(options.env!.TTSC_NODE_BINARY, node);
  // A host that answers many requests is no batch of the build around it.
  assert.equal(options.env!.TTSC_BATCH, undefined);

  // 2. One line for each call, a batch included.
  assert.equal(
    await said({ found: true, typescript: "text" }, () =>
      service.transformFile("src/main.ts"),
    ),
    "text",
  );
  assert.equal(
    await said({ found: false }, () => service.transformFile(outside)),
    undefined,
  );
  assert.equal(
    await said({ updated: true }, () => service.updateFile(main, "one")),
    true,
  );
  const batch = [
    { fileName: "src/main.ts", content: "two" },
    { fileName: "../outside.ts", content: "" },
  ];
  assert.equal(
    await said({ updated: false }, () => service.updateFiles(batch)),
    false,
  );
  assert.deepEqual(lines.splice(0), [
    { file: main },
    { file: outside },
    { content: "one", update: main },
    {
      updates: [
        { content: "two", file: main },
        { content: "", file: outside },
      ],
    },
  ]);

  // 3. What is no answer is a failure, never an absent file or a refusal. An
  // answer of the wrong shape costs its own request; after a line that is no
  // object, or the end of the host, nothing is asked again.
  const ledger = new TestFailureLedger();
  for (const [reply, ask, message, survives] of [
    ["{", (held) => held.transformFile(main), /malformed reply: \{/, false],
    [{ updated: true }, (held) => held.transformFile(main), /reply/, true],
    [{ found: true }, (held) => held.updateFile(main, ""), /reply/, true],
    [{ updated: "yes" }, (held) => held.updateFiles(batch), /reply/, true],
    ["end", (held) => held.updateFile(main, ""), /^Error: panic: out/, false],
  ] as [
    string | object,
    (held: TtscService) => Promise<unknown>,
    RegExp,
    boolean,
  ][])
    await ledger.rowAsync(JSON.stringify(reply), async () => {
      const failing = open();
      try {
        await assert.rejects(() => said(reply, () => ask(failing)), message);
        lines.length = 0;
        const next = () =>
          said({ found: true, typescript: "next" }, () =>
            failing.transformFile(main),
          );
        if (survives) assert.equal(await next(), "next");
        else await assert.rejects(next, message);
        assert.equal(lines.length, survives ? 1 : 0);
      } finally {
        failing.dispose();
      }
    });
  ledger.throwIfFailed("a wrong answer was not a failure of its own");

  // 4. A request cancelled beforehand leaves the host to the others.
  await assert.rejects(
    () => service.transformFile(main, { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
  assert.equal(
    await said({ found: true, typescript: "still" }, () =>
      service.transformFile(main),
    ),
    "still",
  );
  const pending = said("", () => service.transformFile(main));
  service.dispose();
  service.dispose();
  await assert.rejects(pending, /disposed/);
  await assert.rejects(() => service.updateFile(main, ""), /disposed/);
  assert.ok(starter.hosts.every((host) => !host.running));
  assert.equal(starter.hosts.length, 6);

  assert.throws(
    () =>
      new TtscService(
        { cwd: root },
        {
          plugins: (() => ({
            ...(plugins as unknown as () => object)(),
            nativePlugins: [],
          })) as never,
          start: starter.start,
        },
      ),
    /at least one transform-stage plugin/,
  );
  assert.equal(starter.hosts.length, 6);
}
