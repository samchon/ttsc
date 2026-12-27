/**
 * Decode a quoted import spelling without executing it. Normalize line endings
 * in templates. A match in prose can be invalid and keeps its raw spelling.
 *
 * @param literal The complete literal, including its two delimiters.
 * @param raw The text between them.
 * @evidence contracts/common.md#principled-implementation Acorn decodes escapes in strings and templates without substitutions. Unescaped strings already contain the requested text.
 * @evidence contracts/common.md#clear-and-simple-design Source imports and installed declarations share one decoder.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The literal supplies the name. No module is imported or expression evaluated.
 * @evidence contracts/common.md#meaningful-documentation The parameters distinguish the delimited text from the fallback.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The input is compiler text.
 * @evidence contracts/performance.md#efficient-algorithms Only escaped candidates need parsing. The unescaped path scans the spelling for a backslash and normalizes template newlines.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The caller owns the source observation and its cache.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The parsed expression stays local. A caller keeping a name must detach it from the source.
 */
export function literalName(literal: string, raw: string): string {
  if (!raw.includes("\\"))
    return literal[0] === "`" ? raw.replace(/\r\n?/g, "\n") : raw;
  const { parseExpressionAt }: typeof import("acorn") = require("acorn");
  try {
    const node = parseExpressionAt(literal, 0, { ecmaVersion: "latest" });
    if (node.type === "Literal" && typeof node.value === "string")
      return node.value;
    if (node.type === "TemplateLiteral" && node.expressions.length === 0)
      return node.quasis[0]!.value.cooked ?? raw;
  } catch {
    // Keep the original spelling for a conservative compiler question.
  }
  return raw;
}
