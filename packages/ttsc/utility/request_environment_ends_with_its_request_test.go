package utility

import (
  "os"
  "strings"
  "testing"
)

// TestRequestEnvironmentEndsWithItsRequest verifies that a request's variables
// reach only that request.
//
// One host serves every invocation of a build tool. A variable that stays, or
// one that is not put back, changes the answer of a later request without any
// change of a file.
//
//  1. Apply a request that replaces, removes and adds variables, and read them
//     during the request and after it.
//  2. Refuse a request with an impossible name and require every variable back.
//  3. Choose, for each earlier value, whether the snapshot is published, and
//     read the variable during the load and after it.
//
// @evidence contracts/testing.md#behavioral-verification The production functions change the process environment, which the case reads back.
// @evidence contracts/testing.md#independent-expectations The authored values before and during a request state every reading.
// @evidence contracts/testing.md#distinguishing-cases Set, empty and absent variables, each replaced and removed; a refused request; each publication choice over each earlier value.
// @evidence contracts/testing.md#execution-ownership In-package sequential Go unit; the test framework restores the environment.
func TestRequestEnvironmentEndsWithItsRequest(t *testing.T) {
  const set, empty, absent = "TTSC_UNIT_REQUEST_SET", "TTSC_UNIT_REQUEST_EMPTY", "TTSC_UNIT_REQUEST_ABSENT"
  // Setenv registers the restoration that a later Unsetenv needs.
  t.Setenv(set, "before")
  t.Setenv(empty, "")
  t.Setenv(absent, "")
  if err := os.Unsetenv(absent); err != nil {
    t.Fatal(err)
  }
  expect := func(label string, want map[string]*string) {
    t.Helper()
    for _, name := range []string{set, empty, absent} {
      value, found := os.LookupEnv(name)
      if expected := want[name]; found != (expected != nil) || found && value != *expected {
        t.Errorf("%s: %s is %q, %v", label, name, value, found)
      }
    }
  }
  text := func(value string) *string { return &value }
  before := map[string]*string{set: text("before"), empty: text("")}
  for label, environment := range map[string]map[string]*string{
    "replaced": {set: text("during"), empty: text("during"), absent: text("during")},
    "emptied":  {set: text(""), empty: text(""), absent: text("")},
    "removed":  {},
  } {
    // An absent key of the expectation is a null of the request.
    request := map[string]*string{set: environment[set], empty: environment[empty], absent: environment[absent]}
    restore, err := applyRequestEnvironment(request)
    if err != nil {
      t.Fatalf("%s: %v", label, err)
    }
    expect(label, environment)
    restore()
    expect(label+" and restored", before)

    request["TTSC\x00UNIT"] = text("x")
    if restore, err := applyRequestEnvironment(request); err == nil || restore != nil || !strings.Contains(err.Error(), "invalid request environment") {
      t.Errorf("%s: an impossible name was applied: %v", label, err)
    }
    expect(label+" and refused", before)
  }

  const publish = "TTSC_COMPILATION_SNAPSHOT_PUBLISH"
  t.Setenv(publish, "")
  yes, no := true, false
  for _, earlier := range []*string{nil, text(""), text("0"), text("1")} {
    for _, choice := range []struct {
      publish *bool
      during  *string
    }{{nil, earlier}, {&yes, text("1")}, {&no, text("0")}} {
      if err := os.Unsetenv(publish); err != nil {
        t.Fatal(err)
      }
      if earlier != nil {
        if err := os.Setenv(publish, *earlier); err != nil {
          t.Fatal(err)
        }
      }
      reads := func(label string, want *string) {
        t.Helper()
        if value, found := os.LookupEnv(publish); found != (want != nil) || found && value != *want {
          t.Errorf("%s: publication is %q, %v", label, value, found)
        }
      }
      restore := setSnapshotPublish(choice.publish)
      reads("during the load", choice.during)
      restore()
      reads("after the load", earlier)
    }
  }
}
