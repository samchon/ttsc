package banner_test

import (
  "crypto/sha256"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestConfigEvaluationsStandWhileTheirInputsDo verifies when a resident host
// starts a process for an executable banner.config.
//
// Every Program of a host resolves the banner again. The kinds of input and of
// request that end a kept value are the store's own, which the strip package
// proves over the same type, so this case holds what the banner loader adds.
//
//  1. Resolve a script and a TypeScript config twice, and require one process, the same text and the same reports.
//  2. Edit the file the config imports, and require one more process with the new text.
//  3. Answer incompletely, and require a process for every load.
//  4. Break the imported file, require a process for every load and its broken state in the reports, then repair it and require the text again.
//  5. Require the driver's own edge to keep values from one hook to the next.
//
// @evidence contracts/testing.md#behavioral-verification The production resolver runs with a counted process whose text names its run, so a stale banner, a needless process and a failure that outlives its repair are all visible.
// @evidence contracts/testing.md#independent-expectations Run counts and texts are literals, and each digest is computed from the bytes the imported file was written with.
// @evidence contracts/testing.md#distinguishing-cases The script and the TypeScript loader each take the store on a path of their own, and TestConfigLoaderProcess proves which extension takes which loader. An edited import, an incomplete observation and a failure each need another process while an untouched import needs none. A failure reports the import that broke it, not the state it had while the config still worked.
// @evidence contracts/testing.md#execution-ownership The resolver runs in the Go test process, and the process is a supplied function. Only the imported file exists, because the parent never opens the config itself.
func TestConfigEvaluationsStandWhileTheirInputsDo(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := shared.BannerRealpathIfPossible(t.TempDir())
  // Pinned programs and an edge that prepares nothing: the counted process
  // reads none of them, and TestConfigLoaderProcess proves all three.
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(root, "node.exe"))
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(root, "ttsx.exe"))
  imported := filepath.Join(root, "imported.txt")
  for _, extension := range []string{".cjs", ".ts"} {
    runs, complete := 0, true
    edge := shared.ConfigLoaderEdge{
      CreateDirectory: func(string) (string, error) { return filepath.Join(root, "loader"), nil },
      Evaluations:     &configevaluations.Store{},
      LinkModules:     func(string, string) error { return nil },
      WriteFile:       func(string, []byte, os.FileMode) error { return nil },
    }
    edge.Run = func(*exec.Cmd) ([]byte, error) {
      runs++
      content := readFile(t, imported)
      answer := map[string]any{
        "complete":  complete,
        "inputs":    []string{imported},
        "hashes":    map[string]string{imported: fmt.Sprintf("%x", sha256.Sum256([]byte(content)))},
        "realpaths": map[string]string{imported: imported},
      }
      if content == "broken" {
        answer["__ttscLoaderError"] = "the import is broken"
        return []byte(mustJSON(t, answer)), errors.New("exit status 1")
      }
      answer["value"] = map[string]any{"text": fmt.Sprintf("run%d", runs)}
      return []byte(mustJSON(t, answer)), nil
    }
    // expect resolves the banner once, requires the text, or a failure for "",
    // and compares every report of the load with the imported file's state.
    expect := func(label, want string, processes int) {
      t.Helper()
      reports := []string{}
      report := func(kind string) func(string, *string) {
        return func(file string, value *string) { reports = append(reports, kind+" "+file+" "+*value) }
      }
      text, err := shared.BannerResolveBannerTextWithReporters(
        edge, map[string]any{"configFile": filepath.Join(root, "banner.config"+extension)}, root, "",
        func(file string) { reports = append(reports, "input "+file) }, report("hash"), report("realpath"),
        func() { reports = append(reports, "incomplete") },
      )
      if text != want || runs != processes || (err != nil) != (want == "") {
        t.Errorf("%s, %s: text %q after %d processes, err=%v, want %q after %d", extension, label, text, runs, err, want, processes)
      }
      state := []string{
        "input " + imported,
        "hash " + imported + " " + fmt.Sprintf("%x", sha256.Sum256([]byte(readFile(t, imported)))),
        "realpath " + imported + " " + imported,
      }
      if !complete {
        state = append(state, "incomplete")
      }
      if !reflect.DeepEqual(reports, state) {
        t.Errorf("%s, %s: reported %q, want %q", extension, label, reports, state)
      }
    }

    shared.WriteFile(t, imported, "first")
    expect("the first Program", "run1", 1)
    expect("the next Program", "run1", 1)
    shared.WriteFile(t, imported, "edited")
    expect("an edited import", "run2", 2)
    expect("the Program after it", "run2", 2)

    shared.WriteFile(t, imported, "unobserved")
    complete = false
    expect("an incomplete observation", "run3", 3)
    expect("an incomplete observation again", "run4", 4)
    complete = true

    shared.WriteFile(t, imported, "broken")
    expect("a broken import", "", 5)
    expect("a broken import again", "", 6)
    shared.WriteFile(t, imported, "repaired")
    expect("a repaired import", "run7", 7)
    expect("the Program after the repair", "run7", 7)
  }

  if kept := shared.BannerNativeConfigLoaderEdge().Evaluations; kept == nil || kept != shared.BannerNativeConfigLoaderEdge().Evaluations {
    t.Error("the driver's own edge keeps no value from one Program to the next")
  }
}
