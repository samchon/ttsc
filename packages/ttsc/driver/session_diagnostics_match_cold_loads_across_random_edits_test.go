package driver

import (
  "context"
  "fmt"
  "maps"
  "math/rand/v2"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// oracleFile is one file of the random-edit project with the texts it can hold.
type oracleFile struct {
  name     string
  variants []string
}

// oracleFiles declare each kind of dependency upstream's invalidation follows,
// and the ones it does not: types behind one and two barrels, const enums,
// module and global augmentations, script globals, namespaces, ambient and
// wildcard modules, JSON, checked JavaScript and circular inference.
var oracleFiles = []oracleFile{
  {"src/provider.ts", []string{
    "export interface Foo {\n  a: string;\n}\n",
    "// Moved.\n\nexport interface Foo {\n  a: string;\n}\n",
    "export interface Foo {\n  a: string;\n  b: number;\n}\n",
    "export interface Foo {\n  a: number;\n}\nexport const extra = 1;\n",
    "export interface Foo {\n  a: string\n",
  }},
  {"src/provider/index.ts", []string{
    "export interface Foo {\n  a: boolean;\n}\n",
    "export interface Foo {\n  a: string;\n}\n",
  }},
  {"src/mid.ts", []string{
    "export * from \"./provider\";\n",
    "// A comment.\nexport * from \"./provider\";\n",
    "export { type Foo } from \"./provider\";\nexport const mid = 1;\n",
    "import \"./shape\";\nexport * from \"./provider\";\n",
  }},
  {"src/outer.ts", []string{
    "export * from \"./mid\";\nexport * from \"./shape\";\n",
    "export * from \"./shape\";\nexport { type Foo } from \"./mid\";\n",
  }},
  {"src/near.ts", []string{
    "import { type Foo } from \"./mid\";\nexport const near: Foo = { a: \"a\" };\n",
    "import { type Foo } from \"./mid\";\nexport const near: Foo = { a: \"a\", b: 1 };\n",
    "export const near = 1;\n",
  }},
  {"src/far.ts", []string{
    "import { type Foo, Level } from \"./outer\";\nexport const far: Foo = { a: 1 };\nexport const low: 1 = Level.Low;\n",
    "import type { Foo } from \"./outer\";\nexport const far = (value: Foo): string => value.a;\n",
    "import type { Added } from \"./outer\";\nexport const far = (value: Added): number => value.added;\n",
  }},
  {"src/shape.ts", []string{
    "export const enum Level { Low = 1 }\n",
    "export const enum Level { Low = 2 }\n",
    "// A comment.\nexport const enum Level { Low = 1 }\n",
  }},
  {"src/globals.ts", []string{
    "var shared: number = 1;\ninterface Shared { size: number }\nnamespace Outer { export type Inner = number }\n",
    "var shared: string = \"1\";\ninterface Shared { size: number }\nnamespace Outer { export type Inner = string }\n",
    "export var shared: number = 1;\n",
  }},
  {"src/augment.ts", []string{
    "import type { Foo } from \"./provider\";\ndeclare global { interface Shared { foo: Foo } }\n",
    "import type { Foo } from \"./provider\";\ndeclare global { interface Shared { foo: Foo; more: string } }\n",
    "export {};\n",
  }},
  {"src/added.ts", []string{
    "import \"./shape\";\ndeclare module \"./shape\" { interface Added { added: number } }\n",
    "import \"./shape\";\ndeclare module \"./shape\" { interface Added { added: string } }\n",
    "import \"./shape\";\n",
  }},
  {"src/reads.ts", []string{
    "import type { Added } from \"./shape\";\nexport const text: string = shared;\nexport const foo = (value: Shared): string => value.foo.a;\nexport const inner: Outer.Inner = 1;\nexport const added = (value: Added): number => value.added;\n",
    "export const size = (value: Shared): number => value.size;\n",
  }},
  {"src/ambient.d.ts", []string{
    "declare module \"virtual\" { export const value: number }\ndeclare module \"*.css\" { const text: string; export default text }\n",
    "declare module \"virtual\" { export const value: string }\ndeclare module \"*.css\" { const text: number; export default text }\n",
  }},
  {"src/uses.ts", []string{
    "import { value } from \"virtual\";\nimport text from \"./main.css\";\nexport const used: number = value;\nexport const css: string = text;\n",
  }},
  {"src/data.json", []string{"{ \"a\": 1 }\n", "{ \"a\": \"1\" }\n"}},
  {"src/parsed.ts", []string{"import data from \"./data.json\";\nexport const parsed: number = data.a;\n"}},
  {"src/left.ts", []string{
    "import { right } from \"./right\";\nexport const left = () => (right ? 1 : 2);\n",
    "import { right } from \"./right\";\nexport const left = (): string => String(right);\n",
  }},
  {"src/right.ts", []string{
    "import { left } from \"./left\";\nexport const right = left();\n",
    "import { left } from \"./left\";\nexport const right: number = left();\n",
  }},
  {"src/script.js", []string{
    "/** @type {number} */\nexport const script = 1;\n",
    "/** @type {number} */\nexport const script = \"1\";\n",
    "/** @type {string} */\nexport const script = \"1\";\n",
  }},
  {"src/checked.ts", []string{"import { script } from \"./script\";\nexport const checked: number = script;\n"}},
}

// oracleOptions are the compiler options a seed runs under. Each one changes
// what upstream compares or how far it walks. Without allowJs, script.js is an
// untyped module outside the Program.
var oracleOptions = []string{
  `"module":"esnext","moduleResolution":"bundler","allowJs":true,"checkJs":true`,
  `"module":"esnext","moduleResolution":"bundler","isolatedModules":true`,
  `"module":"esnext","moduleResolution":"bundler","allowJs":true,"checkJs":true,"declaration":true,"stripInternal":true`,
  `"module":"nodenext"`,
}

// oracleLibrary declares the global types a checker requires and the one global
// the variants use. The default libraries would be nearly all of the
// declarations each of the many loads below binds and merges.
const oracleLibrary = `interface Array<T> { length: number; [index: number]: T }
interface Boolean {}
interface Function {}
interface CallableFunction extends Function {}
interface NewableFunction extends Function {}
interface IArguments {}
interface Number {}
interface Object {}
interface RegExp {}
interface String {}
declare var String: { (value?: any): string };
`

// oracleSeeds are the histories this test replays, three under each option set.
// Each opens with its share of oracleFiles, so that every file is edited and
// deleted whatever the random steps choose.
var oracleSeeds = []uint64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}

// oracleKinds are the steps the seeds must cover: a new text in place and a
// deletion for each file, a file that appears, both option changes, a restart
// from build information, and a generation nobody asks about.
func oracleKinds() []string {
  kinds := []string{"create", "strict", "module type", "restart", "unasked"}
  for _, file := range oracleFiles {
    kinds = append(kinds, "delete "+file.name)
    if len(file.variants) > 1 {
      kinds = append(kinds, "edit "+file.name)
    }
  }
  return kinds
}

// TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits verifies a resident
// host's incremental diagnostics equal a cold load's after every answer of a
// seeded random history (#2011, #2222, #2223).
//
// Reuse follows upstream's invalidation, which misses a file whose text stayed
// while the modules it names moved. No list of cases covers how such changes
// combine, so the histories mix edits in place, created and deleted files,
// option changes and state restored from build information, and leave some
// generations without a question.
//
//  1. Load a project whose files declare each kind of dependency.
//  2. For each seed, edit and delete its share of the files, then take random
//     steps: edit files in place, or create, delete or reconfigure and load a
//     Program that borrows from the last one or starts from its build
//     information.
//  3. After most steps require the report, with its related locations, to equal
//     a cold load's. A failure prints the seed and the history.
//  4. Require the histories to have reused most results and to have taken every
//     kind of step.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.ApplyAll generations, LendFrom loads and restored build information answer Program.Diagnostics, compared with cold LoadProgram output including raw related locations and current SourceFiles.
// @evidence contracts/testing.md#independent-expectations The cold load of the same files is the oracle. Cold loads share parsed files only with each other, and the variants only choose inputs.
// @evidence contracts/testing.md#distinguishing-cases Signature and body edits, barrels whose target appears, moves or disappears, global and module augmentation, ambient modules, JSON, JavaScript, circular inference, syntax errors, option changes and unasked generations combine under four option sets, and oracleKinds fails a seed list that leaves one out. The bound on checked files catches a session that stops reusing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory disk; no native binary starts.
func TestSessionDiagnosticsMatchColdLoadsAcrossRandomEdits(t *testing.T) {
  const steps = 21
  oracles := make([]*sessionOracle, len(oracleSeeds))
  // The histories share nothing: each has its own disk and session. The group
  // ends once all of them have.
  t.Run("histories", func(t *testing.T) {
    for index, seed := range oracleSeeds {
      t.Run(fmt.Sprintf("seed %d", seed), func(t *testing.T) {
        t.Parallel()
        oracle := newSessionOracle(t, seed)
        for file := index; file < len(oracleFiles); file += len(oracleSeeds) {
          oracle.open(oracleFiles[file])
        }
        for range steps {
          oracle.step()
        }
        oracle.ask()
        oracles[index] = oracle
        _ = oracle.session.Close()
      })
    }
  })
  if t.Failed() {
    return
  }
  checked, held, kinds := 0, 0, map[string]bool{}
  for _, oracle := range oracles {
    checked, held = checked+oracle.checked, held+oracle.held
    maps.Copy(kinds, oracle.kinds)
  }
  if checked*2 > held {
    t.Errorf("the sessions checked %d of the %d files their answers cover", checked, held)
  }
  for _, kind := range oracleKinds() {
    if !kinds[kind] {
      t.Errorf("no history takes the step %q", kind)
    }
  }
}

// sessionOracle is one seed's project and resident session.
type sessionOracle struct {
  t       *testing.T
  root    string
  write   func(name, text string) string
  random  *rand.Rand
  seed    uint64
  history []string
  present map[string]bool
  strict  bool
  esm     bool
  session *Session
  // asked is false while the generation has no answer.
  asked         bool
  checked, held int
  // kinds holds the oracleKinds this history took.
  kinds map[string]bool
}

func newSessionOracle(t *testing.T, seed uint64) *sessionOracle {
  t.Helper()
  root := newMemoryProject(t)
  o := &sessionOracle{
    t: t, root: root, write: residentFixtureWriter(t, root), seed: seed,
    random: rand.New(rand.NewPCG(seed, seed)), present: map[string]bool{}, kinds: map[string]bool{}, strict: true, esm: true,
  }
  o.configure()
  for _, file := range oracleFiles {
    // The directory module is what the barrel resolves to without provider.ts.
    if file.name != "src/provider/index.ts" {
      o.write(file.name, file.variants[0])
      o.present[file.name] = true
    }
  }
  o.write("lib/library.d.ts", oracleLibrary)
  o.session = newIncrementalSession(t, root)
  // A library without a required global would end every report before the check.
  // Under nodenext an import without an extension is the first error (2835).
  if report := o.session.Program().Diagnostics(); !containsCode(report, 2322) && !containsCode(report, 2835) {
    t.Fatal("the project reports no type error")
  }
  o.ask()
  return o
}

// configure writes the project's options and its manifest.
func (o *sessionOracle) configure() {
  options := oracleOptions[o.seed%uint64(len(oracleOptions))]
  o.write("tsconfig.json", fmt.Sprintf(`{"compilerOptions":{"strict":%v,"noEmit":true,"types":[],"noLib":true,"resolveJsonModule":true,%s},"include":["src","lib"]}`, o.strict, options))
  kind := "commonjs"
  if o.esm {
    kind = "module"
  }
  o.write("package.json", fmt.Sprintf(`{"name":"oracle","type":%q}`, kind))
}

func (o *sessionOracle) note(format string, values ...any) {
  o.history = append(o.history, fmt.Sprintf(format, values...))
}

// open edits file in place and deletes it, asking for each generation. A file
// the project starts without is created first.
func (o *sessionOracle) open(file oracleFile) {
  if !o.present[file.name] {
    o.toggle(file)
    o.reload()
    o.ask()
  }
  if len(file.variants) > 1 {
    o.apply(o.rewrite(file, 1))
    o.ask()
  }
  o.toggle(file)
  o.reload()
  o.ask()
}

// step moves the project once and asks for most of the generations.
func (o *sessionOracle) step() {
  switch roll := o.random.IntN(10); {
  case roll < 6:
    o.edit()
  case roll < 9:
    o.relocate()
    o.reload()
  default:
    o.restart()
  }
  if o.random.IntN(4) != 0 {
    o.ask()
  } else {
    o.kinds["unasked"] = true
  }
}

// edit gives one to three present files new texts in one batch.
func (o *sessionOracle) edit() {
  var edits []SessionEdit
  for range 1 + o.random.IntN(3) {
    file := oracleFiles[o.random.IntN(len(oracleFiles))]
    if !o.present[file.name] {
      continue
    }
    edits = append(edits, o.rewrite(file, o.random.IntN(len(file.variants)))...)
  }
  o.apply(edits)
}

// rewrite gives file a text and returns the edit a session that holds it takes.
func (o *sessionOracle) rewrite(file oracleFile, variant int) []SessionEdit {
  o.note("%s#%d", file.name, variant)
  path := o.write(file.name, file.variants[variant])
  if !o.session.Contains(path) {
    return nil
  }
  o.kinds["edit "+file.name] = true
  return []SessionEdit{{Path: path, Content: file.variants[variant]}}
}

// apply advances the session by one batch.
func (o *sessionOracle) apply(edits []SessionEdit) {
  if len(edits) == 0 {
    return
  }
  o.session.ApplyAll(edits)
  o.asked = false
  // A lookup that ran a linked hook would withdraw reuse for good.
  if !o.session.Program().IncrementalDiagnostics() {
    o.fail("the session left the incremental path")
  }
}

// relocate creates or deletes a file, or changes an option or the manifest.
func (o *sessionOracle) relocate() {
  switch o.random.IntN(8) {
  case 0:
    o.strict = !o.strict
    o.kinds["strict"] = true
    o.note("strict=%v", o.strict)
    o.configure()
  case 1:
    o.esm = !o.esm
    o.kinds["module type"] = true
    o.note("esm=%v", o.esm)
    o.configure()
  default:
    o.toggle(oracleFiles[o.random.IntN(len(oracleFiles))])
  }
}

// toggle deletes a present file and creates an absent one.
func (o *sessionOracle) toggle(file oracleFile) {
  if o.present[file.name] {
    o.note("-%s", file.name)
    o.kinds["delete "+file.name] = true
    memoryDisk(o.root).remove(o.root + "/" + file.name)
  } else {
    variant := o.random.IntN(len(file.variants))
    o.note("+%s#%d", file.name, variant)
    o.kinds["create"] = true
    o.write(file.name, file.variants[variant])
  }
  o.present[file.name] = !o.present[file.name]
}

// reload replaces the session as a resident host does after such a change.
func (o *sessionOracle) reload() {
  previous := o.session
  o.session = openResidentSession(o.t, o.root, LoadProgramOptions{
    ForceNoEmit: true, IncrementalDiagnostics: true, LendFrom: previous.Program(),
  })
  _ = previous.Close()
  o.asked = false
  o.note("reload")
}

// restart moves the project and answers from a new process's point of view: no
// Program survives, only the build information of the last answer.
func (o *sessionOracle) restart() {
  if !o.asked {
    o.ask()
  }
  state := &o.session.Program().incremental
  anchor := o.root + "/.oracle.tsbuildinfo"
  information, err := state.WriteBuildInfo(context.Background(), anchor)
  if err != nil {
    o.fail("build information: %v", err)
  }
  for range 1 + o.random.IntN(2) {
    if o.random.IntN(2) == 0 {
      o.relocate()
      continue
    }
    file := oracleFiles[o.random.IntN(len(oracleFiles))]
    if o.present[file.name] {
      variant := o.random.IntN(len(file.variants))
      o.note("%s#%d", file.name, variant)
      o.write(file.name, file.variants[variant])
    }
  }
  _ = o.session.Close()
  o.session = newIncrementalSession(o.t, o.root)
  program := o.session.Program()
  restored := shimcompiler.ResidentDiagnostics{}
  if restored.LoadBuildInfo(program.ParsedConfig, program.TSProgram.Host(), anchor, information) {
    program.incremental = restored
  }
  o.asked = false
  o.note("restart")
  o.kinds["restart"] = true
}

// ask compares the generation's report with a cold load's.
func (o *sessionOracle) ask() {
  o.t.Helper()
  program := o.session.Program()
  report := program.Diagnostics()
  o.asked = true
  o.checked += program.CheckedFiles()
  o.held += len(program.TSProgram.SourceFiles())
  if difference := differenceFromCold(o.t, o.root, program, report); difference != "" {
    o.fail("%s", difference)
  }
}

func (o *sessionOracle) fail(format string, values ...any) {
  o.t.Helper()
  o.t.Fatalf("after %s\n%s", strings.Join(o.history, " "), fmt.Sprintf(format, values...))
}
