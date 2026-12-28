package evidence

import (
  "errors"
  "os"
  "path/filepath"
  "testing"
  "time"
)

/**
 * Verifies a place that cannot hold an answer costs the next launch a process
 * and nothing else.
 *
 * The store lies in the installation of the project, where another program can
 * put a file or a folder of the same name. A part of an answer left there would
 * be read as an answer, or stay for ever.
 *
 * 1. Keep one answer where nothing is in the way, and find it.
 * 2. Block the store, one answer's file or the runtime, and keep it again.
 * 3. Require that nothing is found and that no staging file stays.
 *
 * @evidence contracts/testing.md#behavioral-verification openBridgeAnswers, keep and find run over real folders, and each row lists what the store holds afterwards.
 * @evidence contracts/testing.md#independent-expectations Each row states whether a store opens and which entries stay in it.
 * @evidence contracts/testing.md#distinguishing-cases The first row keeps and finds the same answer. The others differ from it in one obstacle each: a lookup that fails, a runtime that is not there, a file as the store, a folder as the answer and an outcome that JSON cannot hold.
 * @evidence contracts/testing.md#execution-ownership TestABlockedAnswerStoreKeepsNothingAndLeavesNothing is a Go unit entry that writes in its own temporary folders and starts nothing.
 */
func TestABlockedAnswerStoreKeepsNothingAndLeavesNothing(t *testing.T) {
  t.Setenv("NODE_OPTIONS", "")
  t.Setenv("TTSC_NODE_BINARY", "")
  type kept struct{ Text string }
  for _, row := range []struct {
    name    string
    lookup  error
    node    string
    block   func(t *testing.T, answers *bridgeAnswers)
    outcome any
    closed  bool
    found   bool
    entries int
  }{
    {name: "nothing in the way", node: "node", outcome: kept{"answer"}, found: true, entries: 1},
    {name: "no runtime found", node: "node", lookup: errors.New("not found"), closed: true},
    {name: "a runtime that is not there", node: "absent", closed: true},
    {name: "a file as the store", node: "node", outcome: kept{"answer"}, entries: -1, block: func(t *testing.T, answers *bridgeAnswers) {
      if err := os.WriteFile(answers.directory, []byte("mine"), 0o644); err != nil {
        t.Fatal(err)
      }
    }},
    {name: "a folder as the answer", node: "node", outcome: kept{"answer"}, entries: 1, block: func(t *testing.T, answers *bridgeAnswers) {
      if err := os.MkdirAll(answers.file("documents"), 0o755); err != nil {
        t.Fatal(err)
      }
    }},
    {name: "an outcome that is no JSON", node: "node", outcome: func() {}},
  } {
    t.Run(row.name, func(t *testing.T) {
      root := t.TempDir()
      writeMarkdownCaptureFiles(t, root, map[string]string{"node": "a runtime", "node_modules/parser.js": "a parser"})
      answers := openBridgeAnswers(evidenceBridgeEdge{
        lookPath: func(string) (string, error) { return filepath.Join(root, row.node), row.lookup },
        now:      time.Now,
      }, prismaBridge, root)
      if (answers == nil) != row.closed {
        t.Fatalf("answers %v, closed must be %t", answers, row.closed)
      }
      if row.closed {
        return
      }
      if row.block != nil {
        row.block(t, answers)
      }
      // A module looked for in vain is an input without a hash or a path.
      absent := filepath.Join(root, "node_modules", "nearer.js")
      answers.keep(bridgeObservation{
        Executable: filepath.Join(root, "node"), Complete: true, Inputs: []string{absent},
        Hashes: map[string]*string{absent: nil}, Realpaths: map[string]*string{absent: nil},
      }, map[string]any{"documents": row.outcome}, "documents")

      var outcome kept
      if found := answers.find("documents", &outcome); found != row.found || found && outcome.Text != "answer" {
        t.Errorf("found %t with %+v, want %t", found, outcome, row.found)
      }
      entries, err := os.ReadDir(answers.directory)
      if row.entries < 0 {
        if body, err := os.ReadFile(answers.directory); err != nil || string(body) != "mine" {
          t.Errorf("the file in the way is %q, err=%v", body, err)
        }
      } else if err != nil || len(entries) != row.entries || row.entries == 1 && entries[0].Name() != filepath.Base(answers.file("documents")) {
        t.Errorf("the store holds %v, err=%v", entries, err)
      }

      // A store removed between two steps is not made again.
      if err := os.RemoveAll(answers.directory); err != nil {
        t.Fatal(err)
      }
      answers.write(answers.file("documents"), []byte("{}"))
      answers.prune(nil)
      if _, err := os.Lstat(answers.directory); !os.IsNotExist(err) {
        t.Errorf("the removed store came back: %v", err)
      }
    })
  }
}
