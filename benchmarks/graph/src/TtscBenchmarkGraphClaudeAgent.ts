// Usage:
//   pnpm --dir benchmarks/graph run agent:claude -- --prompt-family=dedicated --repo=excalidraw --runs=2
//   pnpm --dir benchmarks/graph run agent:claude -- --prompt-family=common --repo=vscode --runs=4 --model=opus
//   pnpm --dir benchmarks/graph run agent:claude -- --prompt-id=typeorm-dedicated-v1 --runs=2
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRunner } from "./TtscBenchmarkGraphAgentRunner.ts";
import { TtscBenchmarkGraphClaudeStream } from "./TtscBenchmarkGraphClaudeStream.ts";
import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";
import type { ITtscBenchmarkGraphAgent } from "./structures/ITtscBenchmarkGraphAgent.ts";
import type { ITtscBenchmarkGraphAgentPlan } from "./structures/ITtscBenchmarkGraphAgentPlan.ts";

/** Claude Code as the agent of a graph benchmark. */
export namespace TtscBenchmarkGraphClaudeAgent {
  /** Runs the harness with Claude Code. */
  export function main(): Promise<void> {
    return TtscBenchmarkGraphAgentRunner.main(AGENT);
  }

  /** What Claude Code adds to the harness. */
  export const AGENT: ITtscBenchmarkGraphAgent = {
    program: "claude",
    harness: "claude-code",
    model: "sonnet",
    report: "agent-ab-report.json",
    options: ["claude-startup-grace-ms"],
    configure: (options, environment) => {
      const graceMs: number = TtscBenchmarkNumber.parseNonNegative(
        options["claude-startup-grace-ms"] ??
          (environment.TTSC_CLAUDE_STARTUP_GRACE_MS || "5000"),
        "--claude-startup-grace-ms",
      );
      return {
        report: graceMs > 0 ? { claudeStartupGraceMs: graceMs } : {},
        open: (session) => open(session, graceMs),
      };
    },
    parse: ({ stdout }) => TtscBenchmarkGraphClaudeStream.parse(stdout),
  };

  /** Names of the servers, which are part of the names of their tools. */
  const SERVERS: Record<ITtscBenchmarkGraphAgentPlan.Tool, string> = {
    codegraph: "codegraph",
    "codebase-memory": "codebase-memory-mcp",
    serena: "serena",
    "ttsc-graph": "ttsc-graph",
  };

  const LOGINS = [".claude.json", ".claude/.credentials.json"] as const;

  /**
   * Writes the configuration of one arm.
   *
   * Claude Code starts its servers at once, but opens the session with the first
   * message. The question of the graph arm waits, so that its server is ready
   * by then.
   *
   * @param graceMs Milliseconds that the question of the graph arm waits.
   */
  function open(
    session: ITtscBenchmarkGraphAgent.ISession,
    graceMs: number,
  ): ReturnType<ITtscBenchmarkGraphAgent.IConfiguration["open"]> {
    const { arm, environment, plan, root, server } = session;
    const configuration: string = path.join(root.path, `mcp-${arm}.json`);
    // A session that opens before its server has connected starts without the
    // tool, and the model goes to the shell. `alwaysLoad` makes it wait.
    fs.writeFileSync(
      configuration,
      JSON.stringify({
        mcpServers:
          server === undefined
            ? {}
            : {
                [SERVERS[server.tool]]: { ...server.command, alwaysLoad: true },
              },
      }),
    );
    const delayed: boolean = server !== undefined && graceMs > 0;
    const args: string[] = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      ...(delayed ? ["--input-format", "stream-json"] : []),
      "--no-session-persistence",
      "--permission-mode",
      "bypassPermissions",
      // A subagent would turn a benchmark of a server into one of subagents.
      "--disallowedTools",
      "Agent",
      "--model",
      plan.model,
      "--effort",
      session.effort,
      "--max-budget-usd",
      "4",
      "--strict-mcp-config",
      "--mcp-config",
      configuration,
    ];
    return async ({ name, prompt }) => {
      // The home holds a copy of the login, so it never lies beside the traces.
      const home: string = root.createHome(name);
      for (const file of LOGINS)
        if (fs.existsSync(path.join(session.home, file)))
          root.copyCredential(home, session.home, file);
      return root
        .run("claude", args, {
          cwd: plan.directory,
          env: {
            ...environment,
            HOME: home,
            USERPROFILE: home,
            // Claude Code hides the tools of a server behind a search by
            // default. A model that has not searched answers from the shell,
            // which measures the client and not the tool.
            ENABLE_TOOL_SEARCH: "false",
          },
          input: delayed ? messageOf(prompt) : prompt,
          inputDelayMs: delayed ? graceMs : 0,
          windowsHide: true,
          shell: true,
        })
        .finally(() => root.removeHome(home));
    };
  }

  /** Writes a prompt as a line of the stream that Claude Code reads. */
  function messageOf(prompt: string): string {
    return `${JSON.stringify({
      type: "user",
      message: { role: "user", content: prompt },
      session_id: "benchmark",
      parent_tool_use_id: null,
    })}\n`;
  }
}
