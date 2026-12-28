import { TtscBenchmarkGraphAgentSample } from "./TtscBenchmarkGraphAgentSample.ts";
import { TtscBenchmarkGraphClaudeUsage } from "./TtscBenchmarkGraphClaudeUsage.ts";
import { TtscBenchmarkObject } from "./TtscBenchmarkObject.ts";
import type { ITtscBenchmarkAgentSample } from "./structures/ITtscBenchmarkAgentSample.ts";
import type { ITtscBenchmarkGraphClaudeUsage } from "./structures/ITtscBenchmarkGraphClaudeUsage.ts";

/** Turns the output of one Claude Code run into a benchmark sample. */
export namespace TtscBenchmarkGraphClaudeStream {
  const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

  function sourceInspectionCommand(command: string): boolean {
    return (
      /\b(git\s+grep|rg|grep|Select-String|findstr)\b/i.test(command) ||
      /\b(Get-Content|gc|cat|type|sed|awk|head|tail)\b/i.test(command) ||
      (/\b(git\s+ls-files|Get-ChildItem|gci|ls|dir)\b/i.test(command) &&
        /\b(src|packages|apps|lib|server|client|test|\.[cm]?[tj]sx?)\b/i.test(
          command,
        ))
    );
  }

  function sourceToolUse(
    name: string,
    input: Readonly<Record<string, unknown>>,
  ): boolean {
    const filePath = typeof input.file_path === "string" ? input.file_path : "";
    const command = typeof input.command === "string" ? input.command : "";
    if (name === "Read") return SOURCE_FILE.test(filePath);
    if (name === "Grep" || name === "Glob") return true;
    if (name === "Bash" || name === "PowerShell" || name === "Shell")
      return sourceInspectionCommand(command);
    return false;
  }

  interface IClaudeStreamBlock {
    input?: Record<string, unknown>;
    name?: string;
    text?: string;
    type?: string;
  }

  interface IClaudeStreamEvent {
    duration_ms?: number;
    is_error?: boolean;
    message?: {
      content?: IClaudeStreamBlock[];
      id?: string;
      model?: string;
      usage?: ITtscBenchmarkGraphClaudeUsage;
    };
    model?: string;
    modelUsage?: Record<string, { outputTokens?: number }>;
    result?: string;
    subtype?: string;
    total_cost_usd?: number;
    type?: string;
    usage?: ITtscBenchmarkGraphClaudeUsage;
  }

  /** Tests whether an optional JSON property is a finite number. */
  function isOptionalNumber(value: unknown): value is number | undefined {
    return (
      value === undefined ||
      (typeof value === "number" && Number.isFinite(value))
    );
  }

  /** Tests whether an optional JSON property is a string. */
  function isOptionalString(value: unknown): value is string | undefined {
    return value === undefined || typeof value === "string";
  }

  /** Tests whether an unknown content item has the stream block fields we read. */
  function isClaudeStreamBlock(value: unknown): value is IClaudeStreamBlock {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      (value.input === undefined ||
        TtscBenchmarkObject.isRecord(value.input)) &&
      isOptionalString(value.name) &&
      isOptionalString(value.text) &&
      isOptionalString(value.type)
    );
  }

  /** Tests whether an unknown usage object contains numeric counters. */
  function isClaudeStreamUsage(
    value: unknown,
  ): value is ITtscBenchmarkGraphClaudeUsage {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      isOptionalNumber(value.cache_creation_input_tokens) &&
      isOptionalNumber(value.cache_read_input_tokens) &&
      isOptionalNumber(value.input_tokens) &&
      isOptionalNumber(value.output_tokens)
    );
  }

  /**
   * Tests whether an unknown assistant message contains validated stream
   * blocks.
   */
  function isClaudeStreamMessage(
    value: unknown,
  ): value is NonNullable<IClaudeStreamEvent["message"]> {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      (value.content === undefined ||
        (Array.isArray(value.content) &&
          value.content.every(isClaudeStreamBlock))) &&
      isOptionalString(value.id) &&
      isOptionalString(value.model) &&
      (value.usage === undefined || isClaudeStreamUsage(value.usage))
    );
  }

  /**
   * Tests whether an unknown per-model usage entry contains a numeric token
   * count.
   */
  function isClaudeModelUsage(
    value: unknown,
  ): value is { outputTokens?: number } {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      isOptionalNumber(value.outputTokens)
    );
  }

  /** Tests whether an unknown model-usage map is safe to rank by output tokens. */
  function isClaudeModelUsageMap(
    value: unknown,
  ): value is NonNullable<IClaudeStreamEvent["modelUsage"]> {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      Object.values(value).every(isClaudeModelUsage)
    );
  }

  /**
   * Validates every Claude stream event field consumed by benchmark accounting.
   *
   * Unknown event kinds remain accepted when their common fields are well
   * typed; the parser intentionally ignores those kinds while retaining
   * compatibility with newer Claude CLI streams.
   */
  function isClaudeStreamEvent(value: unknown): value is IClaudeStreamEvent {
    return (
      TtscBenchmarkObject.isRecord(value) &&
      isOptionalNumber(value.duration_ms) &&
      (value.is_error === undefined || typeof value.is_error === "boolean") &&
      (value.message === undefined || isClaudeStreamMessage(value.message)) &&
      isOptionalString(value.model) &&
      (value.modelUsage === undefined ||
        isClaudeModelUsageMap(value.modelUsage)) &&
      isOptionalString(value.result) &&
      isOptionalString(value.subtype) &&
      isOptionalNumber(value.total_cost_usd) &&
      isOptionalString(value.type) &&
      (value.usage === undefined || isClaudeStreamUsage(value.usage))
    );
  }

  /**
   * Counts the metrics of one stream.
   *
   * They follow codegraph's parse-bench-readme.mjs, except that
   * {@link TtscBenchmarkGraphClaudeUsage} counts each response once. Tool calls
   * are counted across `assistant` events without `ToolSearch`. The answer is
   * the text of the `result` event. A stream that ends without one falls back
   * to the last `assistant` event that carried text.
   *
   * @param text Complete output of `claude --output-format stream-json`.
   */
  export function parse(text: string): ITtscBenchmarkAgentSample {
    const usage = new TtscBenchmarkGraphClaudeUsage();
    let tools = 0,
      reads = 0,
      grep = 0,
      shell = 0,
      web = 0,
      graph = 0,
      other = 0,
      sourceTouches = 0,
      shellSource = 0,
      modelVersion: string | null = null,
      result: IClaudeStreamEvent | null = null,
      lastAssistantText = "";
    const shellCommands: string[] = [];
    for (const raw of text.split("\n")) {
      if (!raw.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isClaudeStreamEvent(parsed)) continue;
      const e = parsed;
      if (typeof e.model === "string") modelVersion ??= e.model;
      if (e.type === "assistant") {
        if (typeof e.message?.model === "string")
          modelVersion ??= e.message.model;
        if (e.message?.usage) usage.addResponse(e.message.id, e.message.usage);
        const textBlocks: string[] = [];
        for (const b of e.message?.content || []) {
          if (b.type === "text" && typeof b.text === "string") {
            textBlocks.push(b.text);
            continue;
          }
          if (b.type !== "tool_use") continue;
          if (b.name === "ToolSearch") continue;
          const toolName = b.name ?? "";
          tools++;
          const input: Record<string, unknown> = b.input ?? {};
          if (sourceToolUse(toolName, input)) sourceTouches++;
          if (toolName === "Read") reads++;
          else if (toolName === "Grep" || toolName === "Glob") grep++;
          else if (
            toolName === "Bash" ||
            toolName === "PowerShell" ||
            toolName === "Shell"
          ) {
            shell++;
            const command =
              typeof input.command === "string" ? input.command : "";
            shellCommands.push(command);
            if (sourceInspectionCommand(command)) shellSource++;
          } else if (TtscBenchmarkGraphAgentSample.isGraphTool(toolName))
            graph++;
          else if (/web/i.test(toolName)) web++;
          else other++;
        }
        // Keep the last assistant turn that carried prose, so a trailing tool-only
        // turn does not blank the fallback answer.
        if (textBlocks.length) lastAssistantText = textBlocks.join("\n");
      } else if (e.type === "result") {
        result = e;
        if (e.usage) usage.addResult(e.usage);
        // modelUsage also lists helper models (haiku title generation), so pick
        // the claude-* entry that produced the most output: the measured model.
        const usageModel = Object.entries(e.modelUsage ?? {})
          .filter(([key]) => key.startsWith("claude-"))
          .sort(
            ([, a], [, b]) => (b?.outputTokens ?? 0) - (a?.outputTokens ?? 0),
          )[0]?.[0];
        if (usageModel) modelVersion ??= usageModel;
      }
    }
    const ok = result?.subtype === "success" && !result?.is_error;
    // The result event's `result` is the agent's final answer on success; on a
    // 529-overload (is_error) it is the error message, so fall back to the last
    // assistant prose for the answer either way.
    const answer =
      ok && typeof result?.result === "string" && result.result.trim()
        ? result.result
        : lastAssistantText;
    return {
      tokens: usage.tokens,
      tools,
      reads,
      grep,
      shell,
      web,
      graph,
      other,
      sourceTouches,
      shellSource,
      shellCommands: shellCommands.slice(-20),
      cost: result?.total_cost_usd || 0,
      durMs: result?.duration_ms || 0,
      ...(modelVersion ? { modelVersion } : {}),
      // A 529-overloaded run still reports subtype "success" while carrying
      // is_error: true and zero token usage, so it must be excluded explicitly or
      // its empty sample drags the TtscBenchmarkNumber.median down and the comparison goes garbage.
      ok,
      answer,
      error: result?.is_error ? String(result?.result || "").slice(0, 80) : "",
    };
  }
}
