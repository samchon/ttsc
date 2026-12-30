package linthost

import "testing"

// TestFormatPrintWidthHugsTheArgumentsPrettierHugs verifies which arguments of a
// call stay beside its parentheses, and which send every argument to a line of
// its own (#3643).
//
// The predicates were an approximation of Prettier's. A cast around an object
// was copied as written, so its call exploded, and an element access hid the
// expression in its brackets.
//
//  1. Break a last argument inside a cast, and one behind a second arrow.
//  2. Print a React hook with its dependencies, with and without a name before
//     the callback.
//  3. Put short and long expressions behind a first callback.
//  4. Run the rule alone and require the laid out text, or no finding.
//
// @evidence contracts/testing.md#behavioral-verification The rule decides parsed sources and its edits are applied to the text, so every case compares a whole file.
// @evidence contracts/testing.md#independent-expectations The expectations are authored by hand from the argument rules of Prettier 3.8.3: couldExpandArg, isHopefullyShortCallArgument, isSimpleCallArgument and isReactHookCallWithDepsArray.
// @evidence contracts/testing.md#distinguishing-cases Each shape that hugs stands beside one that does not: one cast and two, a block and a call behind the second arrow, a hook and a callback with a parameter, `seeds[index]` and `seeds[index + 1]`, a comparison and an assignment.
// @evidence contracts/testing.md#execution-ownership Each case parses one source and runs one rule in this process, without a disk, checker or child process.
func TestFormatPrintWidthHugsTheArgumentsPrettierHugs(t *testing.T) {
  // behind writes a call with a callback and the given second argument, hugged
  // or with every argument on its own line.
  behind := func(name, argument string, hugged bool) formatRuleCase {
    want := "wait(\n  () => {\n    go();\n  },\n  " + argument + ",\n);\n"
    if hugged {
      want = "wait(() => {\n  go();\n}, " + argument + ");\n"
    }
    return formatRuleCase{name: name, src: "wait(() => { go(); }, " + argument + ");\n", want: want}
  }
  assertFormatRuleCases(t, "format/print-width", []formatRuleCase{
    // The last argument.
    {
      name:    "last object in a cast",
      options: `{"printWidth":30}`,
      src:     "register(\"svc\", { alpha: 1, bravo: 2 } as Options);\n",
      want:    "register(\"svc\", {\n  alpha: 1,\n  bravo: 2,\n} as Options);\n",
    },
    {
      name:    "last array in a satisfies",
      options: `{"printWidth":30}`,
      src:     "collect(\"svc\", [\"alpha\", \"bravo\"] satisfies Names);\n",
      want:    "collect(\"svc\", [\n  \"alpha\",\n  \"bravo\",\n] satisfies Names);\n",
    },
    {
      name:    "last object behind an assertion",
      options: `{"printWidth":30}`,
      src:     "register(\"svc\", <Options>{ alpha: 1, bravo: 2 });\n",
      want:    "register(\"svc\", <Options>{\n  alpha: 1,\n  bravo: 2,\n});\n",
    },
    {name: "last callback in a cast", src: "run((() => { go(); }) as Handler);\n", want: "run((() => {\n  go();\n}) as Handler);\n"},
    {
      name:    "two objects in casts",
      options: `{"printWidth":30}`,
      src:     "pair({ alpha: 1 } as First, { bravo: 2 } as Second);\n",
      want:    "pair(\n  { alpha: 1 } as First,\n  { bravo: 2 } as Second,\n);\n",
    },
    {
      name:    "last arrow with a cast for its body",
      options: `{"printWidth":40}`,
      src:     "collect((item) => ({ id: item.alpha, name: item.bravo }) as Row);\n",
      want:    "collect(\n  (item) =>\n    ({\n      id: item.alpha,\n      name: item.bravo,\n    }) as Row,\n);\n",
    },
    {
      name: "last arrow behind an arrow",
      src:  "connect((dispatch) => (value) => { dispatch(value); });\n",
      want: "connect((dispatch) => (value) => {\n  dispatch(value);\n});\n",
    },
    {
      name:    "last call behind two arrows",
      options: `{"printWidth":44}`,
      src:     "connect((dispatch) => (value) => dispatch(value));\n",
      want:    "connect(\n  (dispatch) => (value) => dispatch(value),\n);\n",
    },
    {
      name:    "last arrow that names its return type",
      options: `{"printWidth":44}`,
      src:     "run((firstValue): Result => make(firstValue));\n",
      want:    "run(\n  (firstValue): Result => make(firstValue),\n);\n",
    },

    // A hook and its dependencies.
    {
      name: "hook behind a name",
      src:  "useImperativeHandle(ref, () => { focus(); }, [alpha]);\n",
      want: "useImperativeHandle(ref, () => {\n  focus();\n}, [alpha]);\n",
    },
    {
      name:    "hook with wide dependencies",
      options: `{"printWidth":15}`,
      src:     "useEffect(() => { go(); }, [alpha, bravo]);\n",
      want:    "useEffect(() => {\n  go();\n}, [\n  alpha,\n  bravo,\n]);\n",
    },
    {
      name: "callback with a parameter behind a name",
      src:  "subscribe(ref, (e) => { focus(e); }, [alpha]);\n",
      want: "subscribe(\n  ref,\n  (e) => {\n    focus(e);\n  },\n  [alpha],\n);\n",
    },

    // What may follow a first callback.
    behind("element", "seeds[index]", true),
    behind("element of a sum", "seeds[index + 1]", false),
    behind("sum", "index + 1", true),
    behind("sum of three", "index + 1 + 2", false),
    behind("condition with a negation", "!ready && fallback", true),
    behind("assignment", "ready = fallback", false),
    behind("asserted name", "target!", true),
    behind("increment", "count++", true),
    behind("pattern", "/long-pattern/", true),
    behind("call with a short pattern", "make(/short/)", true),
    behind("call with a long pattern", "make(/longer/)", false),
    behind("template with a name", "`a${name}`", true),
    behind("template with a nested call", "`a${make(name)}`", false),
    behind("call with a shorthand", "make({ name })", true),
    behind("call with a member", "make({ name: value })", false),
    behind("dynamic import", "import(\"x\")", true),
    behind("empty array in a cast", "[] as string[]", true),
    behind("array in a cast", "[name] as string[]", false),
  })
}
