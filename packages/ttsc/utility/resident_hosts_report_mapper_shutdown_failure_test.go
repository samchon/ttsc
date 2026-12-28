package utility

import (
  "bytes"
  "errors"
  "io"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// refusingMapper fails delivery of the closeProject RPC. Its transport still
// closes normally so the test can count how many times it was released.
type refusingMapper struct {
  io.ReadWriteCloser
  closes atomic.Int32
}

func (m *refusingMapper) Write(data []byte) (int, error) {
  if bytes.Contains(data, []byte(`"closeProject"`)) {
    return 0, errors.New("mapper refused closeProject")
  }
  return m.ReadWriteCloser.Write(data)
}

func (m *refusingMapper) Close() error {
  m.closes.Add(1)
  return m.ReadWriteCloser.Close()
}

// TestResidentHostsReportMapperShutdownFailure verifies that a mapper failure
// reaches the request that retires its Program (#3564).
//
//  1. Compile an import through an in-process mapper that can refuse shutdown.
//  2. Refuse the second generation of each transform and inspect the retained
//     answer, then retry with a working mapper.
//  3. Fail retirement on an ordinary watch cycle and a mutating plugin check,
//     which also panics once.
//  4. Count the released connections after the hosts have closed.
//
// @evidence contracts/testing.md#behavioral-verification Real resident handlers load a mapped SQL import and encounter a write error on the compiler's closeProject call. The unit reads their answers and retained state.
// @evidence contracts/testing.md#independent-expectations The transport supplies a fixed error. A rejected update must leave the first text and observation flag intact. Each failed connection has one owner.
// @evidence contracts/testing.md#distinguishing-cases A watch keeps its mapper until invalidation. A mutating check closes immediately. Both transform protocols must preserve their prior generation and admit a retry.
// @evidence contracts/testing.md#execution-ownership This Go unit owns a temporary project, local plugin values and in-process connections. Each subtest closes its host before the final connection count.
func TestResidentHostsReportMapperShutdownFailure(t *testing.T) {
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{
    "compilerOptions":{"lib":["es5"],"types":[],"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","target":"es2020","outDir":"dist"},
    "files":["index.ts"],"contentMappers":[{"package":"sql-mapper","extensions":[".sql"]}]
  }`)
  writeCheckServeFile(t, filepath.Join(root, "node_modules", "sql-mapper", "package.json"),
    `{"name":"sql-mapper","version":"1.0.0","typescript":{"contentMapper":{"exec":["mapper"]}}}`)
  writeCheckServeFile(t, filepath.Join(root, "query.sql"), "name\n")
  const source = "import { query } from './query.sql';\nexport const value: string = query.name;\n"
  writeCheckServeFile(t, filepath.Join(root, "index.ts"), source)
  args := []string{"--cwd", root, "--tsgo-args", `["--runExternalCode"]`}
  log := contentmapper.Serve(contentmapper.Mapper{Transform: func(_, content string) string {
    return contentmapper.Query(content, "string")
  }})
  refuse := func(command []string, directory string, stderr io.Writer) (io.ReadWriteCloser, error) {
    conn, err := log.Start(command, directory, stderr)
    if err != nil {
      return nil, err
    }
    mapper := &refusingMapper{ReadWriteCloser: conn}
    t.Cleanup(func() {
      if got := mapper.closes.Load(); got != 1 {
        t.Errorf("closed a refusing mapper %d times, want once", got)
      }
    })
    return mapper, nil
  }
  options := func(t *testing.T, command string, stderr io.Writer, probe *serveObservationProbe) hostOptions {
    t.Helper()
    argv := args
    if probe != nil {
      argv = append(argv, "--plugins-json", `[{"name":"probe","stage":"transform"}]`)
    }
    opts, ok := parseHostOptions(command, argv, nil, stderr)
    if !ok {
      t.Fatal("host options rejected")
    }
    if probe != nil {
      opts.linked = []any{probe}
    }
    opts.noEmit = command == "check-serve"
    return opts
  }
  t.Run("serve", func(t *testing.T) {
    var stderr bytes.Buffer
    probe := &serveObservationProbe{}
    opts := options(t, "serve", &stderr, probe)
    overlay := driver.NewOverlayFS(driver.DefaultFS())
    opts.fs, opts.startContentMapper, opts.incrementalDiagnostics = overlay, log.Start, true
    opts.observationsIncomplete = new(bool)
    state := &serveState{opts: opts, overlay: overlay}
    defer state.close()
    if !state.build() {
      t.Fatalf("initial build: %s", stderr.String())
    }
    key := apiOutputKey(opts.cwd, resolveServePath(opts.cwd, "index.ts"))
    before, found := state.printed(key)
    if !found || !strings.Contains(before, "query.name") {
      t.Fatalf("first output: %q", before)
    }
    previous := state.lender
    probe.incomplete = true
    state.opts.startContentMapper = refuse
    edit := []serveFileEdit{{File: "index.ts", Content: source + "export const added = 2;\n"}}
    failed := state.update(edit)
    if failed.Updated || !strings.Contains(stderr.String(), "mapper refused closeProject") {
      t.Fatalf("serve accepted failed mapper shutdown: %+v %q", failed, stderr.String())
    }
    if _, held := overlay.Get(resolveServePath(opts.cwd, "index.ts")); held || state.lender != previous ||
      failed.ObservationsComplete != nil || state.cache[key] != before {
      t.Fatal("rejected update replaced committed state")
    }
    state.opts.startContentMapper = log.Start
    if retried := state.update(edit); !retried.Updated || retried.ObservationsComplete == nil || *retried.ObservationsComplete {
      t.Fatalf("retry: %+v %q", retried, stderr.String())
    }
  })
  t.Run("transform-serve", func(t *testing.T) {
    state := &transformServeState{startContentMapper: log.Start}
    defer state.close()
    ask := func(nonce string) (transformServeAnswer, string) {
      return askTransformServe(t, state, transformServeRequest{Nonce: nonce, Args: args})
    }
    first, stderr := ask("first")
    previous := state.committed[""]
    if first.Status != 0 || first.Generation == "" || previous == nil {
      t.Fatalf("first transform: %+v %q", first, stderr)
    }
    state.startContentMapper = refuse
    failed, stderr := ask("fail")
    if failed.Status != 3 || failed.Generation != "" || !strings.Contains(stderr, "mapper refused closeProject") ||
      state.committed[""] != previous || state.sessions[""].id != first.Generation {
      t.Fatalf("transform-serve replaced its lender on failed mapper shutdown: %+v %q", failed, stderr)
    }
    // A Program whose trees a hook may change is closed at once.
    state.linked = []any{&serveObservationProbe{}}
    unlent, stderr := askTransformServe(t, state, transformServeRequest{
      Nonce: "unlent", Args: append(args[:len(args):len(args)], "--plugins-json", `[{"name":"probe","stage":"transform"}]`),
    })
    if unlent.Status != 3 || unlent.Generation != "" || !strings.Contains(stderr, "mapper refused closeProject") || state.committed[""] != previous {
      t.Fatalf("transform-serve ignored a failed mapper shutdown of a Program it cannot keep: %+v %q", unlent, stderr)
    }
    state.linked = nil
    state.startContentMapper = log.Start
    if retry, stderr := ask("retry"); retry.Status != 0 || retry.Generation == "" || retry.Generation == first.Generation {
      t.Fatalf("retry: %+v %q", retry, stderr)
    }
  })
  for _, command := range []string{"check-serve", "build-serve"} {
    t.Run(command, func(t *testing.T) {
      base := options(t, command, nil, nil)
      base.startContentMapper = refuse
      state := &checkServeState{command: command, base: base}
      defer state.close()
      if first := serveCheckLine(t, state, checkServeRequest{}); first.Status != 0 || state.session == nil {
        t.Fatalf("first cycle: %+v", first)
      }
      previous := state.session
      state.base.startContentMapper = log.Start
      failed := serveCheckLine(t, state, checkServeRequest{Invalidate: true, ProgramFilesHeld: true})
      if failed.Status != 3 || !strings.Contains(failed.Stderr, "mapper refused closeProject") ||
        state.session != nil || state.retired != previous || failed.Telemetry.ProgramLoads != 1 ||
        failed.ProgramFiles == nil || len(failed.ProgramFiles) != 0 || failed.ProgramFilesUnchanged {
        t.Fatalf("watch ignored failed mapper retirement: %+v", failed)
      }
      if retry := serveCheckLine(t, state, checkServeRequest{}); retry.Status != 0 || retry.Telemetry.ProgramLoads != 2 || state.retired != nil {
        t.Fatalf("retry: %+v", retry)
      }
    })
  }
  t.Run("mutating check", func(t *testing.T) {
    probe := &serveObservationProbe{}
    base := options(t, "check-serve", nil, probe)
    base.startContentMapper = refuse
    state := &checkServeState{command: "check-serve", base: base}
    defer state.close()
    failed := serveCheckLine(t, state, checkServeRequest{})
    if failed.Status != 3 || !strings.Contains(failed.Stderr, "mapper refused closeProject") || state.session != nil {
      t.Fatalf("mutating check ignored failed mapper shutdown: %+v", failed)
    }
    probe.failure = errors.New("mutating probe failed")
    both := serveCheckLine(t, state, checkServeRequest{})
    if both.Status != 2 || !strings.Contains(both.Stderr, "mutating probe failed") || !strings.Contains(both.Stderr, "mapper refused closeProject") {
      t.Fatalf("lost the plugin or mapper failure: %+v", both)
    }
    probe.failure, probe.panics = nil, true
    broken := serveCheckLine(t, state, checkServeRequest{})
    if broken.Status != 2 || !strings.HasPrefix(broken.Stderr, "ttsc utility check-serve: request panicked: probe\n") ||
      !strings.Contains(broken.Stderr, "mapper refused closeProject") || broken.TypeScriptDiagnosticsReported {
      t.Fatalf("lost the panic or the mapper failure: %+v", broken)
    }
    probe.panics = false
    state.base.startContentMapper = log.Start
    if retry := serveCheckLine(t, state, checkServeRequest{}); retry.Status != 0 || retry.Telemetry.ProgramLoads != 4 {
      t.Fatalf("retry: %+v", retry)
    }
  })
}
