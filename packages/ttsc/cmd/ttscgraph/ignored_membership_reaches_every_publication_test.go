package main

import (
  "bytes"
  "encoding/json"
  "errors"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestIgnoredMembershipReachesEveryPublication verifies every publication marks
// the sources the current ignore rules select, and a resident session asks
// about them only when something that decides the answer moved.
//
// An incremental generation projects the edited files alone and an unchanged
// one projects nothing, so a session that did not observe the rules kept the
// flags of an older .gitignore (samchon/ttsc#2352).
//
//  1. Author a repository whose .gitignore names one source, with a space in its
//     path, and one visible source that calls it.
//  2. Complete the dump command and the resident dump with that membership, and the
//     resident dump again under other rules.
//  3. Edit, restore, break and repair the project over one resident session.
//  4. Reword .gitignore, write an index, and then ignore the second source too,
//     alone and together with a source edit.
//  5. Write the user's ignore file, name another one in the user's configuration,
//     and create a repository below the first (samchon/ttsc#2409).
//  6. Edit an included configuration file between Git's answer that first names it
//     and its observation, then write the ignore file it names now.
//  7. Ignore the project's own folder, and then a source in it instead
//     (samchon/ttsc#2769).
//  8. Replace a folder above a source by a link to a folder with the same text
//     and no rules, which Git judges elsewhere (samchon/ttsc#2500).
//
// @evidence contracts/testing.md#behavioral-verification The real dump command and the resident adapters build their graphs with TypeScript-Go and publish them; the encoded dump and the committed shard store are read back after each request.
// @evidence contracts/testing.md#independent-expectations The names in .gitignore state which nodes must be ignored. The modes and the number of questions follow from each edit: unmoved rules need no question, and rules that moved without a different answer publish nothing.
// @evidence contracts/testing.md#distinguishing-cases Full, incremental, restored, unchanged, failed and recovered generations are contrasted with rules reworded, an index written and rules that select another source, with and without a source edit in the same request.
// @evidence contracts/testing.md#execution-ownership The test answers for Git from the fixture's .gitignore, in process, so no Git or built command starts. The subtests close their sessions and restore the swapped output streams.
func TestIgnoredMembershipReachesEveryPublication(t *testing.T) {
  runAlone(t)
  root := t.TempDir()
  config := `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true,"target":"ES2022","module":"commonjs","strict":true},"include":["src"]}`
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
  if err := os.Mkdir(filepath.Join(root, ".git"), 0o755); err != nil {
    t.Fatal(err)
  }
  rules := filepath.Join(root, ".gitignore")
  writeGraphFile(t, rules, "src/generated code.ts\n")
  source := "export function Generated(): number { return 1; }\n"
  generated := filepath.Join(root, "src", "generated code.ts")
  writeGraphFile(t, generated, source)
  visible := filepath.Join(root, "src", "visible.ts")
  writeGraphFile(t, visible, "import { Generated } from './generated code'; export function Visible(): number { return Generated(); }\n")

  // The user's configuration is written as the bare path of its ignore file.
  home := t.TempDir()
  configuration := filepath.Join(home, ".gitconfig")
  excludes := filepath.Join(home, ".config", "git", "ignore")

  questions, listings, reads := 0, 0, 0
  git := func(arguments []string, input string) ([]byte, error) {
    named, configured := os.ReadFile(configuration)
    if arguments[0] == "var" {
      return nil, errors.New("exit status 129")
    }
    if len(arguments) < 3 || arguments[0] != "-C" ||
      !sameDirectory(arguments[1], root) && !sameDirectory(arguments[1], filepath.Join(root, "src")) {
      t.Errorf("Git was asked %q", arguments)
    }
    if arguments[2] == "config" {
      listings++
      if configured != nil {
        return nil, nil
      }
      return []byte("file:" + configuration + "\x00core.excludesfile\n" + strings.TrimSpace(string(named)) + "\x00"), nil
    }
    questions++
    if !slices.Equal(arguments[2:], []string{"check-ignore", "--stdin", "-z"}) {
      t.Errorf("Git was asked %q", arguments)
    }
    // A missing file has no rules.
    content, _ := os.ReadFile(filepath.Join(arguments[1], ".gitignore"))
    userWide := excludes
    if configured == nil {
      userWide = strings.TrimSpace(string(named))
    }
    more, _ := os.ReadFile(userWide)
    content = slices.Concat(content, []byte("\n"), more)
    var ignored strings.Builder
    for _, file := range strings.Split(strings.TrimSuffix(input, "\x00"), "\x00") {
      for _, rule := range strings.Split(strings.TrimSpace(string(content)), "\n") {
        if rule != "" && strings.HasSuffix(filepath.ToSlash(file), "/"+rule) {
          ignored.WriteString(file + "\x00")
        }
      }
    }
    if ignored.Len() == 0 {
      return nil, errors.New("exit status 1")
    }
    return []byte(ignored.String()), nil
  }
  checkNodes := func(t *testing.T, stage string, nodes []graph.DumpNode, ignored ...string) {
    t.Helper()
    found := map[string]bool{}
    for _, node := range nodes {
      if node.Name != "Generated" && node.Name != "Visible" {
        continue
      }
      found[node.Name] = true
      if node.Ignored != slices.Contains(ignored, node.Name) {
        t.Errorf("%s %s ignored=%v", stage, node.Name, node.Ignored)
      }
    }
    for _, name := range []string{"Generated", "Visible"} {
      if !found[name] {
        t.Errorf("%s missing %s", stage, name)
      }
    }
  }

  supply := func(session *graphSession) {
    session.ignored.git = git
    session.ignored.environment = func(name string) string {
      if name == "HOME" {
        return home
      }
      return ""
    }
    session.ignored.read = func(path string) ([]byte, error) {
      reads++
      return os.ReadFile(path)
    }
  }

  t.Run("dump command", func(t *testing.T) {
    var output, diagnostics bytes.Buffer
    priorOut, priorErr := stdout, stderr
    defer func() { stdout, stderr = priorOut, priorErr }()
    stdout, stderr = &output, &diagnostics
    if code := runDump([]string{"--cwd", root, "--tsconfig", "tsconfig.json"}, git); code != 0 {
      t.Fatalf("dump status=%d: %s", code, diagnostics.String())
    }
    var dump graph.Dump
    if err := json.Unmarshal(output.Bytes(), &dump); err != nil {
      t.Fatal(err)
    }
    checkNodes(t, "dump command", dump.Nodes, "Generated")
  })

  t.Run("resident dump", func(t *testing.T) {
    session, err := newGraphSession(root, "tsconfig.json")
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    supply(session)
    dump, mode, changed, err := session.Snapshot()
    if err != nil || dump == nil || mode != serveModeInitial || !changed {
      t.Fatalf("resident dump: mode=%s changed=%v error=%v", mode, changed, err)
    }
    checkNodes(t, "resident dump", dump.Nodes, "Generated")
    writeGraphFile(t, rules, "src/visible.ts\n")
    dump, mode, changed, err = session.Snapshot()
    if err != nil || dump == nil || mode != serveModeRebuild || !changed {
      t.Fatalf("resident dump under new rules: mode=%s changed=%v error=%v", mode, changed, err)
    }
    checkNodes(t, "resident dump under new rules", dump.Nodes, "Visible")
    writeGraphFile(t, rules, "src/generated code.ts\n")
  })

  t.Run("resident shards", func(t *testing.T) {
    session, err := newGraphSession(root, "tsconfig.json")
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    supply(session)
    // A rule file written within the clock's own tick is asked about again.
    // Let the clock pass it, so each stage counts its own questions only.
    settle := func() {
      t.Helper()
      deadline := time.Now().Add(10 * time.Second)
      for path := range session.ignored.rules {
        for {
          metadata := readDiskMetadata(path)
          if metadata.status != diskFile || session.disk.separable(metadata) {
            break
          }
          if time.Now().After(deadline) {
            t.Fatalf("no clock reference passed %s", path)
          }
          time.Sleep(time.Millisecond)
          session.disk.begin()
        }
      }
    }
    verify := func(stage, expectedMode string, expectedQuestions, expectedListings int, ignored ...string) {
      t.Helper()
      questions, listings, reads = 0, 0, 0
      snapshot, mode, changed, _, _, err := session.snapshotShardsWithTiming(false)
      if err != nil {
        t.Fatalf("%s: %v", stage, err)
      }
      published := expectedMode != serveModeUnchanged
      if mode != expectedMode || changed != published || (snapshot != nil) != published {
        t.Errorf("%s mode=%s changed=%v want=%s", stage, mode, changed, expectedMode)
      }
      if questions != expectedQuestions {
        t.Errorf("%s asked %d times, want %d", stage, questions, expectedQuestions)
      }
      if listings != expectedListings {
        t.Errorf("%s listed the configuration %d times, want %d", stage, listings, expectedListings)
      }
      if questions == 0 && reads != 0 {
        t.Errorf("%s read %d files without a question", stage, reads)
      }
      if session.graphStore == nil {
        t.Fatal(stage + " has no committed store")
      }
      var nodes []graph.DumpNode
      for _, shard := range session.graphStore.shards {
        nodes = append(nodes, shard.shard.Nodes...)
      }
      checkNodes(t, stage, nodes, ignored...)
      settle()
    }
    verify("full", serveModeInitial, 1, 1, "Generated")
    verify("unchanged", serveModeUnchanged, 0, 0, "Generated")
    writeGraphFile(t, generated, "export function Generated(): number { return 2; }\n")
    verify("partial", serveModeIncremental, 1, 0, "Generated")
    writeGraphFile(t, generated, source)
    verify("restored", serveModeIncremental, 1, 0, "Generated")
    writeGraphFile(t, filepath.Join(root, "tsconfig.json"), "{")
    if snapshot, _, changed, _, _, err := session.snapshotShardsWithTiming(false); err == nil || snapshot != nil || changed {
      t.Error("an invalid config did not fail closed")
    }
    writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
    verify("recovered prior config", serveModeUnchanged, 0, 0, "Generated")

    writeGraphFile(t, rules, "src/generated code.ts\nbuild\n")
    settle()
    verify("reworded rules", serveModeUnchanged, 1, 0, "Generated")
    writeGraphFile(t, filepath.Join(root, ".git", "index"), "index")
    settle()
    verify("written index", serveModeUnchanged, 1, 0, "Generated")
    verify("unchanged rules", serveModeUnchanged, 0, 0, "Generated")

    // One question finds the difference and one marks the new generation.
    writeGraphFile(t, rules, "src/generated code.ts\nsrc/visible.ts\n")
    settle()
    verify("both ignored", serveModeRebuild, 2, 1, "Generated", "Visible")
    verify("both ignored, unchanged", serveModeUnchanged, 0, 0, "Generated", "Visible")
    writeGraphFile(t, rules, "src/visible.ts\n")
    writeGraphFile(t, visible, "import { Generated } from './generated code'; export function Visible(): number { return Generated() + 1; }\n")
    settle()
    verify("rules and source edited", serveModeRebuild, 2, 1, "Visible")

    // The user's own files decide too, and one can name another.
    writeGraphFile(t, excludes, "src/generated code.ts\n")
    settle()
    verify("user-wide rules", serveModeRebuild, 2, 1, "Generated", "Visible")
    verify("user-wide rules, unchanged", serveModeUnchanged, 0, 0, "Generated", "Visible")
    other := filepath.Join(home, "other")
    writeGraphFile(t, configuration, other)
    settle()
    verify("another user-wide file, missing", serveModeRebuild, 2, 2, "Visible")
    writeGraphFile(t, other, "src/generated code.ts\n")
    settle()
    verify("another user-wide file, written", serveModeRebuild, 2, 1, "Generated", "Visible")
    writeGraphFile(t, configuration, other+"\n")
    settle()
    verify("reworded configuration", serveModeUnchanged, 1, 1, "Generated", "Visible")

    // Without a clock past them, equal metadata does not exclude a later write.
    // The configuration is small, so its content answers without Git.
    clear(session.disk.references)
    verify("rules no clock has passed", serveModeUnchanged, 1, 0, "Generated", "Visible")
    if reads == 0 {
      t.Error("nothing stood for a configuration no clock has passed")
    }
    verify("rules the clock passed again", serveModeUnchanged, 0, 0, "Generated", "Visible")

    // A repository of their own takes the sources, and brings its own rules.
    if err := os.Mkdir(filepath.Join(root, "src", ".git"), 0o755); err != nil {
      t.Fatal(err)
    }
    verify("new repository", serveModeRebuild, 2, 2, "Generated")
    writeGraphFile(t, filepath.Join(root, "src", ".gitignore"), "visible.ts\n")
    settle()
    verify("rules of the new repository", serveModeRebuild, 2, 1, "Generated", "Visible")
  })

  t.Run("include edited while Git lists it", func(t *testing.T) {
    owner, user := t.TempDir(), t.TempDir()
    if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
      t.Fatal(err)
    }
    source := filepath.Join(owner, "index.ts")
    including, included := filepath.Join(user, ".gitconfig"), filepath.Join(user, "included")
    before, after := filepath.Join(user, "before"), filepath.Join(user, "after")
    writeGraphFile(t, including, "include")
    writeGraphFile(t, included, before)

    lists := 0
    membership := ignoredMembership{
      read: os.ReadFile,
      environment: func(name string) string {
        if name == "HOME" {
          return user
        }
        return ""
      },
      git: func(arguments []string, input string) ([]byte, error) {
        switch {
        case arguments[0] == "var":
          return nil, errors.New("exit status 129")
        case arguments[2] == "config":
          lists++
          named, err := os.ReadFile(included)
          if err != nil {
            t.Fatal(err)
          }
          // The session learns of the file from this answer, already old.
          writeGraphFile(t, included, after)
          return []byte("file:" + including + "\x00include.path\n" + included + "\x00" +
            "file:" + included + "\x00core.excludesfile\n" + string(named) + "\x00"), nil
        }
        if _, err := os.Stat(after); err != nil {
          return nil, errors.New("exit status 1")
        }
        return []byte(input), nil
      },
    }
    built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: source}}}
    if ignored := membership.answer(built, true); ignored[source] {
      t.Error("a source was ignored without a rule")
    }
    if lists != 2 {
      t.Errorf("the configuration was listed %d times, want 2", lists)
    }
    if membership.moved(nil) {
      t.Error("unmoved rules judged a source differently")
    }
    writeGraphFile(t, after, "index.ts\n")
    if !membership.moved(nil) {
      t.Error("the ignore file named by the edited include is not observed")
    }
  })

  t.Run("unreadable metadata", func(t *testing.T) {
    // Two failures to read a rule file are equal and prove nothing about it.
    unknown, missing := diskMetadata{}, diskMetadata{status: diskMissing}
    membership := ignoredMembership{rules: map[string]ignoreRule{"unknown": {metadata: unknown}, "missing": {metadata: missing}}}
    if membership.stands("unknown", unknown, nil) || !membership.stands("missing", missing, nil) {
      t.Error("an unreadable rule file stands, or an absent one does not")
    }
  })

  t.Run("project in an ignored folder", func(t *testing.T) {
    owner, err := filepath.EvalSymlinks(t.TempDir())
    if err != nil {
      t.Fatal(err)
    }
    if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
      t.Fatal(err)
    }
    project, rules := filepath.Join(owner, "scratch"), filepath.Join(owner, ".gitignore")
    source := filepath.Join(project, "index.ts")
    writeGraphFile(t, source, "export {};\n")
    writeGraphFile(t, rules, "scratch\n")
    membership := newIgnoredMembership(project)
    membership.environment = nil
    membership.git = func(arguments []string, input string) ([]byte, error) {
      if !slices.Contains(arguments, "check-ignore") {
        return nil, errors.New("exit status 1")
      }
      content, err := os.ReadFile(rules)
      if err != nil {
        t.Fatal(err)
      }
      if string(content) == "scratch\n" {
        return []byte(input), nil
      }
      return []byte(source + "\x00"), nil
    }
    built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: source}}}
    if ignored := membership.answer(built, true); ignored[source] {
      t.Error("the place of a project marks its sources (samchon/ttsc#2769)")
    }
    if membership.moved(nil) {
      t.Error("an unmoved rule on the project's folder was judged differently")
    }
    writeGraphFile(t, rules, "scratch/index.ts\n")
    if !membership.moved(nil) {
      t.Error("a source stayed unmarked after a rule selected it instead of the folder")
    }
    if ignored := membership.answer(built, true); !ignored[source] {
      t.Error("a rule inside the project marks nothing")
    }
  })

  t.Run("folder replaced by a link", func(t *testing.T) {
    // macOS links its temporary directory, which would be observed itself.
    owner, err := filepath.EvalSymlinks(t.TempDir())
    if err != nil {
      t.Fatal(err)
    }
    if err := os.Mkdir(filepath.Join(owner, ".git"), 0o755); err != nil {
      t.Fatal(err)
    }
    folder, shared := filepath.Join(owner, "src", "part"), filepath.Join(owner, "shared")
    named := filepath.Join(folder, "deep", "index.ts")
    writeGraphFile(t, named, source)
    writeGraphFile(t, filepath.Join(shared, "deep", "index.ts"), source)
    asked := 0
    membership := ignoredMembership{
      read: os.ReadFile,
      git: func(arguments []string, input string) ([]byte, error) {
        if !slices.Contains(arguments, "check-ignore") {
          return nil, errors.New("exit status 1")
        }
        asked++
        if !strings.HasPrefix(input, shared) {
          return nil, errors.New("exit status 1")
        }
        return []byte(input), nil
      },
    }
    built := &graph.Graph{Nodes: map[string]*graph.Node{"source": {File: named}}}
    if ignored := membership.answer(built, true); ignored[named] {
      t.Error("a source of a plain folder was ignored")
    }
    if membership.moved(nil) || asked != 1 {
      t.Errorf("an unmoved folder was asked about %d times, want 1", asked)
    }
    if err := os.RemoveAll(folder); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(shared, folder); err != nil {
      if runtime.GOOS == "windows" {
        t.Skipf("this account may not create symbolic links: %v", err)
      }
      t.Fatal(err)
    }
    if !membership.moved(nil) {
      t.Error("a source at another place kept the answer of the old one")
    }
    if ignored := membership.answer(built, true); !ignored[named] {
      t.Error("a source behind the new link is not judged at its place")
    }
    if membership.moved(nil) {
      t.Error("an unmoved link was judged differently")
    }
    successor := ignoredMembership{git: membership.git, read: membership.read}
    if !successor.confirm(membership.files, membership.folders) {
      t.Error("another process refused the record of an unmoved link")
    }
    // The next folder gets the same answer, but the source has another path
    // (samchon/ttsc#2750).
    writeGraphFile(t, filepath.Join(shared+"-next", "deep", "index.ts"), source)
    if err := os.Remove(folder); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink(shared+"-next", folder); err != nil {
      t.Fatal(err)
    }
    if !membership.moved(nil) {
      t.Error("a source kept its old path because Git answers the same for the new one")
    }
    if successor.confirm(membership.files, membership.folders) {
      t.Error("another process took over the old path of a source")
    }
  })
}
