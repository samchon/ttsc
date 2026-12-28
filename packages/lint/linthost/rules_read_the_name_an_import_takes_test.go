package linthost

import "testing"

// TestRulesReadTheNameAnImportTakes verifies the rules of several plugins know
// an export of a module by the name the import takes, in quotes or not, and
// never by the local name.
//
// Each plugin once read the specifier by itself, and the reader of the Next.js
// rules missed a name in quotes (#3595). The rows of those rules stand in the
// test of the router and the link.
//
//  1. Import one export plainly, renamed, and renamed from a name in quotes.
//  2. Import another export under the local name that the rule looks for.
//  3. Compare the reported texts, also for `unicorn/import-style`, which takes
//     a `default` in quotes for a named import.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule on a parsed file and returns its findings.
// @evidence contracts/testing.md#independent-expectations ECMAScript gives `a` and `"a"` in an import the same export, and the name behind `as` is local. eslint-plugin-unicorn 64.0.0 compares only the identifier `default` in import-style.
// @evidence contracts/testing.md#distinguishing-cases A renamed export fails a reader of the local name, a quoted one a reader of identifiers, and a foreign export under the known local name a reader that takes either name.
// @evidence contracts/testing.md#execution-ownership In-package Go unit whose rows run in one process. No package of the named libraries is installed.
func TestRulesReadTheNameAnImportTakes(t *testing.T) {
  assertUnicornRuleRows(t, "main.ts", []unicornRuleRow{
    {"solid/no-react-deps", "import { createEffect as b, 'createEffect' as c } from 'solid-js'; b(() => {}, [x]); c(() => {}, [y]);", []string{"[x]", "[y]"}},
    {"solid/no-react-deps", "import { createSignal as createEffect } from 'solid-js'; createEffect(() => {}, [x]);", nil},

    {"testing-library/no-debugging-utils", "import { screen as b, 'screen' as c } from '@testing-library/react'; b.debug(); c.debug();", []string{"b.debug()", "c.debug()"}},

    {"storybook/no-stories-of", "import { storiesOf as b, 'storiesOf' as c } from '@storybook/react';", []string{"storiesOf", "'storiesOf'"}},
    {"storybook/no-stories-of", "import { configure as storiesOf } from '@storybook/react';", nil},

    {"security/detect-child-process", "import { exec as b, 'exec' as c } from 'child_process'; b(x); c(y);", []string{"b(x)", "c(y)"}},
    {"security/detect-child-process", "import { spawn as exec } from 'child_process'; exec(x);", nil},

    {"unicorn/import-style", "import { default as b } from 'chalk';", nil},
    {"unicorn/import-style", "import { 'default' as b } from 'chalk';", []string{"import { 'default' as b } from 'chalk';"}},
  })
}
