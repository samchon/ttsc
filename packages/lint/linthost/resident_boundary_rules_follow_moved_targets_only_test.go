package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentBoundaryRulesFollowMovedTargetsOnly verifies boundary rules run
// again only on files whose source, types or import targets moved (#2170).
//
// Every cycle once walked every file with a boundary rule and asked the
// filesystem for each of its relative imports again.
//
//  1. Check files that import through a name, an index file, a missing path and
//     a script outside the Program.
//  2. Repeat without a change, with a body edit, and with unrelated files.
//  3. Create, delete, rename and redirect targets, and change an import and the
//     options.
//  4. Count the walked files and resolved imports of each cycle, and compare the
//     findings with a cold check.
//
// @evidence contracts/testing.md#behavioral-verification Real resident cycles report the boundary findings a cold check of the same files reports.
// @evidence contracts/testing.md#independent-expectations The element patterns and the files on disk decide each finding; counts follow from the imports a change touches.
// @evidence contracts/testing.md#distinguishing-cases Unchanged cycles, body edits and unrelated files separate reuse from created, deleted, shadowing, renamed, linked and out-of-Program targets, import edits and option changes, with a rule that reads the disk and one that asks the Program.
// @evidence contracts/testing.md#execution-ownership In-process cycles over a temporary project; counters belong to the state under test.
func TestResidentBoundaryRulesFollowMovedTargetsOnly(t *testing.T) {
  runBesideOthers(t)
  for name, rule := range map[string]string{
    "disk":    "boundaries/element-types",
    "program": "boundaries/dependencies",
  } {
    t.Run(name, func(t *testing.T) {
      root := realProjectPath(t.TempDir())
      app, shared, private := filepath.Join(root, "src", "app"), filepath.Join(root, "src", "shared"), filepath.Join(root, "src", "private")
      imports := map[string]string{
        "name":    "../shared/name",
        "index":   "../shared/folder",
        "missing": "../private/later",
        "script":  "../shared/script",
        "linked":  "../linked/module",
      }
      source := func(specifier string, body int) string {
        return "// @ts-ignore\nimport " + strconvQuote(specifier) + ";\nexport const body = " + string(rune('0'+body)) + ";\n"
      }
      for file, specifier := range imports {
        writeFile(t, filepath.Join(app, file+".ts"), source(specifier, 0))
      }
      writeFile(t, filepath.Join(shared, "name.ts"), "export {};\n")
      writeFile(t, filepath.Join(shared, "folder", "index.ts"), "export {};\n")
      writeFile(t, filepath.Join(shared, "script.js"), "export {};\n")
      writeFile(t, filepath.Join(root, "src", "linkA", "module.ts"), "export {};\n")
      if err := os.MkdirAll(private, 0o755); err != nil {
        t.Fatal(err)
      }
      linked := filepath.Join(root, "src", "linked")
      linkWorkspaceDirectory(t, linked, filepath.Join(root, "src", "linkA"))
      t.Cleanup(func() { _ = os.Remove(linked) })
      writeFile(t, filepath.Join(root, "tsconfig.json"), `{
        "compilerOptions": {"skipDefaultLibCheck": true, "lib":["ES2022"], "target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noEmit":true},
        "include": ["src/app"]
      }`)
      configure := func(allowed ...string) {
        options := map[string]any{"default": "disallow", "elements": []any{
          map[string]any{"type": "app", "pattern": "src/app/**"},
          map[string]any{"type": "shared", "pattern": "src/shared/**"},
          map[string]any{"type": "private", "pattern": "src/private/**"},
        }}
        key := "rules"
        if rule == "boundaries/dependencies" {
          key = "policies"
        }
        options[key] = []any{map[string]any{"from": "app", "allow": allowed}}
        data, err := json.Marshal(map[string]any{"rules": map[string]any{rule: []any{"error", options}}})
        if err != nil {
          t.Fatal(err)
        }
        writeFile(t, filepath.Join(root, "lint.config.json"), string(data))
      }
      configure("shared")
      base, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
      if err != nil {
        t.Fatal(err)
      }
      state := &residentCheckState{}
      defer state.close()

      // cycle returns the files whose rules ran and the imports it resolved.
      cycle := func(step string, req serveCheckRequest) (walked, resolved int, stderr string) {
        t.Helper()
        var before importTargetWork
        if state.importTargets != nil {
          before = state.importTargets.work
        }
        runs := state.fileCache.observedRuns.Load()
        reply := state.run(base, state.apply(req))
        cold := &residentCheckState{}
        defer cold.close()
        if want := cold.run(base, false); reply.Stderr != want.Stderr || reply.Status != want.Status {
          t.Fatalf("%s: the resident answer differs from a cold check\nresident: %s\ncold: %s", step, reply.Stderr, want.Stderr)
        }
        return int(state.fileCache.observedRuns.Load() - runs), state.importTargets.work.resolutions - before.resolutions, reply.Stderr
      }
      expect := func(step string, req serveCheckRequest, wantWalked, wantResolved int) string {
        t.Helper()
        walked, resolved, stderr := cycle(step, req)
        if walked != wantWalked || resolved != wantResolved {
          t.Fatalf("%s: walked %d files and resolved %d imports, want %d and %d", step, walked, resolved, wantWalked, wantResolved)
        }
        return stderr
      }
      blames := func(step, stderr, file string, want bool) {
        t.Helper()
        if got := strings.Contains(stderr, file+".ts") && strings.Contains(stderr, rule); got != want {
          t.Fatalf("%s: finding in %s.ts = %t, want %t\n%s", step, file, got, want, stderr)
        }
      }

      if _, _, stderr := cycle("the first check", serveCheckRequest{}); strings.Contains(stderr, "missing.ts") && rule == "boundaries/element-types" {
        t.Fatalf("a missing target belongs to no element: %s", stderr)
      }
      expect("no change", serveCheckRequest{}, 0, 0)

      edited := filepath.Join(app, "name.ts")
      writeFile(t, edited, source(imports["name"], 1))
      expect("a body edit", serveCheckRequest{Changed: []string{edited}}, 1, 0)
      for i := range 20 {
        writeFile(t, filepath.Join(root, "unrelated", string(rune('a'+i))+".ts"), "export {};\n")
      }
      expect("unrelated files", serveCheckRequest{}, 0, 0)

      // Only the importers of a target another answer replaced run again.
      writeFile(t, filepath.Join(private, "later.ts"), "export {};\n")
      stderr := expect("a created target", serveCheckRequest{}, 1, 1)
      if rule == "boundaries/element-types" {
        blames("a created target", stderr, "missing", true)
      }
      if err := os.Remove(filepath.Join(private, "later.ts")); err != nil {
        t.Fatal(err)
      }
      expect("a deleted target", serveCheckRequest{}, 1, 1)

      // The directory's entries changed, and no answer of it did.
      writeFile(t, filepath.Join(private, "other.ts"), "export {};\n")
      if walked, _, _ := cycle("a sibling of a target", serveCheckRequest{}); walked != 0 {
        t.Fatalf("a sibling of a target walked %d files", walked)
      }

      // boundaries/dependencies reads the resolution the Program holds, which a
      // request that names no change leaves alone.
      shadowed := 1
      if rule == "boundaries/dependencies" {
        shadowed = 0
      }
      shadow := filepath.Join(shared, "folder.ts")
      writeFile(t, shadow, "export {};\n")
      if walked, _, _ := cycle("a file beside an index file", serveCheckRequest{}); walked != shadowed {
        t.Fatalf("a file beside an index file walked %d files, want %d", walked, shadowed)
      }
      if err := os.Remove(shadow); err != nil {
        t.Fatal(err)
      }
      if walked, _, _ := cycle("the file beside the index file deleted", serveCheckRequest{}); walked != shadowed {
        t.Fatalf("deleting it walked %d files, want %d", walked, shadowed)
      }

      // A script whose source the Program does not hold is still a target.
      if err := os.Rename(filepath.Join(shared, "script.js"), filepath.Join(shared, "renamed.js")); err != nil {
        t.Fatal(err)
      }
      if walked, _, _ := cycle("a renamed script", serveCheckRequest{}); walked != shadowed {
        t.Fatalf("a renamed script walked %d files, want %d", walked, shadowed)
      }

      if err := os.RemoveAll(linked); err != nil {
        t.Fatal(err)
      }
      linkWorkspaceDirectory(t, linked, private)
      if walked, _, _ := cycle("a redirected link", serveCheckRequest{}); walked != shadowed {
        t.Fatalf("a redirected link walked %d files, want %d", walked, shadowed)
      }

      writeFile(t, edited, source("../private/other", 1))
      // The edited file and the one its import adds to the Program. The new
      // Program also resolves neither the renamed script nor the module behind the
      // redirected link, so the importers of both run for the rule that asked it.
      walked, resolved := 2, 1
      if rule == "boundaries/dependencies" {
        walked, resolved = 4, 2
      }
      stderr = expect("an import edit", serveCheckRequest{Changed: []string{edited}}, walked, resolved)
      blames("an import edit", stderr, "name", true)

      configure("shared", "private")
      _, _, stderr = cycle("an option change", serveCheckRequest{})
      blames("an option change", stderr, "name", false)
    })
  }
}

func strconvQuote(text string) string {
  data, _ := json.Marshal(text)
  return string(data)
}
