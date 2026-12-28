package graph

import (
  "bytes"
  "errors"
  "testing"
)

// failingWriter accepts nothing.
type failingWriter struct{ err error }

func (w failingWriter) Write([]byte) (int, error) { return 0, w.err }

// TestDumpEncodersReportWhatTheyCannotWrite verifies both encoders write the
// same dump and return the error of a graph or a writer that fails.
//
// The command would otherwise end with success and an incomplete file.
//
//  1. Encode one graph compact and indented with both encoders.
//  2. Offer a project path that is not absolute, a value JSON has no form for,
//     and a writer that fails.
//
// @evidence contracts/testing.md#behavioral-verification MarshalDump and EncodeDump run over the same graphs, and their bytes and errors are compared.
// @evidence contracts/testing.md#independent-expectations The stream form is documented as the value and one newline. Each failure is one the test supplies.
// @evidence contracts/testing.md#distinguishing-cases The same graph encodes with a working writer. Each refusal changes one argument.
// @evidence contracts/testing.md#execution-ownership The functions are called in this process with values of the test. No file or process is involved.
func TestDumpEncodersReportWhatTheyCannotWrite(t *testing.T) {
  sound := &Graph{Nodes: map[string]*Node{}}
  for _, pretty := range []bool{false, true} {
    want, err := MarshalDump(sound, "/project", "tsconfig.json", nil, nil, DumpOrigin{}, pretty)
    if err != nil {
      t.Fatal(err)
    }
    if indented := bytes.Contains(want, []byte("\n  \"project\"")); indented != pretty {
      t.Errorf("pretty %v gave %s", pretty, want)
    }
    var got bytes.Buffer
    if err := EncodeDump(&got, sound, "/project", "tsconfig.json", nil, nil, DumpOrigin{}, pretty); err != nil {
      t.Fatal(err)
    }
    if got.String() != string(want)+"\n" {
      t.Errorf("pretty %v: the stream has %q, want %q and a newline", pretty, got.String(), want)
    }
  }

  id := nodeID("/project/a.ts", "Marked", NodeClass)
  unwritable := &Graph{
    Nodes:      map[string]*Node{id: {ID: id, Name: "Marked", Simple: "Marked", Kind: NodeClass, File: "/project/a.ts"}},
    Decorators: []*Decorator{{Target: id, Name: "Flag", Arguments: []DecoratorArgument{{Literal: func() {}}}}},
  }
  for _, row := range []struct {
    name    string
    graph   *Graph
    project string
  }{
    {"a relative project", sound, "project"},
    {"a value without a JSON form", unwritable, "/project"},
  } {
    if _, err := MarshalDump(row.graph, row.project, "tsconfig.json", nil, nil, DumpOrigin{}, false); err == nil {
      t.Errorf("MarshalDump accepted %s", row.name)
    }
    if err := EncodeDump(&bytes.Buffer{}, row.graph, row.project, "tsconfig.json", nil, nil, DumpOrigin{}, false); err == nil {
      t.Errorf("EncodeDump accepted %s", row.name)
    }
  }
  refused := errors.New("no space")
  if err := EncodeDump(failingWriter{refused}, sound, "/project", "tsconfig.json", nil, nil, DumpOrigin{}, false); !errors.Is(err, refused) {
    t.Errorf("a failing writer gave %v, want its error", err)
  }
}
