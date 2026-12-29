package linthost

import (
  "encoding/json"
  "testing"
)

// TestRulesReadANullOptionAsAbsent verifies that seven Unicorn rules check as if
// an option were not given when its value is null.
//
// A configuration written as code gives null for a value that is not set. It must
// neither be refused nor turn a default off. A null in a list once was the empty
// text, which ignored every name and made an empty comment a marker.
//
//  1. Check a source whose number of reports depends on the option.
//  2. Require the number of the defaults when the option, one entry of its list,
//     one member of its map or the whole payload is null.
//  3. Require payloads that ask for no check of their own to be accepted.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs over a source with each payload, and the case counts its findings.
// @evidence contracts/testing.md#independent-expectations The counts follow from the documented defaults and from the values that stand beside the null.
// @evidence contracts/testing.md#distinguishing-cases A null read as false, as an empty text or as an empty pattern changes the count for a folder, a second extension, an ignored name and an empty comment, and a refused null fails the run.
// @evidence contracts/testing.md#execution-ownership Each source is held in memory and checked by an engine in the Go test process. No process starts.
func TestRulesReadANullOptionAsAbsent(t *testing.T) {
  for _, c := range []struct {
    rule     string
    file     string
    source   string
    want     int
    payloads []string
  }{
    {"unicorn/better-regex", "main.ts", "const foo = /[GgHhIiå.Z:a-f\"0-8%A*ä]/;\n", 1, []string{
      `null`,
      `{"sortCharacterClasses":null}`,
    }},
    {"unicorn/filename-case", "someDir/a.ts", "export {};\n", 1, []string{`{"checkDirectories":null}`}},
    {"unicorn/filename-case", "a.testUtils.ts", "export {};\n", 0, []string{`{"multipleFileExtensions":null}`}},
    {"unicorn/filename-case", "someFile.ts", "export {};\n", 1, []string{
      `{"cases":{"camelCase":null,"kebabCase":true}}`,
      `{"ignore":null}`,
      `{"ignore":[null]}`,
    }},
    {"unicorn/template-indent", "main.ts", "const a = /**/ `\none\n`;", 0, []string{`{"comments":[null]}`}},
    {"unicorn/prevent-abbreviations", "main.ts", "const err = 1;", 1, []string{
      `{"allowList":{"err":null}}`,
      `{"ignore":[null]}`,
      `{"replacements":{"zz":{"b":null}}}`,
    }},
    // A refused payload ends the test, so the rows with a null selector follow
    // those whose count alone tells a wrong reading.
    {"unicorn/isolated-functions", "main.ts", "declare function makeSynchronous(fn: () => unknown): void; const a = [1]; makeSynchronous(() => a.length);", 1, []string{
      `null`,
      `{"functions":null}`,
      `{"functions":["makeSynchronous",null]}`,
      `{"selectors":null}`,
      `{"selectors":[null]}`,
      `{"comments":null}`,
      `{"overrideGlobals":null}`,
    }},
    {"unicorn/isolated-functions", "main.ts", "const a = [1]; const b = /**/ () => a.length;", 0, []string{`{"comments":[null]}`}},
    {"unicorn/string-content", "main.ts", `const a = "no";`, 1, []string{
      `{"patterns":{"no":{"suggest":"yes","fix":null,"caseSensitive":null,"message":null}}}`,
    }},
    {"unicorn/string-content", "main.ts", `const a = "NO";`, 0, []string{
      `{"patterns":{"no":{"suggest":"yes","caseSensitive":null}}}`,
    }},
    {"unicorn/template-indent", "main.ts", "const a = gql`\none\n`;", 1, []string{
      `{"tags":["gql",null]}`,
      `{"functions":[null]}`,
      `{"selectors":[null]}`,
    }},
    {"unicorn/filename-case", "someFile.ts", "export {};\n", 1, []string{`{"case":null}`, `{"cases":null}`}},
  } {
    for _, options := range c.payloads {
      _, _, findings := runRuleFindingsSnapshotFile(t, c.rule, c.file, c.source, json.RawMessage(options))
      if len(findings) != c.want {
        t.Errorf("%s with %s reports %d times in %s, want %d", c.rule, options, len(findings), c.file, c.want)
      }
    }
  }
  assertOptionsAccepted(t, "unicorn/no-unnecessary-polyfills", `null`)
  assertOptionsAccepted(t, "unicorn/string-content", `null`, `{"selectors":[null]}`)
}
