package linthost

import (
  "strings"
  "testing"
)

// TestCommandFormatLaysOutCallArguments verifies which argument of a call stays
// on the line of its parenthesis and which calls put every argument on its own
// line, as Prettier 3 decides it at width eighty.
//
//  1. Write one source per call shape: a hugged last or first argument, several
//     callbacks, test calls, decorators and React hooks. Write every kind of
//     argument behind a callback, and every name of a test call.
//  2. Format each of them, and format each result again.
//  3. Require the canonical layouts unchanged and the flat ones broken.
//
// @evidence contracts/testing.md#behavioral-verification The engine and passes of the format command decide every whole text.
// @evidence contracts/testing.md#independent-expectations Sources and expectations are authored in Prettier 3's layout; none is derived from the formatter. No installed Prettier takes part.
// @evidence contracts/testing.md#distinguishing-cases Each hugged shape stands beside the closest shape that explodes. The flat inputs change, so a formatter that does nothing fails.
// @evidence contracts/testing.md#execution-ownership Every source is parsed and formatted in memory.
func TestCommandFormatLaysOutCallArguments(t *testing.T) {
  assertFormatCases(t, map[string]any{}, []formatCase{
    // The last argument hugs when it alone is complex.
    {name: "last_arg_arrow_block_hugs", src: `register("compile", async (ctx) => {
  await ctx.run();
});
`},
    {name: "last_arg_keyword_return_object_arrow_hugs", src: `const f = makeThing(config, (item): void => ({
  id: item.id,
  label: item.label,
  computedValueHere: item.value,
}));
`},
    {name: "leading_arrow_object_last_hugs", src: `registerHandler((event) => event.preventDefault(), {
  capture: true,
  passiveListenerOption: false,
});
`},
    {name: "simple_simple_object_hugs", src: `foo(simpleA, simpleBValue, {
  lastObjectPropertyHere: trueValueGoesHereToBreak,
});
`},
    {name: "non_numeric_array_last_arg_hugs", src: `configureRoutes(someRouterInstanceName, [
  "alphaRoute",
  "bravoRoute",
  "charlieRoute",
]);
`},
    {name: "simple_object_object_explodes", src: `const s = new Sash(
  this.domNode,
  { getVerticalSashLeft: () => 0 },
  { orientation: vertical },
);
`},
    {name: "object_then_object_explodes", src: `bar(
  { firstObjectValue: 1 },
  { lastObjectPropertyHere: trueValueGoesHereToBreak },
);
`},
    {name: "two_arrows_then_object_explodes", src: `manyToOne(
  () => Category,
  (category) => category.posts,
  { cascade: ["insert"], eager: true },
);
`},
    {name: "numeric_array_last_arg_explodes", src: `drawPolygonXXXXXXXX(
  contextObject,
  [12, 34, 56, 78, 90, 11, 22, 33, 44, 55, 66, 77, 88],
);
`},
    {name: "empty_object_last_arg_explodes", src: `wrapInThingyXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX(
  alphaValue,
  betaValue,
  gammaValue,
  {},
);
`},

    // A return type that names another type keeps an object body from hugging. A
    // block body hugs anyway.
    {name: "untyped_object_arrow_hugs", src: `const a = references.map((r) => ({
  uri: r.uri,
  range: r.range,
}));
`},
    {name: "return_typed_object_arrow_explodes", src: `const b = references.map(
  (r): Location => ({
    uri: r.uri,
    range: r.range,
  }),
);
`},
    {name: "return_typed_object_arrow_trailing_explodes", src: `const c = foo(
  x,
  (r): Location => ({
    uri: r.uri,
  }),
);
`},
    {name: "return_typed_block_arrow_hugs", src: `const e = items.map((i): PickItem => {
  return {
    id: i.id,
    label: i.label,
    description: i.description,
    detailHere: i.x,
  };
});
`},
    {name: "return_typed_block_arrow_first_arg_hugs", src: `const f = doThing((r): Location => {
  runTheCallbackBodyHereWithEnoughContentToOverflowEightyColumnsForSure(
    r.value,
  );
}, targetValue);
`},

    // The first argument hugs when the one behind it is simple.
    {name: "first_arg_arrow_block_hugs", src: `const r = items.reduce((acc, x) => {
  acc.push(x);
  return acc;
}, [] as string[]);
`},
    {
      name: "first_arg_function_before_empty_array_hugs",
      src:  "const all = names.reduce(function (all, name) { all.push(name); return all; }, []);\n",
      want: "const all = names.reduce(function (all, name) {\n  all.push(name);\n  return all;\n}, []);\n",
    },
    {name: "first_arg_short_trailing_call_hugs", src: `const a = array.reduce((r, t) => {
  r[t] = t;
  return r;
}, Object.create(null));
`},
    {name: "first_arg_two_arg_trailing_call_explodes", src: `const b = array.reduce(
  (acc, item) => {
    acc.push(item);
    return acc;
  },
  someVeryLongFunctionCallNameHere(withArgumentOne, withArgumentTwoValue),
);
`},
    {name: "first_arg_long_zero_arg_new_hugs", src: `const m = scopes.reduce((result, scope) => {
  result.set(scope[0], scope[1]);
  return result;
}, new Map<string, ConfigurationScope | undefined>());
`},
    {name: "first_arg_long_one_arg_call_hugs", src: `const d = arr.reduce((r, t) => {
  r[t] = t;
  return r;
}, makeInitialAccumulatorWithAReallyLongNameThatGoesOnAndOnAndOnPastEighty(single));
`},
    {name: "first_arg_nested_call_trailing_explodes", src: `const e = arr.reduce(
  (r, t) => {
    r[t] = t;
    return r;
  },
  makeInitialAccumulator(deriveSeedFromConfiguration(configurationObject)),
);
`},
    {name: "first_arg_short_binary_trailing_hugs", src: `setTimeout(() => {
  this.checkCallbacks();
}, 1000 - ellapsed);
`},
    {name: "first_arg_arithmetic_trailing_hugs", src: `const s = new RunOnceScheduler(() => {
  this.cleanUpCodeCaches(currentCodeCachePath);
}, 30 * 1000);
`},
    {name: "first_arg_long_binary_trailing_explodes", src: `f5(
  () => {
    b();
  },
  aaa + bbb + ccc + ddd + eee + fff + ggg + hhh + iii + jjj + kkk,
);
`},
    {name: "first_arg_chained_binary_trailing_explodes", src: `const t = new ProcessTimeRunOnceScheduler(
  () => {
    this.run();
  },
  60 * 60 * 1000,
);
`},
    {name: "first_arg_empty_object_trailing_hugs", src: `const set = preserve.reduce((set, key) => {
  set[key] = true;
  return set;
}, {});
`},
    {
      name: "empty_array_as_last_argument_explodes",
      src:  "registerTheHandler(someLongArgumentNameNumberOne, someLongArgumentNameNumberTwo, []);\n",
      want: "registerTheHandler(\n  someLongArgumentNameNumberOne,\n  someLongArgumentNameNumberTwo,\n  [],\n);\n",
    },
    {name: "first_arg_nonempty_object_trailing_explodes", src: `f3(
  () => {
    b();
  },
  { a: 1 },
);
`},
    {name: "first_arg_prefix_unary_trailing_hugs", src: `const r = items.reduce((acc, x) => {
  acc.push(x);
  return acc;
}, -1);
`},
    {name: "first_arg_element_access_trailing_hugs", src: `const z = source.reduce((acc, value) => {
  acc.push(value);
  return acc;
}, lookup["initialAccumulatorKey"]);
`},
    {name: "first_arg_property_access_trailing_hugs", src: `const z = source.reduce((acc, value) => {
  acc.push(value);
  return acc;
}, config.initialAccumulatorValueNameHereThatIsModeratelyLong);
`},

    // A cast is as simple as its operand and its type.
    {name: "first_arg_simple_cast_trailing_hugs", src: `const u = arr.reduce((r, x) => {
  r.push(x);
  return r;
}, [] as Array<string>);
`},
    {name: "first_arg_satisfies_cast_trailing_hugs", src: `const s = arr.reduce((r, x) => {
  r.push(x);
  return r;
}, [] satisfies Array<string>);
`},
    {name: "first_arg_single_type_arg_cast_hugs", src: `const s2 = arr.reduce((r, x) => {
  r.push(x);
  return r;
}, init as Foo<BarTypeArgumentName>);
`},
    {name: "first_arg_nonempty_array_cast_trailing_explodes", src: `const w = Object.keys(contrib).reduce(
  (result, location) => {
    result.push(location);
    return result;
  },
  [seed] as ReadonlyArray<string>,
);
`},
    {name: "first_arg_call_cast_trailing_explodes", src: `const g = arr.reduce(
  (r, x) => {
    r.push(x);
    return r;
  },
  makeSeed(rawInput) as number[],
);
`},
    {name: "first_arg_object_type_cast_trailing_explodes", src: `const v = Object.keys(contrib).reduce(
  (result, location) => {
    result.push(location);
    return result;
  },
  [] as Array<{ id: string; name: string; location: string }>,
);
`},
    {name: "first_arg_multi_type_arg_cast_explodes", src: `const w = Object.keys(contrib).reduce(
  (result, location) => {
    result.push(location);
    return result;
  },
  [] as Foo<AlphaTypeName, BetaTypeName>,
);
`},
    {name: "first_arg_nested_generic_cast_explodes", src: `const n = Object.keys(contrib).reduce(
  (result, location) => {
    result.push(location);
    return result;
  },
  [] as Array<Array<StringTypeNameHere>>,
);
`},
    {name: "first_arg_union_cast_explodes", src: `const u2 = Object.keys(contrib).reduce(
  (result, location) => {
    result.push(location);
    return result;
  },
  init as AlphaUnionMemberType | BetaUnionMemberType,
);
`},

    // Type arguments are copied as written. Their columns hold for the call that
    // breaks, and would not hold for one that moves into a broken list.
    {
      name: "type_arguments_of_a_broken_call_stay",
      src: `const result = outerFunctionName<{
  alpha: string;
}>(firstArgumentValueHere, secondArgumentValueHereThatOverflows, thirdArgumentValue);
`,
      want: `const result = outerFunctionName<{
  alpha: string;
}>(
  firstArgumentValueHere,
  secondArgumentValueHereThatOverflows,
  thirdArgumentValue,
);
`,
    },
    {name: "type_arguments_of_a_nested_call_hold_the_layout", src: `const result = outerFunctionName(innerFunctionName<{
  alpha: string;
}>(firstArgument), secondArgumentValueHereThatOverflows, new Third<{
  bravo: string;
}>(fourthArgument), fifthArgumentValueHereThatAlsoOverflowsTheWidthOfTheLine);
`},

    // Two callbacks read as a composition and take a line each, even when they
    // fit. A call with a callback counts as one; `new` with one does not.
    {name: "two_arrows_explode_even_when_flat_fits", src: `promise.then(
  () => this.consumed(),
  () => this.consumed(),
);
`},
    {
      name: "function_composition_new_breaks_from_flat",
      src:  "new Foo(() => a, () => b);\n",
      want: "new Foo(\n  () => a,\n  () => b,\n);\n",
    },
    {name: "two_function_expressions_explode", src: `qux(
  function () {
    return 1;
  },
  function () {
    return 2;
  },
);
`},
    {name: "three_arrows_explode", src: `mix(
  () => a,
  () => b,
  () => c,
);
`},
    {name: "single_leading_arrow_stays_inline", src: "foo(() => a, plainArg);\n"},
    {name: "single_trailing_arrow_stays_inline", src: "bar(plainArg, () => b);\n"},
    {name: "sole_arrow_stays_inline", src: "single(() => onlyOne);\n"},
    {name: "no_function_args_stays_inline", src: "plain(alpha, bravo, charlie);\n"},
    {name: "arg_is_call_with_callback_explodes", src: `assert.strictEqual(
  arr.findLastMonotonous((n) => n <= 0),
  undefined,
);
`},
    {name: "composed_map_call_with_trailing_arg_explodes", src: `this.focusTrait.set(
  indexes.map((i) => this.element(i)),
  browserEvent,
);
`},
    {name: "composition_overrides_last_arg_hug", src: `foo(
  bar.map((x) => x.id),
  () => {
    doSomethingInTheCallbackBodyHere();
  },
);
`},
    {name: "single_composed_call_stays_inline", src: "single(arr.map((x) => x));\n"},
    {name: "call_arg_without_callback_stays_inline", src: "nofn(plain.call(a, b), other);\n"},
    {name: "new_arg_with_callback_stays_inline", src: "foo(new Bar(() => x), other);\n"},

    // Decorators are exempt from the composition rule.
    {name: "decorator_hug_exempt_from_function_break", src: `class C {
  @OneToMany(() => Post, (post) => post.category, {
    cascade: ["insert"],
  })
  posts: Post[];
}
`},
    {name: "fitting_decorator_two_arrows_stays_flat", src: `class C {
  @ManyToOne(() => User, (u) => u.addresses)
  user: User;
}
`},
    {name: "decorator_without_huggable_last_explodes", src: `class D {
  @Validate(
    () => firstValidatorFunctionHere,
    () => secondValidatorFunctionHereLong,
  )
  field: string;
}
`},

    // A test call keeps its callback on the line of its description, however
    // long that is.
    {name: "long_description_hugs_callback", src: `test("issue #173325: wrong interpretations of special keys (e.g. [Equal] is mistaken for V)", () => {
  doThing();
});
`},
    {name: "member_only_chain_hugs", src: `it.only("a focused test whose description is long enough to spill past the eighty col", () => {
  expect(1).toBe(1);
});
`},
    {name: "async_arrow_callback_hugs", src: `it("inner test with a description that is sufficiently long to overflow eighty cols", async () => {
  await run();
});
`},
    {name: "multi_param_callback_hugs", src: `test("description long enough to overflow the eighty column print width boundary now", (a, b, c) => {
  x();
});
`},
    {name: "test_fixme_member_hugs", src: `test.fixme("a description long enough to overflow eighty columns for sure here ok", () => {
  run();
});
`},
    {name: "test_call_three_arg_timeout_hugs", src: `test("a description that is long enough to overflow eighty columns easily here", () => {
  run();
}, 2500);
`},
    {name: "test_call_three_arg_two_param_explodes", src: `test(
  "a description long enough to overflow the eighty column print width here ok",
  (a, b) => {
    x();
  },
  2500,
);
`},
    {name: "short_test_call_stays_flat", src: `test("short", () => {
  ok();
});
`},
    {name: "non_string_first_arg_not_test_call", src: "test(dynamicName, () => ok());\n"},
    {name: "non_test_callee_explodes", src: `notATest(
  "this identifier is not a recognized test callee so it should explode normally",
  () => {
    doThing();
  },
);
`},
    {name: "non_pattern_member_callee_explodes", src: `myRunner.todo(
  "a description long enough to overflow eighty columns for sure here okay",
  () => {
    run();
  },
);
`},

    // A React hook keeps its callback hugged and breaks only its dependencies.
    {name: "react_hook_zero_param_deps_array_hugs", src: `useEffectX(() => {
  doThing();
  doMoreStuffHereToOverflowTheWidthForSure();
}, [aaaa, bbbb, cccc]);
`},
    {name: "react_hook_hugs_past_the_open_line", src: `useAnExtremelyLongCustomHookNameThatDefinitelyPushesTheOpenParenLineWayPastEighty(() => {
  doStuff();
}, [firstDep]);
`},
    {name: "react_hook_overflowing_deps_break", src: `useEffect(() => {
  doSomethingWithTheValues();
}, [
  firstDependencyValueHere,
  secondDependencyValueHere,
  thirdDependencyValueHere,
]);
`},
    {name: "param_callback_with_array_explodes", src: `subscribeToThingsXXXX(
  (event) => {
    handleStuff();
  },
  [depAlpha, depBeta, depGamma, depDelta, depEpsilonXXXXXXXXXXXXXXXXXXX],
);
`},
    {name: "react_hook_function_expression_explodes", src: `useEffectX(
  function () {
    doThing();
  },
  [dep],
);
`},
    // Without a dependency the callback may hug, but only a hook's arrow may do
    // so past the width.
    {name: "function_expression_before_an_empty_array_explodes", src: `runAnExtremelyLongFunctionNameThatDefinitelyPushesTheOpenParenLineWayPastEightyCol(
  function () {
    doStuff();
  },
  [],
);
`},
  })

  // The same callback in front of each kind of argument. Both layouts are
  // written, and only one of them may stay.
  var cases []formatCase
  for argument, hugs := range map[string]bool{
    "target": true, `"text"`: true, "10": true, "1n": true, "true": true, "false": true, "null": true, "this": true,
    "a.b": true, "a[0]": true, "[]": true, "{}": true, "-1": true, "!a": true, "a - b": true, "a && b": true,
    "make()": true, "make(1)": true, "make(-1)": true, "make(a!)": true, "make(a.b)": true, "make(a[0])": true,
    "make([])": true, "make({})": true, "make(deep())": true, "make!()": true, "(make)(1)": true, "a.b(1)": true,
    "new Map": true, "new Map()": true, "new Map(a)": true,
    "make() as T": true, "a as string[][]": true, "a as Ref<string>": true, "a satisfies T[]": true,
    "a as any": true, "a as unknown": true, "a as number": true, "a as boolean": true, "a as never": true,
    "a as undefined": true, "a as null": true, "a as object": true, "a as symbol": true, "a as bigint": true,
    `a as "x"`: true, "a as `x${string}`": true,
    "make() - 1": true, "-make()": true, "`x${a}`": true,

    "a ? b : c": false, "[a]": false, "{ a: 1 }": false, "a - b - c": false,
    "make(1) - 1": false, "`x${make(1)}`": false, "make(1, 2)": false, "make(deep(1))": false, "make([1])": false, "make({ a: 1 })": false,
    "make(a.b(1, 2).c)": false, "new Map([a])": false, "new Map(a, b)": false,
    "(a - b) as T": false, "make(1) as T": false, "a as string[][][]": false, "a as Map<A, B>": false,
    "a as A | B": false, "a as () => void": false, "a as [string]": false, "a satisfies A | B": false,
  } {
    hugged := "run((x) => {\n  x();\n}, " + argument + ");\n"
    exploded := "run(\n  (x) => {\n    x();\n  },\n  " + argument + ",\n);\n"
    if hugs {
      cases = append(cases, formatCase{name: argument, src: exploded, want: hugged})
    } else {
      cases = append(cases, formatCase{name: argument, src: hugged, want: exploded})
    }
  }

  // A test call by its name, its description and its timeout.
  const long = "a description that alone is longer than the eighty columns that one line may take"
  testCall := func(hugs bool, callee, description, callback, rest string) {
    broken := callee + "(\n  " + description + ",\n  " + callback + " {\n    run();\n  },\n);\n"
    if rest != "" {
      broken = callee + "(\n  " + description + ",\n  " + callback + " {\n    run();\n  },\n  " + rest + ",\n);\n"
      rest = ", " + rest
    }
    name := callee + description[:1] + callback + rest
    src := callee + "(" + description + ", " + callback + " {\n  run();\n}" + rest + ");\n"
    want := broken
    if hugs {
      // No edit widens the widest line, so an exploded call would stay.
      src = callee + "(" + description + ", " + callback + " { run(); }" + rest + ");\n"
      // The arguments stay, so the path of the callee breaks: before its last
      // name, and only behind a name that is a path itself.
      if last := strings.LastIndex(callee, "."); strings.Count(callee, ".") > 1 {
        callee = callee[:last] + "\n  " + callee[last:]
      }
      want = callee + "(" + description + ", " + callback + " {\n  run();\n}" + rest + ");\n"
    }
    cases = append(cases, formatCase{name: name, src: src, want: want})
  }
  for _, callee := range []string{
    "it", "it.only", "it.skip", "describe", "describe.only", "describe.skip", "test", "test.only", "test.skip",
    "test.fixme", "test.step", "test.describe", "test.describe.only", "test.describe.skip", "test.describe.fixme",
    "test.describe.parallel", "test.describe.parallel.only", "test.describe.serial", "test.describe.serial.only",
    "skip", "xit", "xdescribe", "xtest", "fit", "fdescribe", "ftest",
  } {
    testCall(true, callee, `"`+long+`"`, "() =>", "")
  }
  for _, callee := range []string{"it.todo", "test.each", "this.test", "suite().test", `test["only"]`, "test?."} {
    testCall(false, callee, `"`+long+`"`, "() =>", "")
  }
  testCall(true, "test", "`"+long+"`", "() =>", "")
  testCall(true, "test", "`"+long+"${a}`", "function ()", "")
  testCall(true, "test", `"`+long+`"`, "function (done)", "2500")
  testCall(false, "test", `"`+long+`"`, "function (a, b)", "2500")
  testCall(false, "test", `"`+long+`"`, "() =>", "LIMIT")
  // A description that is no literal makes no test call, and breaks like any chain.
  cases = append(cases, formatCase{
    name: "test(NAME + description)",
    src:  "test(NAME + `" + long + "`, () => {\n  run();\n});\n",
    want: "test(\n  NAME +\n    `" + long + "`,\n  () => {\n    run();\n  },\n);\n",
  })
  assertFormatCases(t, map[string]any{}, cases)
}
