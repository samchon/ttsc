package evidence

import (
  "path/filepath"
  "testing"
  "time"
)

/**
 * Verifies a project of more documents than the limit keeps the answer of each.
 *
 * The limit is for answers of documents that a project no longer has. If it
 * counted the present ones, each launch would release some of them and start a
 * process for answers that it had (#3587).
 *
 *  1. Keep the answers of one document more than the limit at once.
 *  2. Ask for each of them as the next launch does.
 *  3. Require that none is lost.
 *
 * @evidence contracts/testing.md#behavioral-verification bridgeAnswers.keep writes real files, and a store opened again finds each of them.
 * @evidence contracts/testing.md#independent-expectations One process answered for all documents and nothing moved since, so no answer may be missing, whatever the limit is.
 * @evidence contracts/testing.md#distinguishing-cases One document more than the limit is the smallest project that loses an answer to it.
 * @evidence contracts/testing.md#execution-ownership TestEveryDocumentOfAProjectKeepsItsAnswer is a Go unit entry that writes in its own temporary folder and starts nothing.
 */
func TestEveryDocumentOfAProjectKeepsItsAnswer(t *testing.T) {
  root := t.TempDir()
  writeMarkdownCaptureFiles(t, root, map[string]string{"node": "a runtime", "node_modules/parser.js": "a parser"})
  t.Setenv("NODE_OPTIONS", "")
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(root, "node"))
  edge := evidenceBridgeEdge{lookPath: noProcess.lookPath, now: time.Now}

  outcomes := map[string]any{}
  for index := range bridgeAnswersLimit + 1 {
    outcomes[decimal(index)] = swaggerDocumentOutcome{}
  }
  // A module looked for in vain is an input without a hash or a path.
  absent := filepath.Join(root, "node_modules", "nearer.js")
  openBridgeAnswers(edge, swaggerBridge, root).keep(bridgeObservation{
    Executable: filepath.Join(root, "node"), Complete: true, Inputs: []string{absent},
    Hashes: map[string]*string{absent: nil}, Realpaths: map[string]*string{absent: nil},
  }, outcomes)

  lost := 0
  for documents := range outcomes {
    if !openBridgeAnswers(edge, swaggerBridge, root).find(documents, &swaggerDocumentOutcome{}) {
      lost++
    }
  }
  if lost != 0 {
    t.Errorf("%d documents of one project lost their answers", lost)
  }
}
