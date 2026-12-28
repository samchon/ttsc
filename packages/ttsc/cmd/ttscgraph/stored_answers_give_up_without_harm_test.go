package main

import (
  "bytes"
  "crypto/sha256"
  "encoding/binary"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestStoredAnswersGiveUpWithoutHarm verifies a file that cannot be read,
// written or believed costs a build and nothing else.
//
// The stored answer is an optimization. A server that failed with it, or that
// kept adding steps to a file no reader can follow, would be worse than one
// without it.
//
//  1. Open the storage of a project without an installation.
//  2. Read a step whose length exceeds the file, and one whose checked header is
//     no step.
//  3. Restore an answer under a malformed config, a config with an absent or a
//     malformed reference, and with an origin that is no JSON.
//  4. Record an edit after another server took the file, after the folder left,
//     and on a file and in a folder that refuse to be written.
//
// @evidence contracts/testing.md#behavioral-verification The real storage reads and writes files of a real project; the restored session and the generation it goes on from are read.
// @evidence contracts/testing.md#independent-expectations Nothing is restored from a file that proves nothing, and a storage that lost its place names no generation, so its next step cannot follow a wrong one.
// @evidence contracts/testing.md#distinguishing-cases The frame, the header, the config, its reference and the origin are damaged alone, each behind the checks before it. A taken file still accepts a step, a missing one does not.
// @evidence contracts/testing.md#execution-ownership The storage runs in this process below the test's own node_modules, without a Git command. The refused writes need file modes, so Windows and a superuser leave them out.
func TestStoredAnswersGiveUpWithoutHarm(t *testing.T) {
  host := sourceServeHost()
  host.executable = "graph unit"
  if openStoredAnswers(filepath.Join(t.TempDir(), "absent"), "tsconfig.json", nil, host, driver.LoadProgramOptions{}) != nil {
    t.Error("a project without an installation has a file")
  }

  frame := func(length int, header string) []byte {
    sum := sha256.Sum256([]byte(header))
    return append(append(binary.LittleEndian.AppendUint64(nil, uint64(length)), sum[:]...), header...)
  }
  for name, content := range map[string][]byte{"cut": frame(7, "header"), "foreign": frame(6, "header")} {
    if _, _, complete := readStoredStep(content); complete {
      t.Errorf("a %s step was read", name)
    }
  }

  answers, session, first := storedProject(t)
  stored, err := os.ReadFile(answers.path)
  if err != nil {
    t.Fatal(err)
  }
  whole, _, ok := readStoredStep(stored)
  if !ok {
    t.Fatal("no first step")
  }
  refuses := func(name string) {
    t.Helper()
    if restored := answers.restore(nil); restored != nil {
      _ = restored.Close()
      t.Errorf("%s: the answer was restored", name)
    }
  }
  config := filepath.Join(answers.cwd, "tsconfig.json")
  authored, err := os.ReadFile(config)
  if err != nil {
    t.Fatal(err)
  }
  writeGraphFile(t, config, "{ malformed")
  refuses("a malformed config")
  writeGraphFile(t, config, `{ "files": [], "references": [{ "path": "./lost" }] }`)
  refuses("an absent reference")
  malformed := filepath.Join(answers.cwd, "malformed.json")
  writeGraphFile(t, malformed, "{ malformed")
  writeGraphFile(t, config, `{ "files": [], "references": [{ "path": "./malformed.json" }] }`)
  refuses("a malformed reference")
  if err := os.Remove(malformed); err != nil {
    t.Fatal(err)
  }
  writeGraphFile(t, config, string(authored))
  restored := answers.restore(nil)
  if restored == nil {
    t.Fatal("the undamaged answer was not restored")
  }
  _ = restored.Close()
  damaged := whole
  damaged.Proof.Origin = []byte("{")
  writeGraphFile(t, answers.path, string(encodeStoredStep(damaged)))
  refuses("an origin that is no JSON")

  edits := 0
  record := func() {
    t.Helper()
    edits++
    writeGraphFile(t, filepath.Join(answers.cwd, "src", "index.ts"), "export class AfterEdit"+string(rune('A'+edits))+" {}\n")
    // The storage follows the session again, as after a first answer.
    answers.generation = session.graphStore.generation
    recordSnapshot(t, answers, session, serveModeIncremental)
  }

  // The file has grown out of proportion, and ends with another server's answer.
  taken := whole
  taken.Generation = "another server"
  writeGraphFile(t, answers.path, string(encodeStoredStep(taken)))
  answers.first = 1
  if record(); answers.generation != "" {
    t.Errorf("a storage goes on from %q in the file of another server", answers.generation)
  }
  if answer := answers.load(); answer == nil || answer.generation != "another server" {
    t.Error("the answer of the other server is gone")
  }

  if runtime.GOOS != "windows" && os.Geteuid() != 0 {
    for _, refusal := range []struct {
      path string
      mode os.FileMode
    }{{answers.path, 0o400}, {answers.path, 0o200}, {filepath.Dir(answers.path), 0o500}} {
      writeGraphFile(t, answers.path, string(stored))
      if err := os.Chmod(refusal.path, refusal.mode); err != nil {
        t.Fatal(err)
      }
      switch refusal.mode {
      case 0o200:
        refuses("a file that cannot be read")
      case 0o400:
        if record(); answers.generation != "" {
          t.Error("a step that was not written is followed")
        }
      default:
        if answers.replace(whole); answers.generation != "" {
          t.Error("an answer that was not written is followed")
        }
      }
      if err := os.Chmod(refusal.path, 0o700); err != nil {
        t.Fatal(err)
      }
      if now, err := os.ReadFile(answers.path); err != nil || !bytes.Equal(now, stored) {
        t.Errorf("mode %o: the file changed (%v)", refusal.mode, err)
      }
    }
  }

  if err := os.RemoveAll(filepath.Dir(filepath.Dir(answers.path))); err != nil {
    t.Fatal(err)
  }
  refuses("a missing folder")
  if record(); answers.generation != "" {
    t.Error("a step without a folder is followed")
  }
  if first.Generation == session.graphStore.generation {
    t.Error("the session did not go on")
  }
}
