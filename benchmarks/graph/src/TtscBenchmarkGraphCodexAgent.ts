// Usage:
//   pnpm --dir benchmarks/graph run agent:codex -- --prompt-family=dedicated --repo=excalidraw --runs=4
//   pnpm --dir benchmarks/graph run agent:codex -- --prompt-family=common --repo=vscode --runs=4
//   pnpm --dir benchmarks/graph run agent:codex -- --prompt-id=typeorm-dedicated-v1 --runs=4
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRunner } from "./TtscBenchmarkGraphAgentRunner.ts";
import { TtscBenchmarkGraphCodexStream } from "./TtscBenchmarkGraphCodexStream.ts";
import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import type { ITtscBenchmarkGraphAgent } from "./structures/ITtscBenchmarkGraphAgent.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./structures/ITtscBenchmarkGraphAgentPlan.ts";

/**
 * Codex as the agent of a graph benchmark.
 *
 * Its stream names no price, so its samples have none.
 */
export namespace TtscBenchmarkGraphCodexAgent {
  /** Runs the harness with Codex. */
  export function main(): Promise<void> {
    return TtscBenchmarkGraphAgentRunner.main(AGENT);
  }

  /** What Codex adds to the harness. */
  export const AGENT: ITtscBenchmarkGraphAgent = {
    program: "codex",
    harness: "codex",
    model: "gpt-5.4-mini",
    report: "agent-ab-codex-report.json",
    options: ["mcp-startup-timeout-sec", "mcp-tool-timeout-sec"],
    configure: (options, environment) => {
      const timeouts: ITimeouts = {
        startup_timeout_sec: secondsOf(
          options["mcp-startup-timeout-sec"] ??
            environment.CODEX_MCP_STARTUP_TIMEOUT_SEC,
          "--mcp-startup-timeout-sec",
        ),
        tool_timeout_sec: secondsOf(
          options["mcp-tool-timeout-sec"] ??
            environment.CODEX_MCP_TOOL_TIMEOUT_SEC,
          "--mcp-tool-timeout-sec",
        ),
      };
      return { report: {}, open: (session) => open(session, timeouts) };
    },
    parse: (result, elapsedMs) => {
      const sample = TtscBenchmarkGraphCodexStream.parse(
        result.stdout,
        elapsedMs,
      );
      const complaint: string = result.stderr
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
      if (result.status)
        return {
          ...sample,
          ok: false,
          error: `codex exited ${result.status}${complaint ? `: ${complaint}` : ""}`,
        };
      return sample;
    },
  };

  /** Limits of a server in seconds; Codex has its own for a missing one. */
  interface ITimeouts {
    startup_timeout_sec: number | undefined;
    tool_timeout_sec: number | undefined;
  }

  /** Names of the servers in the configuration. */
  const SERVERS: Record<ITtscBenchmarkGraphAgentPlan.Tool, string> = {
    codegraph: "codegraph",
    "codebase-memory": "codebase_memory",
    serena: "serena",
    "ttsc-graph": "ttscgraph",
  };

  /**
   * Prepares the home of one arm.
   *
   * The home of the operator holds instructions, hooks and a personality. This
   * one holds the login and the configuration alone, so the server is the only
   * difference between the arms.
   */
  function open(
    session: ITtscBenchmarkGraphAgent.ISession,
    timeouts: ITimeouts,
  ): ReturnType<ITtscBenchmarkGraphAgent.IConfiguration["open"]> {
    const { arm, environment, home: operator, plan, root } = session;
    const home: string = root.createHome(arm);
    root.copyCredential(home, path.join(operator, ".codex"), "auth.json");
    fs.writeFileSync(
      path.join(home, "config.toml"),
      configurationOf(session, timeouts),
    );
    return ({ prompt }) =>
      root.run(
        "codex",
        [
          "exec",
          "--json",
          "-c",
          "web_search=disabled",
          "--disable",
          "browser_use",
          "--disable",
          "browser_use_external",
          "--dangerously-bypass-approvals-and-sandbox",
          "--skip-git-repo-check",
          "--ephemeral",
          "--strict-config",
          "-C",
          plan.directory,
        ],
        {
          env: { ...environment, CODEX_HOME: home },
          input: prompt,
          windowsHide: true,
          shell: true,
        },
      );
  }

  function configurationOf(
    { effort, plan, server }: ITtscBenchmarkGraphAgent.ISession,
    timeouts: ITimeouts,
  ): string {
    const lines: string[] = [
      `model = ${quote(plan.model)}`,
      `model_reasoning_effort = ${quote(effort)}`,
      `web_search = ${quote("disabled")}`,
    ];
    if (server !== undefined) {
      const { args, command, env = {} } = server.command;
      const variables: string[] = Object.entries(env).flatMap(([name, value]) =>
        value === undefined ? [] : [`${name} = ${quote(value)}`],
      );
      lines.push(
        "",
        `[mcp_servers.${SERVERS[server.tool]}]`,
        `command = ${quote(command)}`,
        `args = [${args.map(quote).join(", ")}]`,
        ...(variables.length === 0
          ? []
          : [`env = { ${variables.join(", ")} }`]),
        "required = true",
        ...Object.entries(timeouts).flatMap(([name, seconds]) =>
          seconds === undefined ? [] : [`${name} = ${seconds}`],
        ),
      );
    }
    return `${lines.join("\n")}\n`;
  }

  /**
   * Writes a basic string of TOML.
   *
   * Its escapes are those of JSON. A literal string has none, so an apostrophe
   * in a path would end it.
   */
  function quote(value: string): string {
    return JSON.stringify(value);
  }

  function secondsOf(
    value: string | undefined,
    label: string,
  ): number | undefined {
    return value
      ? TtscBenchmarkNumber.parseNonNegative(value, label)
      : undefined;
  }
}
