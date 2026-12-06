import factory, { TsPrinter } from "../../../packages/factory/src/index";

/**
 * Prepare the authored TypeScript string corpus for direct and host tests.
 *
 * @evidence contracts/common.md#principled-implementation One authored value list expands across both quote styles, both printer widths and three expression contexts. The printer produces the source and the original input strings supply the expected UTF-16 units.
 * @evidence contracts/common.md#clear-and-simple-design One shared fixture function returns the module text beside ordered and labeled expected values.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The expected values never come from generated output. The raw numeric entity row is independently authored and bypasses the printer.
 * @evidence contracts/common.md#meaningful-documentation The test fixture owns generation and expectations. Its callers own parsing, runtime evaluation, host preparation and assertions.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Source strings, factory nodes and expected code units are constructed in memory without filesystem, shell or platform operations.
 * @evidence contracts/performance.md#efficient-algorithms Each authored row expands into a fixed number of printed expressions. Source and expected rows are accumulated once in their original order.
 * @evidence contracts/performance.md#reuse-equivalent-work Each build shares one result among compatible legacy hosts. The factory unit requests its own result to verify the current printer source.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The temporary nodes and printers remain local to generation. The returned source and oracle grow with the fixed corpus and contain no handles or external state.
 */
export function factoryStringCorpus(): {
  source: string;
  expected: readonly { title: string; units: number[] }[];
} {
  const cases: [string, string][] = [
    ["empty", ""],
    ["plain", "plain text"],
    ["double quote", 'say "hello"'],
    ["single quote", "it's text"],
    ["both quotes", `"'`],
    ["ampersand", "a&b"],
    ["named entity text", "&quot;&amp;&apos;"],
    ["numeric entity text", "&#13;&#x2028;"],
    ["unknown entity text", "&unknown;"],
    ["backslash", 'a\\b\\n\\"'],
    ["markup", "<tag>{text}>"],
    ["CRLF", "a\r\nb"],
    ["CR", "a\rb"],
    ["LF", "a\nb"],
    ["LS", "a\u2028b"],
    ["PS", "a\u2029b"],
    ["DEL", "a\x7fb"],
    ["high surrogate start", "a\ud800b"],
    ["high surrogate end", "a\udbffb"],
    ["low surrogate start", "a\udc00b"],
    ["low surrogate end", "a\udfffb"],
    ["astral pair", "a\u{1f600}b"],
    ...Array.from({ length: 32 }, (_, code): [string, string] => [
      `C0 ${code}`,
      `a${String.fromCharCode(code)}b`,
    ]),
    ["combined payload", '\0\r\n\u2028\ud800\udfff&quot;\\n"'],
  ];
  const expected: { title: string; units: number[] }[] = [];
  const printed: string[] = [];
  for (const [name, value] of cases)
    for (const singleQuote of [false, true])
      for (const printWidth of [1, 200]) {
        const printer = new TsPrinter({ printWidth });
        const literal = factory.createStringLiteral(value, singleQuote);
        for (const kind of ["attribute", "expression", "ordinary"]) {
          const title = `${name}, singleQuote=${singleQuote}, width=${printWidth}, context=${kind}`;
          expected.push({
            title,
            units: value.split("").map((unit) => unit.charCodeAt(0)),
          });
          const node =
            kind === "ordinary"
              ? literal
              : factory.createJsxSelfClosingElement(
                  factory.createIdentifier("div"),
                  undefined,
                  factory.createJsxAttributes([
                    factory.createJsxAttribute(
                      factory.createIdentifier("value"),
                      kind === "expression"
                        ? factory.createJsxExpression(undefined, literal)
                        : literal,
                    ),
                  ]),
                );
          printed.push(printer.print(node));
        }
      }
  expected.push({
    title: "independent numeric-entity specimen",
    units: [
      0, 13, 10, 8232, 55296, 57343, 38, 113, 117, 111, 116, 59, 92, 110, 34,
    ],
  });
  printed.push(
    '<div value="&#0;&#13;&#10;&#8232;&#55296;&#57343;&amp;quot;\\n&quot;" />',
  );
  return {
    expected,
    source: [
      "declare global { namespace JSX { interface IntrinsicElements { div: { value: string } } } }",
      "function jsx(_tag: string, props: { value: string }): string { return props.value; }",
      `export const values = [${printed.join(",\n")}];`,
    ].join("\n"),
  };
}
