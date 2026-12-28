package main

import (
  "bytes"
  "encoding/json"
  "fmt"
  "hash/fnv"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/lint/linthost"
)

// TestRuleCodesAreAppendedAndNeverMoved verifies what a run of the generator
// does to the ledger of diagnostic codes.
//
// A published code stays with its rule, also after the rule is gone. A ledger
// that is missing or damaged must therefore stop the generator, which would
// otherwise number every rule again.
//
//  1. Add a rule to a ledger that also names a removed one. Require the text.
//  2. Run again. Require that the file is not written.
//  3. Give a copy of the package's own ledger its rules. Require no change.
//  4. Run over ledgers that are missing, damaged, empty or ambiguous, and write
//     where nothing can be written. Require each reason, and an untouched file.
//
// @evidence contracts/testing.md#behavioral-verification Runs the generator's own update over ledgers on disk and compares their whole text.
// @evidence contracts/testing.md#independent-expectations The code of a new rule is the FNV-1a hash of its name in the reserved band, computed here with the standard library, and the other codes are authored.
// @evidence contracts/testing.md#distinguishing-cases A new, a kept and a removed rule stand in one ledger. Each damaged ledger fails for a reason of its own, and an old time of change shows a file that was written again with the same text.
// @evidence contracts/testing.md#execution-ownership Every ledger lies in a temporary folder, and the package's own is only read.
func TestRuleCodesAreAppendedAndNeverMoved(t *testing.T) {
  module := func(text string) (string, string) {
    root := t.TempDir()
    file := filepath.Join(root, "linthost", "rule_codes.json")
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return root, file
  }
  read := func(file string) string {
    t.Helper()
    text, err := os.ReadFile(file)
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }

  hash := fnv.New32a()
  hash.Write([]byte("new/rule"))
  want := fmt.Sprintf("{\n  \"kept/rule\": 9001,\n  \"new/rule\": %d,\n  \"removed/rule\": 9002\n}\n", 9000+hash.Sum32()%9000)
  root, file := module(`{"removed/rule":9002,"kept/rule":9001}`)
  updateLedger(root, []string{"new/rule", "kept/rule"})
  if got := read(file); got != want {
    t.Fatalf("the ledger is %q, want %q", got, want)
  }
  old := time.Now().Add(-time.Hour).Truncate(time.Second)
  if err := os.Chtimes(file, old, old); err != nil {
    t.Fatal(err)
  }
  updateLedger(root, []string{"kept/rule", "new/rule"})
  if info, err := os.Stat(file); err != nil || !info.ModTime().Equal(old) || read(file) != want {
    t.Fatalf("a ledger without a new rule was written again: %v %v", info, err)
  }

  own := strings.ReplaceAll(read(filepath.Join("..", "..", "linthost", "rule_codes.json")), "\r\n", "\n")
  root, file = module(own)
  updateLedger(root, linthost.AllRuleNames())
  if read(file) != own {
    t.Error("the ledger of the package lacks a rule: run go generate in packages/lint/linthost")
  }

  failure := func(run func()) (reason string) {
    defer func() { reason = fmt.Sprint(recover()) }()
    run()
    return ""
  }
  if reason := failure(func() { updateLedger(t.TempDir(), nil) }); !strings.Contains(reason, "rule_codes.json") {
    t.Errorf("a missing ledger ends with %q", reason)
  }
  for text, want := range map[string]string{
    "{":                   "parse ",
    "{}":                  " is empty; restore it from version control",
    `{"a":9001,"b":9001}`: "share diagnostic code 9001",
  } {
    root, file := module(text)
    if reason := failure(func() { updateLedger(root, []string{"new/rule"}) }); !strings.Contains(reason, want) {
      t.Errorf("%s ends with %q, want %q", text, reason, want)
    }
    if read(file) != text {
      t.Errorf("%s was overwritten with %q", text, read(file))
    }
  }

  _, file = module("{}")
  for _, blocked := range []string{filepath.Join(file, "below", "a.json"), filepath.Dir(file)} {
    if reason := failure(func() { writeFile(blocked, []byte("{}")) }); reason == "<nil>" {
      t.Errorf("%s was written", blocked)
    }
  }
  content, err := json.Marshal(map[string]int32{"a": 9000})
  if err != nil {
    t.Fatal(err)
  }
  fresh := filepath.Join(t.TempDir(), "new", "a.json")
  writeFile(fresh, content)
  if !bytes.Equal([]byte(read(fresh)), content) {
    t.Errorf("a new file holds %q", read(fresh))
  }
}
