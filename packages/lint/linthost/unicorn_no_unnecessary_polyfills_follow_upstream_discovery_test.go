package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestUnicornNoUnnecessaryPolyfillsFollowUpstreamDiscovery verifies where the
// rule looks for its targets, what it reads there and how often
// (samchon/ttsc#2984, samchon/ttsc#2987).
//
// A resident host serves projects from a directory of its own. A path that
// started there would name another file than in a one-shot run.
//
//  1. Give an empty text as the option, statistics with a null, and a
//     configuration behind a byte order mark.
//  2. Bound Browserslist's walk below the configuration and the manifest. The
//     search for `engines` goes on.
//  3. Name the configuration, the statistics and the bound by relative paths,
//     while this process runs outside the projects.
//  4. Ask for two directories within one cycle, and count what reaches the disk.
//
// @evidence contracts/testing.md#behavioral-verification The rule's own resolution answers for real files. The count is of the questions its resolver put to the disk.
// @evidence contracts/testing.md#independent-expectations Array.fromAsync came with Node 22 and Array#toSorted with Chrome 110. Upstream takes an empty text for no option, sorts null as 0, trims a byte order mark and bounds only Browserslist's walk.
// @evidence contracts/testing.md#distinguishing-cases Each source has a twin with the opposite answer, and two projects hold different files under the same relative path.
// @evidence contracts/testing.md#execution-ownership In-process calls over temporary projects. The test stays sequential because it sets variables.
func TestUnicornNoUnnecessaryPolyfillsFollowUpstreamDiscovery(t *testing.T) {
  runAlone(t)
  variables := []string{"BROWSERSLIST", "BROWSERSLIST_CONFIG", "BROWSERSLIST_STATS", "BROWSERSLIST_ROOT_PATH"}
  for _, name := range variables {
    t.Setenv(name, "")
  }
  // has tells whether each target of the file has the feature.
  has := func(root, name, targets, feature string, cycle *cycleMemo) bool {
    t.Helper()
    ctx := &Context{
      File:             parseTSFile(t, filepath.ToSlash(filepath.Join(root, name)), ""),
      CurrentDirectory: root,
      cycleMemo:        cycle,
    }
    set, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, unicornNoUnnecessaryPolyfillsOptions{Targets: json.RawMessage(targets)})
    if !ok {
      t.Errorf("%s: no targets", name)
      return false
    }
    return !unicornNoUnnecessaryPolyfillsHas(set, feature)
  }
  const fromAsync, toSorted = "es.array.from-async", "es.array.to-sorted"

  for _, c := range []struct {
    name string
    // files are the project, and variables the environment by name.
    files, variables       map[string]string
    file, targets, feature string
    want                   bool
  }{
    {name: "empty text", files: map[string]string{".browserslistrc": "node 22\n"}, targets: `""`, feature: fromAsync, want: true},
    {name: "empty text over older targets", files: map[string]string{".browserslistrc": "node 18\n"}, targets: `""`, feature: fromAsync},

    {name: "marked configuration", files: map[string]string{".browserslistrc": "\uFEFF[production]\nnode 22\n"}, feature: fromAsync, want: true},
    {name: "marked configuration of older targets", files: map[string]string{".browserslistrc": "\uFEFFnode 18\n"}, feature: fromAsync},

    // Chrome 120 covers 5% alone. Chrome 80 joins it for 6%.
    {name: "null among the usages", files: map[string]string{"browserslist-stats.json": `{"chrome":{"80":1,"81":null,"120":5}}`}, targets: `"cover 5% in my stats"`, feature: toSorted, want: true},
    {name: "null among more usages", files: map[string]string{"browserslist-stats.json": `{"chrome":{"80":1,"81":null,"120":5}}`}, targets: `"cover 6% in my stats"`, feature: toSorted},

    {name: "bounded walk", files: map[string]string{"package.json": `{"engines":{"node":"22"}}`, ".browserslistrc": "node 18\n"},
      variables: map[string]string{"BROWSERSLIST_ROOT_PATH": "app"}, file: "app/src/index.ts", feature: fromAsync, want: true},
    {name: "walk without a bound", files: map[string]string{"package.json": `{"engines":{"node":"22"}}`, ".browserslistrc": "node 18\n"},
      file: "app/src/index.ts", feature: fromAsync},

    {name: "named configuration", files: map[string]string{"config/browsers": "node 22\n", ".browserslistrc": "node 18\n"},
      variables: map[string]string{"BROWSERSLIST_CONFIG": "config/browsers"}, feature: fromAsync, want: true},
    {name: "named configuration of another project", files: map[string]string{"config/browsers": "node 18\n", ".browserslistrc": "node 22\n"},
      variables: map[string]string{"BROWSERSLIST_CONFIG": "config/browsers"}, feature: fromAsync},

    {name: "named statistics", files: map[string]string{"config/stats.json": `{"chrome":{"120":1}}`, "browserslist-stats.json": `{"chrome":{"80":1}}`},
      variables: map[string]string{"BROWSERSLIST_STATS": "config/stats.json"}, targets: `"> 0% in my stats"`, feature: toSorted, want: true},
    {name: "named statistics of another project", files: map[string]string{"config/stats.json": `{"chrome":{"80":1}}`, "browserslist-stats.json": `{"chrome":{"120":1}}`},
      variables: map[string]string{"BROWSERSLIST_STATS": "config/stats.json"}, targets: `"> 0% in my stats"`, feature: toSorted},
  } {
    root := t.TempDir()
    for name, text := range c.files {
      writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text)
    }
    file := c.file
    if file == "" {
      file = "index.ts"
    }
    // The walk starts at a directory that exists.
    writeFile(t, filepath.Join(root, filepath.FromSlash(file)), "")
    for _, name := range variables {
      t.Setenv(name, c.variables[name])
    }
    if got := has(root, file, c.targets, c.feature, &cycleMemo{}); got != c.want {
      t.Errorf("%s: every target has %s = %t, want %t", c.name, c.feature, got, c.want)
    }
  }

  for _, name := range variables {
    t.Setenv(name, "")
  }
  root := t.TempDir()
  writeFile(t, filepath.Join(root, ".browserslistrc"), "node 22\n")
  for _, name := range []string{"one/index.ts", "one/other.ts", "two/index.ts"} {
    writeFile(t, filepath.Join(root, filepath.FromSlash(name)), "")
  }
  cycle := &cycleMemo{}
  asked := func() int64 {
    return unicornNoUnnecessaryPolyfillsFiles(&Context{CurrentDirectory: root, cycleMemo: cycle}, ruleInputs{}).asked.Load()
  }
  // The second directory shares its parents, so it asks for itself, for the
  // three files that can hold a configuration and for the statistics.
  for _, step := range []struct {
    name string
    want int64
  }{{"one/other.ts", 0}, {"two/index.ts", 5}} {
    if !has(root, "one/index.ts", "", fromAsync, cycle) {
      t.Error("the first directory lost its targets")
    }
    before := asked()
    if !has(root, step.name, "", fromAsync, cycle) || asked()-before != step.want || before == 0 {
      t.Errorf("%s asked the disk %d times after %d, want %d", step.name, asked()-before, before, step.want)
    }
  }
}
