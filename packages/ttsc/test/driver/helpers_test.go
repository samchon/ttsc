package driver_test

import (
  "maps"
  "os"
  "path/filepath"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  _ "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// readFileForTest returns one fixture artifact as text.
func readFileForTest(t *testing.T, path string) string {
  t.Helper()
  contents, err := os.ReadFile(path)
  if err != nil {
    t.Fatal(err)
  }
  return string(contents)
}

// writeProjectFile materializes one project-shaped fixture file. The tests in
// this package intentionally build real tsconfig projects instead of mocking
// compiler internals, so each scenario owns its whole temporary project tree.
// The calling test then runs beside others, as runBesideOthers states.
func writeProjectFile(t *testing.T, root, name, contents string) {
  t.Helper()
  runBesideOthers(t)
  file := filepath.Join(root, filepath.FromSlash(name))
  if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
}

// utf8BOM is the byte order mark `emitBOM` prepends, the same three bytes
// tsgo's stringutil.AddUTF8ByteOrderMark writes.
const utf8BOM = "\ufeff"

// emittedArtifact is one WriteFile callback invocation: the artifact's text and
// the WriteFileData the emit lane handed the callback alongside it, copied so a
// later write cannot mutate what an earlier one reported. data is nil when the
// lane passed none.
type emittedArtifact struct {
  text string
  data *shimcompiler.WriteFileData
}

// keptSource is a plugin transform that changes nothing. An emit without any
// transform is the compiler's own, so this selects the assembled lane.
func keptSource(_ *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
  return source
}

// emitOnBothLanes loads the project at root once and returns its artifacts by
// base name, as the compiler's emitter and as the plugin lane write them.
func emitOnBothLanes(t *testing.T, root string) (plain, plugin map[string]emittedArtifact) {
  t.Helper()
  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()

  recordTo := func(emitted map[string]emittedArtifact) shimcompiler.WriteFile {
    return func(fileName shimtspath.RootedFilePath, text string, data *shimcompiler.WriteFileData) error {
      artifact := emittedArtifact{text: text}
      if data != nil {
        copied := *data
        artifact.data = &copied
      }
      emitted[filepath.Base(string(fileName))] = artifact
      return nil
    }
  }
  plain, plugin = map[string]emittedArtifact{}, map[string]emittedArtifact{}
  if _, emitDiags, err := prog.EmitAllRaw(recordTo(plain)); err != nil || len(emitDiags) != 0 {
    t.Fatalf("plain emit: diagnostics=%#v err=%v", emitDiags, err)
  }
  if emitDiags, err := prog.EmitWithPluginTransformer(keptSource, recordTo(plugin)); err != nil || len(emitDiags) != 0 {
    t.Fatalf("plugin emit: diagnostics=%#v err=%v", emitDiags, err)
  }
  return plain, plugin
}

// sortedKeys returns a map's keys in a deterministic order for comparison and
// failure messages.
func sortedKeys[V any](m map[string]V) []string {
  return slices.Sorted(maps.Keys(m))
}
