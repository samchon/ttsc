package linthost

import "testing"

// TestCommandFormatLaysOutListsAndHeaders verifies when an array, object,
// import, export or class header breaks, and how its items share lines then.
//
// Prettier breaks some lists that would fit, packs numbers onto shared lines,
// keeps an import of one name on its line however long it is, and measures
// columns rather than bytes. Each of those exceptions stands beside a list that
// follows the ordinary width rule.
//
//  1. Group the sources by print width: eighty, seventy, sixty, forty, twenty,
//     and forty without bracket spacing.
//  2. Format each source, and format each result again.
//  3. Require the canonical layouts unchanged and the flat ones broken.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored in Prettier 3's layout; none is derived from the formatter. No installed Prettier takes part.
// @evidence contracts/testing.md#distinguishing-cases Numeric against BigInt and string arrays, pairs against single children, one import name against two, and flat inputs against broken ones each need the opposite decision.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestCommandFormatLaysOutListsAndHeaders(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    // Two or more elements of one kind that each hold two or more children
    // break even when they fit.
    {name: "array_of_pair_arrays_breaks", src: `const a = [
  ["(", ")"],
  ["{", "}"],
  ["[", "]"],
];
`},
    {name: "map_entries_break", src: `const b = new Map([
  ["view", this.id],
  ["viewItem", element.contextValue],
]);
`},
    {name: "array_of_objects_breaks", src: `const e = [
  { a: 1, b: 2 },
  { c: 3, d: 4 },
];
`},
    {name: "single_child_inners_stay_flat", src: "const c = [[1], [2], [3]];\n"},
    {name: "mixed_kinds_stay_flat", src: "const f = [[1, 2], { c: 3, d: 4 }];\n"},
    {name: "single_element_stays_flat", src: "const g = [[1, 2]];\n"},
    {
      name: "array_of_arrays_in_new_map_breaks_from_flat",
      src:  "const b = new Map([[\"a\", 1], [\"b\", 2]]);\n",
      want: "const b = new Map([\n  [\"a\", 1],\n  [\"b\", 2],\n]);\n",
    },
    {
      name: "array_of_arrays_in_call_breaks_from_flat",
      src:  "foo([[1, 2], [3, 4]]);\n",
      want: "foo([\n  [1, 2],\n  [3, 4],\n]);\n",
    },

    // Numbers share lines; a BigInt is not a number here.
    {name: "hugged_numeric_fill_breaks_brackets", src: `export const quadVertices = new Float32Array([
  1, 0, 1, 1, 0, 1, 0, 0, 0, 1, 1, 0,
]);
`},
    {name: "long_numeric_fill_wraps_multiple_lines", src: `const arr = [
  1, 0, 1, 1, 0, 1, 0, 0, 0, 1, 1, 0, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
  17,
];
`},
    {
      name: "bigint_array_one_per_line",
      src:  "const x = [11111111111n, 22222222222n, 33333333333n, 44444444444n, 55555555555n];\n",
      want: "const x = [\n  11111111111n,\n  22222222222n,\n  33333333333n,\n  44444444444n,\n  55555555555n,\n];\n",
    },

    // Width counts columns. The digits take 92 bytes in 72 columns; the Hangul
    // call takes 79 characters in 84 columns.
    {
      name: "subscript_array_stays_flat",
      src:  "const smallNumbers = [\"₀\", \"₁\", \"₂\", \"₃\", \"₄\", \"₅\", \"₆\", \"₇\", \"₈\", \"₉\"];\n",
    },
    {
      name: "wide_hangul_identifier_overflows",
      src:  "const 한국어변수 = someFunctionCall(\n  firstArgumentHere,\n  secondArgumentValueHere,\n  t3,\n);\n",
    },

    // A class header that overflows gives each heritage clause a line and its
    // brace another.
    {
      name: "extends_implements_flat_breaks",
      src: `export class Foo extends BaseClassNameThatIsQuiteLong implements IA, IB, IC, ID {
  y = 2;
}
`,
      want: `export class Foo
  extends BaseClassNameThatIsQuiteLong
  implements IA, IB, IC, ID
{
  y = 2;
}
`,
    },
    {
      name: "implements_only_flat_breaks",
      src: `export class Bar implements InterfaceOneLong, InterfaceTwoLong, InterfaceThreeLng {
  z = 3;
}
`,
      want: `export class Bar
  implements InterfaceOneLong, InterfaceTwoLong, InterfaceThreeLng
{
  z = 3;
}
`,
    },
    {
      name: "extends_implements_many_types_flat_explodes",
      src: `export class Foo extends BaseClass implements VeryLongInterfaceNameAaaaaaaaaaaaaaaaa, VeryLongInterfaceNameBbbbbbbbbbbbbbbbb {
  y = 2;
}
`,
      want: `export class Foo
  extends BaseClass
  implements
    VeryLongInterfaceNameAaaaaaaaaaaaaaaaa,
    VeryLongInterfaceNameBbbbbbbbbbbbbbbbb
{
  y = 2;
}
`,
    },
    {name: "extends_implements_single_types_stay_inline", src: `export class Foo
  extends VeryLongBaseClassNameThatIsQuite
  implements OneVeryLongInterfaceNameOk
{
  y = 2;
}
`},

    // A single type breaks behind its keyword only when it overflows there.
    {
      name: "implements_generic_type_breaks_after_keyword",
      src: `class TestItemRenderer extends Disposable implements ITreeRenderer<TestItemTreeElement, FuzzyScore, ITestElementTemplateData> {
  x = 1;
}
`,
      want: `class TestItemRenderer
  extends Disposable
  implements
    ITreeRenderer<TestItemTreeElement, FuzzyScore, ITestElementTemplateData>
{
  x = 1;
}
`,
    },
    {
      name: "implements_plain_type_breaks_after_keyword",
      src: `class B extends Disposable implements VeryLongNonGenericInterfaceNameThatDefinitelyOverflowsEightyColumnsHereXX {
  x = 1;
}
`,
      want: `class B
  extends Disposable
  implements
    VeryLongNonGenericInterfaceNameThatDefinitelyOverflowsEightyColumnsHereXX
{
  x = 1;
}
`,
    },
    {
      name: "implements_fitting_type_stays_beside_keyword",
      src: `class E extends SomeModeratelyLongBaseClassName implements ITreeRenderer<ElementType, ScoreType> {
  x = 1;
}
`,
      want: `class E
  extends SomeModeratelyLongBaseClassName
  implements ITreeRenderer<ElementType, ScoreType>
{
  x = 1;
}
`,
    },

    // A broken type parameter list keeps a plain heritage type on its closing
    // line. A qualified one takes its own line.
    {name: "class_type_parameters_keep_heritage_inline", src: `declare class Base<T> {}
export class C<
  TKey extends string = string,
  TVal extends string = string,
> extends Base<TKey> {
  x = 1;
}
`},
    {name: "interface_type_parameters_keep_heritage_inline", src: `interface IBase {
  id: string;
}
export interface IRequest<
  Search extends string = string,
  Sortable extends string = string,
> extends IBase {
  search?: Search;
}
`},
    {name: "interface_qualified_heritage_takes_its_line", src: `export interface IRequest<
  Search extends N.ISearch = N.ISearch,
  Sortable extends string = N.Columns,
>
  extends IPage.IRequest {
  search?: Search;
}
`},
    // The brace that closes an empty body is one column past the width.
    {name: "empty_body_brace_counts_against_the_header", src: `export namespace IShoppingSaleReview {
  export namespace IRequest {
    export interface ISearch
      extends
        IShoppingSaleInquiry.IRequest.ISearch,
        IInvertSearch.IScoreRange {}
  }
}
`},

    // One name stays inline however long the line is.
    {name: "import_single_over_width", src: `import { OneSpecifierWithAVeryLongNameExceedingTheEightyColumnPrintWidth } from "./m";
`},
    {name: "import_type_single", src: `import type { OneTypeOnlySpecifierWithAVeryLongNameExceedingPrintWidthLimitHere } from "./m";
`},
    {name: "import_alias_single", src: `import { OriginalLongLongName as AliasedLongLongNameExceedingEightyColumnsHereX } from "./m";
`},
    {name: "export_single_from", src: `export { OneSpecifierWithAVeryLongNameExceedingTheEightyColumnPrintWidthLimit } from "./m";
`},
    {name: "export_type_single_from", src: `export type { OneTypeOnlyReexportSpecifierWithAVeryLongNameExceedingPrintWidth } from "./m";
`},
    {name: "export_single_no_from", src: `export { OneLocalSpecifierNoFromClauseWithAVeryLongNameExceedingEightyColumns };
`},
    {name: "import_single_short_from_overflow", src: `import { ShortY } from "./very/long/path/here/exceeding/the/eighty/columns/okok2";
`},
    {name: "export_single_short_from_overflow", src: `export { ShortX } from "./very/long/path/here/exceeding/the/eighty/columns/okok";
`},
    {name: "export_type_single_short_from_overflow", src: `export type { ShortZ } from "./very/long/path/here/exceeding/eighty/cols/typeok";
`},
    // Two names, or one beside a default, break.
    {
      name: "import_two_flat_breaks",
      src: `import { TwoSpecsAreBrokenAAAAAAAAAAAAAAAAAA, BbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbCccc } from "./m";
`,
      want: `import {
  TwoSpecsAreBrokenAAAAAAAAAAAAAAAAAA,
  BbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbCccc,
} from "./m";
`,
    },
    {
      name: "export_two_flat_breaks",
      src: `export { TwoReexportSpecsAreBrokenAAAAAAAAAAAAAAAAAAAAAAA, BbbbbbbbbbbbbbbbCcc } from "./m";
`,
      want: `export {
  TwoReexportSpecsAreBrokenAAAAAAAAAAAAAAAAAAAAAAA,
  BbbbbbbbbbbbbbbbCcc,
} from "./m";
`,
    },
    {
      name: "import_default_plus_single_breaks",
      src: `import Default, { OneNamedAlongsideDefaultExceedingTheEightyColumnPrintWidthAo } from "./m";
`,
      want: `import Default, {
  OneNamedAlongsideDefaultExceedingTheEightyColumnPrintWidthAo,
} from "./m";
`,
    },
    // The path counts against the width of the names.
    {
      name: "import_two_short_from_overflow_breaks",
      src: `import { ShortC, ShortD } from "./very/long/path/here/exceeding/the/eighty/colss";
`,
      want: `import {
  ShortC,
  ShortD,
} from "./very/long/path/here/exceeding/the/eighty/colss";
`,
    },
    {
      name: "export_two_short_from_overflow_breaks",
      src: `export { ShortA, ShortB } from "./very/long/path/here/exceeding/the/eighty/cols";
`,
      want: `export {
  ShortA,
  ShortB,
} from "./very/long/path/here/exceeding/the/eighty/cols";
`,
    },
  })

  // One blank line between items breaks the list and survives; more collapse.
  assertFormatCases(t, map[string]any{"printWidth": 70}, []formatCase{
    {name: "object_blank_preserved", src: `const obj = {
  firstKey: valueOne,

  secondKey: valueTwo,
};
`},
    {name: "call_arg_blank_preserved", src: `foo(
  argumentOne,

  argumentTwoValue,
);
`},
    {name: "broken_array_blank_preserved", src: `const arr = [
  elementOneValueHereThatIsLongEnoughToForceTheArrayToBreakAcrossLines,

  elementTwoValue,
];
`},
    {name: "object_no_blank_flat", src: "const o = { a: 1, b: 2 };\n"},
    {
      name: "multiple_blanks_collapse_to_one",
      src: `const obj = {
  firstKey: valueOne,



  secondKey: valueTwo,
};
`,
      want: `const obj = {
  firstKey: valueOne,

  secondKey: valueTwo,
};
`,
    },
  })

  assertFormatCases(t, map[string]any{"printWidth": 60}, []formatCase{
    {
      name: "numeric_array_flat_reflows_to_fill",
      src:  "const codes = [79, 98, 106, 101, 99, 116, 70, 105, 108, 101, 83, 121, 115, 116, 101, 109, 80];\n",
      want: `const codes = [
  79, 98, 106, 101, 99, 116, 70, 105, 108, 101, 83, 121,
  115, 116, 101, 109, 80,
];
`,
    },
    {name: "signed_numeric_array_fills", src: `const signed = [
  -1, 2, -33, 44, -555, 66, -7, 88, -9, 100, -111, 22, -3,
  4444, -5, 66, -777,
];
`},
    {name: "string_array_one_per_line", src: `const names = [
  "alphaValue",
  "betaValueHere",
  "gammaValue",
  "deltaValueLong",
  "epsilonV",
];
`},
    {name: "identifier_array_one_per_line", src: `const mixed = [
  someIdentifier,
  anotherIdentifierHere,
  thirdIdentifierValue,
  fourthIdentifierV,
];
`},
    {name: "small_numeric_array_flat", src: "const small = [1, 2, 3];\n"},
    {name: "single_numeric_array_flat", src: "const one = [123456789];\n"},
  })

  // Two calls that share a binary expression keep the author's layout, because
  // each would undo the other's decision. The call that stands alone breaks.
  const binary = `  return isSync(
    value,
  ) || isLazy(
    value,
  ) || isStatic(
    value,
  );
}
const nullable = primary(
  value,
) ?? fallback(
  value,
);
const enabled = isReady(
  value,
) && isAllowed(
  value,
);
`
  assertFormatCases(t, map[string]any{"printWidth": 40}, []formatCase{{
    name: "calls_inside_a_binary_expression_keep_their_layout",
    src: "export function isStrategy(value: unknown): boolean {\n" + binary +
      `([alphaValue, ...remainingValues] = sourceValues) || fallbackValue;
const formatted = standalone("alpha", "bravo", "charlie");
`,
    want: "export function isStrategy(\n  value: unknown,\n): boolean {\n" + binary +
      `([alphaValue, ...remainingValues] = sourceValues) ||
  fallbackValue;
const formatted = standalone(
  "alpha",
  "bravo",
  "charlie",
);
`,
  }})

  // The import also lacks its semicolon and has the other quotes, so four rules
  // meet on one line.
  assertFormatCases(t, map[string]any{"printWidth": 20}, []formatCase{{
    name: "width_quotes_semicolon_and_comma_settle_together",
    src: `import { alpha, bravo, charlie } from 'long-module'
const x = { aa: 1, bb: 2, cc: 3 };
`,
    want: `import {
  alpha,
  bravo,
  charlie,
} from "long-module";
const x = {
  aa: 1,
  bb: 2,
  cc: 3,
};
`,
  }})

  // Without bracket spacing the printer writes tight braces too, and the two
  // columns they save count.
  assertFormatCases(t, map[string]any{"printWidth": 40, "bracketSpacing": false}, []formatCase{
    {name: "tight_objects_in_a_broken_array_stay", src: "const e = [\n  {a: 1, b: 2},\n  {c: 3, d: 4},\n];\n"},
    {
      name: "padded_objects_of_an_array_lose_their_spaces",
      src:  "const e = [{ a: 1, b: 2 }, { c: 3, d: 4 }];\n",
      want: "const e = [\n  {a: 1, b: 2},\n  {c: 3, d: 4},\n];\n",
    },
    {
      name: "tight_objects_join_one_call_line",
      src:  "run(\n  {a: 1},\n  {b: 2},\n);\n",
      want: "run({a: 1}, {b: 2});\n",
    },
    {
      name: "tight_import_at_the_width_joins",
      src:  "import {\n  alpha,\n  bravo,\n} from \"module-abc\";\n",
      want: "import {alpha, bravo} from \"module-abc\";\n",
    },
    {name: "tight_import_past_the_width_stays_broken", src: "import {\n  alpha,\n  bravo,\n} from \"module-abcd\";\n"},
  })
}
