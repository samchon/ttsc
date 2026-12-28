package linthost

import "testing"

// TestFormatRulesLayOutEveryControlledBody verifies that the format rules know
// the body behind `do`, `with` and `else` like the one behind `if` and the loops.
//
// Each rule named the statements with such a body itself. The indentation moved
// blocks below `do` and `with` one level to the left, the width left their body
// on a line that is too long, and several blanks stayed in front of a body
// (samchon/ttsc#3999).
//
//  1. Write a body without braces behind each of the three, and give it to one
//     rule alone.
//  2. Require the authored text, or no finding where the layout is settled.
//  3. Format all of them with every rule, and require that a second time changes
//     nothing.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs over parsed sources and its edits are applied and checked again. The last rows go through the passes of the format command.
// @evidence contracts/testing.md#independent-expectations The texts are authored from the layout of Prettier for a statement without braces.
// @evidence contracts/testing.md#distinguishing-cases A body in braces keeps the ordinary indentation, an empty one stays beside its keyword, an `else if` counts as no body, and one more column makes a body fit.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit. The units of each rule own the bodies of `if` and of the loops.
func TestFormatRulesLayOutEveryControlledBody(t *testing.T) {
  assertFormatRuleCases(t, "format/indent", []formatRuleCase{
    {name: "block below do", src: "do\n  try {\n    run();\n  } catch {\n    stop();\n  }\nwhile (ready);\n"},
    {name: "block below with", src: "with (scope)\n  if (a) {\n    run();\n  }\n"},
    {name: "block below else", src: "if (a) run();\nelse\n  try {\n    run();\n  } catch {\n    stop();\n  }\n"},
    {
      name: "braces of do and with",
      src:  "do {\nrun();\n} while (ready);\nwith (scope) {\nrun();\n}\n",
      want: "do {\n  run();\n} while (ready);\nwith (scope) {\n  run();\n}\n",
    },
  })
  assertFormatRuleCases(t, "format/whitespace", []formatRuleCase{
    {name: "blanks behind do", src: "do  run();\nwhile (ready);\n", want: "do run();\nwhile (ready);\n"},
    {
      name: "while behind do",
      src:  "do {\n  run();\n} while(ready);\ndo run();\nwhile  (ready);\ndo run();\nwhile /* c */(ready);\n",
      want: "do {\n  run();\n} while (ready);\ndo run();\nwhile (ready);\ndo run();\nwhile /* c */(ready);\n",
    },
    {name: "blanks behind with", src: "with  (scope)  run();\n", want: "with (scope) run();\n"},
    {name: "blanks behind else", src: "if (a) run();\nelse  run();\n", want: "if (a) run();\nelse run();\n"},
    {name: "blanks in else if", src: "if (a) run();\nelse  if (b) run();\n", want: "if (a) run();\nelse if (b) run();\n"},
    {
      name: "braces beside their keyword",
      src:  "do{\n  run();\n} while (ready);\nif (a) {\n} else{\n}\nwith(scope){\n}\n",
      want: "do {\n  run();\n} while (ready);\nif (a) {\n} else {\n}\nwith (scope) {\n}\n",
    },
    {name: "empty bodies", src: "do;\nwhile (ready);\nif (a) run();\nelse;\nwith (scope);\n"},
    {name: "bodies on the next line", src: "do\n  run();\nwhile (ready);\nif (a) run();\nelse\n  run();\nwith (scope)\n  run();\n"},
  })
  assertFormatRuleCases(t, "format/print-width", []formatRuleCase{
    {
      name:    "long body behind do",
      options: `{"printWidth":39}`,
      src:     "do run(alphaValue, bravoValue, charlie);\nwhile (x);\n",
      want:    "do\n  run(alphaValue, bravoValue, charlie);\nwhile (x);\n",
    },
    {name: "body behind do that fits", options: `{"printWidth":40}`, src: "do run(alphaValue, bravoValue, charlie);\nwhile (x);\n"},
    {
      name:    "long body behind with",
      options: `{"printWidth":49}`,
      src:     "with (scope) run(alphaValue, bravoValue, charlie);\n",
      want:    "with (scope)\n  run(alphaValue, bravoValue, charlie);\n",
    },
    {name: "body behind with that fits", options: `{"printWidth":50}`, src: "with (scope) run(alphaValue, bravoValue, charlie);\n"},
    {
      name:    "long body behind else",
      options: `{"printWidth":41}`,
      src:     "if (a) b();\nelse run(alphaValue, bravoValue, charlie);\n",
      want:    "if (a) b();\nelse\n  run(alphaValue, bravoValue, charlie);\n",
    },
    {name: "body behind else that fits", options: `{"printWidth":42}`, src: "if (a) b();\nelse run(alphaValue, bravoValue, charlie);\n"},
    {
      name:    "long body behind the brace of a block",
      options: `{"printWidth":43}`,
      src:     "function f() {\n  if (a) {\n    b();\n  } else run(alphaValue, bravoValue, charlie);\n}\n",
      want:    "function f() {\n  if (a) {\n    b();\n  } else\n    run(alphaValue, bravoValue, charlie);\n}\n",
    },
    {
      name:    "body behind else that fits below it",
      options: `{"printWidth":30}`,
      src:     "if (a) b();\nelse first(alpha), second(bravo);\n",
      want:    "if (a) b();\nelse\n  first(alpha), second(bravo);\n",
    },
    {
      name:    "long head of with",
      options: `{"printWidth":36}`,
      src:     "with (somewhatLongObject.somewhatLongMember) run();\n",
      want:    "with (somewhatLongObject.somewhatLongMember)\n  run();\n",
    },
  })
  assertFormatCases(t, map[string]any{"printWidth": 42}, []formatCase{
    {
      name: "every rule",
      src:  "do  run(alphaValue, bravoValue, charlie, d); while (x);\nwith(scope)  run(alphaValue, bravoValue, charlie);\nif (a) b();\nelse  run(alphaValue, bravoValue, charlie, d);\n",
      want: "do\n  run(alphaValue, bravoValue, charlie, d);\nwhile (x);\nwith (scope)\n  run(alphaValue, bravoValue, charlie);\nif (a) b();\nelse\n  run(alphaValue, bravoValue, charlie, d);\n",
    },
  })
}
