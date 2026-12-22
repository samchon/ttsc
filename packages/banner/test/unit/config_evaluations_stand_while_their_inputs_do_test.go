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
//  1. Resolve every executable format twice, and require one process, the same text and the same reports.
//  2. Edit the config, and require one more process with the new text.
//  3. Answer incompletely or with a failure, and require a process for every load.
//  4. Require the driver's own edge to keep values from one hook to the next.
//
// @evidence contracts/testing.md#behavioral-verification The production resolver runs with a counted process whose text names its run, so a stale banner and a needless process are both visible.
// @evidence contracts/testing.md#independent-expectations Run counts and texts are literals, and the digest is computed from the bytes the config was written with.
// @evidence contracts/testing.md#distinguishing-cases All six formats take the store. An edited config, an incomplete observation and a failure each need another process while an untouched config needs none.
// @evidence contracts/testing.md#execution-ownership The resolver runs in the Go test process over ordinary files, and the process is a supplied function.
func TestConfigEvaluationsStandWhileTheirInputsDo(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := shared.BannerRealpathIfPossible(t.TempDir())
  // A pinned launcher and an edge that prepares nothing: the counted process
  // reads neither, and TestConfigLoaderProcess proves both.
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(root, "ttsx.exe"))
  for _, extension := range []string{".js", ".cjs", ".mjs", ".ts", ".cts", ".mts"} {
    config := filepath.Join(root, "banner.config"+extension)
    runs, complete := 0, true
    var failure error
    edge := shared.ConfigLoaderEdge{
      CreateDirectory: func(string) (string, error) { return filepath.Join(root, "loader"), nil },
      Evaluations:     &configevaluations.Store{},
      LinkModules:     func(string, string) error { return nil },
      WriteFile:       func(string, []byte, os.FileMode) error { return nil },
    }
    edge.Run = func(*exec.Cmd) ([]byte, error) {
      runs++
      digest := fmt.Sprintf("%x", sha256.Sum256([]byte(readFile(t, config))))
      return []byte(mustJSON(t, map[string]any{
        "value":     map[string]any{"text": fmt.Sprintf("run%d", runs)},
        "complete":  complete,
        "inputs":    []string{config},
        "hashes":    map[string]string{config: digest},
        "realpaths": map[string]string{config: config},
      })), failure
    }
    // expect resolves the banner once and returns every report of the load.
    expect := func(label, want string, processes int) []string {
      t.Helper()
      reports := []string{}
      report := func(kind string) func(string, *string) {
        return func(file string, value *string) { reports = append(reports, kind+file+*value) }
      }
      text, err := shared.BannerResolveBannerTextWithReporters(
        edge, map[string]any{"configFile": config}, root, "",
        func(file string) { reports = append(reports, "input"+file) }, report("hash"), report("realpath"),
        func() { reports = append(reports, "incomplete") },
      )
      if text != want || runs != processes || (err != nil) != (failure != nil) {
        t.Errorf("%s, %s: text %q after %d processes, err=%v, want %q after %d", extension, label, text, runs, err, want, processes)
      }
      return reports
    }

    shared.WriteFile(t, config, "config")
    first := expect("the first Program", "run1", 1)
    if second := expect("the next Program", "run1", 1); len(first) != 3 || !reflect.DeepEqual(first, second) {
      t.Errorf("%s: the kept value reports %v, the evaluation %v", extension, second, first)
    }
    shared.WriteFile(t, config, "edited")
    expect("an edited config", "run2", 2)
    expect("the Program after it", "run2", 2)

    shared.WriteFile(t, config, "incomplete")
    complete = false
    expect("an incomplete observation", "run3", 3)
    expect("an incomplete observation again", "run4", 4)
    complete, failure = true, errors.New("exit status 1")
    expect("a failure", "", 5)
    expect("a failure again", "", 6)
    failure = nil
    expect("after a failure", "run7", 7)
  }

  if kept := shared.BannerNativeConfigLoaderEdge().Evaluations; kept == nil || kept != shared.BannerNativeConfigLoaderEdge().Evaluations {
    t.Error("the driver's own edge keeps no value from one Program to the next")
  }
}
