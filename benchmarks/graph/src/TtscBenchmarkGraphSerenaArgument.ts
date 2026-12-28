/** Reads the arguments that an operator configured for the Serena server. */
export namespace TtscBenchmarkGraphSerenaArgument {
  /**
   * Parses the arguments and fills in the measured checkout.
   *
   * A value that begins with `[` is a JSON array of strings. Any other value is
   * split at spaces, and quotes keep a part together. `{repo}` and `{cwd}` both
   * stand for the checkout.
   *
   * @param raw Value of `--serena-args` or `SERENA_MCP_ARGS`.
   * @param repoDir Absolute path of the measured checkout.
   */
  export function parse(raw: string, repoDir: string): string[] {
    // A path may hold `$&`, which a replacement string would expand (#3673).
    return split(raw).map((part) =>
      part.replaceAll(/\{(?:repo|cwd)\}/g, () => repoDir),
    );
  }

  function split(raw: string): string[] {
    if (raw.trim().startsWith("[")) {
      const json: unknown = JSON.parse(raw);
      if (
        !Array.isArray(json) ||
        !json.every((part): part is string => typeof part === "string")
      )
        throw new Error("--serena-args JSON value must be a string array");
      return json;
    }
    const parts: string[] | null = raw.match(/"[^"]*"|'[^']*'|\S+/g);
    if (parts === null)
      throw new Error(
        "--serena-args must be a JSON string array or shell-like list",
      );
    return parts.map((part) => part.replace(/^(['"])(.*)\1$/, "$2"));
  }
}
