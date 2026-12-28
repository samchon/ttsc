package lspserver

import (
  "bufio"
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "os/exec"
  "reflect"
  "strings"
  "sync"
  "testing"
  "time"
)

// TestResidentProtocolFollowsEveryAnswer verifies the resident side of the plugin
// protocol: how the host is started, the exact request lines it is sent, and
// what every kind of answer leads to.
//
// A host that never answered is a plugin without the verb, so the source must
// stop trying it. One that answered before and broke must be started again. In
// both cases the request itself still gets its answer from a one-shot command.
//
//  1. Start a host, send each verb and require the literal request lines,
//     including changes queued between requests, each reported once, and a
//     reload in place of more than the queue keeps (samchon/ttsc#2877).
//     Start a session and refresh its project inputs, and require that one host
//     answered every read (samchon/ttsc#2469).
//  2. Break the first answer in every way and require one retired process with
//     closed pipes, the one-shot answer, and no second attempt.
//     Break a later answer, or end the host after its answer, and require a new
//     host that is asked again.
//  3. Require separate hosts for entries whose start arguments differ.
//  4. Close the source while an answer is pending and require its end, a retired
//     host and no later start.
//
// @evidence contracts/testing.md#behavioral-verification The real source writes to and reads from pipes; only the start of the process is supplied, through the source's own field.
// @evidence contracts/testing.md#independent-expectations Request lines and replies are literals of the serve protocol that @ttsc/lint implements.
// @evidence contracts/testing.md#distinguishing-cases A failed verb is an answer and keeps the host; malformed, partial, missing and oversized replies and a refused start are not.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestResidentProtocolFollowsEveryAnswer(t *testing.T) {
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectContextArgs: true}
  uri := "--uri=file:///a.ts"
  ok := `{"result":["resident"],"code":0}` + "\n"

  t.Run("requests", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    hosts.answer = func(string) (string, bool) { return ok, false }
    var overlays []DocumentOverlay
    source.SetDocumentOverlayProvider(func() []DocumentOverlay { return overlays })
    diagnose := func() {
      t.Helper()
      if body, err := source.run(plugin, serveVerbDiagnostics, uri); err != nil || string(body) != `["resident"]` {
        t.Fatalf("diagnostics = %q, %v", body, err)
      }
    }
    diagnose()
    overlays = []DocumentOverlay{{URI: "file:///b.ts", Text: "let b;\n"}}
    if _, err := source.run(plugin, serveVerbCodeActions, uri, `--range-json={"start":1}`, `--context-json={"only":[]}`); err != nil {
      t.Fatal(err)
    }
    overlays = nil
    if _, err := source.runExecuteCommand(t.Context(), plugin, "ttsc.format", nil, "", true, nil, nil); err != nil {
      t.Fatal(err)
    }
    source.InvalidateResidentPrograms("file:///b.ts", "file:///c.ts")
    source.InvalidateResidentProgramsForOwnedWatchedChanges([]string{"file:///b.ts", "file:///data.txt"}, []string{"file:///data.txt"}, nil)
    diagnose()
    diagnose()
    source.InvalidateResidentPrograms("file:///b.ts")
    source.InvalidateResidentPrograms()
    source.InvalidateResidentPrograms("file:///c.ts")
    diagnose()
    // Up to 1024 URIs are named, and one more reloads instead.
    many := make([]string, 1023)
    for index := range many {
      many[index] = fmt.Sprintf("file:///%d.ts", index)
    }
    source.InvalidateResidentPrograms(many...)
    source.InvalidateResidentPrograms("file:///last.ts")
    diagnose()
    source.InvalidateResidentProgramsForOwnedWatchedChanges(append(many, "file:///data.txt"), []string{"file:///data.txt"}, nil)
    diagnose()
    want := []string{
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts"}`,
      `{"verb":"lsp-code-actions","uri":"file:///a.ts","rangeJson":"{\"start\":1}","contextJson":"{\"only\":[]}","overlays":[{"uri":"file:///b.ts","text":"let b;\n"}]}`,
      `{"verb":"lsp-execute-command","command":"ttsc.format","argumentsJson":"null","hasContent":true}`,
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts","changed":["file:///b.ts","file:///c.ts","file:///data.txt"],"external":["file:///data.txt"]}`,
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts"}`,
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts","invalidate":true}`,
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts","changed":["` + strings.Join(many, `","`) + `","file:///last.ts"]}`,
      `{"verb":"lsp-diagnostics","uri":"file:///a.ts","invalidate":true}`,
    }
    if !reflect.DeepEqual(hosts.requests, want) {
      t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(hosts.requests, "\n"), strings.Join(want, "\n"))
    }
    if len(hosts.starts) != 1 || hosts.direct != 0 {
      t.Fatalf("%d hosts started and %d one-shot commands ran", len(hosts.starts), hosts.direct)
    }
    started := hosts.starts[0]
    args := []string{"/cache/plugin", "lsp-serve", "--cwd=/project", "--tsconfig=/project/tsconfig.json", "--plugins-json=[]", `--project-context-json={"mode":"strict"}`}
    if !reflect.DeepEqual(started.Args, args) || started.Dir != "/project" || !reflect.DeepEqual(started.Env, os.Environ()) || started.WaitDelay != time.Second || started.Cancel == nil {
      t.Fatalf("host started as %q in %q", started.Args, started.Dir)
    }
    _, _ = io.WriteString(started.Stderr, "first\n\nsecond\n")
    if log := hosts.log.String(); log != "@ttsc/lint (resident): first\n@ttsc/lint (resident): second\n" {
      t.Fatalf("stderr of the host was logged as %q", log)
    }
  })

  t.Run("session start", func(t *testing.T) {
    hosts, _ := newAuthoredResidents(t)
    root := t.TempDir()
    snapshot, err := json.Marshal(LSPProjectInputSnapshot{Root: root})
    if err != nil {
      t.Fatal(err)
    }
    manifest, err := json.Marshal(NativePluginManifest{LSPPlugins: []NativeLSPPluginEntry{{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectInputs: true}}})
    if err != nil {
      t.Fatal(err)
    }
    background := make(chan struct{}, 2)
    hosts.answer = func(string) (string, bool) {
      result := `[]`
      switch len(hosts.requests) {
      case 1:
        result = `["ttsc.fake.fix"]`
      case 2:
        result = `["source.fixAll.ttsc"]`
      case 3:
        result = string(snapshot)
      case 4:
        background <- struct{}{}
      case 5:
        result = string(snapshot)
        background <- struct{}{}
      }
      return `{"result":` + result + `,"code":0}` + "\n", false
    }
    source, err := NewNativePluginSource(NativePluginSourceOptions{Cwd: root, ManifestJSON: string(manifest), Err: &hosts.log, processes: hosts.processes()})
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { _ = source.Close() })
    <-background
    source.RefreshProjectInputs()
    <-background
    want := []string{
      `{"verb":"lsp-command-ids"}`,
      `{"verb":"lsp-code-action-kinds"}`,
      `{"verb":"project-inputs"}`,
      `{"verb":"lsp-hints"}`,
      `{"verb":"project-inputs"}`,
    }
    if !reflect.DeepEqual(hosts.requests, want) || len(hosts.starts) != 1 || hosts.direct != 0 {
      t.Fatalf("%d hosts and %d one-shot commands answered %q", len(hosts.starts), hosts.direct, hosts.requests)
    }
    if ids, kinds := source.CommandIDs(), source.CodeActionKinds(); !reflect.DeepEqual(ids, []string{"ttsc.fake.fix"}) || !reflect.DeepEqual(kinds, []string{"source.fixAll.ttsc"}) || source.ProjectInputs().Root == "" {
      t.Fatalf("the session started with %q, %q and %#v", ids, kinds, source.ProjectInputs())
    }
  })

  for _, broken := range []struct {
    name, reply string
    ends        bool
    refused     error
  }{
    {name: "refused start", refused: exec.ErrNotFound},
    {name: "ends without an answer", ends: true},
    {name: "partial answer", reply: `{"result":["resident"`, ends: true},
    {name: "malformed answer", reply: "usage: plugin <command>\n"},
    // One byte above the limit of the whole answer, around a small result.
    {name: "oversized answer", reply: `{"result":["resident"]` + strings.Repeat(" ", nativePluginCommandStdoutLimit+1025-len(`{"result":["resident"]}`)-1) + "}\n"},
  } {
    t.Run("first "+broken.name, func(t *testing.T) {
      hosts, source := newAuthoredResidents(t)
      hosts.refused = broken.refused
      hosts.answer = func(string) (string, bool) { return broken.reply, broken.ends }
      for range 2 {
        if body, err := source.run(plugin, serveVerbDiagnostics, uri); err != nil || string(body) != `["direct"]` {
          t.Fatalf("diagnostics = %q, %v", body, err)
        }
      }
      retired := 1
      if broken.refused != nil {
        retired = 0
      }
      if len(hosts.starts) != 1 || hosts.retired != retired || hosts.direct != 2 {
        t.Fatalf("starts=%d retired=%d one-shot=%d", len(hosts.starts), hosts.retired, hosts.direct)
      }
    })
    if broken.refused != nil {
      continue
    }
    t.Run("later "+broken.name, func(t *testing.T) {
      hosts, source := newAuthoredResidents(t)
      replies := 0
      hosts.answer = func(string) (string, bool) {
        replies++
        if replies == 2 {
          return broken.reply, broken.ends
        }
        return ok, false
      }
      for _, want := range []string{`["resident"]`, `["direct"]`, `["resident"]`} {
        if body, err := source.run(plugin, serveVerbDiagnostics, uri); err != nil || string(body) != want {
          t.Fatalf("diagnostics = %q, %v; want %s", body, err, want)
        }
      }
      if len(hosts.starts) != 2 || hosts.retired != 1 || hosts.direct != 1 {
        t.Fatalf("starts=%d retired=%d one-shot=%d", len(hosts.starts), hosts.retired, hosts.direct)
      }
    })
  }

  t.Run("ended between requests", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    hosts.answer = func(string) (string, bool) { return ok, len(hosts.starts) == 1 }
    for _, want := range []string{`["resident"]`, `["direct"]`, `["resident"]`} {
      if body, err := source.run(plugin, serveVerbDiagnostics, uri); err != nil || string(body) != want {
        t.Fatalf("diagnostics = %q, %v; want %s", body, err, want)
      }
    }
    if len(hosts.starts) != 2 || hosts.retired != 1 || hosts.direct != 1 || len(hosts.requests) != 2 {
      t.Fatalf("starts=%d retired=%d one-shot=%d requests=%q", len(hosts.starts), hosts.retired, hosts.direct, hosts.requests)
    }
  })

  t.Run("failed verb", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    hosts.answer = func(string) (string, bool) { return `{"result":null,"code":2,"error":"rule crashed"}` + "\n", false }
    for range 2 {
      if body, err := source.run(plugin, serveVerbDiagnostics, uri); body != nil || err == nil || err.Error() != "ttscserver: @ttsc/lint lsp-diagnostics failed: rule crashed" {
        t.Fatalf("diagnostics = %q, %v", body, err)
      }
    }
    if len(hosts.starts) != 1 || hosts.retired != 0 || hosts.direct != 0 {
      t.Fatalf("starts=%d retired=%d one-shot=%d", len(hosts.starts), hosts.retired, hosts.direct)
    }
  })

  t.Run("start arguments select the host", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    hosts.answer = func(string) (string, bool) { return ok, false }
    contextless := plugin
    contextless.Name, contextless.ProjectContextArgs = "@ttsc/other", false
    renamed := plugin
    renamed.Name = "@ttsc/renamed"
    for _, entry := range []NativeLSPPluginEntry{plugin, contextless, renamed} {
      if _, err := source.run(entry, serveVerbDiagnostics, uri); err != nil {
        t.Fatal(err)
      }
    }
    if len(hosts.starts) != 2 || len(hosts.starts[1].Args) != len(hosts.starts[0].Args)-1 {
      t.Fatalf("%d hosts started for two start commands", len(hosts.starts))
    }
    source.projectContextJSON = " "
    if pluginKey(plugin, source.projectContextJSON) != pluginKey(contextless, source.projectContextJSON) {
      t.Fatal("a blank project context split one start command")
    }
  })

  t.Run("cancelled between plugins", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    source.plugins = []NativeLSPPluginEntry{plugin, {Name: "@ttsc/other", Binary: "/cache/other"}}
    request, cancel := context.WithCancel(t.Context())
    defer cancel()
    hosts.answer = func(string) (string, bool) { cancel(); return `{"result":[],"code":0}` + "\n", false }
    if actions := source.codeActionsFor(request, "file:///a.ts", LSPRange{}, LSPCodeActionContext{}); actions != nil {
      t.Fatalf("a cancelled request returned %#v", actions)
    }
    // A cancellation is the editor's wish, not a plugin's failure.
    if len(hosts.starts) != 1 || hosts.log.Len() != 0 {
      t.Fatalf("%d hosts started and the log reads %q", len(hosts.starts), hosts.log.String())
    }
  })

  t.Run("closed session", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    asked := make(chan struct{})
    hosts.answer = func(string) (string, bool) { close(asked); return "", false }
    ended := make(chan error, 1)
    go func() {
      _, _, err := source.serveRun(t.Context(), plugin, serveVerbDiagnostics, []string{uri})
      ended <- err
    }()
    <-asked
    _ = source.Close()
    if err := <-ended; err != nil {
      t.Fatalf("the pending request returned %v", err)
    }
    if hosts.retired != 1 {
      t.Fatalf("closing retired %d hosts", hosts.retired)
    }
    if _, served, err := source.serveRun(t.Context(), plugin, serveVerbDiagnostics, []string{uri}); !served || !errors.Is(err, context.Canceled) {
      t.Fatalf("a closed session returned served=%v err=%v", served, err)
    }
    if len(hosts.starts) != 1 {
      t.Fatal("a closed session started a host")
    }
  })
}

// authoredResidents stands for the resident plugin processes of one source. Each
// one reads request lines from its stdin and writes what answer returns.
type authoredResidents struct {
  starts   []*exec.Cmd
  requests []string
  retired  int
  direct   int
  leaked   []string
  refused  error
  log      bytes.Buffer

  // answer returns the bytes for one request line, and whether the process
  // ends after writing them.
  answer func(line string) (string, bool)
}

func newAuthoredResidents(t *testing.T) (*authoredResidents, *NativePluginSource) {
  t.Helper()
  hosts := &authoredResidents{}
  source := &NativePluginSource{
    cwd:                "/project",
    tsconfig:           "/project/tsconfig.json",
    pluginsJSON:        "[]",
    projectContextJSON: `{"mode":"strict"}`,
    err:                &hosts.log,
  }
  source.processes = hosts.processes()
  t.Cleanup(func() {
    _ = source.Close()
    if len(hosts.leaked) != 0 {
      t.Errorf("hosts were retired with open pipes: %q", hosts.leaked)
    }
  })
  return hosts, source
}

func (hosts *authoredResidents) processes() pluginProcesses {
  return pluginProcesses{
    run: func(command *exec.Cmd) error {
      hosts.direct++
      _, err := io.WriteString(command.Stdout, `["direct"]`)
      return err
    },
    start: hosts.start,
  }
}

func (hosts *authoredResidents) start(command *exec.Cmd) (*residentProcess, error) {
  hosts.starts = append(hosts.starts, command)
  if hosts.refused != nil {
    return nil, hosts.refused
  }
  requests, stdin := io.Pipe()
  stdout, replies := io.Pipe()
  var process sync.WaitGroup
  process.Go(func() {
    defer requests.Close()
    defer replies.Close()
    reader := bufio.NewReader(requests)
    for {
      line, err := reader.ReadString('\n')
      if err != nil {
        return
      }
      hosts.requests = append(hosts.requests, strings.TrimSuffix(line, "\n"))
      reply, ends := hosts.answer(line)
      if _, err := io.WriteString(replies, reply); err != nil || ends {
        return
      }
    }
  })
  return &residentProcess{stdin: stdin, stdout: stdout, retire: func() {
    // The pipes are the source's to close; a descriptor it leaves open is
    // leaked once per restarted host.
    if _, err := stdin.Write(nil); !errors.Is(err, io.ErrClosedPipe) {
      hosts.leaked = append(hosts.leaked, "stdin")
    }
    if _, err := stdout.Read(nil); !errors.Is(err, io.ErrClosedPipe) {
      hosts.leaked = append(hosts.leaked, "stdout")
    }
    _, _ = stdin.Close(), stdout.Close()
    process.Wait()
    hosts.retired++
  }}, nil
}
