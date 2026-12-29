package utility

import (
  "encoding/base64"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestPreambleMapsWaitForTheirCarriers verifies in which order the final writer
// publishes an output and its external map.
//
// The compiler writes a map first and a plugin emit writes it last. A map that
// is written before its carrier was judged describes a text without the inserted
// preamble.
//
//  1. Write a script's map, and require no file and an unfinished emit.
//     Write the script, and require both with the map moved by one line.
//  2. Write a declaration and then its map, and require the same.
//  3. Write a script that carries its map inline, and require that map moved.
//  4. Write a JSON output, which can hold no comment, and require its own text.
//  5. Write broken maps after their script, inline and before their script, and
//     require an error that names the map.
//
// @evidence contracts/testing.md#behavioral-verification The production writer pairs the outputs the compiler names for a loaded project and writes them.
// @evidence contracts/testing.md#independent-expectations The preamble has one line, so each authored map moves by one generated line.
// @evidence contracts/testing.md#distinguishing-cases A map before its carrier waits, one after it does not, and one without a carrier fails the emit.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one small temporary project.
func TestPreambleMapsWaitForTheirCarriers(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"types":[],"sourceMap":true,"declaration":true,"declarationMap":true,"rootDir":".","outDir":"dist"},"files":["main.ts"]}`)
  writeCheckServeFile(t, filepath.Join(root, "main.ts"), "export const value = 1;\n")
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: &[]driver.PluginEntry{}})
  if err != nil || program == nil {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  program.SourcePreamble = "// banner\n"
  write, finish := makeSourcePreambleWriteFile(program)
  output := func(name string) string { return filepath.Join(root, "dist", name) }
  emit := func(name, text string) {
    t.Helper()
    if err := write(shimtspath.RootedFilePathFromAbsolute(output(name)), text, nil); err != nil {
      t.Fatal(err)
    }
  }
  const mapping = `{"version":3,"mappings":"AAAA"}`
  written := func(carrier string) {
    t.Helper()
    text, err := os.ReadFile(output(carrier))
    if err != nil || string(text) != "// banner\nbody\n" {
      t.Errorf("%s holds %q, %v", carrier, text, err)
    }
    text, err = os.ReadFile(output(carrier + ".map"))
    if err != nil || !strings.Contains(string(text), `"mappings":";AAAA"`) {
      t.Errorf("the map of %s holds %q, %v", carrier, text, err)
    }
  }

  emit("main.js.map", mapping)
  if _, err := os.Stat(output("main.js.map")); !os.IsNotExist(err) {
    t.Errorf("a map was written before its carrier: %v", err)
  }
  if err := finish(); err == nil || !strings.Contains(err.Error(), "1 source maps have no emitted carrier") {
    t.Errorf("an emit without the carrier finished with %v", err)
  }
  emit("main.js", "body\n")
  written("main.js")
  emit("main.d.ts", "body\n")
  emit("main.d.ts.map", mapping)
  written("main.d.ts")
  if err := finish(); err != nil {
    t.Errorf("a complete emit finished with %v", err)
  }

  trailer := func(mappings string) string {
    return "body\n" + preambleInlineMarker + base64.StdEncoding.EncodeToString([]byte(`{"mappings":"`+mappings+`","version":3}`)) + "\n"
  }
  emit("main.js", trailer("AAAA"))
  if text, err := os.ReadFile(output("main.js")); err != nil || string(text) != "// banner\n"+trailer(";AAAA") {
    t.Errorf("a script with an inline map holds %q, %v", text, err)
  }
  emit("data.json", "{}\n")
  if text, err := os.ReadFile(output("data.json")); err != nil || string(text) != "{}\n" {
    t.Errorf("a JSON output holds %q, %v", text, err)
  }

  // The last script moved by one line, so its map is read and refused.
  refused := func(write shimcompiler.WriteFile, name, text, reason string) {
    t.Helper()
    if err := write(shimtspath.RootedFilePathFromAbsolute(output(name)), text, nil); err == nil || !strings.Contains(err.Error(), reason+" ") {
      t.Errorf("%s with a broken map: %v, want %q", name, err, reason)
    }
  }
  refused(write, "main.js.map", "{", "generated source map")
  refused(write, "main.js", "body\n"+preambleInlineMarker+"!\n", "generated inline source map")
  late, _ := makeSourcePreambleWriteFile(program)
  if err := late(shimtspath.RootedFilePathFromAbsolute(output("main.js.map")), "{", nil); err != nil {
    t.Errorf("a map that waits was refused: %v", err)
  }
  refused(late, "main.js", "body\n", "generated source map")
}
