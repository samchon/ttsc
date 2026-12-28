package wirefixture

import (
  "errors"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

type wireItem struct {
  Name  string `json:"name"`
  Count int    `json:"count,omitempty"`
}

type wireMessage struct {
  Kind  string              `json:"kind"`
  Next  *wireItem           `json:"next,omitempty"`
  Items []wireItem          `json:"items,omitempty"`
  Named map[string]wireItem `json:"named,omitempty"`
  Local int                 `json:"-"`
  state int
}

// wireLoose writes its text back in upper case.
type wireLoose struct {
  Text wireUpper `json:"text"`
}

type wireUpper string

func (value wireUpper) MarshalText() ([]byte, error) {
  return []byte(strings.ToUpper(string(value))), nil
}

type wireBroken struct {
  Text wireRefusal `json:"text"`
}

type wireRefusal string

func (wireRefusal) MarshalText() ([]byte, error) { return nil, errors.New("not writable") }

// TestCompareNamesEachDifference verifies the comparison that holds the Go
// messages to those of the JavaScript launcher.
//
// Every host's message test is one call of Compare. A comparison that lets a
// renamed, lost or respelled member pass makes all of them pass with it.
//
//  1. Compare a message with a type that has exactly its members.
//  2. Change one side per row and require the member in the error.
//  3. Compare with a missing file, a broken one and an unknown message.
//
// @evidence contracts/testing.md#behavioral-verification The production comparison reads real files and reflects over real types.
// @evidence contracts/testing.md#independent-expectations Each message and each member that must be named is authored in the row.
// @evidence contracts/testing.md#distinguishing-cases A member set in one of two instances beside one set in none, a host's own member beside a wire one, a left-out member beside an unknown one, and a respelled value beside an equal one.
// @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory; it starts no process.
func TestCompareNamesEachDifference(t *testing.T) {
  file := filepath.Join(t.TempDir(), "messages.json")
  for _, c := range []struct {
    name    string
    message string
    target  any
    omit    []string
    reason  string
  }{
    {name: "every member once", message: `{"kind":"a","next":{"name":"b"},"items":[{"name":"c"},{"name":"d","count":1}],"named":{"x":{"name":"e"}}}`, target: &wireMessage{state: 1}},
    {name: "a member of the type that no message sets", message: `{"kind":"a","items":[{"name":"c"}]}`, target: &wireMessage{}, reason: "never sets wirefixture.wireItem.Count, wirefixture.wireMessage.Named, wirefixture.wireMessage.Next"},
    {name: "a member that the type lacks", message: `{"name":"a","count":1,"size":2}`, target: &wireItem{}, reason: `unknown field "size"`},
    {name: "the same member left out", message: `{"name":"a","count":1,"size":2}`, target: &wireItem{}, omit: []string{"size"}},
    {name: "a left-out member that is gone", message: `{"name":"a","count":1}`, target: &wireItem{}, omit: []string{"size"}, reason: `no member "size" to leave out`},
    {name: "a member of a member left out", message: `{"kind":"a","next":{"name":"b","size":2},"items":[{"name":"c","count":1}],"named":{"x":{"name":"e"}}}`, target: &wireMessage{}, omit: []string{"next.size"}},
    {name: "the same member kept", message: `{"kind":"a","next":{"name":"b","size":2},"items":[{"name":"c","count":1}],"named":{"x":{"name":"e"}}}`, target: &wireMessage{}, reason: `unknown field "size"`},
    {name: "a left-out member of a text", message: `{"name":"a","count":1}`, target: &wireItem{}, omit: []string{"name.size"}, reason: `no member "name.size" to leave out`},
    {name: "another kind of value", message: `{"name":1,"count":1}`, target: &wireItem{}, reason: "cannot unmarshal number"},
    {name: "a value written another way", message: `{"text":"a"}`, target: &wireLoose{}, reason: "and written as"},
    {name: "the same value", message: `{"text":"A"}`, target: &wireLoose{}},
    {name: "a value that cannot be written", message: `{"text":"a"}`, target: &wireBroken{}, reason: "not writable"},
  } {
    if err := os.WriteFile(file, []byte(`{"message":`+c.message+`}`), 0o644); err != nil {
      t.Fatal(err)
    }
    if err := Compare(file, "message", c.target, c.omit...); (err == nil) != (c.reason == "") || err != nil && !strings.Contains(err.Error(), c.reason) {
      t.Errorf("%s: %v, want %q", c.name, err, c.reason)
    }
  }

  if err := Compare(file, "other", &wireItem{}); err == nil || !strings.Contains(err.Error(), `no message "other"`) {
    t.Errorf("an unknown message: %v", err)
  }
  if err := os.WriteFile(file, []byte("{"), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := Compare(file, "message", &wireItem{}); err == nil {
    t.Error("a broken file was compared")
  }
  if err := Compare(filepath.Join(filepath.Dir(file), "none.json"), "message", &wireItem{}); !errors.Is(err, os.ErrNotExist) {
    t.Errorf("a missing file: %v", err)
  }
}
