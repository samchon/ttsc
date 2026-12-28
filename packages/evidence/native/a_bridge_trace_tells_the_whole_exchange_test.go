package evidence

import (
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "testing"
)

/**
 * Verifies a trace tells each step between a lookup and the answer of its
 * process, for both bridges.
 *
 * The end-to-end tests count processes and compare answers by these events. A
 * step left out, or one given to another lookup, would prove a run that did not
 * happen.
 *
 * 1. Name a trace folder and load one Prisma schema twice.
 * 2. Load two Swagger documents, one of them refused, and then the other alone.
 * 3. Compare the events of the four lookups in order.
 * 4. Compare the process, its output and its documents with the answers given.
 *
 * @evidence contracts/testing.md#behavioral-verification Both inventory loaders write through one evidenceTraceSink, and the case reads the stream and the saved output from disk.
 * @evidence contracts/testing.md#independent-expectations The event names, the process identifier, the status and the documents are literals. The saved output is compared with the bytes that the supplied process wrote.
 * @evidence contracts/testing.md#distinguishing-cases A second load of the same schema records a hit and no process. A refused document is listed as a problem and not as a document.
 * @evidence contracts/testing.md#execution-ownership TestABridgeTraceTellsTheWholeExchange is a Go unit entry whose process is a function. It writes in its own temporary folder.
 */
func TestABridgeTraceTellsTheWholeExchange(t *testing.T) {
  root, directory := t.TempDir(), t.TempDir()
  t.Setenv("TTSC_E2E_TRACE", directory)
  t.Setenv("TTSC_NODE_BINARY", "")
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "prisma/a.prisma": "model A {\n  id Int @id\n}\n",
    "a.json":          swaggerCacheDocument,
    "b.json":          `{"openapi":"3.1.0","paths":{"/b":{"get":{}}}}`,
  })
  answers := map[string]string{
    "loadPrismaModels": ` {"documents":[{"id":"schema","digest":"` + prismaContentDigest(root, []string{"prisma/a.prisma"}, newPrismaCapture(evidenceInputReader{})) + `","models":[]}],"problems":[]} `,
    "loadSwaggerOperations": `{"documents":[{"source":"a.json","digest":"` + swaggerContentDigest(root, "a.json") + `","operations":[]}],` +
      `"problems":[{"source":"b.json","message":"refused","digest":"` + swaggerContentDigest(root, "b.json") + `"}]}`,
  }
  bridge := evidenceBridgeEdge{
    lookPath: noProcess.lookPath,
    trace:    &evidenceTraceSink{},
    run: func(command *exec.Cmd) error {
      command.Process, command.ProcessState = &os.Process{Pid: 7}, &os.ProcessState{}
      _, err := io.WriteString(command.Stdout, answers[command.Args[len(command.Args)-1]])
      return err
    },
  }
  memory := newEvidenceMemory()
  for range 2 {
    config := decodeInventoryConfig(t, root, `{"claims":[{"type":"typescript","files":["src/**"],"reference":{"type":"prisma","files":["prisma/*.prisma"],"symbol":"model"}}]}`)
    config.bridge, config.memory = bridge, memory
    if _, problems := loadPrismaInventories(root, config, newPrismaCapture(config.inputs)); len(problems) != 0 {
      t.Fatalf("the schema was refused: %v", problems)
    }
  }
  for _, sources := range [][]string{{"a.json", "b.json"}, {"a.json"}} {
    config := swaggerCacheConfig(t, sources...)
    config.bridge, config.memory = bridge, memory
    loadSwaggerInventories(root, config)
  }

  events := readTrace(t, directory)
  want := []string{
    "1 bridge-lookup", "1 bridge-cache-miss", "1 bridge-request", "1 process-attempt", "1 process-result", "1 bridge-result",
    "2 bridge-lookup", "2 bridge-cache-hit",
    "3 bridge-lookup", "3 bridge-cache-miss", "3 bridge-cache-miss", "3 bridge-request", "3 process-attempt", "3 process-result", "3 bridge-result",
    "4 bridge-lookup", "4 bridge-cache-hit",
  }
  if names := tracedNames(events); !slices.Equal(names, want) {
    t.Fatalf("events %q, want %q", names, want)
  }
  for index, event := range events {
    if event.Sequence != index+1 {
      t.Errorf("%s is event %d, want %d", event.Event, event.Sequence, index+1)
    }
  }

  for _, exchange := range []struct {
    process   int
    kind      string
    loader    string
    documents []any
    problems  []any
  }{
    {4, "prisma", "loadPrismaModels", []any{"schema"}, []any{}},
    {13, "swagger", "loadSwaggerOperations", []any{"a.json"}, []any{"b.json"}},
  } {
    process, result := events[exchange.process], events[exchange.process+1].Data
    if process.PID != 7 || process.Data["bridge"] != exchange.kind || process.Data["started"] != true ||
      process.Data["exitObserved"] != true || process.Data["status"] != 0.0 || process.Data["error"] != "" {
      t.Errorf("%s: process %+v", exchange.kind, process)
    }
    documents, _ := result["documentIds"].([]any)
    problems, _ := result["problemIds"].([]any)
    if result["unmarshalOutcome"] != "succeeded" || !slices.Equal(documents, exchange.documents) || !slices.Equal(problems, exchange.problems) {
      t.Errorf("%s: result %v", exchange.kind, result)
    }
    stdout, _ := result["stdout"].(map[string]any)
    name, _ := stdout["path"].(string)
    saved, err := os.ReadFile(filepath.Join(directory, name))
    if err != nil || stdout["capture"] != "complete" || string(saved) != answers[exchange.loader] {
      t.Errorf("%s: saved %q as %v, err=%v", exchange.kind, saved, stdout, err)
    }
  }
}
