package utility

import (
  "bytes"
  "encoding/json"
  "io"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestResidentHostsStopTheContentMappersOfAKeptProgram verifies a resident
// host that keeps a generation's Program to lend its parsed files stops that
// Program's content mappers once the generation is answered.
//
// A one-shot `transform` closes its Program before it exits, so each mapper
// project it opened is closed and its mapper processes stop. The resident
// transform-serve and serve hosts kept the whole Program for the next load,
// mappers included, although lending never takes a mapped file and every load
// opens its own mapper project: the mappers of the last generation stayed open
// until the host ended, up to five idle minutes after its consumer had reset.
//
//  1. Answer two transform-serve generations of a project whose query.sql only
//     its content mapper turns into TypeScript, the second after an edit.
//  2. After each answer require every mapper project opened so far to be
//     closed, and the generation's Program to stay kept for lending.
//  3. Build and rebuild the same project in a serve host and require the same.
//  4. Check it in a check-serve host, then break its config: the Program kept for
//     the repair has no open mapper project.
//
// @evidence contracts/testing.md#behavioral-verification The real transform-serve request handler and serve rebuild load the project through a mapper speaking the compiler's protocol; its request log is read after each answer, and the kept Program is read from the host state.
// @evidence contracts/testing.md#independent-expectations A one-shot run closes every project it opens before it exits, so the oracle is that the mapper has received one closeProject per openProject when an answer is out; a successful status needs the mapper, because index.ts reads a column only the mapped text declares.
// @evidence contracts/testing.md#distinguishing-cases The first generation separates a kept Program whose mappers stopped from one that kept them; the edited second generation separates a host whose next load reopened mappers from one that reused stopped ones, and the kept Program separates releasing mappers from dropping the lender.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project built only on the TypeScript 7.1 target, which alone has content mappers; it answers for the mapper in process and closes both host states.
func TestResidentHostsStopTheContentMappersOfAKeptProgram(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) {
    t.Helper()
    writeCheckServeFile(t, filepath.Join(root, name), text)
  }
  write("tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "esnext", "moduleResolution": "bundler", "target": "es2020", "strict": true },
  "files": ["index.ts"],
  "contentMappers": [{ "package": "sql-mapper", "extensions": [".sql"] }]
}
`)
  write("index.ts", "import { query } from \"./query.sql\";\nexport const value: string = query.name;\n")
  write("query.sql", "name\n")
  write("node_modules/sql-mapper/package.json", `{
  "name": "sql-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["mapper"] } }
}
`)
  serveMapper := func() *contentmapper.Log {
    return contentmapper.Serve(contentmapper.Mapper{Transform: func(_, content string) string {
      return contentmapper.Query(content, "string")
    }})
  }
  log := serveMapper()
  args := []string{"--cwd", root, "--tsconfig", "tsconfig.json", "--tsgo-args", `["--runExternalCode"]`}
  requireClosed := func(label string, opened int) {
    t.Helper()
    if log.Count("openProject") != opened || log.Count("closeProject") != opened {
      t.Fatalf("%s: %d mapper projects opened and %d closed before the answer, want %d of each: %s", label, log.Count("openProject"), log.Count("closeProject"), opened, log.Methods())
    }
  }

  state := &transformServeState{startContentMapper: log.Start}
  defer state.close()
  for index, label := range []string{"transform-serve initial", "transform-serve edit"} {
    if index == 1 {
      write("index.ts", "import { query } from \"./query.sql\";\nexport const value: string = query.name + \"!\";\n")
    }
    response, stderr := askTransformServe(t, state, transformServeRequest{Nonce: "n" + label, Args: args})
    if response.Status != 0 {
      t.Fatalf("%s: response %q %q", label, response.Stdout, stderr)
    }
    requireClosed(label, index+1)
    if state.committed[""] == nil {
      t.Fatalf("%s: the host kept no Program to lend", label)
    }
  }
  state.close()

  log = serveMapper()
  opts, ok := parseHostOptions("serve", args, io.Discard, io.Discard)
  if !ok {
    t.Fatal("serve options were refused")
  }
  overlay := driver.NewOverlayFS(driver.DefaultFS())
  opts.fs, opts.startContentMapper = overlay, log.Start
  serve := &serveState{opts: opts, overlay: overlay}
  defer serve.close()
  if !serve.build() {
    t.Fatal("serve initial: the build failed")
  }
  requireClosed("serve initial", 1)
  var out bytes.Buffer
  update := `{"update":"index.ts","content":"import { query } from \"./query.sql\";\nexport const value: string = query.name + \"?\";\n"}`
  if err := serve.handle(update, json.NewEncoder(&out)); err != nil || !strings.Contains(out.String(), `"updated":true`) {
    t.Fatalf("serve edit: %q: %v", out.String(), err)
  }
  requireClosed("serve edit", 2)
  if serve.lender == nil {
    t.Fatal("serve edit: the host kept no Program to lend")
  }

  // A check host keeps its mappers with its Program, which follows edits. The
  // Program it drops for a load that fails waits for the repair without them.
  log = serveMapper()
  base, ok := parseHostOptions("check-serve", args, nil, nil)
  if !ok {
    t.Fatal("check-serve options were refused")
  }
  base.noEmit, base.startContentMapper = true, log.Start
  check := &checkServeState{command: "check-serve", base: base}
  defer check.close()
  if first := serveCheckLine(t, check, checkServeRequest{}); first.Status != 0 || log.Count("openProject") != 1 || log.Count("closeProject") != 0 {
    t.Fatalf("check-serve initial: %+v: %s", first, log.Methods())
  }
  write("tsconfig.json", "{")
  if failed := serveCheckLine(t, check, checkServeRequest{Invalidate: true}); failed.Status != 2 || check.retired == nil {
    t.Fatalf("check-serve failure: %+v, a Program kept to lend: %t", failed, check.retired != nil)
  }
  requireClosed("check-serve failure", 1)
}
