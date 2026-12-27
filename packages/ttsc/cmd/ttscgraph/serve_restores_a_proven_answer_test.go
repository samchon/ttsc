package main

import (
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/residentmemory"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeRestoresAProvenAnswer verifies that a server of an unchanged project
// sends the answer of the one before without loading a Program, and that every
// input that moved makes it load.
//
// Each start used to load, check and extract the whole project again
// (samchon/ttsc#2740).
//
//  1. Serve a project, and serve it again: the second session has no Program and
//     the output has the same bytes.
//  2. Move one input after the other. Nothing is restored until a server has
//     answered for the new state.
//     Damage the file, give a server what no proof names, and put another build in
//     the place of the executable.
//  3. Edit a source behind a restored answer: one shard follows on its base.
//     Edit a source of a loaded session many times. The next server restores the
//     last state, and the file stays in proportion to the answer. A step that
//     another server wrote too is passed over, one that deletes a source takes
//     its shard out, and a torn one does not hide the steps after it.
//  4. Let two servers write under different manifests. The step of one does not
//     follow from the answer of the other.
//
// @evidence contracts/testing.md#behavioral-verification The real request loop loads, answers and stores over a project on disk, and the real restore reads it back. Whether a Program was loaded is read from the session that restored an answer.
// @evidence contracts/testing.md#independent-expectations A build of the same state by a server that stores nothing gives the bytes a restored answer must have. The rows name inputs that change a graph or its proof, so none may restore.
// @evidence contracts/testing.md#distinguishing-cases A source, a root, a linked folder, a config, an extended config, a module candidate, the ignore rules, the executable and the artifact set move alone. A damaged shard, a cut file, both forms of naming a generation, and whole and partial steps are separate.
// @evidence contracts/testing.md#execution-ownership Go unit test: compiler sessions run in this process over a temporary project, and the test answers for Git, so no process starts.
func TestServeRestoresAProvenAnswer(t *testing.T) {
  root := graphSessionFixture(t)
  source := filepath.Join(root, "src", "index.ts")
  config := filepath.Join(root, "tsconfig.json")
  writeGraphFile(t, source, "import { late } from \"late\";\nexport const value = late;\n")
  for _, directory := range []string{".git", "node_modules"} {
    if err := os.Mkdir(filepath.Join(root, directory), 0o755); err != nil {
      t.Fatal(err)
    }
  }

  var ignoring atomic.Bool
  host := sourceServeHost()
  host.executable = "first build"
  host.git = func(arguments []string, input string) ([]byte, error) {
    if ignoring.Load() && slices.Contains(arguments, "check-ignore") {
      return []byte(input), nil
    }
    return nil, nil
  }
  var named *string
  request := func(id int, compact bool) string {
    line, err := json.Marshal(serveRequest{ID: id, GraphSnapshotVersion: graphSnapshotProtocolVersion, Compact: compact, Artifacts: named})
    if err != nil {
      t.Fatal(err)
    }
    return string(line) + "\n"
  }
  serve := func(host serveHost, options driver.LoadProgramOptions, input io.Reader) []byte {
    t.Helper()
    var output bytes.Buffer
    memory := residentmemory.New(func() {}, time.Hour)
    server := command{stdin: input, stdout: &output, stderr: os.Stderr}
    if code := server.serveSnapshotRequests(root, "tsconfig.json", nil, host, options, memory); code != 0 {
      t.Fatalf("the server exited with %d", code)
    }
    return output.Bytes()
  }
  first := func(host serveHost) []byte {
    t.Helper()
    return serve(host, driver.LoadProgramOptions{}, strings.NewReader(request(1, true)))
  }
  // loads tells whether a server that starts now loads a Program. One that
  // restores nothing has no other way to answer, so it is not made to load here.
  loads := func(host serveHost) bool {
    t.Helper()
    answers := openStoredAnswers(root, "tsconfig.json", nil, host, driver.LoadProgramOptions{})
    if answers.restore(named) == nil {
      return true
    }
    session, err := openGraphSession(root, "tsconfig.json", nil, named, host, driver.LoadProgramOptions{}, answers)
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    return session.compiler != nil
  }
  restores := func(stage string) {
    t.Helper()
    if loads(host) {
      t.Errorf("%s: an unchanged project was loaded", stage)
    }
    unstored := host
    unstored.executable = ""
    for _, compact := range []bool{true, false} {
      line := request(1, compact)
      restored := serve(host, driver.LoadProgramOptions{}, strings.NewReader(line))
      if built := serve(unstored, driver.LoadProgramOptions{}, strings.NewReader(line)); !bytes.Equal(restored, built) {
        t.Errorf("%s: the restored answer differs from a built one (compact %v)\n%.2000s\n%.2000s", stage, compact, restored, built)
      }
    }
  }
  // edits performs each edit once the answers before it are given.
  edits := func(count int, edit func(int)) io.Reader {
    inputs := []io.Reader{strings.NewReader(request(1, true))}
    for index := range count {
      inputs = append(inputs, readerFunc(func([]byte) (int, error) {
        edit(index)
        return 0, io.EOF
      }), strings.NewReader(request(index+2, true)))
    }
    return io.MultiReader(inputs...)
  }
  answers := func(output []byte) []serveResponse {
    t.Helper()
    responses := []serveResponse{}
    for decoder := json.NewDecoder(bytes.NewReader(output)); decoder.More(); {
      var response serveResponse
      if err := decoder.Decode(&response); err != nil {
        t.Fatal(err)
      }
      responses = append(responses, response)
    }
    return responses
  }

  // 1. The unchanged project.
  first(host)
  restores("unchanged")
  if !loads(serveHost{git: noGit, producer: host.producer}) {
    t.Error("a host without an executable restored an answer")
  }

  // 2. Each input alone.
  withdrawn, linked := "", filepath.Join(root, "src", "linked")
  for _, row := range []struct {
    name string
    move func()
  }{
    {"a source", func() { writeGraphFile(t, source, "import { late } from \"late\";\nexport const moved = late;\n") }},
    {"a root", func() {
      for _, folder := range []string{"one", "two"} {
        writeGraphFile(t, filepath.Join(root, folder, "added.ts"), "export const added = 1;\n")
      }
      createAuxiliaryDirectoryLink(t, filepath.Join(root, "one"), linked)
    }},
    {"a linked folder", func() {
      if err := os.Remove(linked); err != nil {
        t.Fatal(err)
      }
      createAuxiliaryDirectoryLink(t, filepath.Join(root, "two"), linked)
    }},
    {"a config", func() {
      // The other inputs hold each .json file the compiler read, but not this one.
      writeGraphFile(t, filepath.Join(root, "base.jsonc"), `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2022","module":"commonjs"}}`)
      writeGraphFile(t, config, `{"extends":"./base.jsonc","include":["src"]}`)
    }},
    {"an extended config", func() {
      writeGraphFile(t, filepath.Join(root, "base.jsonc"), `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2021","module":"commonjs"}}`)
    }},
    {"a module candidate", func() {
      writeGraphFile(t, filepath.Join(root, "node_modules", "late", "index.d.ts"), "export declare const late: 1;\n")
    }},
    {"the ignore rules", func() { ignoring.Store(true) }},
    {"the executable", func() { host.executable = "second build" }},
    {"the artifact set", func() { named = &withdrawn }},
  } {
    row.move()
    if !loads(host) {
      t.Errorf("%s moved and the old answer was restored", row.name)
    }
    first(host)
    if loads(host) {
      t.Errorf("%s moved and the new answer was not stored", row.name)
    }
  }
  restores("every input moved")

  // What proves nothing.
  files, err := filepath.Glob(filepath.Join(root, "node_modules", ".cache", "ttsc", "temp", storedAnswersDirectory, "*"))
  if err != nil || len(files) != 1 {
    t.Fatalf("one project has the files %v (%v)", files, err)
  }
  stored := files[0]
  whole, err := os.ReadFile(stored)
  if err != nil {
    t.Fatal(err)
  }
  flipped := bytes.Clone(whole)
  flipped[len(flipped)-2] ^= 1
  for name, content := range map[string][]byte{"flipped": flipped, "cut": whole[:len(whole)/2], "empty": {}} {
    writeGraphFile(t, stored, string(content))
    if !loads(host) {
      t.Errorf("a %s file was restored", name)
    }
  }
  if openStoredAnswers(root, "tsconfig.json", nil, host, driver.LoadProgramOptions{TsgoArgs: []string{}}) != nil {
    t.Error("an answer under compiler arguments has a file")
  }
  for _, artifacts := range [][]graph.Artifact{{{}}, {}} {
    if openStoredAnswers(root, "tsconfig.json", artifacts, host, driver.LoadProgramOptions{}) != nil {
      t.Errorf("an answer with a set of %d artifacts from the start has a file", len(artifacts))
    }
  }
  for _, variable := range []string{"TTSC_TSGO_ARGS", "TTSC_LINKED_PLUGINS_JSON", "TTSC_COMPILATION_SNAPSHOT", "TTSC_PRIVATE_CONFIG_OVERLAY", ""} {
    inherited := host
    inherited.environment = func(name string) string {
      if name == variable {
        return "[]"
      }
      return ""
    }
    if stores := openStoredAnswers(root, "tsconfig.json", nil, inherited, driver.LoadProgramOptions{}) != nil; stores != (variable == "") {
      t.Errorf("an answer under the variable %q has a file: %v", variable, stores)
    }
  }
  // Another version in the place of the executable, as an installer leaves it.
  build, next := filepath.Join(root, "build"), filepath.Join(root, "next")
  installed := time.Unix(499162500, 0)
  for _, file := range []string{build, next} {
    writeGraphFile(t, file, "same size")
    if err := os.Chtimes(file, installed, installed); err != nil {
      t.Fatal(err)
    }
  }
  identity := executableIdentity(build, nil)
  if identity == "" || identity != executableIdentity(build, nil) {
    t.Errorf("one build has the identities %q and %q", identity, executableIdentity(build, nil))
  }
  if err := os.Rename(next, build); err != nil {
    t.Fatal(err)
  }
  if identity == executableIdentity(build, nil) {
    t.Error("a build is taken for the one it replaced")
  }
  if absent := executableIdentity(next, nil); absent != "" {
    t.Errorf("an absent executable is named %q", absent)
  }

  // 3. The first change behind a restored answer. A file nobody used for a month
  //    and what a killed writer left go with the next whole one.
  for name, age := range map[string]time.Duration{
    "abandoned":                     storedAnswersAge,
    storedAnswersStaging + "killed": storedAnswersStagingAge,
    "young":                         storedAnswersStagingAge,
  } {
    file := filepath.Join(filepath.Dir(stored), name)
    writeGraphFile(t, file, "")
    used := time.Now().Add(-age)
    if err := os.Chtimes(file, used, used); err != nil {
      t.Fatal(err)
    }
  }
  first(host)
  left, err := os.ReadDir(filepath.Dir(stored))
  if err != nil {
    t.Fatal(err)
  }
  if len(left) != 2 {
    t.Errorf("the directory keeps %v, want the project's file and the young one", left)
  }
  behind := answers(serve(host, driver.LoadProgramOptions{}, edits(2, func(index int) {
    if index == 1 {
      writeGraphFile(t, source, "import { late } from \"late\";\nexport const behind = late;\n")
    }
  })))
  if len(behind) != 3 || behind[0].Mode != serveModeInitial || behind[1].Mode != serveModeUnchanged || behind[2].Mode != serveModeReload {
    t.Fatalf("a restored session answered %+v", behind)
  }
  if next := behind[2].Snapshot; next.BaseGeneration != behind[0].Snapshot.Generation || next.Sequence != 2 || len(next.Upserts) != 1 {
    t.Errorf("the first change sent %d shards as %d on %s", len(next.Upserts), next.Sequence, next.BaseGeneration)
  }
  restores("an edit behind a restored answer")

  // Steps of a loaded session. The shard of the source outweighs the rest.
  if err := os.Remove(stored); err != nil {
    t.Fatal(err)
  }
  text := func(edit int) string {
    var body strings.Builder
    for index := range 400 {
      fmt.Fprintf(&body, "export const member%d_%d = %d;\n", edit, index, index)
    }
    return body.String()
  }
  writeGraphFile(t, source, text(0))
  const count = 9
  sizes := []int64{}
  loaded := answers(serve(host, driver.LoadProgramOptions{}, edits(count, func(index int) {
    info, err := os.Stat(stored)
    if err != nil {
      t.Fatal(err)
    }
    sizes = append(sizes, info.Size())
    if index == 1 {
      // Another server answers the first edit too.
      content, err := os.ReadFile(stored)
      if err != nil {
        t.Fatal(err)
      }
      writeGraphFile(t, stored, string(content)+string(content[sizes[0]:]))
    }
    writeGraphFile(t, source, text(index+1))
  })))
  for index, response := range loaded[1:] {
    if response.Mode != serveModeIncremental {
      t.Fatalf("edit %d answered %s: %s", index, response.Mode, response.Error)
    }
  }
  if len(sizes) != count || sizes[1] <= sizes[0] || sizes[1]-sizes[0] >= sizes[0] {
    t.Errorf("one edit moved the size of the file from %d to %d", sizes[0], sizes[1])
  }
  if largest := slices.Max(sizes); largest > 5*sizes[0]/2 {
    t.Errorf("the file grew from %d to %d bytes", sizes[0], largest)
  }
  restores("the edits of a loaded session")
  if err := os.Remove(stored); err != nil {
    t.Fatal(err)
  }
  leaving := filepath.Join(root, "src", "leaving.ts")
  writeGraphFile(t, leaving, "export const leaving = 1;\n")
  deleted := answers(serve(host, driver.LoadProgramOptions{}, edits(1, func(int) {
    if err := os.Remove(leaving); err != nil {
      t.Fatal(err)
    }
  })))
  if len(deleted) != 2 || deleted[0].Snapshot == nil || deleted[1].Snapshot == nil {
    t.Fatalf("a deleted source was answered with %+v", deleted)
  }
  if next := deleted[1].Snapshot; next.BaseGeneration != deleted[0].Snapshot.Generation || len(next.Deletes) != 1 {
    t.Errorf("a deleted source withdrew %v on %q", next.Deletes, next.BaseGeneration)
  }
  restores("a source deleted in a loaded session")
  // The next request must name the generation as the file does. Another name
  // would make it write the file anew and heal it by accident.
  first(host)
  torn, err := os.ReadFile(stored)
  if err != nil {
    t.Fatal(err)
  }
  writeGraphFile(t, stored, string(torn)+"torn")
  serve(host, driver.LoadProgramOptions{}, edits(1, func(int) { writeGraphFile(t, source, text(count+1)) }))
  restores("an edit behind a torn step")

  // 4. A second server gives the same generation under another manifest, and the
  //    first one goes on behind it.
  if err := os.Remove(stored); err != nil {
    t.Fatal(err)
  }
  manifest := filepath.Join(root, "package.json")
  writeGraphFile(t, manifest, `{"name":"one"}`)
  shared := answers(serve(host, driver.LoadProgramOptions{}, edits(1, func(int) {
    writeGraphFile(t, manifest, `{"name":"two"}`)
    first(host)
    writeGraphFile(t, manifest, `{"name":"one"}`)
    writeGraphFile(t, source, text(count+2))
  })))
  if len(shared) != 2 || shared[1].Mode != serveModeIncremental {
    t.Fatalf("the first server answered %+v", shared)
  }
  writeGraphFile(t, manifest, `{"name":"two"}`)
  if !loads(host) {
    t.Error("an edit under one manifest was restored under the other")
  }
}

type readerFunc func(data []byte) (int, error)

func (read readerFunc) Read(data []byte) (int, error) { return read(data) }
