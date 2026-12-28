import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRunner } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentRunner.ts";
import { TtscBenchmarkGraphClaudeAgent } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphClaudeAgent.ts";
import { TtscBenchmarkGraphCodexAgent } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphCodexAgent.ts";
import type { ITtscBenchmarkGraphAgent } from "../../../../../benchmarks/graph/src/structures/ITtscBenchmarkGraphAgent.ts";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";

/**
 * Verifies Claude Code and Codex go through one harness, from the options to the
 * report (#3934).
 *
 * 1. Refuse a wrong option beside an earlier report, which must stay.
 * 2. Measure both arms with an agent of this process, and look at its home and
 *    its configuration at the moment it starts.
 * 3. Read the report and the traces.
 * 4. Let the system refuse some starts, and look for the samples of the others and
 *    for a login that was left (#3935).
 *
 * @evidence contracts/testing.md#behavioral-verification The case enters where the command of each agent does, and reads what the runner and the operator read afterwards.
 * @evidence contracts/testing.md#independent-expectations The answers are streams in the form that each agent documents, with counts chosen here.
 * @evidence contracts/testing.md#distinguishing-cases Only the graph arm may hold a server, whose checkout has an apostrophe and a space in its name (#3936), so no shell may read the command line of an agent. A trace of an earlier run must go, and a login must be there for the agent and gone after it. One refused start is repeated, and an arm that is only refused reports the reason of the system.
 * @evidence contracts/testing.md#execution-ownership The case supplies the home, the checkout, the variables and the agents. It starts no process and spends nothing.
 */
export async function test_benchmark_agents_share_one_harness(): Promise<void> {
  const failures = new TestFailureLedger();
  for (const agent of AGENTS)
    await failures.rowAsync(agent.adapter.harness, () => measure(agent));
  failures.throwIfFailed("an agent has a harness of its own");
}

/** What the case knows of one agent. */
interface IAgent {
  adapter: ITtscBenchmarkGraphAgent;

  /** Option that only this agent has. */
  option: string;

  /** Login of the operator, below the home. */
  login: string;

  /** Files in the home of a started agent. */
  home: string[];

  /** Fields of the report that only this agent sets. */
  report: Record<string, unknown>;

  /** Home that a started agent sees. */
  homeOf(environment: NodeJS.ProcessEnv): string;

  /** Text of the configuration that a started agent reads. */
  configurationOf(home: string, args: readonly string[]): string;

  /** Part of that text that names codegraph. */
  server: string;

  /** Stream of an agent that called the graph so many times. */
  answer(calls: number): unknown[];
}

const AGENTS: readonly IAgent[] = [
  {
    adapter: TtscBenchmarkGraphClaudeAgent.AGENT,
    option: "--claude-startup-grace-ms=1",
    login: ".claude.json",
    home: [".claude.json"],
    report: {
      claudeStartupGraceMs: 1,
      model: "sonnet",
      modelVersion: "claude-sonnet-5",
    },
    homeOf: ({ HOME, USERPROFILE }) => {
      assert.equal(HOME, USERPROFILE);
      return HOME!;
    },
    configurationOf: (_home, args) =>
      fs.readFileSync(args[args.indexOf("--mcp-config") + 1]!, "utf8"),
    server: '"codegraph":{',
    answer: (calls) => [
      {
        type: "assistant",
        message: {
          id: "response",
          model: "claude-sonnet-5",
          usage: { input_tokens: 10, output_tokens: 1 },
          content: Array.from({ length: calls }, () => ({
            type: "tool_use",
            name: "mcp__codegraph__codegraph_explore",
            input: {},
          })),
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Because.",
        duration_ms: 1_000,
        total_cost_usd: 0.25,
        usage: { output_tokens: 5 },
      },
    ],
  },
  {
    adapter: TtscBenchmarkGraphCodexAgent.AGENT,
    option: "--mcp-startup-timeout-sec=30",
    login: ".codex/auth.json",
    home: ["auth.json", "config.toml"],
    report: { model: "gpt-5.4-mini" },
    homeOf: ({ CODEX_HOME }) => CODEX_HOME!,
    configurationOf: (home) => {
      const text = fs.readFileSync(path.join(home, "config.toml"), "utf8");
      assert.equal(
        text.includes("\nstartup_timeout_sec = 30\n"),
        text.includes("\n[mcp_servers.codegraph]\n"),
      );
      return text;
    },
    server: "\n[mcp_servers.codegraph]\n",
    answer: (calls) => [
      ...Array.from({ length: calls }, () => ({
        type: "item.completed",
        item: { type: "mcp_tool_call" },
      })),
      {
        type: "item.completed",
        item: { type: "agent_message", text: "Because." },
      },
      {
        type: "turn.completed",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
    ],
  },
];

async function measure(agent: IAgent): Promise<void> {
  const root = TestProject.tmpdir("harness-");
  const [checkout, directory, home] = ["it's here", "agents", "home"].map(
    (name) => path.join(root, name),
  ) as [string, string, string];
  for (const folder of [checkout, directory, home]) fs.mkdirSync(folder);
  const login = path.join(home, agent.login);
  fs.mkdirSync(path.dirname(login), { recursive: true });
  fs.writeFileSync(login, "{}");
  const report = path.join(root, "cell.raw.json");
  const traces = path.join(root, "cell.raw.traces");
  fs.writeFileSync(report, "earlier");
  fs.mkdirSync(traces);
  fs.writeFileSync(path.join(traces, "graph-run-9.stream.jsonl"), "earlier");

  const started: unknown[] = [];
  const inputs: string[] = [];
  const said: string[] = [];
  let refusals = 0;
  const start = (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ): StartedChild => {
    if (refusals > 0) {
      --refusals;
      return StartedChild.start(() => {
        throw Object.assign(new Error(`spawn ${command} EAGAIN`), {
          code: "EAGAIN",
          errno: -11,
          syscall: `spawn ${command}`,
        });
      });
    }
    // A shell would split the path of the checkout (#4026).
    assert.equal(options.shell ?? false, false);
    const seen = agent.homeOf(options.env!);
    const configuration = agent.configurationOf(seen, args);
    const serves = configuration.includes(agent.server);
    // JSON and TOML escape a string between double quotes in the same way.
    assert.equal(configuration.includes(JSON.stringify(checkout)), serves);
    started.push([command, fs.readdirSync(seen).sort(), serves]);
    const child = new AuthoredHostProcess(
      { line: (line) => inputs.push(line) },
      { args, binary: command, options },
    );
    child.stdout.write(
      agent
        .answer(serves ? 2 : 0)
        .map((event) => `${JSON.stringify(event)}\n`)
        .join(""),
    );
    if (serves) child.stderr.write("a warning");
    return StartedChild.start(() => child as unknown as ChildProcess);
  };
  const run = (...options: string[]) =>
    TtscBenchmarkGraphAgentRunner.main(agent.adapter, {
      argv: [
        "--prompt-id=zod-common-v1",
        "--cg=1",
        "--no-install=1",
        `--repo-dir=${checkout}`,
        `--report=${report}`,
        agent.option,
        ...options,
      ],
      environment: { TTSC_BENCH_CONCURRENCY: "1" },
      home,
      root: {
        directory,
        pid: 41,
        once: () => {},
        off: () => {},
        exit: () => {},
        runs: () => true,
        start,
        end: () => undefined,
      },
      step: {
        run: (command) => assert.fail(`the harness ran ${command}`),
        say: (line) => said.push(line),
      },
    });

  await assert.rejects(run("--runs=0"), {
    message: "--runs must be greater than zero",
  });
  assert.equal(fs.readFileSync(report, "utf8"), "earlier");
  assert.deepEqual(started, []);

  await run("--runs=1");
  const { program } = agent.adapter;
  assert.deepEqual(started, [
    [program, agent.home, false],
    [program, agent.home, true],
  ]);
  const written = JSON.parse(fs.readFileSync(report, "utf8"));
  const { questionSha256, question, samples, ...rest } = written;
  assert.deepEqual(rest, {
    harness: agent.adapter.harness,
    tool: "codegraph",
    repo: "zod",
    fixtureBranch: "graph",
    repoDir: checkout,
    effort: "high",
    promptId: "zod-common-v1",
    promptFamily: "common",
    daemon: false,
    runs: 1,
    traceDir: traces,
    ...agent.report,
  });
  assert.match(questionSha256, /^[0-9a-f]{64}$/);
  for (const [arm, graph] of [
    ["baseline", 0],
    ["graph", 2],
  ] as const)
    assert.deepEqual(
      samples[arm].map((sample: Record<string, unknown>) => [
        sample.tokens,
        sample.graph,
        sample.ok,
        sample.run,
        sample.attempts,
        sample.answer,
      ]),
      [[15, graph, true, 1, 1, "Because."]],
    );
  // The question of the graph arm can be a message in JSON.
  const [first] = question.split("\n");
  assert.equal(inputs.filter((line) => line.includes(first)).length, 2);
  assert.deepEqual(fs.readdirSync(traces).sort(), [
    "baseline-run-1.stream.jsonl",
    "graph-run-1.stderr.log",
    "graph-run-1.stream.jsonl",
  ]);
  assert.ok(said.some((line) => line.startsWith("  tokens ")));

  // Both attempts of the baseline arm are refused, and one of the graph arm.
  refusals = 3;
  await run("--runs=1", "--max-run-retries=1");
  const kept = JSON.parse(fs.readFileSync(report, "utf8")).samples;
  assert.deepEqual(
    ["baseline", "graph"].map((arm) =>
      kept[arm].map((sample: Record<string, unknown>) => [
        sample.ok,
        sample.attempts,
        sample.error,
      ]),
    ),
    [[[false, 2, `spawn ${program} EAGAIN`]], [[true, 2, ""]]],
  );
  assert.deepEqual(fs.readdirSync(directory), [], "a login was left");
}
