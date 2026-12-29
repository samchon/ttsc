// Package contentmapper lets a test answer the compiler's content-mapper
// protocol in its own process, where a project's mapper is a child process.
package contentmapper

import (
  "bufio"
  "encoding/json"
  "fmt"
  "io"
  "net/textproto"
  "os"
  "path/filepath"
  "slices"
  "strconv"
  "strings"
  "sync"
  "testing"
)

// Mapper answers for every mapper package of the projects a test loads. Its
// functions receive the package's directory, the process's working directory.
type Mapper struct {
  // Open returns the openProject result; nil answers an empty identity.
  Open func(directory string) map[string]any
  // Transform returns the TypeScript declaration text of one mapped file.
  Transform func(directory, content string) string
}

// Log is the sequence of request methods a served mapper has received.
type Log struct {
  mapper  Mapper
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

// Serve returns the log of mapper, whose Start answers for each mapper of a
// load that receives it as driver.LoadProgramOptions.StartContentMapper.
func Serve(mapper Mapper) *Log {
  return &Log{mapper: mapper}
}

// Start serves one mapper on goroutines of this process until its connection
// closes.
func (l *Log) Start(command []string, directory string, _ io.Writer) (io.ReadWriteCloser, error) {
  if len(command) == 0 {
    return nil, fmt.Errorf("content mapper declares no command to run")
  }
  l.mutex.Lock()
  l.starts = append(l.starts, directory+": "+strings.Join(command, " "))
  l.mutex.Unlock()
  requests, toMapper := io.Pipe()
  fromMapper, answers := io.Pipe()
  served := make(chan struct{})
  go func() {
    defer close(served)
    err := l.mapper.serve(directory, l, requests, answers)
    _ = answers.CloseWithError(err)
    _ = requests.CloseWithError(io.ErrClosedPipe)
  }()
  return &connection{Reader: fromMapper, Writer: toMapper, close: func() {
    _ = toMapper.Close()
    _ = fromMapper.Close()
    <-served
  }}, nil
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

// ServeColumn answers for the mapper of WriteProject: a `.sql` file whose text
// names one column becomes a module that exports a `query` with that column as
// its only property.
func ServeColumn() *Log {
  return Serve(Mapper{Transform: func(_, content string) string {
    return Query(content, "string")
  }})
}

// WriteProject writes a project whose index.ts reads `query.name` from query.sql,
// which only the project's content mapper can turn into TypeScript, and returns
// its root.
func WriteProject(t testing.TB) string {
  t.Helper()
  root := t.TempDir()
  for name, text := range map[string]string{
    "tsconfig.json": `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020", "outDir": "bin", "strict": true },
  "files": ["index.ts"],
  "contentMappers": [{ "package": "sql-mapper", "extensions": [".sql"] }]
}
`,
    "index.ts":  "import { query } from \"./query.sql\";\nexport const value: string = query.name;\n",
    "query.sql": "name\n",
    "node_modules/sql-mapper/package.json": `{
  "name": "sql-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["mapper"] } }
}
`,
  } {
    file := filepath.Join(root, filepath.FromSlash(name))
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  return root
}

// Query declares the `query` a mapped file exports: one property, named by the
// file's text, of the given type.
func Query(content, propertyType string) string {
  return "export declare const query: { " + strings.TrimSpace(content) + ": " + propertyType + " };\n"
}
