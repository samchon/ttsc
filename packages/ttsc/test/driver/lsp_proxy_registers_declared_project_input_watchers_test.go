package driver_test

import (
  "encoding/json"
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "sync"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// declaredInputs is a source whose project inputs change during the session.
type declaredInputs struct {
  stubSource
  mu       sync.Mutex
  snapshot driver.LSPProjectInputSnapshot
  observer func()
}

func (s *declaredInputs) ProjectInputs() driver.LSPProjectInputSnapshot {
  s.mu.Lock()
  defer s.mu.Unlock()
  return s.snapshot
}

func (s *declaredInputs) SetProjectInputsObserver(observer func()) {
  s.mu.Lock()
  defer s.mu.Unlock()
  s.observer = observer
}

func (s *declaredInputs) declare(snapshot driver.LSPProjectInputSnapshot) {
  s.mu.Lock()
  s.snapshot = snapshot
  observer := s.observer
  s.mu.Unlock()
  observer()
}

// TestLSPProxyRegistersDeclaredProjectInputWatchers verifies that the editor is
// asked to watch exactly the declared inputs for as long as they are declared.
//
// The old registration goes only after the editor took the new one, so no change
// is missed in between. An editor that cannot watch outside its workspace is told
// so once, because a watcher of a part would look like one of all.
//
//  1. Declare a missing file outside the project and a glob inside it, and
//     require both in one registration once the session is initialized.
//  2. Declare another file: a second registration comes first, and then the
//     removal of the first one by its id.
//  3. Declare nothing: the second one is removed. Every answer stays with the
//     proxy, while an answer to the server's own request passes.
//  4. Declare an input to an editor without relative patterns: one notice.
//
// @evidence contracts/testing.md#behavioral-verification The real Proxy.Run sends each request and takes each answer over the streams of the editor.
// @evidence contracts/testing.md#independent-expectations The patterns, their folders and the watch kind 7 are authored, and each removal is compared with the id its registration came with.
// @evidence contracts/testing.md#distinguishing-cases A replacement and an empty declaration both remove a registration, a file and a glob are watched differently, and the same declaration meets an editor with and without the capability.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy over in-memory pipes with an authored source and a clock of its own; nothing is watched and no process starts.
func TestLSPProxyRegistersDeclaredProjectInputWatchers(t *testing.T) {
  // begin starts a session with an editor that does or does not take patterns
  // relative to a folder.
  begin := func(t *testing.T, source *declaredInputs, relative string) *proxyHarness {
    h := newProxyHarness(t, source)
    h.sendEditor([]byte(`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{"workspace":{"didChangeWatchedFiles":{"dynamicRegistration":true,"relativePatternSupport":` + relative + `}}}}}`))
    h.recvUpstream()
    h.sendUpstream([]byte(`{"jsonrpc":"2.0","id":1,"result":{"capabilities":{}}}`))
    h.recvEditor()
    h.sendEditor([]byte(`{"jsonrpc":"2.0","method":"initialized","params":{}}`))
    h.recvUpstream()
    return h
  }

  t.Run("an editor that watches anywhere", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      root, external := t.TempDir(), t.TempDir()
      inputs := func(files, globs []string) driver.LSPProjectInputSnapshot {
        return driver.LSPProjectInputSnapshot{Root: filepath.ToSlash(root), Files: files, Globs: globs}
      }
      source := &declaredInputs{snapshot: inputs(
        []string{filepath.ToSlash(filepath.Join(external, "docs", "missing #1.md"))},
        []string{filepath.ToSlash(filepath.Join(root, "api", "**", "*.json"))},
      )}
      h := begin(t, source, "true")

      type registration struct {
        ID              string `json:"id"`
        Method          string `json:"method"`
        RegisterOptions struct {
          Watchers []struct {
            GlobPattern struct {
              BaseURI string `json:"baseUri"`
              Pattern string `json:"pattern"`
            } `json:"globPattern"`
            Kind int `json:"kind"`
          } `json:"watchers"`
        } `json:"registerOptions"`
      }
      // asked reads one request, accepts it and returns what it registers or
      // removes.
      asked := func(method string) registration {
        t.Helper()
        body := h.recvEditor()
        var request struct {
          ID     json.RawMessage `json:"id"`
          Method string          `json:"method"`
          Params struct {
            Registrations    []registration `json:"registrations"`
            Unregisterations []registration `json:"unregisterations"`
          } `json:"params"`
        }
        if err := json.Unmarshal(body, &request); err != nil {
          t.Fatalf("%v:\n%s", err, body)
        }
        named := append(request.Params.Registrations, request.Params.Unregisterations...)
        if request.Method != method || len(request.ID) == 0 || len(named) != 1 || named[0].Method != "workspace/didChangeWatchedFiles" || named[0].ID == "" {
          t.Fatalf("the editor received:\n%s\nwant one %s", body, method)
        }
        h.sendEditor([]byte(`{"jsonrpc":"2.0","id":` + string(request.ID) + `,"result":null}`))
        return named[0]
      }
      registered := func(want ...string) string {
        t.Helper()
        given := asked("client/registerCapability")
        got := make([]string, 0, len(want))
        for _, watcher := range given.RegisterOptions.Watchers {
          if watcher.Kind != 7 {
            t.Fatalf("%s is watched for the kinds %d, want 7", watcher.GlobPattern.Pattern, watcher.Kind)
          }
          got = append(got, watcher.GlobPattern.BaseURI+" "+watcher.GlobPattern.Pattern)
        }
        slices.Sort(got)
        slices.Sort(want)
        if !reflect.DeepEqual(got, want) {
          t.Fatalf("the editor watches %q, want %q", got, want)
        }
        return given.ID
      }
      removed := func(id string) {
        t.Helper()
        if given := asked("client/unregisterCapability"); given.ID != id {
          t.Fatalf("the registration %q was removed, want %q", given.ID, id)
        }
      }

      first := registered(fileURIForPath(external)+" docs/missing #1.md", fileURIForPath(root)+" api/**/*.json")
      source.declare(inputs([]string{filepath.ToSlash(filepath.Join(external, "docs", "next.md"))}, nil))
      second := registered(fileURIForPath(external) + " docs/next.md")
      if second == first {
        t.Fatalf("both registrations have the id %q", first)
      }
      removed(first)
      source.declare(inputs(nil, nil))
      removed(second)

      const unrelated = `{"jsonrpc":"2.0","id":"ts1","result":null}`
      h.sendEditor([]byte(unrelated))
      if got := string(h.recvUpstream()); got != unrelated {
        t.Fatalf("the server received:\n%s\nwant:\n%s", got, unrelated)
      }
      h.expectNoEditorFrame()
    })
  })

  t.Run("an editor that watches its workspace", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      inputs := func(name string) driver.LSPProjectInputSnapshot {
        return driver.LSPProjectInputSnapshot{Root: "/project", Files: []string{"/docs/" + name}}
      }
      source := &declaredInputs{snapshot: inputs("a.md")}
      h := begin(t, source, "false")
      if notice := string(h.recvEditor()); !strings.Contains(notice, `"window/logMessage"`) || !strings.Contains(notice, "dynamic relative file-pattern") {
        t.Fatalf("the editor received:\n%s\nwant a notice of the missing capability", notice)
      }
      source.declare(inputs("b.md"))
      h.expectNoEditorFrame()
    })
  })
}
