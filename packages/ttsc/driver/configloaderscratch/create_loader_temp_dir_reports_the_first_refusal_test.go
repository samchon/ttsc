package configloaderscratch

import (
  "errors"
  "os"
  "strings"
  "syscall"
  "testing"
)

// TestCreateLoaderTempDirReportsTheFirstRefusal verifies which bases the config
// loader allocator asks, and which failure it returns.
//
//  1. Let bases refuse in every way a base can, then accept or run out.
//  2. Let a base fail for a reason another base would not change.
//  3. Offer one base twice, and offer none.
//
// @evidence contracts/testing.md#behavioral-verification Runs the allocator's own loop over supplied bases and records every base it asks.
// @evidence contracts/testing.md#independent-expectations Each row writes out the bases asked and the result; the failures are the system's error values.
// @evidence contracts/testing.md#distinguishing-cases Each kind of refusal goes on to the next base while another failure stops; two different refusals tell the first from the last, and a repeated base is asked once.
// @evidence contracts/testing.md#execution-ownership The unit supplies bases and answers as values and touches no directory.
func TestCreateLoaderTempDirReportsTheFirstRefusal(t *testing.T) {
  full := errors.New("no space left")
  for _, row := range []struct {
    name    string
    bases   string
    answers map[string]error
    asked   string
    created string
    failure error
  }{
    {name: "the first accepts", bases: "a b", asked: "a", created: "a/loader"},
    {name: "each refusal goes on", bases: "a b c d e", asked: "a b c d e", created: "e/loader", answers: map[string]error{
      "a": os.ErrPermission, "b": os.ErrNotExist, "c": syscall.ENOTDIR, "d": syscall.EROFS,
    }},
    {name: "every base refuses", bases: "a b", asked: "a b", failure: os.ErrPermission, answers: map[string]error{
      "a": os.ErrPermission, "b": os.ErrNotExist,
    }},
    {name: "another failure stops", bases: "a b c", asked: "a b", failure: full, answers: map[string]error{
      "a": os.ErrPermission, "b": full,
    }},
    {name: "a repeated base", bases: "a a b", asked: "a b", created: "b/loader", answers: map[string]error{"a": os.ErrPermission}},
    {name: "an unqualified base", bases: "- b", asked: "b", created: "b/loader"},
  } {
    var bases []func() string
    for _, base := range strings.Fields(row.bases) {
      bases = append(bases, func() string { return strings.TrimPrefix(base, "-") })
    }
    var asked []string
    created, err := createInFirstBase("config.ts", bases, func(base string) (string, error) {
      asked = append(asked, base)
      if failure := row.answers[base]; failure != nil {
        return "", failure
      }
      return base + "/loader", nil
    })
    if created != row.created || err != row.failure || strings.Join(asked, " ") != row.asked {
      t.Errorf("%s: asked %v, created %q, failed with %v", row.name, asked, created, err)
    }
  }

  created, err := createInFirstBase("config.ts", []func() string{func() string { return "" }}, func(string) (string, error) {
    t.Error("a base was asked although none qualifies")
    return "", nil
  })
  if created != "" || err == nil || !strings.Contains(err.Error(), "no writable private temporary directory on the volume of config.ts") {
    t.Errorf("without a base: created %q, failed with %v", created, err)
  }
}
