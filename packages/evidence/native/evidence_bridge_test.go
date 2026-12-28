package evidence

import (
  "encoding/json"
  "errors"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "sort"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/resolutioninputs"
)

/**
 * Verifies both sides of the process that answers for Prisma and Swagger: the
 * exact request the graph makes, and what each end of the process becomes.
 *
 * The configuration carries the bridge, so the process is a function here. The
 * program it would run is proven by test-evidence, which calls bridge.cjs in
 * process, and the content of an answer by the loader cases beside this one.
 *
 *  1. Load two sources of each kind and compare the one process they ask with its literal request.
 *  2. Load again and require the answer from memory. Load a graph without either kind and require no process.
 *  3. End the process in every other way, and require the reason, a failed inventory and a new attempt afterwards. Let a process outlive its time and write past its limit, and require the limits both bridges carry.
 *  4. Check one graph with both kinds, and let the registered bridge refuse an absent program and bound the wait for its streams.
 *
 * @evidence contracts/testing.md#behavioral-verification Both inventory loaders run the program of bridge.cjs once with the project as directory and argument, their loader's name, and the JSON request before the recorder on standard input. A success is remembered, and nothing else is: a missing Node.js, a silent or explained exit, a signal, unreadable output, a timeout and an overflow each name their reason in one diagnostic.
 * @evidence contracts/testing.md#independent-expectations The command, the request bytes and every message are literals. Only the texts of the program and of the recorder are read from their owners.
 * @evidence contracts/testing.md#distinguishing-cases A reason on standard error replaces the exit status, which stays the reason of a silent end. Node.js named by the environment is not looked up. A timeout is told from another failure by the deadline and not by the error of the process.
 * @evidence contracts/testing.md#execution-ownership The loaders run in the Go test process over temporary files. The process is a supplied function, and the last step names a program that no search finds, so nothing starts.
 */
func TestEvidenceBridge(t *testing.T) {
  memory := newEvidenceMemory()
  root := t.TempDir()
  writeMarkdownCaptureFiles(t, root, map[string]string{
    "prisma/a.prisma": "model A {\n  id Int @id\n}\n",
    "prisma/b.prisma": "model B {\n  id Int @id\n}\n",
    "a.json":          swaggerCacheDocument,
    "b.json":          `{"openapi":"3.1.0","paths":{"/b":{"get":{}}}}`,
  })
  program, err := os.ReadFile("bridge.cjs")
  if err != nil {
    t.Fatal(err)
  }
  quoted, err := json.Marshal(root)
  if err != nil {
    t.Fatal(err)
  }
  // load runs both loaders over one bridge and returns their diagnostics.
  load := func(kind string, bridge evidenceBridgeEdge) (map[string]*artifactInventory, []string) {
    t.Helper()
    if kind == "prisma" {
      config := decodeInventoryConfig(t, root, `{"claims":[{"type":"typescript","files":["src/**"],"reference":{"type":"prisma","files":["prisma/*.prisma"],"symbol":"model"}}]}`)
      config.bridge, config.memory = bridge, memory
      inventories, problems := loadPrismaInventories(root, config, newPrismaCapture(config.inputs))
      return inventories, problemMessages(problems)
    }
    config := swaggerCacheConfig(t, "a.json", "b.json")
    config.bridge, config.memory = bridge, memory
    inventories, problems := loadSwaggerInventories(root, config)
    return inventories, problemMessages(problems)
  }

  kinds := []struct {
    kind, loader, request, answer, prefix, suffix string
    bridge                                        evidenceBridge
  }{
    {
      kind:    "prisma",
      loader:  "loadPrismaModels",
      request: `{"root":` + string(quoted) + `,"sets":[{"id":"schema","files":["prisma/a.prisma","prisma/b.prisma"]}]}`,
      answer:  `{"documents":[{"id":"schema","digest":"` + prismaContentDigest(root, []string{"prisma/a.prisma", "prisma/b.prisma"}, newPrismaCapture(evidenceInputReader{})) + `","models":[]}],"problems":[]}`,
      prefix:  "Evidence graph could not run its Prisma schema loader: ",
      suffix:  ". Prisma references require Node.js and a resolvable @prisma/prisma-schema-wasm.",
      bridge:  prismaBridge,
    },
    {
      kind:    "swagger",
      loader:  "loadSwaggerOperations",
      request: `{"root":` + string(quoted) + `,"sources":["a.json","b.json"]}`,
      answer: `{"documents":[{"source":"a.json","digest":"` + swaggerContentDigest(root, "a.json") + `","operations":[]},{"source":"b.json","digest":"` +
        swaggerContentDigest(root, "b.json") + `","operations":[]}],"problems":[]}`,
      prefix: "Evidence graph could not run its Swagger normalizer: ",
      suffix: ". Swagger references require Node.js and the installed @typia/interface, @typia/utils, and yaml dependencies.",
      bridge: swaggerBridge,
    },
  }
  for _, kind := range kinds {
    // Every failure comes first, so none of them may be remembered.
    for _, scenario := range []struct {
      reason string
      node   string
      bridge evidenceBridgeEdge
    }{
      {"Node.js executable was not found", "", evidenceBridgeEdge{
        lookPath: func(name string) (string, error) { return "", exec.ErrNotFound },
        run: func(*exec.Cmd) error {
          t.Errorf("%s: a process started without Node.js", kind.kind)
          return nil
        },
      }},
      {"exit status 1", "node-of-the-host", ending("", "", errors.New("exit status 1"))},
      {"signal: killed", "node-of-the-host", ending(kind.answer, " \n", errors.New("signal: killed"))},
      {"Cannot find module 'parser'", "node-of-the-host", ending("", "\nCannot find module 'parser'.\n", errors.New("exit status 1"))},
      {kind.bridge.label + " returned invalid JSON: unexpected end of JSON input", "node-of-the-host", ending("", "a warning", nil)},
      {kind.bridge.label + " returned invalid JSON: unexpected end of JSON input", "node-of-the-host", ending(kind.answer[:20], "", nil)},
      {kind.bridge.label + " returned invalid JSON: invalid character 'l' looking for beginning of value", "node-of-the-host", ending("log\n"+kind.answer, "", nil)},
    } {
      t.Setenv("TTSC_NODE_BINARY", scenario.node)
      inventories, messages := load(kind.kind, scenario.bridge)
      if want := kind.prefix + scenario.reason + kind.suffix; !reflect.DeepEqual(messages, []string{want}) {
        t.Errorf("%s: messages %q, want %q", kind.kind, messages, want)
      }
      if len(inventories) != 2 {
        t.Errorf("%s after %q: %d inventories", kind.kind, scenario.reason, len(inventories))
      }
      for source, inventory := range inventories {
        if !inventory.LoadFailed || len(inventory.Problems) != 1 || len(inventory.Units) != 0 {
          t.Errorf("%s after %q: %s is %#v", kind.kind, scenario.reason, source, inventory)
        }
      }
    }

    for _, node := range []string{"node-of-the-host", ""} {
      memory = newEvidenceMemory()
      t.Setenv("TTSC_NODE_BINARY", node)
      found := node
      if node == "" {
        found = filepath.Join(root, "found", "node")
      }
      processes := 0
      bridge := evidenceBridgeEdge{
        lookPath: func(name string) (string, error) {
          if name != "node" || node != "" {
            t.Errorf("%s: looked up %q while the environment names %q", kind.kind, name, node)
          }
          return found, nil
        },
        run: func(command *exec.Cmd) error {
          processes++
          want := []string{
            found, "-e",
            "(function (module) {\n" + string(program) + "\nreturn module.exports;\n})({ exports: {} }).runEvidenceBridge(process);",
            root, kind.loader,
          }
          if !reflect.DeepEqual(command.Args, want) {
            t.Errorf("%s: command %q", kind.kind, command.Args)
          }
          if input, err := io.ReadAll(command.Stdin); err != nil || string(input) != kind.request+"\n"+resolutioninputs.Recorder {
            request, _, _ := strings.Cut(string(input), "\n")
            t.Errorf("%s: request %s and %d bytes in all, err=%v, want %s and the recorder", kind.kind, request, len(input), err, kind.request)
          }
          // The process inherits the environment as it is.
          if command.Dir != root || command.Env != nil {
            t.Errorf("%s: directory %q, environment %q", kind.kind, command.Dir, command.Env)
          }
          _, err := io.WriteString(command.Stdout, kind.answer)
          return err
        },
      }
      for range 2 {
        if inventories, messages := load(kind.kind, bridge); len(messages) != 0 || len(inventories) != 2 {
          t.Errorf("%s: %d inventories, messages %q", kind.kind, len(inventories), messages)
        }
      }
      if processes != 1 {
        t.Errorf("%s: %d processes answered two loads of unchanged files", kind.kind, processes)
      }
    }

    limits := kind.bridge
    limits.label, limits.loader, limits.kind = "", "", ""
    if want := (evidenceBridge{timeout: time.Minute, outputLimit: 64 << 20, errorLimit: 64 << 10}); limits != want {
      t.Errorf("%s: limits %+v, want %+v", kind.kind, limits, want)
    }
  }

  // Zero edges cannot be asked: neither loader may reach one.
  markdown := decodeInventoryConfig(t, root, `{"claims":[{"type":"typescript","files":["src/**"],"reference":{"type":"markdown","files":["docs/**/*.md"],"symbol":"h2"}}]}`)
  markdown.bridge = evidenceBridgeEdge{}
  prisma, prismaProblems := loadPrismaInventories(root, markdown, newPrismaCapture(markdown.inputs))
  swagger, swaggerProblems := loadSwaggerInventories(root, markdown)
  if len(prisma)+len(swagger)+len(prismaProblems)+len(swaggerProblems) != 0 {
    t.Errorf("a graph of Markdown alone: %v %v %v %v", prisma, swagger, prismaProblems, swaggerProblems)
  }

  t.Setenv("TTSC_NODE_BINARY", "node-of-the-host")
  small := evidenceBridge{label: "Small loader", loader: "small", timeout: time.Minute, outputLimit: 4, errorLimit: 5}
  ask := func(bridge evidenceBridge, edge evidenceBridgeEdge) string {
    result := map[string]any{}
    if err := bridge.ask(edge, root, map[string]any{}, &result, nil, nil, nil); err != nil {
      return err.Error()
    }
    return ""
  }
  // A deadline in the past has passed on every clock, however coarse.
  late := small
  late.timeout = -time.Second / 2
  for _, scenario := range []struct {
    bridge evidenceBridge
    edge   evidenceBridgeEdge
    want   string
  }{
    {small, ending(`{} `, "", nil), ""},
    {small, ending(`{}   `, "", nil), "process output exceeded its limit"},
    {small, ending(`{}   `, "EPIPE", errors.New("exit status 1")), "process output exceeded its limit"},
    {small, ending(``, "a long warning", nil), "a lon"},
    {late, ending(``, "stopped", errors.New("signal: killed")), "Small loader exceeded its -0.5 second timeout"},
    {late, ending(`{}`, "", nil), ""},
  } {
    if got := ask(scenario.bridge, scenario.edge); got != scenario.want {
      t.Errorf("answered %q, want %q", got, scenario.want)
    }
  }

  // The rule hands its bridge to both loaders of a check.
  asked := []string{}
  messages := newMemoryProject("", map[string]string{
    "src/sale.ts":     "export interface ISale {}\n",
    "prisma/a.prisma": "model A {\n  id Int @id\n}\n",
    "a.json":          swaggerCacheDocument,
  }).checkWith(graphRule{bridge: evidenceBridgeEdge{
    lookPath: noProcess.lookPath,
    run: func(command *exec.Cmd) error {
      asked = append(asked, command.Args[len(command.Args)-1])
      return errors.New("no answer")
    },
  }}, `{"claims":[{"type":"typescript","files":["src/**/*.ts"],"symbol":"type","reference":[{"type":"prisma","files":["prisma/*.prisma"],"symbol":"model"},{"type":"swagger","file":"a.json"}]}]}`, rule.SeverityError).messages
  sort.Strings(asked)
  if !reflect.DeepEqual(asked, []string{"loadPrismaModels", "loadSwaggerOperations"}) || countProblemsContaining(messages, "no answer") != 2 {
    t.Errorf("one check asked %q and reported %q", asked, messages)
  }

  // The registered rule starts a process, waits for its end and remembers.
  native := evidenceBridgeEdge{}
  for _, registered := range rule.RegisteredProjects() {
    if graph, ok := registered.(graphRule); ok {
      native = graph.bridge
      if kept := graph.memory; kept.schemas == nil || kept.scans == nil || kept.documents == nil || kept.remotes == nil {
        t.Errorf("the registered rule forgets an answer after each check: %+v", kept)
      }
    }
  }
  if native.run == nil {
    t.Fatal("the registered rule has no bridge")
  }
  // The error of the command keeps os/exec from starting anything. A descendant
  // of a real process can hold its streams open.
  unstarted := &exec.Cmd{Path: "absent", Err: errors.New("no such program")}
  if err := native.run(unstarted); err != unstarted.Err {
    t.Errorf("a program that cannot start returned %v", err)
  }
  if unstarted.WaitDelay != time.Second {
    t.Errorf("a bridge that has ended is waited for %v, want one second", unstarted.WaitDelay)
  }
  if native.now == nil {
    t.Error("the registered rule keeps no answer for the next launch")
  }
  if _, err := native.lookPath("ttsc-absent-program"); !errors.Is(err, exec.ErrNotFound) {
    t.Errorf("an absent program was looked up: %v", err)
  }
  if got := ask(small, evidenceBridgeEdge{run: func(*exec.Cmd) error {
    return native.run(exec.Command("ttsc-absent-program"))
  }}); !strings.Contains(got, "executable file not found") {
    t.Errorf("an absent program ran: %q", got)
  }
}

// ending is a bridge whose process writes to both streams and ends as told. As
// in os/exec, io.Copy moves each stream from a plain reader, and a stream that
// refuses a write ends the process with that failure.
func ending(output, complaint string, ended error) evidenceBridgeEdge {
  return evidenceBridgeEdge{
    lookPath: noProcess.lookPath,
    run: func(command *exec.Cmd) error {
      _, outputError := io.Copy(command.Stdout, struct{ io.Reader }{strings.NewReader(output)})
      _, errorError := io.Copy(command.Stderr, struct{ io.Reader }{strings.NewReader(complaint)})
      if ended != nil {
        return ended
      }
      return errors.Join(outputError, errorError)
    },
  }
}
