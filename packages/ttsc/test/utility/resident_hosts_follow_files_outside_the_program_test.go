package ttsc_test

import (
  "bytes"
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
  "unicode/utf16"

  "github.com/samchon/ttsc/packages/ttsc/utility"
)

// residentCheckReply is what one check-serve answer says about the project.
type residentCheckReply struct {
  Status       int      `json:"status"`
  Stdout       string   `json:"stdout"`
  Stderr       string   `json:"stderr"`
  ProgramFiles []string `json:"programFiles"`
}

func residentCheckArgs(root string) []string {
  return []string{"--cwd", root, "--tsconfig", "tsconfig.json"}
}

// coldCheck is the only answer of a check-serve host that has seen no earlier
// state of root.
func coldCheck(t *testing.T, root string) residentCheckReply {
  t.Helper()
  var out bytes.Buffer
  if status := utility.RunCheckServe(strings.NewReader("{}\n"), &out, residentCheckArgs(root)); status != 0 {
    t.Fatalf("check-serve ended with %d", status)
  }
  var reply residentCheckReply
  if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
    t.Fatal(err)
  }
  return reply
}

// startResidentCheck starts a check-serve host over root in this process and
// returns its question. The test's cleanup ends the host.
func startResidentCheck(t *testing.T, root string) func(changed []string) residentCheckReply {
  t.Helper()
  in, requests := io.Pipe()
  answers, out := io.Pipe()
  done := make(chan int, 1)
  go func() {
    done <- utility.RunCheckServe(in, out, residentCheckArgs(root))
    _ = out.Close()
  }()
  t.Cleanup(func() {
    _ = requests.Close()
    if status := <-done; status != 0 {
      t.Errorf("check-serve ended with %d", status)
    }
  })
  encoder, decoder := json.NewEncoder(requests), json.NewDecoder(answers)
  return func(changed []string) residentCheckReply {
    t.Helper()
    if err := encoder.Encode(map[string]any{"changed": changed, "complete": true}); err != nil {
      t.Fatal(err)
    }
    var reply residentCheckReply
    if err := decoder.Decode(&reply); err != nil {
      t.Fatal(err)
    }
    return reply
  }
}

// TestResidentHostsFollowFilesOutsideTheProgram verifies that a resident answer
// equals a one-shot answer after files moved that the Program did not hold, or
// that decide more than their own text.
//
// A watcher reports the files a Program depends on. A module that appears,
// changes or disappears while nothing imports it is reported to nobody, and the
// edit that imports it again names only the importer. The hosts answered that
// edit from the file metadata, texts and observations of their first load
// (samchon/ttsc#2219). A manifest or config that a source imports is a member
// too, and its edit was applied as a source edit (samchon/ttsc#2220). check-serve
// also gave an edited source's raw bytes to the compiler (samchon/ttsc#2221).
//
//  1. Start check-serve, and transform-serve with and without a compilation
//     snapshot, over one project of which `files` names a single source.
//  2. Move the project one step at a time, naming only what a watcher would.
//  3. After each step require check-serve to answer as a new host does, and each
//     transform client's folded envelope to equal a one-shot transform's.
//
// @evidence contracts/testing.md#behavioral-verification The public RunCheckServe and RunTransformServe loops answer real requests over pipes about files on disk; status, diagnostics, Program files, printed text and the whole graph are compared.
// @evidence contracts/testing.md#independent-expectations A host that has seen no earlier state is the oracle for the check and a one-shot RunTransformWithIO for each envelope, so no expected value comes from a resident generation.
// @evidence contracts/testing.md#distinguishing-cases Each step reaches another stale store: a cached absence, a cached presence, an edited text kept after its file left, a package manifest, an imported manifest, an imported config, two encodings, and a failed generation whose Program depends on files the client's answer never named.
// @evidence contracts/testing.md#execution-ownership In-package Go test over a temporary project without default libraries, so a load parses about ten short files. It starts no process.
func TestResidentHostsFollowFilesOutsideTheProgram(t *testing.T) {
  resetLinkedPluginRegistry()
  t.Cleanup(resetLinkedPluginRegistry)

  const (
    main     = "src/main.ts"
    later    = "src/later.ts"
    b        = "src/b.ts"
    manifest = "package.json"
    config   = "tsconfig.json"
    packaged = "node_modules/pkg/package.json"

    importsNothing = "export const seen: number = 1;\n"
    // The directive keeps the missing module from failing the generation, which
    // would withdraw the transform client's answer.
    importsLater    = "// @ts-ignore\nimport { later } from \"./later\";\nexport const seen: number = later;\n"
    importsPackage  = "import { value } from \"pkg\";\nexport const seen: number = value;\n"
    importsManifest = "import manifest from \"../package.json\";\n" +
      "import config from \"../tsconfig.json\";\n" +
      "import { dep } from \"#dep\";\n" +
      "export const seen: number = dep;\n" +
      "export const version: string = manifest.version;\n" +
      "export const files: string[] = config.files;\n" +
      "export function same(value) {\n  return value;\n}\n"
  )
  manifestOf := func(version, dep string) string {
    return `{"name":"app","version":"` + version + `","type":"module","imports":{"#dep":"./src/` + dep + `.ts"}}`
  }
  packageOf := func(entry string) string {
    return `{"name":"pkg","version":"1.0.0","exports":"./` + entry + `.d.ts"}`
  }
  configOf := func(strict string) string {
    return `{"compilerOptions":{"strict":` + strict + `,"noEmit":true,"noLib":true,"skipLibCheck":true,"types":[],"target":"es2022","module":"esnext","moduleResolution":"bundler","resolveJsonModule":true},"files":["globals.d.ts","src/main.ts"]}`
  }
  utf16LittleEndian := func(text string) string {
    encoded := []byte{0xff, 0xfe}
    for _, unit := range utf16.Encode([]rune(text)) {
      encoded = append(encoded, byte(unit), byte(unit>>8))
    }
    return string(encoded)
  }

  root := t.TempDir()
  // A file set to the empty text is deleted.
  apply := func(files map[string]string) {
    t.Helper()
    for name, text := range files {
      if text != "" {
        writeProjectFile(t, root, name, text)
      } else if err := os.Remove(filepath.Join(root, filepath.FromSlash(name))); err != nil {
        t.Fatal(err)
      }
    }
  }
  absolute := func(names []string) []string {
    paths := []string{}
    for _, name := range names {
      paths = append(paths, filepath.Join(root, filepath.FromSlash(name)))
    }
    return paths
  }
  apply(map[string]string{
    "globals.d.ts": "interface Array<T> {\n  length: number;\n  [index: number]: T;\n}\n" +
      "interface Boolean {}\ninterface CallableFunction {}\ninterface Function {}\ninterface IArguments {}\n" +
      "interface NewableFunction {}\ninterface Number {}\ninterface Object {}\ninterface RegExp {}\ninterface String {}\n",
    config:                      configOf("false"),
    manifest:                    manifestOf("1.0.0", "a"),
    packaged:                    packageOf("one"),
    "node_modules/pkg/one.d.ts": "export declare const value: number;\n",
    "node_modules/pkg/two.d.ts": "export declare const value: number;\n",
    "src/a.ts":                  "export const dep: number = 1;\n",
    b:                           "export const dep: number = 2;\n",
    main:                        importsLater,
  })

  check := startResidentCheck(t, root)
  published, plain := startResidentTransform(t, root, ""), startResidentTransform(t, root, "")
  type step struct {
    label string
    files map[string]string
    // changed names what a watcher reports since the last step.
    changed []string
    // certified names what differs from the transform client's last good
    // answer among the files that answer named. Nil means changed.
    certified []string
  }
  for _, next := range []step{
    {label: "a missing module is imported"},
    {label: "the import is dropped", files: map[string]string{main: importsNothing}, changed: []string{main}},
    {label: "the module was created", files: map[string]string{later: "export const later: number = 1;\n", main: importsLater}, changed: []string{main}},
    {label: "the module is edited", files: map[string]string{later: "export const later: number = 2;\n"}, changed: []string{later}},
    {label: "its import is dropped", files: map[string]string{main: importsNothing}, changed: []string{main}},
    {label: "the module was edited unseen", files: map[string]string{later: "import { dep } from \"./a\";\nexport const later: number = dep;\n", main: importsLater}, changed: []string{main}},
    {label: "its import is dropped again", files: map[string]string{main: importsNothing}, changed: []string{main}},
    {label: "the module was deleted", files: map[string]string{later: "", main: importsLater}, changed: []string{main}},
    {label: "a package is imported", files: map[string]string{main: importsPackage}, changed: []string{main}},
    {label: "the package's import is dropped", files: map[string]string{main: importsNothing}, changed: []string{main}},
    {label: "the package's exports moved", files: map[string]string{packaged: packageOf("two"), main: importsPackage}, changed: []string{main}},
    {label: "the manifest and config are imported", files: map[string]string{main: importsManifest}, changed: []string{main}},
    {label: "the manifest's imports move", files: map[string]string{manifest: manifestOf("1.0.0", "b")}, changed: []string{manifest}},
    {label: "the manifest's version changes", files: map[string]string{manifest: manifestOf("2.0.0", "b")}, changed: []string{manifest}},
    {label: "the config turns strict", files: map[string]string{config: configOf("true")}, changed: []string{config}},
    {label: "the config is restored", files: map[string]string{config: configOf("false")}, changed: []string{config}, certified: []string{}},
    {label: "a source is saved as UTF-16", files: map[string]string{b: utf16LittleEndian("export const dep: number = 3; // é\n")}, changed: []string{b}},
    {label: "a marked UTF-8 source has an error", files: map[string]string{b: "\ufeffexport const dep: number = \"four\";\n"}, changed: []string{b}},
    {label: "the error is repaired", files: map[string]string{b: "\ufeffexport const dep: number = 4;\n"}, changed: []string{b}},
    {label: "an imported module has an error", files: map[string]string{later: "export const later: number = \"five\";\n", main: importsLater}, changed: []string{main}},
    {label: "the module is repaired", files: map[string]string{later: "export const later: number = 5;\n"}, changed: []string{later}, certified: []string{main}},
  } {
    apply(next.files)
    resident, cold := check(absolute(next.changed)), coldCheck(t, root)
    if !reflect.DeepEqual(resident, cold) {
      t.Errorf("%s: check-serve answers\n%#v\na new host\n%#v", next.label, resident, cold)
    }
    certified := next.certified
    if certified == nil {
      certified = next.changed
    }
    published.ask(next.label, residentTransformRequest{
      Generation: published.generation, Changed: absolute(certified), Complete: true,
    })
    plain.askWith(next.label, residentTransformRequest{
      Generation: plain.generation, Changed: absolute(certified), Complete: true,
    }, "")
  }
}
