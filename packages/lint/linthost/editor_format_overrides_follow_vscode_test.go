package linthost

import (
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestEditorFormatOverridesFollowVSCode verifies which format options the
// formatter takes from an editor's settings file.
//
// VS Code allows comments, trailing commas and a byte order mark. It merges
// matching combined language sections in source order, then applies the last
// section that names the language alone.
//
//  1. Store one settings text after another and read it for a TypeScript file.
//  2. Require the exact options, and none from a file or value that is unusable.
//     Require the `format` block to take each result, since the default options
//     of an editor are expanded without a place to report a refusal.
//  3. Require the nearest settings file to decide, even when it is broken. Put a
//     folder in its place, and require an error from the command and the editor.
//  4. Require the language of every source extension.
//
// @evidence contracts/testing.md#behavioral-verification Each settings text is read from its real place by the function both the command and the editor call.
// @evidence contracts/testing.md#independent-expectations Options and languages are authored from the documented mapping and from VS Code's rules for language sections.
// @evidence contracts/testing.md#distinguishing-cases Each scope of a section row sets another value, so the result names the scope that decided. Every tolerated deviation from JSON stands beside a malformed text. The tab sizes the `format` block rejects stand beside the smallest and a very large one it takes. A setting the block refuses fails its row.
// @evidence contracts/testing.md#execution-ownership Finding and reading a file is the subject, so one settings file stands in a folder the test removes. TestFormatPolicySelectsRulesAndFiles and TestLSPEditorFormatActionFollowsItsDocument carry the options into a text.
func TestEditorFormatOverridesFollowVSCode(t *testing.T) {
  const bom = "\xEF\xBB\xBF"
  root := t.TempDir()
  source := filepath.Join(root, "packages", "app", "src")
  type options = map[string]any
  every := options{"tabWidth": 4.0, "useTabs": true, "endOfLine": "crlf"}
  const jsonc = `{
  // A line comment, then a /* block */ one.
  "editor.tabSize": /* four */ 4,
  "editor.insertSpaces": false,
  "note": ["// , ] \" /* ,}",],
  "files.eol": "\r\n",
}
// The end`

  for _, c := range []struct {
    name, settings string
    // plain reads the file for no language.
    plain bool
    want  options
  }{
    // The file format.
    {name: "comments and trailing commas", settings: jsonc, want: every},
    {name: "comments that end at a carriage return", settings: strings.ReplaceAll(jsonc, "\n", "\r"), want: every},
    {name: "comments that end at both", settings: strings.ReplaceAll(jsonc, "\n", "\r\n"), want: every},
    {name: "byte order mark", settings: bom + jsonc, want: every},
    {name: "byte order mark in a name", settings: `{"` + bom + `editor.tabSize":4}`},
    {name: "empty object", settings: `{}`},
    {name: "byte order mark alone", settings: bom},
    {name: "missing value", settings: `{"files.eol":"\n","editor.tabSize":}`},
    {name: "unclosed object", settings: `{"editor.tabSize":4`},
    {name: "array", settings: `[4]`},
    {name: "content behind the object", settings: `{"editor.tabSize":4} {}`},

    // Values.
    {
      name:     "other end of each value",
      settings: `{"editor.tabSize":1,"editor.insertSpaces":true,"files.eol":"\n"}`,
      want:     options{"tabWidth": 1.0, "useTabs": false, "endOfLine": "lf"},
    },
    {name: "very large tab size", settings: `{"editor.tabSize":100000}`, want: options{"tabWidth": 100000.0}},
    {name: "values of other types", settings: `{"editor.tabSize":"4","editor.insertSpaces":"no","files.eol":1}`},
    {name: "line end that follows the system", settings: `{"files.eol":"auto"}`},
    {name: "no tab size", settings: `{"editor.tabSize":0}`},
    {name: "negative tab size", settings: `{"editor.tabSize":-2}`},
    {name: "fractional tab size", settings: `{"editor.tabSize":2.5}`},
    {
      name:     "unusable value in a section",
      settings: `{"editor.tabSize":8,"[typescript]":{"editor.tabSize":0}}`,
      want:     options{"tabWidth": 8.0},
    },

    // Language sections.
    {
      name:     "section over the top",
      settings: `{"[typescript]":{"editor.tabSize":2},"editor.tabSize":8}`,
      want:     options{"tabWidth": 2.0},
    },
    {
      name:     "sections without a language",
      settings: `{"editor.tabSize":8,"[typescript]":{"editor.tabSize":2}}`,
      plain:    true,
      want:     options{"tabWidth": 8.0},
    },
    {
      name:     "section that is no object",
      settings: `{"editor.tabSize":8,"[typescript]":2}`,
      want:     options{"tabWidth": 8.0},
    },
    {
      name: "combined sections in source order below the exact one",
      settings: `{
  "editor.tabSize": 8, "editor.insertSpaces": false, "files.eol": "\r\n",
  "[typescript]": { "editor.tabSize": 2 },
  "[json][typescript]": { "editor.tabSize": 3, "editor.insertSpaces": false },
  "[javascript][typescript]": { "editor.tabSize": 4, "editor.insertSpaces": true },
  "[json][markdown]": { "editor.insertSpaces": false, "files.eol": "\n" }
}`,
      want: options{"tabWidth": 2.0, "useTabs": false, "endOfLine": "crlf"},
    },
    {
      name: "last exact section alone",
      settings: `{
  "files.eol": "\r\n",
  "[ typescript ]": { "editor.tabSize": 3, "files.eol": "\n" },
  "[javascript][typescript]": { "editor.tabSize": 4, "editor.insertSpaces": true },
  "[typescript]": { "editor.tabSize": 2 }
}`,
      want: options{"tabWidth": 2.0, "useTabs": false, "endOfLine": "crlf"},
    },
    {
      // The later text of a repeated name counts at the place of the first.
      name: "repeated section",
      settings: `{
  "files.eol": "\r\n",
  "[json][typescript]": { "files.eol": "\n" },
  "[javascript][typescript]": { "editor.tabSize": 6 },
  "[json][typescript]": { "editor.tabSize": 4, "editor.insertSpaces": true }
}`,
      want: options{"tabWidth": 6.0, "useTabs": false, "endOfLine": "crlf"},
    },
    {
      // Blank and repeated names leave an exact section, `[custom` a combined one.
      name: "normalized names",
      settings: `{
  "files.eol": "\r\n",
  "[ ][ typescript ][typescript]": { "editor.tabSize": 2 },
  "[[custom][typescript]": { "files.eol": "\n" },
  "[javascript][typescript]": { "editor.tabSize": 4 }
}`,
      want: options{"tabWidth": 2.0, "endOfLine": "lf"},
    },
    {
      name: "malformed names",
      settings: `{
  "editor.tabSize": 8,
  "[][typescript]": { "editor.tabSize": 1 },
  "[typescript][]": { "editor.tabSize": 2 },
  "[typescript]x": { "editor.tabSize": 3 },
  "[typescript": { "editor.tabSize": 4 }
}`,
      want: options{"tabWidth": 8.0},
    },
  } {
    writeFile(t, filepath.Join(root, ".vscode", "settings.json"), c.settings)
    language := "typescript"
    if c.plain {
      language = ""
    }
    got, err := editorFormatOverrides(source, language)
    if err != nil || !maps.Equal(got, c.want) {
      t.Errorf("%s: %v (%v), want %v", c.name, got, err, c.want)
    }
    if _, err := expandFormatBlock(got); err != nil {
      t.Errorf("%s: the format block refuses %v: %v", c.name, got, err)
    }
  }

  writeFile(t, filepath.Join(root, ".vscode", "settings.json"), `{"editor.tabSize":8}`)
  for settings, want := range map[string]options{`{"files.eol":"\n"}`: {"endOfLine": "lf"}, `{`: nil} {
    writeFile(t, filepath.Join(root, "packages", ".vscode", "settings.json"), settings)
    if got, err := editorFormatOverrides(source, "typescript"); err != nil || !maps.Equal(got, want) {
      t.Errorf("nearest settings %s: %v (%v), want %v", settings, got, err, want)
    }
  }
  unreadable := filepath.Join(source, ".vscode", "settings.json")
  if err := os.MkdirAll(unreadable, 0o755); err != nil {
    t.Fatal(err)
  }
  if got, err := editorFormatOverrides(source, "typescript"); err == nil || !strings.Contains(err.Error(), "@ttsc/lint: read "+unreadable) {
    t.Errorf("settings that cannot be read: %v (%v), want an error that names them", got, err)
  }
  if _, err := newFormatEngine(RuleConfig{}, source); err == nil {
    t.Error("the format command starts without the settings beside it")
  }
  if _, err := (*editorLintState)(nil).formatEngineFor(RuleConfig{}, 0, filepath.Join(source, "main.ts"), root); err == nil {
    t.Error("the editor formats without the settings beside its document")
  }
  if got, err := editorFormatOverrides("src", "typescript"); err != nil || len(got) != 0 {
    t.Errorf("a relative folder names no place to search, got %v (%v)", got, err)
  }

  for _, c := range []struct {
    language string
    names    []string
  }{
    {"typescript", []string{"a.ts", "a.mts", "a.cts", "a.d.ts", "a.TS"}},
    {"typescriptreact", []string{"a.tsx"}},
    {"javascript", []string{"a.js", "a.mjs", "a.cjs"}},
    {"javascriptreact", []string{"a.jsx"}},
    {"", []string{"a.json", "typescript"}},
  } {
    for _, name := range c.names {
      if got := vscodeLanguageID(name); got != c.language {
        t.Errorf("the language of %s is %q, want %q", name, got, c.language)
      }
    }
  }
}
