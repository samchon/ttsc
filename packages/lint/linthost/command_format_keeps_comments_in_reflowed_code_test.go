package linthost

import "testing"

// TestCommandFormatKeepsCommentsInReflowedCode verifies that a layout with a
// comment in a place the printer cannot carry it stays as the author wrote it.
//
// Breaking such a list, import, return or ternary would drop the comment or
// move it. The same source without the comment does break, which shows that
// the comment alone holds the layout.
//
//  1. Group the sources by print width: eighty, sixty and ten.
//  2. Format each source, and format each result again.
//  3. Require each commented source unchanged and each bare twin reflowed.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Commented expectations are the sources themselves; the reflowed twins are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases A formatter that ignores comments fails the commented sources, and one that never reflows fails their twins.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestCommandFormatKeepsCommentsInReflowedCode(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    {name: "nested_call_argument", src: `const result = outerFunctionWithAQuiteLongName(innerCallHelper(alphaArgument, /* keep */ betaArgument));
`},
    {
      name: "nested_call_argument_twin",
      src: `const result = outerFunctionWithAQuiteLongName(innerCallHelper(alphaArgument, betaArgument));
`,
      want: `const result = outerFunctionWithAQuiteLongName(
  innerCallHelper(alphaArgument, betaArgument),
);
`,
    },
    {name: "behind_new", src: `const result = wrapWithAnEvenLongerFunctionNameToForceReflow([new /* keep */ AllocatorInstance]);
`},
    {name: "behind_return", src: `const wrapped = makeWrapperWithAName(() => {
  return /* keep */ someObjectValueWithAQuiteLongNameThatOverflowsThePrintWidth;
});
`},
    {name: "ternary_parentheses", src: `const value = someOuterConditionValueHere
  ? (/* keep */ innerCondition ? innerTrueResultValue : innerFalseResultValue)
  : outerFalsyFallbackResultValue;
`},
    {
      name: "ternary_parentheses_twin",
      src: `const value = someOuterConditionValueHere
  ? (innerCondition ? innerTrueResultValue : innerFalseResultValue)
  : outerFalsyFallbackResultValue;
`,
      want: `const value = someOuterConditionValueHere
  ? innerCondition
    ? innerTrueResultValue
    : innerFalseResultValue
  : outerFalsyFallbackResultValue;
`,
    },
    // The whole callback stays, although its switch would expand without the
    // comment.
    {name: "between_switch_statements", src: `run(() => {
  switch (n) { case 1: f(); /* keep */ break; }
});
`},
  })

  assertFormatCases(t, map[string]any{"printWidth": 60}, []formatCase{
    {name: "call_argument", src: `const a = veryLongFunctionCallNameHere(firstArgumentValue, /* inline */ secondArgumentValueLong);
`},
    {
      name: "call_argument_twin",
      src: `const a = veryLongFunctionCallNameHere(firstArgumentValue, secondArgumentValueLong);
`,
      want: `const a = veryLongFunctionCallNameHere(
  firstArgumentValue,
  secondArgumentValueLong,
);
`,
    },
    {name: "array_element", src: `const b = [firstElementValueHere, /* mid */ secondElementValueHereToo, thirdEl];
`},
    {name: "object_value", src: `const c = { preserveSymlinks: false /* trailing */, otherOptionValueHereToBreak: true };
`},
    {name: "line_comment_behind_an_element", src: `const arr = [
  firstElementValueHere, // trailing one
  secondElementValueHere,
  thirdElementValueHere,
];
`},
    {name: "only_property_of_an_object", src: `const d = {
  preserveSymlinksForThisLongOptionName: false /* copying to another device */,
};
`},
    {name: "lines_above_spread_and_plain_elements", src: `const a = concatBuffersFunction([
  // leading comment here
  ...spreadElementValue,
  // another comment
  awaitedResultValueHere,
]);
`},
    {name: "before_a_spread_element", src: `const b = [
  ...firstSpreadValueHere,
  /* inline */ ...secondSpreadValueHereLong,
];
`},
  })

  assertFormatCases(t, map[string]any{"printWidth": 10}, []formatCase{
    {name: "behind_a_default_import", src: `import D /* c */, { alpha, bravo, charlie } from "x";
`},
    {
      name: "behind_a_default_import_twin",
      src: `import D, { alpha, bravo, charlie } from "x";
`,
      want: `import D, {
  alpha,
  bravo,
  charlie,
} from "x";
`,
    },
    {name: "behind_import_type", src: `import type /* c */ { alpha, bravo, charlie } from "x";
`},
    {
      name: "behind_import_type_twin",
      src: `import type { alpha, bravo, charlie } from "x";
`,
      want: `import type {
  alpha,
  bravo,
  charlie,
} from "x";
`,
    },
  })
}
