package driver_test

import (
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type linkedPluginProbe struct {
  applied  int
  contexts []driver.PluginContext
  // apply, when set, is what the program hook does besides recording.
  apply func() error
}

func (p *linkedPluginProbe) SourcePreamble(ctx driver.PluginContext) (string, error) {
  p.contexts = append(p.contexts, ctx)
  return "// linked preamble\n", nil
}

func (p *linkedPluginProbe) ApplyProgram(_ *driver.Program, ctx driver.PluginContext) error {
  p.applied++
  p.contexts = append(p.contexts, ctx)
  if p.apply != nil {
    return p.apply()
  }
  return nil
}

// registeredPreamble is a linked package of this test process.
type registeredPreamble string

func (text registeredPreamble) SourcePreamble(driver.PluginContext) (string, error) {
  return string(text), nil
}

func init() {
  driver.RegisterPlugin(registeredPreamble("// registered first\n"))
  driver.RegisterPlugin(registeredPreamble("// registered second\n"))
}

// TestDriverLinkedPluginsRegistersAndAppliesProgram Verifies that each
// registered package's hooks receive its own manifest entry, and that a build
// keeps the text it read when a hook writes a source file.
//
// A host pairs the packages linked into it with the entries ttsc forwards
// through TTSC_LINKED_PLUGINS_JSON by order, since an entry's name has no
// relation to a package. The first hook also rewrites the source on disk, as a
// code generator does: the pass that runs it must still emit the text its
// diagnostics describe.
//
//  1. Register two probes and load a Program with two manifest entries.
//  2. Emit it, with the first program hook writing new text to the source, then
//     reset its projection, which it does not have, and apply again.
//  3. Require both preambles behind the host's own, one application each, and
//     in every hook the Program's cwd, the tsconfig name and its own entry.
//     Require the first text in the output and the second one on disk.
//  4. Load and emit again without a manifest and require no further hook call.
//     Load once and open a Session once over the plugins that this package's
//     init registered through RegisterPlugin, and require both preambles.
//
// @evidence contracts/testing.md#behavioral-verification The load returns both preambles and EmitAllRaw applies each probe once; every captured context holds cwd, tsconfig and its entry, and the output holds the text the load read. LoadProgram and NewSession serve what RegisterPlugin recorded.
// @evidence contracts/testing.md#independent-expectations The literal manifest, its answers and the two authored source texts establish the expected context fields and output.
// @evidence contracts/testing.md#distinguishing-cases Two entries distinguish pairing by order from handing every hook the first or last entry; a second read of the source after the hooks would emit the second text.
// @evidence contracts/testing.md#execution-ownership The Go test/driver unit invokes linked hooks in process with a temporary Program; it hands the probes to its loads, registers two constant preambles as a linked package would and builds no linked host.
func TestDriverLinkedPluginsRegistersAndAppliesProgram(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"whatever","stage":"transform","config":{"answer":42}},{"name":"other","stage":"transform","config":{"answer":43}}]`)
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": { "lib":["es5"],"skipDefaultLibCheck":true, "module": "commonjs", "target": "es2020", "outDir": "bin" },
  "files": ["index.ts"]
}
`)
  writeProjectFile(t, root, "index.ts", "export const value = 1;\n")
  first := &linkedPluginProbe{apply: func() error {
    return os.WriteFile(filepath.Join(root, "index.ts"), []byte("export const value = 2;\n"), 0o644)
  }}
  second := &linkedPluginProbe{}

  prog, diags, err := loadRegistered(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true, SourcePreamble: "// host preamble\n"}, first, second)
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected diagnostics: %#v", diags)
  }
  defer prog.Close()
  if prog.SourcePreamble != "// host preamble\n// linked preamble\n// linked preamble\n" {
    t.Fatalf("source preamble mismatch: %q", prog.SourcePreamble)
  }

  output := ""
  _, diags, err = prog.EmitAllRaw(func(_ shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    output += text
    return nil
  })
  if err != nil || len(diags) != 0 {
    t.Fatalf("EmitAllRaw: diagnostics=%#v err=%v", diags, err)
  }
  // Hooks that changed the trees in place must not run over them again.
  prog.ResetSourceProjection()
  if err := prog.ApplyLinkedPlugins(); err != nil {
    t.Fatal(err)
  }
  if !strings.Contains(output, "exports.value = 1;") {
    t.Errorf("the emit left the text it had read:\n%s", output)
  }
  if text, err := os.ReadFile(filepath.Join(root, "index.ts")); err != nil || string(text) != "export const value = 2;\n" {
    t.Errorf("the source on disk is %q, %v", text, err)
  }
  for _, probe := range []struct {
    probe  *linkedPluginProbe
    name   string
    answer float64
  }{{first, "whatever", 42}, {second, "other", 43}} {
    if probe.probe.applied != 1 || len(probe.probe.contexts) != 2 {
      t.Fatalf("%s: applied=%d contexts=%#v", probe.name, probe.probe.applied, probe.probe.contexts)
    }
    for _, ctx := range probe.probe.contexts {
      if filepath.ToSlash(ctx.Cwd) != filepath.ToSlash(root) || ctx.Tsconfig != "tsconfig.json" {
        t.Errorf("%s: context paths mismatch: %#v", probe.name, ctx)
      }
      if ctx.Entry.Name != probe.name || ctx.Entry.Config["answer"] != probe.answer {
        t.Errorf("%s: manifest entry mismatch: %#v", probe.name, ctx.Entry)
      }
    }
  }

  loaded, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diags) != 0 {
    t.Fatalf("load over the registry: %v %v", err, diags)
  }
  defer loaded.Close()
  session, diags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil || len(diags) != 0 {
    t.Fatalf("session over the registry: %v %v", err, diags)
  }
  defer session.Close()
  for owner, preamble := range map[string]string{"load": loaded.SourcePreamble, "session": session.Program().SourcePreamble} {
    if preamble != "// registered first\n// registered second\n" {
      t.Errorf("the %s served %q", owner, preamble)
    }
  }

  // Without an entry the linked packages stay idle.
  t.Setenv(driver.LinkedPluginsEnv, "")
  idle, diags, err := loadRegistered(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true}, first, second)
  if err != nil || len(diags) != 0 {
    t.Fatalf("load without a manifest: %v %v", err, diags)
  }
  defer idle.Close()
  if _, err := idle.EmitWithPluginTransformers(nil, func(shimtspath.RootedFilePath, string, *shimcompiler.WriteFileData) error { return nil }); err != nil {
    t.Fatal(err)
  }
  if idle.SourcePreamble != "" || first.applied != 1 || len(first.contexts) != 2 {
    t.Errorf("a package without an entry ran: preamble %q, applied %d, contexts %d", idle.SourcePreamble, first.applied, len(first.contexts))
  }
}
