package linthost

import (
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestBrowserslistConfigurationsKeepTheShapeOfUpstream verifies which queries a
// project's files and variables give, and which of them are an error.
//
//  1. Write one project per row. Its folder `app` asks, below a folder whose
//     configuration answers when `app` has none.
//  2. Require the queries, or an error.
//  3. Resolve without a query, where there is no configuration, a broken one and
//     a file that goes away between two questions.
//
// @evidence contracts/testing.md#behavioral-verification The discovery reads real files and variables, and its queries are compared.
// @evidence contracts/testing.md#independent-expectations Browserslist 4.28 documents the sections, the errors and the order of the variables, and JavaScript decides what is truthy and what JSON is.
// @evidence contracts/testing.md#distinguishing-cases A falsy value lets the search go on, an empty text ends it without queries, an empty list ends it with none, and a wrong value is an error. A broken manifest is passed over.
// @evidence contracts/testing.md#execution-ownership One temporary directory per row. The test stays sequential because it sets variables.
func TestBrowserslistConfigurationsKeepTheShapeOfUpstream(t *testing.T) {
  runAlone(t)
  variables := []string{"BROWSERSLIST", "BROWSERSLIST_CONFIG", "BROWSERSLIST_ENV", "BROWSERSLIST_ROOT_PATH", "BROWSERSLIST_STATS", "NODE_ENV"}
  unset := func() {
    for _, name := range variables {
      t.Setenv(name, "")
    }
  }
  const manifest, plain, dotted = "app/package.json", "app/browserslist", "app/.browserslistrc"
  above := []string{"node 4"}
  type files map[string]string
  for _, row := range []struct {
    name      string
    files     files
    variables map[string]string
    want      []string
    none      bool
    fails     bool
  }{
    {name: "a text", files: files{manifest: `{"browserslist":"node 6, node 8"}`}, want: []string{"node 6, node 8"}},
    {name: "a list", files: files{manifest: "\uFEFF" + `{"browserslist":["node 6","node 8"]}`}, want: []string{"node 6", "node 8"}},
    {name: "an empty list", files: files{manifest: `{"browserslist":[]}`}, want: []string{}},
    {name: "an empty text", files: files{manifest: `{"browserslist":""}`}, none: true},
    {name: "sections", files: files{manifest: `{"browserslist":{"production":"node 6","defaults":["node 8"]}}`}, want: []string{"node 6"}},
    {name: "an empty section", files: files{manifest: `{"browserslist":{"production":"","defaults":["node 8"]}}`}, want: []string{"node 8"}},
    {name: "another section", files: files{manifest: `{"browserslist":{"staging":["node 8"]}}`}, none: true},

    {name: "null", files: files{manifest: `{"browserslist":null}`}, want: above},
    {name: "false", files: files{manifest: `{"browserslist":false}`}, want: above},
    {name: "zero", files: files{manifest: `{"browserslist":0.0}`}, want: above},
    {name: "no value", files: files{manifest: `{"keywords":["browserslist"]}`}, want: above},
    {name: "a key of other case", files: files{manifest: `{"keywords":["browserslist"],"Browserslist":["node 8"]}`}, want: above},
    {name: "a list as the manifest", files: files{manifest: `["browserslist"]`}, want: above},
    {name: "a broken manifest", files: files{manifest: `{"browserslist":`}, want: above},
    {name: "a manifest that goes on", files: files{manifest: `{"browserslist":["node 8"]}}`}, want: above},
    {name: "a manifest without the key", files: files{manifest: `{}`}, want: above},
    {name: "a folder in its place", files: files{plain + "/index.js": "", dotted + "/index.js": ""}, want: above},

    {name: "a number", files: files{manifest: `{"browserslist":5}`}, fails: true},
    {name: "true", files: files{manifest: `{"browserslist":true}`}, fails: true},
    {name: "a list with a number", files: files{manifest: `{"browserslist":["node 8",5]}`}, fails: true},
    {name: "a list with null", files: files{manifest: `{"browserslist":["node 8",null]}`}, fails: true},
    {name: "a section with a number", files: files{manifest: `{"browserslist":{"staging":5,"defaults":["node 8"]}}`}, fails: true},
    {name: "a misspelled key", files: files{manifest: `{"browserlist":["node 8"]}`}, fails: true},
    {name: "a misspelled empty key", files: files{manifest: `{"browserlist":""}`}, want: above},

    {name: "a plain file", files: files{plain: "node 6 # old\n\n , node 8\n"}, want: []string{"node 6", "node 8"}},
    {name: "a dotted file", files: files{dotted: "node 8\n[production staging]\nnode 6\n[test]\nnode 4\n"}, want: []string{"node 6"}},
    {name: "an empty file", files: files{dotted: "# none\n"}, want: []string{}},
    {name: "a repeated section", files: files{dotted: "[test]\nnode 6\n[test]\nnode 8\n"}, fails: true},
    {name: "a section of the first lines", files: files{dotted: "[defaults]\nnode 6\n"}, fails: true},

    {name: "a plain file beside a manifest", files: files{plain: "node 6", manifest: `{"browserslist":["node 8"]}`}, fails: true},
    {name: "a dotted file beside a manifest", files: files{dotted: "node 6", manifest: `{"browserslist":["node 8"]}`}, fails: true},
    {name: "a plain file beside a dotted one", files: files{plain: "node 6", dotted: "node 8"}, fails: true},
    {name: "a dotted file beside a manifest without a value", files: files{dotted: "node 6", manifest: `{"browserslist":false}`}, want: []string{"node 6"}},

    {name: "the queries of a variable", files: files{dotted: "node 6"}, variables: map[string]string{"BROWSERSLIST": "node 8", "BROWSERSLIST_CONFIG": "absent"}, want: []string{"node 8"}},
    {name: "the file of a variable", files: files{dotted: "node 6", "other/package.json": `{"browserslist":["node 8"]}`}, variables: map[string]string{"BROWSERSLIST_CONFIG": "other/package.json"}, want: []string{"node 8"}},
    {name: "a manifest of a variable without a value", files: files{dotted: "node 6", "other/package.json": `{"browserslist":false}`}, variables: map[string]string{"BROWSERSLIST_CONFIG": "other/package.json"}, none: true},
    {name: "an absent file of a variable", files: files{dotted: "node 6"}, variables: map[string]string{"BROWSERSLIST_CONFIG": "absent"}, fails: true},
    {name: "an absent manifest of a variable", files: files{dotted: "node 6"}, variables: map[string]string{"BROWSERSLIST_CONFIG": "other/package.json"}, fails: true},
    {name: "a folder of a variable", files: files{dotted: "node 6"}, variables: map[string]string{"BROWSERSLIST_CONFIG": "app"}, fails: true},

    {name: "the environment of Browserslist", files: files{dotted: "[test]\nnode 6\n[staging]\nnode 8\n"}, variables: map[string]string{"BROWSERSLIST_ENV": "staging", "NODE_ENV": "test"}, want: []string{"node 8"}},
    {name: "the environment of Node.js", files: files{dotted: "[test]\nnode 6\n[staging]\nnode 8\n"}, variables: map[string]string{"NODE_ENV": "test"}, want: []string{"node 6"}},
    {name: "a bound above the configuration", files: files{}, variables: map[string]string{"BROWSERSLIST_ROOT_PATH": "."}, want: above},
    {name: "a bound below the configuration", files: files{}, variables: map[string]string{"BROWSERSLIST_ROOT_PATH": "app"}, none: true},
  } {
    unset()
    for name, value := range row.variables {
      t.Setenv(name, value)
    }
    root := t.TempDir()
    writeFile(t, filepath.Join(root, ".browserslistrc"), "node 4\n")
    writeFile(t, filepath.Join(root, "app", "index.ts"), "")
    for name, text := range row.files {
      writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text)
    }
    opts := browserslistOpts{path: filepath.Join(root, "app"), files: newBrowserslistFiles(ruleInputs{}, root)}
    got, found, err := browserslistLoadConfig(opts)
    if (err != nil) != row.fails || err == nil && (found == row.none || !slices.Equal(got, row.want)) {
      t.Errorf("%s gives %q, found = %t (%v), want %q, none = %t, an error = %t", row.name, got, found, err, row.want, row.none, row.fails)
    }
  }

  unset()
  root := t.TempDir()
  t.Setenv("BROWSERSLIST_ROOT_PATH", root)
  ask := func(files *browserslistFiles) (string, error) {
    got, err := browserslistResolve(nil, false, browserslistOpts{path: root, files: files})
    return strings.Join(got, ","), err
  }
  opts := browserslistOpts{path: root, files: newBrowserslistFiles(ruleInputs{}, root)}
  defaults, err := browserslistResolve([]string{"defaults"}, true, opts)
  if err != nil || len(defaults) == 0 {
    t.Fatalf("the defaults resolve to %q (%v)", defaults, err)
  }
  if got, err := ask(opts.files); err != nil || got != strings.Join(defaults, ",") {
    t.Errorf("no query and no configuration resolve to %s (%v), want the defaults %q", got, err, defaults)
  }
  // Each file was there for the question what it is, and gone for its content.
  for _, name := range []string{"package.json", ".browserslistrc"} {
    leaving := newBrowserslistFiles(ruleInputs{}, root)
    path := filepath.Join(root, name)
    _, _ = browserslistAnswer(leaving, "kind", path, func() (entryKind, error) { return entryFile, nil })
    if got, err := ask(leaving); (err != nil) != (name == ".browserslistrc") {
      t.Errorf("a %s that goes away resolves to %s (%v)", name, got, err)
    }
  }
  writeFile(t, filepath.Join(root, "browserslist-stats.json"), "{")
  if got, err := ask(newBrowserslistFiles(ruleInputs{}, root)); err == nil {
    t.Errorf("broken statistics resolve to %s", got)
  }
  writeFile(t, filepath.Join(root, "package.json"), `{"browserslist":5}`)
  if got, err := ask(newBrowserslistFiles(ruleInputs{}, root)); err == nil {
    t.Errorf("a broken configuration resolves to %s", got)
  }
}
