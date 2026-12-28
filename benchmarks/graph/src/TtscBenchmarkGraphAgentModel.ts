import type { ITtscBenchmarkGraphWebsiteAgentCell } from "./structures/ITtscBenchmarkGraphWebsiteAgentCell.ts";

/** Names under which the website shows the model of an agent. */
export namespace TtscBenchmarkGraphAgentModel {
  /**
   * Turns a concrete model into a stable label of its agent and tier.
   *
   * The agent comes from the harness that ran it, never from the model name.
   * The version number is dropped, so a release does not fork the grid, and an
   * alias and the version it stands for share one label. Every other part of
   * the name stays: `gpt-5.4-mini` is `codex-gpt-mini`, and `claude-opus-4-8`
   * is `claude-code-opus`. {@link versionId} keeps the exact name.
   */
  export function label(
    harness: ITtscBenchmarkGraphWebsiteAgentCell.Harness,
    model: string,
  ): string {
    if (model.startsWith(`${harness}-`)) return model;
    const version = harness === "codex" ? /^[0-9.]+$/ : /^[0-9]/;
    const tier = model
      .replace(/^claude-/, "")
      .split("-")
      .filter((token) => token && !version.test(token))
      .join("-");
    return `${harness}-${tier || model}`;
  }

  /** Returns the model if it is an exact version, not an alias. */
  export function versionId(model: string | undefined): string | undefined {
    return model?.startsWith("claude-") || model?.startsWith("gpt-")
      ? model
      : undefined;
  }
}
