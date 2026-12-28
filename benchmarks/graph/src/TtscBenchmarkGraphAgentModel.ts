/** Names under which the website shows the model of an agent. */
export namespace TtscBenchmarkGraphAgentModel {
  /**
   * Turns a concrete model into a stable label of its agent and tier.
   *
   * The version number is dropped, so a release does not fork the grid. Every
   * other part of the name stays, so family and size survive without a list of
   * sizes: `gpt-5.5` is `codex-gpt`, and `gpt-5.4-mini` is `codex-gpt-mini`.
   * {@link versionId} keeps the exact name.
   */
  export function label(model: string): string {
    if (model === "sonnet" || model.startsWith("claude-sonnet-"))
      return "claude-code-sonnet";
    if (model === "opus" || model.startsWith("claude-opus-"))
      return "claude-code-opus";
    if (!model.startsWith("gpt-")) return `claude-code-${model}`;
    const tier = model
      .split("-")
      .filter((token) => token && !/^[0-9.]+$/.test(token))
      .join("-");
    return `codex-${tier}`;
  }

  /** Returns the model if it is an exact version, not an alias. */
  export function versionId(model: string | undefined): string | undefined {
    return model?.startsWith("claude-") || model?.startsWith("gpt-")
      ? model
      : undefined;
  }
}
