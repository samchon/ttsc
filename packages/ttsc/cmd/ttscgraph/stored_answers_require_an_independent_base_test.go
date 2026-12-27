package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/binary"
  "encoding/gob"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestStoredAnswersRequireAnIndependentBase verifies that losing the first
// record costs one rebuild, even when the next record has a whole proof (#3452).
//
//  1. Store a source edit and a reload in separate projects. Keep only the
//     second record of each, with its original bytes and checksum.
//  2. Refuse both records and check the full rebuild and the next warm start.
//  3. Frame an otherwise valid answer with a missing map or an impossible
//     shard size. Refuse each before applying it.
//
// @evidence contracts/testing.md#behavioral-verification The graph session publishes and records real changes. A new session reads the damaged file through the production restore path.
// @evidence contracts/testing.md#independent-expectations A dependent transaction omits the unchanged sources. Its author supplies the expected complete shard count and generation for both restarts.
// @evidence contracts/testing.md#distinguishing-cases An edit needs the previous proof and shards. A reload needs only the previous shards. The malformed headers carry valid checksums.
// @evidence contracts/testing.md#execution-ownership In-process Go unit over temporary projects. The supplied Git command starts no process.
func TestStoredAnswersRequireAnIndependentBase(t *testing.T) {
  for _, mode := range []string{serveModeIncremental, serveModeReload} {
    answers, session, first := storedProject(t)
    if mode == serveModeReload {
      writeGraphFile(t, filepath.Join(answers.cwd, "package.json"), "{}")
    } else {
      writeGraphFile(t, filepath.Join(answers.cwd, "src", "index.ts"), "export class AfterEdit {}\n")
    }
    next := recordSnapshot(t, answers, session, mode)
    if next.BaseGeneration != first.Generation || len(next.Upserts) >= len(session.graphStore.shards) {
      t.Fatalf("%s did not leave any shard to its base", mode)
    }
    content, err := os.ReadFile(answers.path)
    if err != nil {
      t.Fatal(err)
    }
    whole, suffix, ok := readStoredStep(content)
    if !ok || len(suffix) == 0 {
      t.Fatalf("%s did not leave two records", mode)
    }
    writeGraphFile(t, answers.path, string(suffix))
    func() {
      defer func() {
        if problem := recover(); problem != nil {
          t.Errorf("%s restored a step without its base and panicked: %v", mode, problem)
        }
      }()
      if restored := answers.restore(nil); restored != nil {
        restored.Close()
        t.Errorf("%s restored a step without its base", mode)
      }
    }()
    if t.Failed() {
      continue
    }
    checkStoredRecovery(t, answers, session.graphStore)
    if mode != serveModeReload {
      continue
    }
    for _, damage := range []string{"sources", "ignored", "configs", "inputs", "folders", "negative", "empty"} {
      step := whole
      step.Shards = slices.Clone(whole.Shards)
      switch damage {
      case "sources":
        step.Proof.Sources = nil
      case "ignored":
        step.Proof.Ignored = nil
      case "configs":
        step.Proof.Configs = nil
      case "inputs":
        step.Proof.Inputs = nil
      case "folders":
        step.Proof.Folders = nil
      case "negative":
        step.Shards[0].Size = -1
      case "empty":
        step.Shards[0].Size = 0
      }
      var header bytes.Buffer
      if err := gob.NewEncoder(&header).Encode(step); err != nil {
        t.Fatal(err)
      }
      sum := sha256.Sum256(header.Bytes())
      frame := binary.LittleEndian.AppendUint64(nil, uint64(header.Len()))
      frame = append(frame, sum[:]...)
      frame = append(frame, header.Bytes()...)
      for _, shard := range step.Shards {
        frame = append(frame, shard.encoded...)
      }
      if _, _, accepted := readStoredStep(frame); accepted {
        t.Errorf("accepted a damaged record: %s", damage)
      }
    }
  }
}

func storedProject(t *testing.T) (*storedAnswers, *graphSession, *serveGraphSnapshot) {
  t.Helper()
  root := graphSessionFixture(t)
  if err := os.Mkdir(filepath.Join(root, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  host := sourceServeHost()
  host.executable = "graph unit"
  answers := openStoredAnswers(root, "tsconfig.json", nil, host, driver.LoadProgramOptions{})
  if answers == nil {
    t.Fatal("no graph storage")
  }
  session, err := openGraphSession(root, answers.tsconfig, nil, nil, host, answers.options, answers)
  if err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { session.Close() })
  return answers, session, recordSnapshot(t, answers, session, serveModeInitial)
}

func recordSnapshot(t *testing.T, answers *storedAnswers, session *graphSession, want string) *serveGraphSnapshot {
  t.Helper()
  snapshot, mode, _, err := snapshotGraphShardStateAs(session, true)
  if err != nil || snapshot == nil || mode != want {
    t.Fatalf("snapshot %q, want %q: %v", mode, want, err)
  }
  answers.record(session, snapshot)
  return snapshot
}

func checkStoredRecovery(t *testing.T, original *storedAnswers, want *serveGraphStore) {
  t.Helper()
  for _, warm := range []bool{false, true} {
    answers := openStoredAnswers(original.cwd, original.tsconfig, nil, original.host, original.options)
    session, err := openGraphSession(original.cwd, original.tsconfig, nil, nil, original.host, original.options, answers)
    if err != nil {
      t.Fatal(err)
    }
    defer session.Close()
    if (session.compiler == nil) != warm {
      t.Fatalf("restored = %v, want %v", session.compiler == nil, warm)
    }
    snapshot := recordSnapshot(t, answers, session, serveModeInitial)
    if snapshot.Generation != want.generation || len(snapshot.Upserts) != len(want.shards) {
      t.Fatalf("incomplete graph after restart, warm = %v", warm)
    }
  }
}
