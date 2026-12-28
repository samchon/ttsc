import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";

/** Turns the output of one Codex run into a benchmark sample. */
export namespace TtscBenchmarkGraphCodexStream {
  function sourceInspectionCommand(command: string): boolean {
    return (
      /\b(git\s+grep|rg|grep|Select-String|findstr)\b/i.test(command) ||
      /\b(Get-Content|gc|cat|type|sed|awk|head|tail)\b/i.test(command) ||
      (/\b(git\s+ls-files|Get-ChildItem|gci|ls|dir)\b/i.test(command) &&
        /\b(src|packages|apps|lib|server|client|test|\.tsx?|\.jsx?)\b/i.test(
          command,
        ))
    );
  }

  interface ICodexStreamItem {
    command?: string;
    text?: string;
    type: string;
  }

  interface ICodexItemCompletedEvent {
    item: ICodexStreamItem;
    type: "item.completed";
  }

  interface ICodexTurnCompletedEvent {
    type: "turn.completed";
    usage: ICodexStreamUsage;
  }

  type ICodexStreamEvent = ICodexItemCompletedEvent | ICodexTurnCompletedEvent;

  interface ICodexStreamUsage {
    cached_input_tokens?: number;
    input_tokens?: number;
    output_tokens?: number;
    reasoning_output_tokens?: number;
  }

  interface ICodexTurnUsage {
    cachedInput: number;
    input: number;
    output: number;
    reasoning: number;
  }

  /**
   * Tests whether an unknown JSONL value is a measured Codex stream event.
   *
   * Unrelated event kinds are ignored. Measured kinds fail closed unless their
   * nested payloads have the types required by the token and tool-call metrics.
   */
  function isCodexStreamEvent(input: unknown): input is ICodexStreamEvent {
    if (!TtscBenchmarkObject.isRecord(input)) return false;
    if (input.type === "turn.completed") {
      return isCodexStreamUsage(input.usage);
    }
    if (input.type === "item.completed") {
      return isCodexStreamItem(input.item);
    }
    return false;
  }

  /**
   * Tests whether a completed Codex item has the fields needed by its item
   * kind.
   */
  function isCodexStreamItem(input: unknown): input is ICodexStreamItem {
    if (!TtscBenchmarkObject.isRecord(input) || typeof input.type !== "string")
      return false;
    if (input.command !== undefined && typeof input.command !== "string") {
      return false;
    }
    if (input.text !== undefined && typeof input.text !== "string")
      return false;
    if (
      input.type === "command_execution" &&
      typeof input.command !== "string"
    ) {
      return false;
    }
    if (input.type === "agent_message" && typeof input.text !== "string") {
      return false;
    }
    return true;
  }

  /** Tests whether a turn usage payload contains only valid token counters. */
  function isCodexStreamUsage(input: unknown): input is ICodexStreamUsage {
    return (
      TtscBenchmarkObject.isRecord(input) &&
      isOptionalTokenCount(input.cached_input_tokens) &&
      isOptionalTokenCount(input.input_tokens) &&
      isOptionalTokenCount(input.output_tokens) &&
      isOptionalTokenCount(input.reasoning_output_tokens)
    );
  }

  /** Tests an optional token counter without coercing malformed JSON values. */
  function isOptionalTokenCount(input: unknown): input is number | undefined {
    return (
      input === undefined ||
      (typeof input === "number" && Number.isSafeInteger(input) && input >= 0)
    );
  }

  /**
   * Aggregates usage and tool-call metrics from a Codex JSONL trace.
   *
   * Malformed JSON and events that fail structural validation are ignored, so
   * untrusted CLI output cannot be coerced into a successful benchmark sample.
   *
   * @param text Complete output of `codex exec --json`.
   * @param durMs Wall time of the run, which the stream does not tell.
   */
  export function parse(
    text: string,
    durMs: number,
  ): ITtscBenchmarkAgentSample {
    let tokens = 0,
      cached = 0,
      reasoning = 0,
      turns = 0,
      tools = 0,
      shell = 0,
      graph = 0,
      web = 0,
      sourceTouches = 0,
      completed = false,
      answered = false,
      answer = "";
    const usage: ICodexTurnUsage[] = [];
    const types: Record<string, number> = {};
    const shellCommands: string[] = [];
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isCodexStreamEvent(parsed)) continue;
      const e = parsed;
      if (e.type === "turn.completed") {
        completed = true;
        const u = e.usage;
        const turn = {
          input: u.input_tokens || 0,
          cachedInput: u.cached_input_tokens || 0,
          output: u.output_tokens || 0,
          reasoning: u.reasoning_output_tokens || 0,
        };
        tokens += turn.input + turn.output;
        cached += turn.cachedInput;
        reasoning += turn.reasoning;
        usage.push(turn);
        turns++;
      } else {
        const it = e.item;
        const t = it.type;
        types[t] = (types[t] || 0) + 1;
        if (t === "mcp_tool_call") {
          tools++;
          graph++;
        } else if (t === "command_execution") {
          tools++;
          shell++;
          const command = it.command ?? "";
          shellCommands.push(command);
          if (sourceInspectionCommand(command)) sourceTouches++;
        } else if (t === "web_search") {
          tools++;
          web++;
        } else if (t === "agent_message") {
          answered = true;
          // codex emits intermediate agent_message items; the last one carrying
          // text is the final answer, so overwrite as they arrive.
          if (typeof it.text === "string" && it.text.trim()) answer = it.text;
        }
      }
    }
    return {
      tokens,
      cached,
      reasoning,
      turns,
      usage,
      tools,
      shell,
      graph,
      web,
      sourceTouches,
      shellCommands: shellCommands.slice(-20),
      types,
      durMs,
      ok: completed && answered,
      answer,
      error: completed
        ? answered
          ? ""
          : "codex completed without an agent answer"
        : "codex turn did not complete",
    };
  }
}
