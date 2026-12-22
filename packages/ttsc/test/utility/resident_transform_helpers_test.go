package ttsc_test

import (
  "bufio"
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "reflect"
  "slices"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// residentHeaderPlugin prepends one comment to every source, as @ttsc/banner
// does.
type residentHeaderPlugin struct{}

func (residentHeaderPlugin) SourcePreamble(ctx driver.PluginContext) (string, error) {
  ctx.ReportDependenciesComplete()
  return "/** header */\n", nil
}

// residentStripPlugin drops top-level debugger statements, as @ttsc/strip does,
// and counts the files its source transform projected. With asks it does so
// only while some source says "strip please", and, like a plugin that predates
// the declaration, reports no dependency. With stale it also counts the files
// its transform was given that the Program it was created for does not hold,
// as a transform that captured its checker would see them.
type residentStripPlugin struct {
  asks      bool
  projected *int
  stale     *int
}

func (plugin residentStripPlugin) active(prog *driver.Program, ctx driver.PluginContext) bool {
  if !plugin.asks {
    ctx.ReportDependenciesComplete()
    return true
  }
  for _, file := range prog.TSProgram.SourceFiles() {
    if !file.IsDeclarationFile && strings.Contains(file.Text(), "strip please") {
      return true
    }
  }
  return false
}

func (plugin residentStripPlugin) ApplyProgram(prog *driver.Program, ctx driver.PluginContext) error {
  if !plugin.active(prog, ctx) {
    return nil
  }
  for _, file := range prog.SourceFiles() {
    kept := []*shimast.Node{}
    for _, statement := range file.Statements.Nodes {
      if statement.Kind != shimast.KindDebuggerStatement {
        kept = append(kept, statement)
      }
    }
    file.Statements.Nodes = kept
  }
  return nil
}

func (residentStripPlugin) CheckProgram(*driver.Program, driver.PluginContext) error { return nil }

func (plugin residentStripPlugin) SourceTransform(ctx driver.PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  if !plugin.active(ctx.Program(), ctx) {
    return func(file *shimast.SourceFile) *shimast.SourceFile {
      *plugin.projected++
      return file
    }, nil
  }
  var visitor *shimast.NodeVisitor
  visitor = shimast.NewNodeVisitor(func(node *shimast.Node) *shimast.Node {
    switch node.Kind {
    case shimast.KindDebuggerStatement:
      return nil
    case shimast.KindSourceFile:
      return visitor.VisitEachChild(node)
    }
    return node
  }, shimast.NewNodeFactory(shimast.NodeFactoryHooks{}), shimast.NodeVisitorHooks{})
  bound := ctx.Program().TSProgram
  return func(file *shimast.SourceFile) *shimast.SourceFile {
    *plugin.projected++
    if plugin.stale != nil && !slices.Contains(bound.SourceFiles(), file) {
      *plugin.stale++
    }
    return visitor.VisitSourceFile(file)
  }, nil
}

// residentTransform is a running transform-serve host and the answer its client
// assembled from the differences it received.
type residentTransform struct {
  t       *testing.T
  root    string
  plugins string
  in      *io.PipeWriter
  out     *bufio.Reader
  errOut  *bytes.Buffer

  generation string
  envelope   map[string]any
}

// residentTransformRequest is the part of a request a test chooses.
type residentTransformRequest struct {
  Changed           []string `json:"changed,omitempty"`
  External          []string `json:"external,omitempty"`
  Invalidate        bool     `json:"invalidate,omitempty"`
  Complete          bool     `json:"complete,omitempty"`
  Generation        string   `json:"generation,omitempty"`
  ProgramGeneration string   `json:"programGeneration,omitempty"`
  WholeGraph        bool     `json:"wholeGraph,omitempty"`

  Nonce           string             `json:"nonce"`
  Args            []string           `json:"args"`
  Environment     map[string]*string `json:"environment"`
  PublishSnapshot bool               `json:"publishSnapshot"`
}

// residentTransformReply is the frame of one answer with the raw envelope.
type residentTransformReply struct {
  Status     int            `json:"status"`
  Generation string         `json:"generation"`
  Telemetry  map[string]int `json:"telemetry"`
  raw        map[string]any
}

// startResidentTransform starts a host over root in this process. The test's
// cleanup ends it.
func startResidentTransform(t *testing.T, root, plugins string) *residentTransform {
  t.Helper()
  in, requests := io.Pipe()
  answers, out := io.Pipe()
  errOut := &bytes.Buffer{}
  done := make(chan int, 1)
  go func() {
    done <- utility.RunTransformServe(in, out, errOut, nil)
    _ = out.Close()
  }()
  t.Cleanup(func() {
    _ = requests.Close()
    if status := <-done; status != 0 {
      t.Errorf("transform-serve ended with %d: %s", status, errOut)
    }
  })
  return &residentTransform{t: t, root: root, plugins: plugins, in: requests, out: bufio.NewReader(answers), errOut: errOut}
}

func (host *residentTransform) args() []string {
  args := []string{"--cwd", host.root, "--tsconfig", "tsconfig.json"}
  if host.plugins != "" {
    args = append(args, "--plugins-json", host.plugins)
  }
  return args
}

// ask sends request under a new snapshot document, as each invocation does, and
// folds a successful answer into the client's envelope. Then it requires that
// envelope to equal the one a one-shot transform writes now.
func (host *residentTransform) ask(label string, request residentTransformRequest) residentTransformReply {
  host.t.Helper()
  document := residentSnapshotDocument(host.t, `{}`)
  return host.askWith(label, request, document)
}

// askWith is ask under the snapshot document given, or under none when it is
// empty.
func (host *residentTransform) askWith(label string, request residentTransformRequest, document string) residentTransformReply {
  t := host.t
  t.Helper()
  request.Nonce, request.Args = "n-"+label, host.args()
  request.Environment = map[string]*string{"TTSC_COMPILATION_SNAPSHOT": nil}
  if document != "" {
    request.Environment["TTSC_COMPILATION_SNAPSHOT"] = &document
  }
  line, err := json.Marshal(request)
  if err != nil {
    t.Fatal(err)
  }
  if _, err := fmt.Fprintf(host.in, "%s\n", line); err != nil {
    t.Fatal(err)
  }
  var reply residentTransformReply
  envelope := ""
  for {
    text, err := host.out.ReadString('\n')
    if err != nil {
      t.Fatalf("%s: %v: %s", label, err, host.errOut)
    }
    if strings.HasPrefix(text, `{"ttscTransformServe":`) {
      if err := json.Unmarshal([]byte(text), &reply); err != nil {
        t.Fatal(err)
      }
      break
    }
    envelope += text
  }
  if err := json.Unmarshal([]byte(envelope), &reply.raw); err != nil {
    t.Fatalf("%s: envelope %q: %v", label, envelope, err)
  }

  expected := host.oneShot(label, reply.Status, document != "")
  merged := mergeResidentEnvelope(t, label, host, reply.raw, request.WholeGraph)
  normalizeResidentEnvelope(merged)
  if !reflect.DeepEqual(merged, expected) {
    t.Fatalf("%s: resident and one-shot answers differ:\n%s", label, describeResidentDifference("", merged, expected))
  }
  if reply.Status == 0 {
    host.generation, host.envelope = reply.Generation, merged
  } else if reply.Generation != "" {
    t.Fatalf("%s: a failed answer was named %q", label, reply.Generation)
  }
  return reply
}

// oneShot runs `transform` over the same files, under a snapshot document of its
// own if snapshot is set, and returns its envelope.
func (host *residentTransform) oneShot(label string, status int, snapshot bool) map[string]any {
  host.t.Helper()
  if snapshot {
    host.t.Setenv("TTSC_COMPILATION_SNAPSHOT", residentSnapshotDocument(host.t, `{}`))
  }
  var out, errOut bytes.Buffer
  if code := utility.RunTransformWithIO(host.args(), &out, &errOut); code != status {
    host.t.Fatalf("%s: resident status %d, one-shot %d: %s", label, status, code, errOut.String())
  }
  if err := os.Unsetenv("TTSC_COMPILATION_SNAPSHOT"); err != nil {
    host.t.Fatal(err)
  }
  var envelope map[string]any
  if err := json.Unmarshal(out.Bytes(), &envelope); err != nil {
    host.t.Fatal(err)
  }
  normalizeResidentEnvelope(envelope)
  return envelope
}

// residentSnapshotDocument writes an invocation document whose reads are reads.
func residentSnapshotDocument(t *testing.T, reads string) string {
  t.Helper()
  root := t.TempDir()
  writeProjectFile(t, root, "inputs.json", `{"version":1,"id":"resident-transform","reads":`+reads+`,"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  return root + string(os.PathSeparator) + "inputs.json"
}

// mergeResidentEnvelope applies next to the held envelope by the protocol's
// rules, written here from the protocol and not from either implementation. A
// whole graph replaces the held one.
func mergeResidentEnvelope(t *testing.T, label string, host *residentTransform, next map[string]any, wholeGraph bool) map[string]any {
  t.Helper()
  generation, held := host.generation, host.envelope
  delta, partial := next["delta"].(map[string]any)
  if !partial {
    return next
  }
  if delta["base"] != generation {
    t.Fatalf("%s: the difference is from %v, the client holds %q", label, delta["base"], generation)
  }
  merged := map[string]any{}
  for key, value := range next {
    if key != "delta" {
      merged[key] = value
    }
  }
  locate := func(envelope map[string]any, section string) (map[string]any, string) {
    if name, inside := strings.CutPrefix(section, "graph."); inside {
      graph, _ := envelope["graph"].(map[string]any)
      return graph, name
    }
    return envelope, section
  }
  removed, _ := delta["removed"].(map[string]any)
  for _, section := range []string{"typescript", "sourceMaps", "dependencies", "graph.edges", "graph.candidates", "graph.inputObservations", "graph.inputHashes", "graph.inputRealpaths"} {
    if strings.HasPrefix(section, "graph.") && wholeGraph {
      continue
    }
    from, name := locate(held, section)
    to, _ := locate(merged, section)
    entries := map[string]any{}
    if before, ok := from[name].(map[string]any); ok {
      for key, value := range before {
        entries[key] = value
      }
    }
    if section == "sourceMaps" {
      for key := range next["typescript"].(map[string]any) {
        delete(entries, key)
      }
      if gone, ok := removed["typescript"].([]any); ok {
        for _, key := range gone {
          delete(entries, key.(string))
        }
      }
    }
    if gone, ok := removed[section].([]any); ok {
      for _, key := range gone {
        if _, found := entries[key.(string)]; !found {
          t.Fatalf("%s: %s removes %v, which the client does not hold", label, section, key)
        }
        delete(entries, key.(string))
      }
    }
    if after, ok := to[name].(map[string]any); ok {
      for key, value := range after {
        entries[key] = value
      }
    }
    to[name] = entries
  }
  if same, ok := delta["same"].([]any); ok {
    for _, section := range same {
      from, name := locate(held, section.(string))
      to, _ := locate(merged, section.(string))
      to[name] = from[name]
    }
  }
  return merged
}

// normalizeResidentEnvelope drops empty optional sections, which an envelope may
// write or omit.
func normalizeResidentEnvelope(envelope map[string]any) {
  for key, value := range envelope {
    switch value := value.(type) {
    case nil:
      delete(envelope, key)
    case map[string]any:
      if key == "graph" {
        normalizeResidentEnvelope(value)
      }
      if len(value) == 0 {
        delete(envelope, key)
      }
    case []any:
      if len(value) == 0 {
        delete(envelope, key)
      }
    }
  }
}

// describeResidentDifference names the first differing paths of two values.
func describeResidentDifference(path string, left, right any) string {
  before, leftMap := left.(map[string]any)
  after, rightMap := right.(map[string]any)
  if !leftMap || !rightMap {
    if reflect.DeepEqual(left, right) {
      return ""
    }
    return fmt.Sprintf("%s: resident %v, one-shot %v\n", path, left, right)
  }
  text := ""
  for key := range before {
    if _, found := after[key]; !found {
      text += fmt.Sprintf("%s.%s: only resident\n", path, key)
      continue
    }
    text += describeResidentDifference(path+"."+key, before[key], after[key])
  }
  for key := range after {
    if _, found := before[key]; !found {
      text += fmt.Sprintf("%s.%s: only one-shot\n", path, key)
    }
  }
  return text
}

// residentPluginManifest selects both plugins registerResidentPlugins registers.
const residentPluginManifest = `[{"name":"header","stage":"transform"},{"name":"strip","stage":"transform"}]`

// registerResidentPlugins registers the preamble plugin and strip, in the
// manifest's order.
func registerResidentPlugins(strip residentStripPlugin) {
  driver.RegisterPlugin(residentHeaderPlugin{})
  driver.RegisterPlugin(strip)
}

// residentTransformProject writes four sources: two that import nothing, one
// importer and one global declaration. Every answer is compared with a one-shot
// run that loads and checks its libraries again, so the project names the
// smallest one.
func residentTransformProject(t *testing.T) string {
  t.Helper()
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"strict":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
  writeProjectFile(t, root, "src/a.ts", "export const a = 1;\n")
  writeProjectFile(t, root, "src/b.ts", "debugger;\nexport const b = 1;\n")
  writeProjectFile(t, root, "src/c.ts", "import { a } from \"./a\";\nexport function c(): number {\n  return a;\n}\n")
  writeProjectFile(t, root, "src/global.ts", "export {};\ndeclare global {\n  interface Shared {\n    size: number;\n  }\n}\n")
  return root
}
