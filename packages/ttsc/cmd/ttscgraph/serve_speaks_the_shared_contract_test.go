package main

import (
  "bufio"
  "bytes"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "regexp"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// contractFile is the exchange both sides of the graph protocol are tested
// against: this server, and the client of @ttsc/graph in tests/test-graph.
const contractFile = "../../../../tests/test-graph/contract/serve.json"

type graphContract struct {
  Producer graph.Producer    `json:"producer"`
  Files    map[string]string `json:"files"`
  Ignored  string            `json:"ignored"`
  Serve    []string          `json:"serve"`
  Dump     []string          `json:"dump"`
  Steps    []*contractStep   `json:"steps"`
}

type contractStep struct {
  Name     string             `json:"name"`
  Edit     map[string]*string `json:"edit,omitempty"`
  Request  string             `json:"request"`
  Response json.RawMessage    `json:"response"`

  // Dump is the whole graph of the same moment, where a step records it.
  Dump json.RawMessage `json:"dump,omitempty"`
}

// TestServeSpeaksTheSharedContract verifies the server answers every recorded
// request of one session with the recorded bytes, and the dump command prints
// the recorded graph of the same moment.
//
// The client is tested against the same file, so a change of either side that
// the other does not follow fails a unit case. After an intended change, copy
// the contract this test prints into the file.
//
//  1. Write the recorded project, with one ignored source, and start the serve
//     command on the recorded arguments.
//  2. Apply each step's edit, send its request and compare the answer: a first
//     generation, no change, a body and a signature edit, a new and a deleted
//     source, a broken and a repaired config, and an artifact set stated and
//     withdrawn.
//  3. Where a step records a dump, run the dump command on the same project.
//
// @evidence contracts/testing.md#behavioral-verification The real serve and dump commands parse their arguments, load the project with TypeScript-Go and write their own output; only Git and the build's own name are supplied.
// @evidence contracts/testing.md#independent-expectations The recorded answers are data shared with the client's test, which derives each graph from them and compares it with the recorded dump of the same step. The mode of each step is asserted by its name's meaning in the file, not computed here.
// @evidence contracts/testing.md#distinguishing-cases Every answer mode, an error and both artifact states occur in one session, so state carried wrongly between them changes a later answer.
// @evidence contracts/testing.md#execution-ownership The commands run in this process over pipes and a temporary project; no program is started. The test ends the input, joins the server and restores the package streams.
func TestServeSpeaksTheSharedContract(t *testing.T) {
  runAlone(t)
  content, err := os.ReadFile(contractFile)
  if err != nil {
    t.Fatal(err)
  }
  var contract graphContract
  if err := json.Unmarshal(content, &contract); err != nil {
    t.Fatal(err)
  }
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  apply := func(edit map[string]*string) {
    t.Helper()
    for file, text := range edit {
      if path := filepath.Join(root, filepath.FromSlash(file)); text != nil {
        writeGraphFile(t, path, *text)
      } else if err := os.Remove(path); err != nil {
        t.Fatal(err)
      }
    }
  }
  if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  for file, text := range contract.Files {
    apply(map[string]*string{file: &text})
  }

  // The recorded project is /project, and the recorded producer is no build.
  actual := func(recorded string) string {
    return strings.ReplaceAll(recorded, "/project", filepath.ToSlash(root))
  }
  arguments := func(recorded []string) []string {
    result := []string{}
    for _, argument := range recorded[1:] {
      result = append(result, actual(argument))
    }
    return result
  }
  directory := regexp.MustCompile("(?i)" + regexp.QuoteMeta(filepath.ToSlash(root)))
  recorded := func(output []byte) json.RawMessage {
    return json.RawMessage(bytes.TrimSpace(directory.ReplaceAll(output, []byte("/project"))))
  }
  git := func(asked []string, input string) ([]byte, error) {
    if !slices.Contains(asked, "check-ignore") {
      return nil, os.ErrNotExist
    }
    if len(asked) != 5 || !sameDirectory(asked[1], root) ||
      !slices.Equal([]string{asked[0], asked[2], asked[3], asked[4]}, []string{"-C", "check-ignore", "--stdin", "-z"}) {
      t.Errorf("Git was asked %q", asked)
    }
    for _, file := range strings.Split(input, "\x00") {
      if strings.HasSuffix(filepath.ToSlash(file), "/"+contract.Ignored) {
        return []byte(file + "\x00"), nil
      }
    }
    return nil, nil
  }

  priorOut, priorErr := stdout, stderr
  defer func() { stdout, stderr = priorOut, priorErr }()
  input, requests := io.Pipe()
  answers, output := io.Pipe()
  var diagnostics bytes.Buffer
  stdout, stderr = output, &diagnostics
  exited := make(chan int, 1)
  consulted := false
  environment := func(string) string {
    consulted = true
    return ""
  }
  go func() {
    exited <- runServe(arguments(contract.Serve), input, serveHost{git: git, environment: environment, producer: contract.Producer})
    _ = output.Close()
  }()
  lines := bufio.NewReader(answers)

  same := true
  compare := func(step, kind string, want *json.RawMessage, got json.RawMessage) {
    t.Helper()
    var compact bytes.Buffer
    if err := json.Compact(&compact, *want); err != nil || !bytes.Equal(compact.Bytes(), got) {
      t.Errorf("%s: the %s differs from the contract", step, kind)
      same = false
      *want = got
    }
  }
  for _, step := range contract.Steps {
    apply(step.Edit)
    if _, err := io.WriteString(requests, actual(step.Request)+"\n"); err != nil {
      t.Fatalf("%s: %v: %s", step.Name, err, diagnostics.String())
    }
    line, err := lines.ReadBytes('\n')
    if err != nil {
      t.Fatalf("%s: %v: %s", step.Name, err, diagnostics.String())
    }
    compare(step.Name, "answer", &step.Response, recorded(line))
    if step.Dump == nil {
      continue
    }
    // The commands share the package's output stream, and the server is
    // waiting for its next request here.
    var printed bytes.Buffer
    stdout = &printed
    options := arguments(contract.Dump)
    if stated := regexp.MustCompile(`"artifacts":"([^"]+)"`).FindStringSubmatch(actual(step.Request)); stated != nil {
      options = append(options, "--artifacts", stated[1])
    }
    if code := runDump(options, git); code != 0 {
      t.Fatalf("%s: dump status=%d: %s", step.Name, code, diagnostics.String())
    }
    stdout = output
    build, buildErr := json.Marshal(serveProducer())
    name, nameErr := json.Marshal(contract.Producer)
    if buildErr != nil || nameErr != nil {
      t.Fatal(buildErr, nameErr)
    }
    compare(step.Name, "dump", &step.Dump, recorded(bytes.Replace(printed.Bytes(), build, name, 1)))
  }
  _ = requests.Close()
  if code := <-exited; code != 0 || diagnostics.Len() != 0 {
    t.Errorf("the server exited with %d: %s", code, diagnostics.String())
  }
  if !consulted {
    t.Error("the server looked for the user's Git files in another environment than its host's")
  }
  if !same {
    var updated bytes.Buffer
    encoder := json.NewEncoder(&updated)
    encoder.SetEscapeHTML(false)
    if err := encoder.Encode(contract); err != nil {
      t.Fatal(err)
    }
    t.Logf("the contract as this server speaks it:\n%s", updated.String())
  }
}
