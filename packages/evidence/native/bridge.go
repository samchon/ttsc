package evidence

import (
  "bytes"
  "context"
  _ "embed"
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "os/exec"
  "strings"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

// evidenceBridgeProgram is the CommonJS source of the process every bridge
// starts.
//
//go:embed bridge.cjs
var evidenceBridgeProgram string

// errOutputLimit ends the copy of a stream that outgrew what a bridge keeps.
var errOutputLimit = errors.New("process output exceeded its limit")

// evidenceBridge is one JavaScript loader of @ttsc/evidence that the graph asks
// through a Node.js process, because the parser it wraps exists only there.
type evidenceBridge struct {
  // kind names the bridge in a trace.
  kind string
  // label names the bridge in a message.
  label string
  // loader is both the module below lib/internal and the function it exports.
  loader string
  // timeout ends a process that never answers.
  timeout time.Duration
  // outputLimit and errorLimit bound what is kept of each stream in bytes.
  outputLimit int
  errorLimit  int
}

// evidenceBridgeEdge is what a bridge does outside this process's memory. A
// unit test passes its own, so it proves the exact request and the reaction to
// every end of the process without starting one.
type evidenceBridgeEdge struct {
  // lookPath finds the program a bare name means.
  lookPath func(name string) (string, error)
  // run starts a prepared process and waits for its end.
  run func(command *exec.Cmd) error
  // now dates the answers kept for the next launch. nil keeps none.
  now func() time.Time
  // trace records what each bridge does. nil records nothing.
  trace *evidenceTraceSink
}

func nativeEvidenceBridgeEdge() evidenceBridgeEdge {
  return evidenceBridgeEdge{lookPath: exec.LookPath, run: childprocess.Run, now: time.Now, trace: &evidenceTraceSink{}}
}

// node names the Node.js executable a bridge starts.
func (edge evidenceBridgeEdge) node() (string, error) {
  if node := childprocess.NodeBinary(); node != childprocess.NodeName {
    return node, nil
  }
  return edge.lookPath(childprocess.NodeName)
}

// ask sends one request to the bridge and decodes the answer into result.
//
// The trace pairs the request with a lookup its caller already made, and a nil
// one records nothing. observed is what the trace says of the request, and
// answered lists the documents and the problems of a decoded result. Neither
// takes part in the request, the result or a cache identity.
func (bridge evidenceBridge) ask(
  edge evidenceBridgeEdge,
  root string,
  request any,
  result any,
  trace *evidenceBridgeTrace,
  observed map[string]any,
  answered func() (documents []string, problems []string),
) error {
  input, err := json.Marshal(request)
  if err != nil {
    trace.preparationFailure(err)
    return err
  }
  if trace != nil {
    observed["bridge"], observed["root"], observed["nativeLookup"] = bridge.kind, root, true
    trace.record("bridge-request", os.Getpid(), observed)
  }
  node, err := edge.node()
  if err != nil {
    failure := errors.New("Node.js executable was not found")
    trace.preparationFailure(failure)
    return failure
  }
  ctx, cancel := context.WithTimeout(context.Background(), bridge.timeout)
  defer cancel()
  command := exec.CommandContext(
    ctx, node, "-e",
    "(function (module) {\n"+evidenceBridgeProgram+"\nreturn module.exports;\n})({ exports: {} }).runEvidenceBridge(process);",
    root, bridge.loader,
  )
  command.Dir = root
  // JSON has no line break outside its strings, and escapes those inside.
  command.Stdin = bytes.NewReader(append(append(input, '\n'), resolutioninputs.Recorder...))
  stdout := &childprocess.Buffer{Limit: bridge.outputLimit, Refusal: errOutputLimit}
  stderr := &childprocess.Buffer{Limit: bridge.errorLimit, Refusal: errOutputLimit}
  command.Stdout = stdout
  command.Stderr = stderr
  start := trace.attempt(command)
  runErr := edge.run(command)
  deadlineExceeded := runErr != nil && ctx.Err() == context.DeadlineExceeded
  end := time.Time{}
  if trace != nil {
    end = time.Now().UTC()
  }
  if runErr != nil {
    trace.result(command, stdout, stderr, start, end, runErr, "not-attempted", nil, nil, nil)
    if deadlineExceeded {
      return fmt.Errorf("%s exceeded its %g second timeout", bridge.label, bridge.timeout.Seconds())
    }
    // A process whose output is no longer read ends with a broken pipe.
    if stdout.Exceeded {
      return errOutputLimit
    }
    detail := strings.TrimSpace(stderr.String())
    if detail == "" {
      detail = runErr.Error()
    }
    return errors.New(detail)
  }
  if err := json.Unmarshal(stdout.Bytes(), result); err != nil {
    trace.result(command, stdout, stderr, start, end, nil, "failed", err, nil, nil)
    return fmt.Errorf("%s returned invalid JSON: %w", bridge.label, err)
  }
  if trace != nil {
    documents, problems := answered()
    trace.result(command, stdout, stderr, start, end, nil, "succeeded", nil, documents, problems)
  }
  return nil
}
