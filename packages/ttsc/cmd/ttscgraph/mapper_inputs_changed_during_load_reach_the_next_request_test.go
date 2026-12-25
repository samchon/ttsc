package main

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "sync"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
  "github.com/samchon/ttsc/packages/ttsc/test/contentmapper"
)

// TestMapperInputsChangedDuringLoadReachTheNextRequest verifies a file a
// content mapper read is mapped again when it moved while the compiler worked.
//
// The compiler never learns what the mapper read. A session that recorded the
// newer file as the one it mapped would confirm the types of the older one until
// somebody edited it again.
//
//  1. Create the mapper's schema right after it was missed by the first load.
//     Rewrite it during a reload and during an edit of the mapped file.
//  2. Require one reload with the new schema, and then an unchanged answer.
//  3. Move the schema after a request compared it, while an edit rebuilds the
//     Program over the same open mapper, and require the same.
//  4. Judge single inputs over supplied metadata: known ones by what they were
//     before the load, others by the clock reference that precedes it. A link on
//     the way counts by both of its own stamps, since a rename keeps the
//     modification time (samchon/ttsc#2917).
//
// @evidence contracts/testing.md#behavioral-verification The real session loads, reloads and edits a mapped project, and the published literal type says which schema was read. The basis itself judges the supplied inputs.
// @evidence contracts/testing.md#independent-expectations The schema's text is the literal of the published type. Every stamp and reference is a literal, and a stamp of the reference's own tick excludes no later write.
// @evidence contracts/testing.md#distinguishing-cases An absent, a rewritten and an edited-around schema each reload once and not again. An unmoved input contrasts with one that moved in content, stamp or directory, and a known one stands even with a stamp from the future.
// @evidence contracts/testing.md#execution-ownership The mapper answers in this process, so nothing is started. The session is closed and the project is the test's own temporary directory.
func TestMapperInputsChangedDuringLoadReachTheNextRequest(t *testing.T) {
  root := t.TempDir()
  const config = `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "strict": true, "noEmit": true, "target": "ES2022", "module": "commonjs" },
  "contentMappers": [{ "package": "minimal-mapper", "extensions": [".data"] }],
  "files": ["index.ts"]
}`
  settings, data := filepath.Join(root, "tsconfig.json"), filepath.Join(root, "answer.data")
  schema := filepath.Join(root, "node_modules", "minimal-mapper", "schema.txt")
  writeGraphFile(t, settings, config)
  const source = "import { answer } from \"./answer.data\";\nexport const check: number = answer;\n"
  index := filepath.Join(root, "index.ts")
  writeGraphFile(t, index, source)
  writeGraphFile(t, data, "first\n")
  writeGraphFile(t, filepath.Join(root, "node_modules", "minimal-mapper", "package.json"), `{
  "name": "minimal-mapper",
  "version": "1.0.0",
  "typescript": { "contentMapper": { "exec": ["mapper"], "dynamicConfig": true } }
}`)
  // race is written once the mapper has read the schema.
  race := "1"
  log := contentmapper.Serve(contentmapper.Mapper{
    Open: func(string) map[string]any {
      return map[string]any{"configIdentity": "schema", "watchedFiles": []string{schema}}
    },
    Transform: func(string, string) string {
      value := "0"
      if text, err := os.ReadFile(schema); err == nil {
        value = string(text)
      }
      if race != "" {
        if err := os.WriteFile(schema, []byte(race), 0o644); err != nil {
          t.Error(err)
        }
        race = ""
      }
      return "export declare const answer: " + value + ";\nexport type Answer = typeof answer;\n"
    },
  })

  session, err := newGraphSessionWithArtifacts(root, "tsconfig.json", nil, driver.LoadProgramOptions{TsgoArgs: []string{"--runExternalCode"}, StartContentMapper: log.Start})
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  literals := func(dump *graph.Dump) []string {
    for _, node := range dump.Nodes {
      if node.Name == "Answer" {
        return node.Literals
      }
    }
    return nil
  }
  for _, stage := range []struct {
    name          string
    move          func()
    before, after string
  }{
    {"the first load", func() {}, "0", "1"},
    {"a reload", func() { race = "2"; writeGraphFile(t, settings, config+"\n") }, "1", "2"},
    {"an edit", func() { race = "3"; writeGraphFile(t, data, "second\n") }, "2", "3"},
  } {
    stage.move()
    dump, _, changed, err := snapshotGraphState(session)
    if err != nil || !changed || race != "" || !slices.Equal(literals(dump), []string{stage.before}) {
      t.Fatalf("%s: changed=%v error=%v, want the literal %s", stage.name, changed, err, stage.before)
    }
    dump, mode, _, err := snapshotGraphState(session)
    if err != nil || mode != serveModeReload || !slices.Equal(literals(dump), []string{stage.after}) {
      t.Fatalf("the request after %s: mode=%s error=%v, want a reload with the literal %s", stage.name, mode, err, stage.after)
    }
    if _, mode, changed, err := snapshotGraphState(session); err != nil || changed || mode != serveModeUnchanged {
      t.Fatalf("the second request after %s: mode=%s changed=%v error=%v", stage.name, mode, changed, err)
    }
  }

  // The request has compared the schema when it looks at the sources, and the
  // open mapper may still use the former one.
  writeGraphFile(t, index, source+"export type { Answer } from \"./answer.data\";\n")
  var once sync.Once
  session.disk.metadata = func(path string) diskMetadata {
    if filepath.Base(path) == filepath.Base(index) {
      once.Do(func() { writeGraphFile(t, schema, "4") })
    }
    return readDiskMetadata(path)
  }
  for step, want := range []string{serveModeRebuild, serveModeReload, serveModeUnchanged} {
    if _, mode, _, err := snapshotGraphState(session); err != nil || mode != want {
      t.Fatalf("request %d after a schema that moved behind its comparison: mode=%s error=%v, want %s", step+1, mode, err, want)
    }
  }

  const reference = 100
  file := diskMetadata{status: diskFile, device: 1, size: 3, modified: 99, changed: 99}
  with := func(change func(*diskMetadata)) diskMetadata {
    metadata := file
    change(&metadata)
    return metadata
  }
  directory := with(func(m *diskMetadata) { m.status = diskDirectory })
  missing := diskMetadata{status: diskMissing}
  written := with(func(m *diskMetadata) { m.modified, m.changed = 900, 900 })
  exists, absent := diskState{Exists: true, Realpath: "/none/dir/a"}, diskState{}
  known := func(state diskState, metadata diskMetadata) map[string]mappingInput {
    return map[string]mappingInput{"/none/dir/a": {state: state, metadata: metadata}}
  }
  for _, input := range []struct {
    name   string
    disk   map[string]diskMetadata
    state  diskState
    known  map[string]mappingInput
    stands bool
  }{
    {"an old file", map[string]diskMetadata{"a": file}, exists, nil, true},
    {"a file of the reference's tick", map[string]diskMetadata{"a": with(func(m *diskMetadata) { m.modified = reference })}, exists, nil, false},
    {"a file moved here during the load", map[string]diskMetadata{"a": with(func(m *diskMetadata) { m.changed = reference })}, exists, nil, false},
    {"a file of a device without a reference", map[string]diskMetadata{"a": with(func(m *diskMetadata) { m.device = 2 })}, exists, nil, false},
    {"a pipe", map[string]diskMetadata{"a": with(func(m *diskMetadata) { m.status = diskOther })}, exists, nil, false},
    {"a file missing from an old directory", map[string]diskMetadata{"dir": directory}, absent, nil, true},
    {"a file missing with its directory", map[string]diskMetadata{"none": directory}, absent, nil, true},
    {"a file removed during the load", map[string]diskMetadata{"dir": with(func(m *diskMetadata) { m.status, m.modified = diskDirectory, reference })}, absent, nil, false},
    {"a known file with a stamp from the future", map[string]diskMetadata{"a": written}, exists, known(exists, written), true},
    {"a known file written again", map[string]diskMetadata{"a": written}, exists, known(exists, file), false},
    {"a known file with other bytes", map[string]diskMetadata{"a": file}, exists, known(diskState{Exists: true, Hash: [32]byte{1}, Realpath: exists.Realpath}, file), false},
    {"a known file removed", map[string]diskMetadata{"dir": directory}, absent, known(exists, file), false},
    {"a known absence", nil, absent, known(absent, missing), true},
  } {
    witness := newDiskWitness(root)
    witness.metadata = func(path string) diskMetadata {
      if metadata, ok := input.disk[filepath.Base(path)]; ok {
        return metadata
      }
      return missing
    }
    basis := mappingBasis{references: map[uint64]int64{1: reference}, known: input.known}
    states := map[string]diskState{"/none/dir/a": input.state}
    basis.supersede(witness, []string{"/none/dir/a", "/none/dir/unrecorded"}, states)
    if len(states) != 1 || states["/none/dir/a"].Superseded == input.stands {
      t.Errorf("%s: superseded=%v, want %v", input.name, states["/none/dir/a"].Superseded, !input.stands)
    }
  }

  t.Run("a replaced link", func(t *testing.T) {
    link := filepath.Join(t.TempDir(), "link")
    if err := os.Symlink(root, link); err != nil {
      if runtime.GOOS == "windows" {
        t.Skipf("this account may not create symbolic links: %v", err)
      }
      t.Fatal(err)
    }
    if own, target := readLinkMetadata(link), readDiskMetadata(link); own.status == diskMissing || target.status != diskDirectory || own.inode == target.inode {
      t.Errorf("the link's own metadata %+v is that of its target %+v", own, target)
    }
    witness := newDiskWitness(root)
    witness.metadata = func(string) diskMetadata { return file }
    if now := diskTime(time.Now().Add(time.Hour)); !readLinkMetadata(link).precedes(now) || readLinkMetadata(link).precedes(diskTime(time.Now().Add(-time.Hour))) {
      t.Errorf("the wall clock and the stamps of the link count differently")
    }
    basis := mappingBasis{started: 50, references: map[uint64]int64{1: reference}}
    for _, input := range []struct {
      name   string
      own    diskMetadata
      stands bool
    }{
      {"an old link", with(func(m *diskMetadata) { m.status = diskOther }), true},
      {"a link made during the load", with(func(m *diskMetadata) { m.status, m.modified, m.changed = diskOther, reference, reference }), false},
      {"an old link moved here during the load", with(func(m *diskMetadata) { m.status, m.changed = diskOther, reference }), false},
      {"an old link of a device without a reference", with(func(m *diskMetadata) { m.status, m.device, m.modified, m.changed = diskOther, 2, 49, 49 }), true},
      {"a link of such a device moved here during the load", with(func(m *diskMetadata) { m.status, m.device, m.modified, m.changed = diskOther, 2, 49, 50 }), false},
      {"a link removed meanwhile", missing, false},
    } {
      witness.linkMetadata = func(path string) diskMetadata {
        if path == link {
          return input.own
        }
        return file
      }
      if basis.stands(witness, filepath.Join(link, "a"), exists) != input.stands {
        t.Errorf("%s: want stands=%v", input.name, input.stands)
      }
    }
  })
}
