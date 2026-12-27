package linthost

import (
  "encoding/json"
  "io"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
)

// TestCheckServeChecksOneProjectAtATime verifies that a process serving several
// projects neither loads nor checks a second one before it has written the
// answer for the first (#3640).
//
// Each load holds a whole Program and each check fills its checkers. A process
// that worked ahead on waiting requests would hold several of them at once, and
// the memory of a workspace watch would grow with the number of its projects.
//
//  1. Hand the request loop one request for each of three projects at once.
//  2. While it writes an answer, wait until nothing else in the process can go
//     on. Work that was started ahead has then reached its rule.
//  3. Require that only the project of that answer was checked since the answer
//     before, and that every project was loaded once.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop of check-serve loads and checks three projects. A rule inside each check records that it ran, and the output of the loop receives the answers.
// @evidence contracts/testing.md#independent-expectations One project at a time means one checked project per answer, in the order of the requests.
// @evidence contracts/testing.md#distinguishing-cases A loop that hands requests to goroutines, or starts the next load before its answer, has a second project checked when the first answer is written. The wait lets such work finish, so no timing decides.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary workspace, in a synctest bubble. No process starts and no real time is awaited.
func TestCheckServeChecksOneProjectAtATime(t *testing.T) {
  root := t.TempDir()
  t.Chdir(root)
  names := []string{"alpha", "beta", "gamma"}
  recorders := make([]*typeRuleRecorder, len(names))
  argv := make([][]string, len(names))
  var requests strings.Builder
  for i, name := range names {
    directory := filepath.Join(root, name)
    writeFile(t, filepath.Join(directory, "value.ts"), "export const value: number = 1;\n")
    writeFile(t, filepath.Join(directory, "tsconfig.json"), `{"compilerOptions":{"strict":true,"noEmit":true,"skipDefaultLibCheck":true,"lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","types":[]},"include":["*.ts"]}`)
    writeFile(t, filepath.Join(directory, "lint.config.json"), `{"rules":{"`+recordedTypeRuleName+`":"error"}}`)
    recorders[i] = recordTypeRule(t, directory)
    argv[i] = []string{"--cwd", directory, "--plugins-json", lintManifest(t)}
    line, err := json.Marshal(serveCheckRequest{Project: argv[i], Complete: true})
    if err != nil {
      t.Fatal(err)
    }
    requests.Write(line)
    requests.WriteByte('\n')
  }

  synctest.Test(t, func(t *testing.T) {
    answers := 0
    out := answerFunc(func(data []byte) (int, error) {
      synctest.Wait()
      var checked []string
      for i, recorder := range recorders {
        if len(recorder.take()) != 0 {
          checked = append(checked, names[i])
        }
      }
      var reply serveCheckResponse
      if err := json.Unmarshal(data, &reply); err != nil {
        t.Error(err)
      }
      if answers >= len(names) || !slices.Equal(checked, names[answers:answers+1]) {
        t.Errorf("answer %d: checked %v since the answer before", answers, checked)
      }
      if reply.Status != 0 || reply.Telemetry.ProgramLoads != 1 {
        t.Errorf("answer %d: status %d after %d loads\n%s", answers, reply.Status, reply.Telemetry.ProgramLoads, reply.Stderr)
      }
      answers++
      return len(data), nil
    })
    memory := residentmemory.New(func() {}, time.Minute)
    if code := fixtureProcess.serveCheckRequests(strings.NewReader(requests.String()), out, io.Discard, argv[0], memory); code != 0 {
      t.Errorf("the host exited with %d", code)
    }
    if answers != len(names) {
      t.Errorf("%d answers to %d requests", answers, len(names))
    }
  })
}
