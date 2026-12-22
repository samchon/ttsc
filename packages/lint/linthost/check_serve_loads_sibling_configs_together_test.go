//go:build !js || !wasm

package linthost

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "strconv"
  "strings"
  "testing"
)

// TestCheckServeLoadsSiblingConfigsTogether verifies missing configurations of
// sibling packages are evaluated beside each other, at most four at once
// (#2176).
//
// Packages once loaded their configuration one after another, so a workspace
// check waited for the sum of all evaluations.
//
//  1. Check a project that imports six packages whose script configurations
//     record their start and end, and require two to overlap and no more than
//     four to be active.
//  2. Check again and require no further evaluation.
//  3. Let a later package fail before an earlier one, and require the earlier
//     package's error.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles evaluate script configurations in Node processes, which record their own activity.
// @evidence contracts/testing.md#independent-expectations Marker files written by the configurations give starts, ends and the number active; no duration is compared.
// @evidence contracts/testing.md#distinguishing-cases More packages than the limit, a repeated cycle and a reversed failure order each reject a loader that only handles the others.
// @evidence contracts/testing.md#execution-ownership In-process resident state over temporary workspaces; every configuration process ends within its own bounded wait.
func TestCheckServeLoadsSiblingConfigsTogether(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")

  // workspace writes an app importing count packages. Config returns the
  // statements of one package's configuration.
  workspace := func(t *testing.T, count int, config func(index int) string) (check func() serveCheckResponse, marks string) {
    root := realProjectPath(t.TempDir())
    marks = realProjectPath(t.TempDir())
    directory, err := json.Marshal(filepath.ToSlash(marks))
    if err != nil {
      t.Fatal(err)
    }
    script := func(name, body string) string {
      return strings.NewReplacer("DIRECTORY", string(directory), "NAME", name, "BODY", body).Replace(`import fs from "node:fs";
const marks = DIRECTORY;
const count = (kind) => fs.readdirSync(marks).filter((name) => name.startsWith(kind)).length;
const until = (ready) => {
  const end = Date.now() + 30000;
  while (!ready() && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
};
fs.mkdtempSync(marks + "/start-NAME-");
fs.writeFileSync(marks + "/active-NAME", String(count("start-") - count("end-")));
BODY
fs.mkdtempSync(marks + "/end-NAME-");
export default { rules: { "no-var": "error" } };
`)
    }
    app := filepath.Join(root, "app")
    writeFile(t, filepath.Join(root, "pnpm-workspace.yaml"), "packages: [app, packages/*]\n")
    writeFile(t, filepath.Join(root, "package.json"), `{"name":"workspace-root","private":true}`)
    writeFile(t, filepath.Join(app, "package.json"), `{"name":"app","type":"module","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
    writeFile(t, filepath.Join(app, "tsconfig.json"), `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES5"],"module":"NodeNext","moduleResolution":"NodeNext","noEmit":true,"types":[]},"files":["src/main.ts"]}`)
    seedLintRules(t, app, map[string]string{"no-var": "error"})
    main := ""
    for i := range count {
      name := fmt.Sprintf("p%d", i)
      directory := filepath.Join(root, "packages", name)
      main += fmt.Sprintf("export { %s } from \"../../packages/%s/src/index.js\";\n", name, name)
      writeFile(t, filepath.Join(directory, "package.json"), `{"name":"`+name+`","type":"module","devDependencies":{"@ttsc/lint":"workspace:*"}}`)
      writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"files":["src/index.ts"]}`)
      writeFile(t, filepath.Join(directory, "src", "index.ts"), "export var "+name+" = 1;\n")
      writeFile(t, filepath.Join(directory, "lint.config.mjs"), script(name, config(i)))
    }
    writeFile(t, filepath.Join(app, "src", "main.ts"), main)
    opts, err := parseSubcommandFlagsWithIO("check-serve", []string{
      "--cwd", app, "--plugins-json", lintManifest(t), "--workspace-projects",
    }, nil, nil)
    if err != nil {
      t.Fatal(err)
    }
    opts.noEmit = true
    state := &residentCheckState{}
    t.Cleanup(state.close)
    return func() serveCheckResponse { return state.run(opts, false) }, marks
  }
  starts := func(t *testing.T, marks string) int {
    entries, err := filepath.Glob(filepath.Join(marks, "start-*"))
    if err != nil {
      t.Fatal(err)
    }
    return len(entries)
  }

  t.Run("six packages", func(t *testing.T) {
    const count = 6
    check, marks := workspace(t, count, func(int) string { return `until(() => count("start-") >= 2);` })
    if reply := check(); reply.Status != 2 || strings.Count(reply.Stderr, "[no-var]") != count {
      t.Fatalf("status %d, want one finding per package:\n%s", reply.Status, reply.Stderr)
    }
    most := 0
    for i := range count {
      text, err := os.ReadFile(filepath.Join(marks, fmt.Sprintf("active-p%d", i)))
      if err != nil {
        t.Fatal(err)
      }
      active, err := strconv.Atoi(string(text))
      if err != nil {
        t.Fatal(err)
      }
      most = max(most, active)
    }
    if got := starts(t, marks); got != count || most < 2 || most > 4 {
      t.Fatalf("%d evaluations with up to %d active, want %d with 2 to 4", got, most, count)
    }
    if check(); starts(t, marks) != count {
      t.Fatalf("an unchanged cycle evaluated %d configurations", starts(t, marks)-count)
    }
  })

  t.Run("a reversed failure order", func(t *testing.T) {
    check, _ := workspace(t, 4, func(index int) string {
      switch index {
      case 1:
        return `until(() => count("failed-") !== 0); throw new Error("authored failure one");`
      case 3:
        return `fs.mkdtempSync(marks + "/failed-"); throw new Error("authored failure three");`
      }
      return `until(() => true);`
    })
    reply := check()
    if reply.Status == 0 || !strings.Contains(reply.Stderr, "p1") || strings.Contains(reply.Stderr, "p3") {
      t.Fatalf("status %d, want the failure of p1:\n%s", reply.Status, reply.Stderr)
    }
  })
}
