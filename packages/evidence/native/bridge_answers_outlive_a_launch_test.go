package evidence

import (
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

/**
 * Verifies an answer about local documents outlives the launch that asked for
 * it, exactly while everything it rests on stays the same (#2670).
 *
 * A launch is a pair of loads with empty memory. The process is a function that
 * answers for the files as they are and counts what it was asked.
 *
 *  1. Launch twice, and require no process for the second.
 *  2. Move one input at a time, and require a process for what rests on it alone.
 *  3. Give answers that no input can prove, and require them to be asked again.
 *  4. Let answers age and grow in number, and count the files that stay.
 *
 * @evidence contracts/testing.md#behavioral-verification Both inventory loaders run over real files with one supplied process. Each launch compares the documents that were asked for and the units that arrived, and the last step lists the store.
 * @evidence contracts/testing.md#independent-expectations The documents a process is due for are literals of the step. The units are derived from the bytes on disk, so an answer of an earlier state differs.
 * @evidence contracts/testing.md#distinguishing-cases Documents of one project beyond the limit all stay, while answers written one by one release the oldest. An edited document, an edited file it refers to, a returned text, a parser of other bytes, a module that appears where it was looked for in vain, another executable, one of the same size, each variable that selects modules and each kind of NODE_OPTIONS move separately. Another loader and another project of the installation find nothing. A refusal, a URL, an incomplete observation, a shim, a damaged file and an outcome with other fields are asked in every launch.
 * @evidence contracts/testing.md#execution-ownership TestBridgeAnswersOutliveALaunch owns one temporary installation and starts nothing. The clock is a variable of the case.
 */
func TestBridgeAnswersOutliveALaunch(t *testing.T) {
  root := t.TempDir()
  write := func(files map[string]string) {
    t.Helper()
    writeMarkdownCaptureFiles(t, root, files)
  }
  schema, moved := "model A {\n  id Int @id\n}\n", "model A {\n  id String @id\n}\n"
  write(map[string]string{
    "node":                   "one runtime",
    "other-node":             "another runtime",
    "node_modules/parser.js": "one parser",
    "prisma/a.prisma":        schema,
    "a.json":                 `{"paths":{"/a":{"get":{}}}}`,
    "b.json":                 `{"paths":{"/b":{"$ref":"orders.yaml"}}}`,
    "orders.yaml":            "get: {}\n",
  })
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(root, "node"))
  t.Setenv("NODE_OPTIONS", "")
  store := filepath.Join(root, "node_modules", ".cache", "ttsc", "temp", "ttsc-evidence-answers")

  // observe is the recorder's report on the parser and on a place it was looked
  // for in vain.
  executable, complete := "node", true
  observe := func() bridgeObservation {
    observed := bridgeObservation{
      Executable: filepath.Join(root, executable), Complete: complete,
      Hashes: map[string]*string{}, Realpaths: map[string]*string{},
    }
    for _, name := range []string{"parser.js", "nearer.js"} {
      file := filepath.Join(root, "node_modules", name)
      observed.Inputs = append(observed.Inputs, file)
      observed.Hashes[file], observed.Realpaths[file] = nil, nil
      if body, err := os.ReadFile(file); err == nil {
        sum := sha256.Sum256(body)
        digest := hex.EncodeToString(sum[:])
        observed.Hashes[file], observed.Realpaths[file] = &digest, configevaluations.PhysicalPath(file)
      }
    }
    return observed
  }
  orders := func() string { return swaggerContentDigest(root, "orders.yaml") }
  schemaDigest := func() string { return prismaContentDigest(root, []string{"prisma/a.prisma"}, newPrismaCapture(evidenceInputReader{})) }
  // operationDigest is what the process says of a document's one operation.
  operationDigest := func(source string) string {
    if source == "b.json" {
      return swaggerContentDigest(root, source) + orders()
    }
    return swaggerContentDigest(root, source)
  }

  refused, remote := false, false
  asked := []string{}
  clock := time.Now()
  bridge := evidenceBridgeEdge{
    lookPath: noProcess.lookPath,
    now:      func() time.Time { return clock },
    run: func(command *exec.Cmd) error {
      var request struct {
        Sources []string `json:"sources"`
      }
      if err := json.NewDecoder(command.Stdin).Decode(&request); err != nil {
        return err
      }
      if len(request.Sources) == 0 {
        asked = append(asked, "schema")
        result := prismaNormalizationResult{Observed: observe()}
        if refused {
          result.Problems = []prismaSetProblem{{ID: prismaSetID, Message: "refused", Digest: schemaDigest()}}
        } else {
          result.Documents = []prismaSetInventory{{ID: prismaSetID, Digest: schemaDigest(), Models: []prismaModel{{Name: "A", Digest: schemaDigest()}}}}
        }
        return json.NewEncoder(command.Stdout).Encode(result)
      }
      result := swaggerNormalizationResult{Observed: observe()}
      for _, source := range request.Sources {
        asked = append(asked, source)
        document := swaggerDocumentInventory{
          Source: source, Digest: swaggerContentDigest(root, source),
          Operations: []swaggerOperation{{Method: "get", Path: "/" + source[:1], Digest: operationDigest(source)}},
        }
        if source == "b.json" {
          document.References = []swaggerReference{{Location: filepath.Join(root, "orders.yaml"), Digest: orders()}}
          if remote {
            document.References = append(document.References, swaggerReference{Location: "https://example.com/items.yaml"})
          }
        }
        result.Documents = append(result.Documents, document)
      }
      return json.NewEncoder(command.Stdout).Encode(result)
    },
  }

  launch := func(step string, want ...string) {
    t.Helper()
    memory := newEvidenceMemory()
    asked = []string{}
    config := decodeInventoryConfig(t, root, `{"claims":[{"type":"typescript","files":["src/**"],"reference":{"type":"prisma","files":["prisma/*.prisma"],"symbol":"model"}}]}`)
    config.bridge, config.memory = bridge, memory
    schemas, schemaProblems := loadPrismaInventories(root, config, newPrismaCapture(config.inputs))
    config = swaggerCacheConfig(t, "a.json", "b.json")
    config.bridge, config.memory = bridge, memory
    documents, documentProblems := loadSwaggerInventories(root, config)
    if !slices.Equal(asked, want) {
      t.Errorf("%s: asked for %q, want %q", step, asked, want)
    }
    expected := []string{"GET:/a " + operationDigest("a.json"), "GET:/b " + operationDigest("b.json")}
    if !refused {
      expected = append(expected, "prisma:A "+schemaDigest())
    }
    units := []string{}
    for _, inventories := range []map[string]*artifactInventory{schemas, documents} {
      for _, inventory := range inventories {
        for _, unit := range inventory.Units {
          units = append(units, unit.Target+" "+unit.Digest)
        }
      }
    }
    slices.Sort(units)
    if !slices.Equal(units, expected) {
      t.Errorf("%s: units %q, want %q", step, units, expected)
    }
    if problems := len(schemaProblems) + len(documentProblems); (problems != 0) != refused {
      t.Errorf("%s: %d problems", step, problems)
    }
  }
  all := []string{"schema", "a.json", "b.json"}

  launch("the first launch", all...)
  launch("nothing moved")
  write(map[string]string{"a.json": `{"paths":{"/a":{"get":{"summary":"A"}}}}`})
  launch("one document edited", "a.json")
  write(map[string]string{"orders.yaml": "get: { summary: B }\n"})
  launch("a referred file edited", "b.json")
  write(map[string]string{"prisma/a.prisma": moved})
  launch("the schema edited", "schema")
  write(map[string]string{"prisma/a.prisma": schema})
  launch("the schema as it was")
  write(map[string]string{"node_modules/parser.js": "another parser"})
  launch("another parser", all...)
  launch("another parser again")
  write(map[string]string{"node_modules/nearer.js": "a nearer parser"})
  launch("a module where none was", all...)
  write(map[string]string{"node": "one longer runtime"})
  launch("another executable", all...)
  launch("another executable again")
  if err := os.Chtimes(filepath.Join(root, "node"), clock, clock.Add(-time.Hour)); err != nil {
    t.Fatal(err)
  }
  launch("another executable of the same size", all...)
  launch("that executable again")
  for _, name := range []string{"NODE_PATH", "HOME", "USERPROFILE"} {
    t.Setenv(name, filepath.Join(root, "modules"))
    launch("another "+name, all...)
    launch("another " + name + " again")
  }

  for _, options := range []struct {
    value string
    kept  bool
  }{
    {"--max-old-space-size=4096 --no-warnings", true},
    {"--import=./setup.mjs", false},
    {"--no-warnings -r ./setup.cjs", false},
    {"--max-old-space-size 4096", false},
  } {
    t.Setenv("NODE_OPTIONS", options.value)
    launch(options.value, all...)
    if options.kept {
      launch(options.value + " again")
    } else {
      launch(options.value+" again", all...)
    }
  }
  t.Setenv("NODE_OPTIONS", "")
  launch("no options")

  // Each of these answers is given for a new text, so no earlier one stands.
  for index, unproven := range []struct {
    name  string
    begin func()
    end   func()
    want  []string
  }{
    {"a refusal", func() { refused = true }, func() { refused = false }, []string{"schema"}},
    {"a URL", func() { remote = true }, func() { remote = false }, []string{"b.json"}},
    {"an incomplete observation", func() { complete = false }, func() { complete = true }, all},
    {"a shim", func() { executable = "other-node" }, func() { executable = "node" }, all},
  } {
    line := strings.Repeat("\n", index+1)
    write(map[string]string{"prisma/a.prisma": schema + line, "a.json": `{"paths":{"/a":{"get":{}}}}` + line, "b.json": `{"paths":{"/b":{"$ref":"orders.yaml"}}}` + line})
    unproven.begin()
    launch(unproven.name, all...)
    launch(unproven.name+" again", unproven.want...)
    unproven.end()
  }

  if err := os.RemoveAll(store); err != nil {
    t.Fatal(err)
  }
  launch("proven again", all...)
  names := func() []string {
    entries, err := os.ReadDir(store)
    if err != nil {
      t.Fatal(err)
    }
    found := []string{}
    for _, entry := range entries {
      found = append(found, entry.Name())
    }
    return found
  }
  // The outcome of another version is valid JSON, but not this one's.
  outcome := func(change func(string) string) func(string) string {
    return func(body string) string {
      head, tail, found := strings.Cut(body, `"outcome":`)
      if !found {
        t.Fatalf("an answer without an outcome: %s", body)
      }
      return head + `"outcome":` + change(strings.TrimSuffix(tail, "}")) + "}"
    }
  }
  for _, damage := range []struct {
    name  string
    apply func(body string) string
  }{
    {"an empty outcome", outcome(func(string) string { return "{}" })},
    {"no value", outcome(func(string) string { return "null" })},
    {"a renamed field", outcome(func(value string) string { return strings.Replace(value, `"Rejected"`, `"Refused"`, 1) })},
    {"an unknown field", outcome(func(value string) string { return strings.TrimSuffix(value, "}") + `,"Later":1}` })},
    {"no outcome", func(body string) string { return strings.Replace(body, `"outcome"`, `"result"`, 1) }},
    {"no answer", func(string) string { return "null" }},
    {"a part of the file", func(body string) string { return body[:len(body)/2] }},
  } {
    for _, name := range names() {
      file := filepath.Join(store, name)
      body, err := os.ReadFile(file)
      if err == nil {
        err = os.WriteFile(file, []byte(damage.apply(string(body))), 0o644)
      }
      if err != nil {
        t.Fatal(err)
      }
    }
    launch(damage.name, all...)
  }
  launch("damaged files replaced")

  // A month later the used answers stay and every other one goes.
  clock = clock.Add(20 * 24 * time.Hour)
  launch("within the month")
  clock = clock.Add(20 * 24 * time.Hour)
  for name, age := range map[string]time.Duration{
    ".ttsc-staging-1": 2 * time.Hour, "of-another-project": 2 * time.Hour, "unused": 31 * 24 * time.Hour,
  } {
    file := filepath.Join(store, name)
    if err := os.WriteFile(file, nil, 0o644); err != nil {
      t.Fatal(err)
    }
    if err := os.Chtimes(file, clock, clock.Add(-age)); err != nil {
      t.Fatal(err)
    }
  }
  write(map[string]string{"prisma/a.prisma": moved + "\n"})
  launch("a new answer", "schema")
  if found := names(); len(found) != 5 || !slices.Contains(found, "of-another-project") || slices.Contains(found, ".ttsc-staging-1") || slices.Contains(found, "unused") {
    t.Errorf("the store holds %q", found)
  }
  clock = clock.Add(time.Second)
  outcomes := map[string]any{}
  for index := range bridgeAnswersLimit + 1 {
    outcomes["one project "+decimal(index)] = swaggerDocumentOutcome{}
  }
  openBridgeAnswers(bridge, swaggerBridge, root).keep(observe(), outcomes)
  lost := 0
  for documents := range outcomes {
    if !openBridgeAnswers(bridge, swaggerBridge, root).find(documents, &swaggerDocumentOutcome{}) {
      lost++
    }
  }
  if lost != 0 {
    t.Errorf("%d documents of one project lost their answers", lost)
  }
  for index := range bridgeAnswersLimit + 1 {
    clock = clock.Add(time.Second)
    openBridgeAnswers(bridge, swaggerBridge, root).keep(observe(), map[string]any{decimal(index): swaggerDocumentOutcome{}})
  }
  // The limit and the last answer stay. The two documents are the oldest of
  // their loader. The schema is of another.
  if found := names(); len(found) != bridgeAnswersLimit+4 {
    t.Errorf("the store holds %d files", len(found))
  }
  launch("beyond the limit", "a.json", "b.json")

  // One installation holds the answers of every loader and project below it.
  write(map[string]string{"nested/a.json": "{}"})
  clock = clock.Add(time.Second)
  openBridgeAnswers(bridge, swaggerBridge, root).keep(observe(), map[string]any{"one text": swaggerDocumentOutcome{Problem: "kept"}})
  for _, asker := range []struct {
    name   string
    bridge evidenceBridge
    root   string
    want   bool
  }{
    {"the same loader and project", swaggerBridge, root, true},
    {"another loader", prismaBridge, root, false},
    {"another project", swaggerBridge, filepath.Join(root, "nested"), false},
  } {
    outcome := swaggerDocumentOutcome{}
    if hit := openBridgeAnswers(bridge, asker.bridge, asker.root).find("one text", &outcome); hit != asker.want {
      t.Errorf("%s was answered = %t, want %t", asker.name, hit, asker.want)
    }
  }
  // Windows reads a variable by any spelling of its name.
  environment := []string{"Path=/bin", "Node_Options=--require=./setup.cjs", "home=/one"}
  if settings, inert := nodeSettings(environment, "windows"); inert || !slices.Equal(settings, []string{"HOME=/one", "NODE_OPTIONS=--require=./setup.cjs"}) {
    t.Errorf("Windows settings %q, inert = %t", settings, inert)
  }
  if settings, inert := nodeSettings(environment, "linux"); !inert || len(settings) != 0 {
    t.Errorf("Linux settings %q, inert = %t", settings, inert)
  }

  // Without an installation nothing is kept, and nothing is made.
  bare := t.TempDir()
  if answers := openBridgeAnswers(bridge, prismaBridge, bare); answers != nil {
    t.Errorf("a project without an installation keeps answers in %s", answers.directory)
  }
}
