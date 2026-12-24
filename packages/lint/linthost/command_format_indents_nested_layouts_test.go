package linthost

import (
  "strings"
  "testing"
)

// TestCommandFormatIndentsNestedLayouts verifies the column of every line that
// block depth alone does not decide, and restores the ones it does decide from
// a source without any indentation.
//
// A type literal inside a generic argument, a body without braces, a wrapped
// arrow and a nested ternary all hang from the line that opens them. Rules that
// count blocks pull them left, and rules that move only statements leave
// labels, decorators, members and closing braces behind.
//
//  1. Write the canonical layouts, under tab widths of two and four.
//  2. Write each block layout again with every line at column zero.
//  3. Require the canonical text from both.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Expectations are authored in Prettier 3's layout. The flat inputs are derived from them, never the reverse. No installed Prettier takes part.
// @evidence contracts/testing.md#distinguishing-cases A rule that only counts blocks fails the hanging layouts; one that leaves every line alone fails the flat inputs, the misplaced case block and the over-indented ternary.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory. No type check runs, so decorators may stand where a program could not use them.
func TestCommandFormatIndentsNestedLayouts(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    // A body without braces has no block to count.
    {name: "try_below_a_braceless_for", src: `declare function run(q: string): Promise<void>;
async function execute(queries: string[]): Promise<void> {
  for (const query of queries)
    try {
      await run(query);
    } catch (e) {
      console.log(e);
    }
}
`},
    {name: "try_below_a_braceless_if", src: `declare function run(): void;
function g(x: number): void {
  if (x > 0)
    try {
      run();
    } catch (e) {
      console.log(e);
    }
}
`},

    // A type literal hangs from the line that opens it.
    {name: "literal_in_a_broken_type_argument_list", src: `type T = Record<
  string,
  {
    a: number;
    b: string;
  }
>;
`},
    {name: "literal_in_a_type_argument", src: `declare namespace tags {
  type Plugin<T> = object;
}
interface X {
  id: tags.Plugin<{
    a: true;
  }>;
}
`},
    {name: "literal_in_an_intersection_member", src: `declare namespace tags {
  type Format<S extends string> = object;
  type JsonSchemaPlugin<T> = object;
}
export interface IShoppingOrder {
  id: string &
    tags.Format<"uuid"> &
    tags.JsonSchemaPlugin<{
      "x-wrtn-payment-order-id": true;
    }>;
}
`},
    {name: "literal_in_a_union_member", src: `type T =
  | {
      a: number;
    }
  | {
      b: string;
    };
`},
    {name: "literal_of_a_variable", src: `const config: {
  server: {
    port: number;
  };
} = { server: { port: 8080 } };
`},
    {name: "literal_of_a_parameter", src: `type Payload = object;
type Where = object;
type OrderBy = object;
export interface IProps {
  schema: {
    findMany(
      input: Payload & {
        skip?: number;
        take?: number;
        where?: Where;
        orderBy?: OrderBy | OrderBy[];
      },
    ): Promise<Where[]>;
    count(arg: { where: Where }): Promise<number>;
  };
}
`},

    // Members and mapped types that already end with their terminator, and the
    // inline forms that take none.
    {name: "mapped_types", src: `export interface Shape {
  value: string;
}
export type Mapped = {
  [Key in keyof Shape]: Shape[Key];
};
export type Optional = {
  readonly [Key in keyof Shape]?: Shape[Key];
};
export type Stripped = {
  -readonly [Key in keyof Shape]-?: Shape[Key];
};
export type FlatMapped = { [Key in keyof Shape]: Shape[Key] };
`},
    {name: "type_members", src: `export interface Shape {
  value: string;
  method(): void;
  [key: string]: string;
}
export type Alias = {
  name: string;
};
export type Inline = { name: string };
export class Value {
  [key: string]: string;
  get first(): string {
    return "first";
  }
}
`},

    // A block beside its label adds no level; one below its label does.
    {name: "case_blocks_beside_and_below_their_labels", src: `function f(x: string): void {
  switch (x) {
    case "A":
      {
        const resolved = 1;
        if (resolved) {
          return;
        }
      }
      break;
    case "B": {
      const y = 2;
      break;
    }
    default: {
      const z = 3;
      break;
    }
  }
}
`},
    {name: "default_block_below_its_label", src: `function f(x: string): void {
  switch (x) {
    default:
      {
        const z = 3;
      }
      break;
  }
}
`},
    {
      name: "misplaced_case_block",
      src: `function f(x: string): void {
  switch (x) {
    case "A":
      {
      const a = 1;
    }
      break;
  }
}
`,
      want: `function f(x: string): void {
  switch (x) {
    case "A":
      {
        const a = 1;
      }
      break;
  }
}
`,
    },

    // A function pushed below its assignment carries its body with it.
    {name: "wrapped_function_body", src: `export const addStandardDisposableListener: IAddStandardDisposableListenerSignature =
  function addStandardDisposableListener(
    node: HTMLElement | Element | Document,
    type: string,
    handler: (event: any) => void,
    useCapture?: boolean,
  ): IDisposable {
    let wrapHandler = handler;

    return addDisposableListener(node, type, wrapHandler, useCapture);
  };
`},
    {name: "inline_arrow_body", src: `const f = () => {
  doThing();
};
`},

    // Nested ternaries step two columns. On one line, the one behind the
    // question mark takes parentheses.
    {name: "ternary_staircase", src: `const result = firstConditionThatIsLongEnoughToBreakHere
  ? firstConsequentValueExpr
  : secondConditionExpressionValue
    ? secondConsequentValueHere
    : thirdConditionValueExprHere
      ? thirdConsequentValueHere
      : finalAlternateValueExpr;
`},
    {name: "ternary_flat_consequent", src: "const a = cell ? (direction === \"above\" ? index : nextIndex) : index;\n"},
    {name: "ternary_flat_consequent_member_test", src: "const m = isWriteOptions(opts) ? (opts.append ? \"a\" : \"w\") : \"r\";\n"},
    {name: "ternary_flat_alternate", src: "const c = outerTest ? whenOuter : innerTest ? whenInner : elseInner;\n"},
    {name: "ternary_broken_consequent", src: `const e = condition
  ? veryLongConsequentValueA
    ? deeplyNestedTrue
    : deeplyNestedFalse
  : veryLongAlternateValueHere;
`},
    {
      name: "ternary_consequent_drops_source_parentheses",
      src: `const x = aaaaaaaaaaaaaaaaaaa
  ? (bbbbbbbbbbbbbbb
    ? ccccccccccccccc
    : ddddddddddddddd)
  : eeeeeeeeeeeeeeeeeeeeeeeee;
`,
      want: `const x = aaaaaaaaaaaaaaaaaaa
  ? bbbbbbbbbbbbbbb
    ? ccccccccccccccc
    : ddddddddddddddd
  : eeeeeeeeeeeeeeeeeeeeeeeee;
`,
    },
    {
      name: "ternary_alternate_drops_source_parentheses",
      src: `const y = aaaaaaaaaaaaaaaaaaa
  ? bbbbbbbbbbbbbbb
  : (ccccccccccccccc
    ? ddddddddddddddd
    : eeeeeeeeeeeeeeeeeeeeeeeee);
`,
      want: `const y = aaaaaaaaaaaaaaaaaaa
  ? bbbbbbbbbbbbbbb
  : ccccccccccccccc
    ? ddddddddddddddd
    : eeeeeeeeeeeeeeeeeeeeeeeee;
`,
    },
  })

  // The outer arms take the tab width. A chain behind a colon still steps two.
  assertFormatCases(t, map[string]any{"tabWidth": 4}, []formatCase{
    {name: "ternary_staircase", src: `const result = firstConditionThatIsLongEnoughToBreakHere
    ? firstConsequentValueExpr
    : secondConditionExpressionValue
      ? secondConsequentValueHere
      : thirdConditionValueExprHere
        ? thirdConsequentValueHere
        : finalAlternateValueExpr;
`},
    {name: "single_ternary", src: `const v = someConditionThatIsLongEnoughToForceTheTernaryToBreakHereYes
    ? consequentValueExpressionHere
    : alternateValueExpressionHere;
`},
    {
      name: "over_indented_ternary",
      src: `const result = aLongConditionHereThatBreaksAcrossLinesYesIndeed
    ? consequentValueHere
    : secondConditionExpressionValueHere
        ? nestedConsequentValueHere
        : nestedAlternateValueHere;
`,
      want: `const result = aLongConditionHereThatBreaksAcrossLinesYesIndeed
    ? consequentValueHere
    : secondConditionExpressionValueHere
      ? nestedConsequentValueHere
      : nestedAlternateValueHere;
`,
    },
  })

  // Chained arrows hang from the head above them, so a flat source would not
  // tell where they belong. They are only required to stay.
  unterminated := []formatCase{
    {name: "chained_arrow_body", src: `export const h =
  (a: number) =>
  (b: number) => {
    return a + b
  }
`},
    {name: "chained_arrow_with_a_wrapped_head", src: `export const createHook =
  <T extends Function = () => any>(lifecycle: LifecycleHooks) =>
  (
    hook: T,
  ): void => {
    if (a) {
      injectHook(c)
    }
  }
`},
    // The leading semicolon joins the statement it protects.
    {
      name: "leading_semicolon_in_a_callback",
      src:  "const p = new Promise((r) => {\n  ;\n  (x as Y).z = r\n})\n",
      want: "const p = new Promise((r) => {\n  ;(x as Y).z = r\n})\n",
    },
    // A canonical input proves the decorated layout is a fixed point without
    // the rewrite that restores it below.
    {name: "decorated_class_stays", src: decoratedNestedClass},
  }
  for name, canonical := range map[string]string{
    "class_members": `class C {
  a() {
    f()
  }
  b() {
    g()
  }
}
`,
    "closing_braces": `function g() {
  if (a) {
    if (b) {
      doThing()
    }
  }
}
`,
    "decorated_members": `class User {
  @Column()
  name: string = ""
  @Index()
  @Column({ nullable: true })
  email?: string
}
`,
    "decorated_class_in_a_namespace": `namespace N {
  @Dec
  export class B {
    m() {
      g()
    }
  }
}
`,
    "decorated_class_in_a_function": decoratedNestedClass,
    "decorated_function_in_a_function": `function outer() {
  @Dec
  function f() {
    g()
  }
  return f
}
`,
    "decorated_interface_in_a_namespace": `namespace N {
  @Dec
  interface I {
    a: number
  }
}
`,
    "class_in_a_function": `function f() {
  class C {
    m() {
      g()
    }
  }
}
`,
    "switch_labels_and_blocks": `function h(x) {
  switch (x) {
    case 1: {
      doA()
      break
    }
    default: {
      doB()
    }
  }
}
`,
  } {
    lines := strings.Split(canonical, "\n")
    for i, line := range lines {
      lines[i] = strings.TrimLeft(line, " ")
    }
    unterminated = append(unterminated, formatCase{
      name: "flat_" + name,
      src:  strings.Join(lines, "\n"),
      want: canonical,
    })
  }
  assertFormatCases(t, map[string]any{"semi": false}, unterminated)
}

const decoratedNestedClass = `function f() {
  @Dec
  class B {
    m() {
      g()
    }
  }
  return B
}
`
