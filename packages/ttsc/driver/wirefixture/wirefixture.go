// Package wirefixture holds the Go hosts' message types to the messages the
// JavaScript launcher's units read and write.
//
// Only tests import it.
package wirefixture

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "reflect"
  "sort"
  "strings"
)

// Compare reports how the Go type of target, a pointer, differs from the
// message name recorded in file. omit names members of the message that another
// writer adds. A dot leads to a member of a member, as in telemetry.checkedFiles.
//
// The message must decode without an unknown member, set every member the type
// can write at least once, and encode back to itself. A member renamed, added
// or lost on the Go side therefore differs.
//
// @evidence contracts/common.md#principled-implementation Strict decoding finds a member the type lacks, the reflected walk finds one the message lacks, and encoding back finds a respelled one.
// @evidence contracts/common.md#clear-and-simple-design One comparison serves every message type, whatever package declares it.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The members come from the type itself, so no second list of names can go stale.
// @evidence contracts/common.md#meaningful-documentation The comment states what each pass detects.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Recorded paths are opaque text here.
// @evidence contracts/performance.md#efficient-algorithms One decode, one walk and one encode of a small recorded message.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each test compares its own message once.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing outlives the call.
func Compare(file, name string, target any, omit ...string) error {
  text, err := os.ReadFile(file)
  if err != nil {
    return err
  }
  var messages map[string]map[string]any
  if err := json.Unmarshal(text, &messages); err != nil {
    return err
  }
  message, ok := messages[name]
  if !ok {
    return fmt.Errorf("%s records no message %q", file, name)
  }
  for _, member := range omit {
    owner, path := message, strings.Split(member, ".")
    last := len(path) - 1
    for _, holder := range path[:last] {
      owner, _ = owner[holder].(map[string]any)
    }
    if _, ok := owner[path[last]]; !ok {
      return fmt.Errorf("%s has no member %q to leave out", name, member)
    }
    delete(owner, path[last])
  }
  // The members were read from JSON, so they are written back without an error.
  recorded, _ := json.Marshal(message)
  decoder := json.NewDecoder(bytes.NewReader(recorded))
  decoder.DisallowUnknownFields()
  if err := decoder.Decode(target); err != nil {
    return fmt.Errorf("%s: %w", name, err)
  }
  members := map[string]bool{}
  collect(reflect.ValueOf(target), members)
  var unset []string
  for member, set := range members {
    if !set {
      unset = append(unset, member)
    }
  }
  if len(unset) != 0 {
    sort.Strings(unset)
    return fmt.Errorf("%s never sets %s", name, strings.Join(unset, ", "))
  }
  written, err := json.Marshal(target)
  if err != nil {
    return err
  }
  var before, after any
  // Both texts come from the encoder, so they are read without an error.
  _ = json.Unmarshal(recorded, &before)
  _ = json.Unmarshal(written, &after)
  if !reflect.DeepEqual(before, after) {
    return fmt.Errorf("%s is recorded as\n%s\nand written as\n%s", name, recorded, written)
  }
  return nil
}

// collect records for every struct member below value whether any instance of
// its struct sets it.
func collect(value reflect.Value, members map[string]bool) {
  switch value.Kind() {
  case reflect.Pointer:
    if !value.IsNil() {
      collect(value.Elem(), members)
    }
  case reflect.Slice:
    for index := range value.Len() {
      collect(value.Index(index), members)
    }
  case reflect.Map:
    for iterator := value.MapRange(); iterator.Next(); {
      collect(iterator.Value(), members)
    }
  case reflect.Struct:
    for index := range value.NumField() {
      field := value.Type().Field(index)
      // A member tagged "-" belongs to the host alone.
      if !field.IsExported() && !field.Anonymous || field.Tag.Get("json") == "-" {
        continue
      }
      name := value.Type().String() + "." + field.Name
      members[name] = members[name] || !value.Field(index).IsZero()
      collect(value.Field(index), members)
    }
  }
}
