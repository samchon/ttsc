// Package contentmapper lets a test answer the compiler's content-mapper
// protocol in its own process, where a project's mapper is a child process.
package contentmapper

import (
  "bufio"
  "encoding/json"
  "fmt"
  "io"
  "net/textproto"
  "slices"
  "strconv"
  "strings"
  "sync"
  "testing"
  _ "unsafe" // for go:linkname

  _ "github.com/microsoft/typescript-go/shim/compiler"
)

// startContentMapper is where the compiler bridge starts a mapper's process.
//
//go:linkname startContentMapper github.com/microsoft/TypeScript/tsc/shim/compiler.startContentMapper
var startContentMapper func(command []string, directory string, stderr io.Writer) (io.ReadWriteCloser, error)

// Mapper answers for every mapper package of the projects a test loads. Its
// functions receive the package's directory, the process's working directory.
type Mapper struct {
  // Open returns the openProject result; nil answers an empty identity.
  Open func(directory string) map[string]any
  // Transform returns the TypeScript declaration text of one mapped file.
  Transform func(directory, content string) string
}

// Log is the sequence of request methods the mapper has received.
type Log struct {
  mutex   sync.Mutex
  methods []string
  starts  []string
}

// Starts returns each started command with its directory, as "directory: command".
func (l *Log) Starts() []string {
  l.mutex.Lock()
  defer l.mutex.Unlock()
  return slices.Clone(l.starts)
}

// Count returns how many requests of method arrived.
func (l *Log) Count(method string) int {
  l.mutex.Lock()
  defer l.mutex.Unlock()
  count := 0
  for _, received := range l.methods {
    if received == method {
      count++
    }
  }
  return count
}

// Methods returns the methods received so far, separated by spaces.
func (l *Log) Methods() string {
  l.mutex.Lock()
  defer l.mutex.Unlock()
  return strings.Join(l.methods, " ")
}

// Serve makes mapper answer in place of every mapper process until the test
// ends. It replaces a process-wide hook, so the test must not run in parallel.
func Serve(t *testing.T, mapper Mapper) *Log {
  t.Helper()
  log := &Log{}
  original := startContentMapper
  startContentMapper = func(command []string, directory string, _ io.Writer) (io.ReadWriteCloser, error) {
    if len(command) == 0 {
      return nil, fmt.Errorf("content mapper declares no command to run")
    }
    log.mutex.Lock()
    log.starts = append(log.starts, directory+": "+strings.Join(command, " "))
    log.mutex.Unlock()
    requests, toMapper := io.Pipe()
    fromMapper, answers := io.Pipe()
    served := make(chan struct{})
    go func() {
      defer close(served)
      err := mapper.serve(directory, log, requests, answers)
      _ = answers.CloseWithError(err)
      _ = requests.CloseWithError(io.ErrClosedPipe)
    }()
    return &connection{Reader: fromMapper, Writer: toMapper, close: func() {
      _ = toMapper.Close()
      _ = fromMapper.Close()
      <-served
    }}, nil
  }
  t.Cleanup(func() { startContentMapper = original })
  return log
}

// connection is the compiler's end of one served mapper.
type connection struct {
  io.Reader
  io.Writer
  close func()
}

func (c *connection) Close() error {
  c.close()
  return nil
}

// serve answers framed JSON-RPC requests until its input ends.
func (m Mapper) serve(directory string, log *Log, in io.Reader, out io.Writer) error {
  reader := bufio.NewReader(in)
  for {
    header, err := textproto.NewReader(reader).ReadMIMEHeader()
    if err != nil {
      return err
    }
    length, err := strconv.Atoi(header.Get("Content-Length"))
    if err != nil {
      return err
    }
    body := make([]byte, length)
    if _, err := io.ReadFull(reader, body); err != nil {
      return err
    }
    var request struct {
      ID     json.RawMessage `json:"id"`
      Method string          `json:"method"`
      Params struct {
        Content string `json:"content"`
      } `json:"params"`
    }
    if err := json.Unmarshal(body, &request); err != nil {
      return err
    }
    if len(request.ID) == 0 || string(request.ID) == "null" {
      continue
    }
    log.mutex.Lock()
    log.methods = append(log.methods, request.Method)
    log.mutex.Unlock()
    var result any
    switch request.Method {
    case "initialize":
      result = map[string]any{"positionEncoding": "utf-16", "diagnosticSource": "sql"}
    case "openProject":
      project := map[string]any{"configIdentity": ""}
      if m.Open != nil {
        project = m.Open(directory)
      }
      result = project
    case "transform":
      result = map[string]any{"text": m.Transform(directory, request.Params.Content), "extension": ".ts"}
    }
    answer, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": result})
    if err != nil {
      return err
    }
    if _, err := fmt.Fprintf(out, "Content-Length: %d\r\n\r\n%s", len(answer), answer); err != nil {
      return err
    }
  }
}

// Query declares the `query` a mapped file exports: one property, named by the
// file's text, of the given type.
func Query(content, propertyType string) string {
  return "export declare const query: { " + strings.TrimSpace(content) + ": " + propertyType + " };\n"
}
