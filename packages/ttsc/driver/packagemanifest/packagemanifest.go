// Package packagemanifest reads package.json files the way Node and
// TypeScript do, for the Go config evaluators, compiler discovery and the lint
// rules that read a project's manifest.
package packagemanifest

import (
  "bytes"
  "encoding/json"
  "os"
  "path/filepath"
)

// utf8BOM is the byte order mark an editor or Windows PowerShell 5 writes at
// the start of a UTF-8 file.
var utf8BOM = []byte{0xEF, 0xBB, 0xBF}

// Unmarshal decodes a package.json body into value. A leading UTF-8 byte order
// mark is skipped, as Node and TypeScript skip it; any other malformed JSON
// keeps encoding/json's error.
//
// @evidence contracts/common.md#principled-implementation Exactly the leading encoding marker Node's package reader strips is removed before strict decoding.
// @evidence contracts/common.md#clear-and-simple-design One decoder serves every Go reader of a user-authored or installed manifest.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No other byte is altered, so malformed manifests still fail.
// @evidence contracts/common.md#meaningful-documentation The comment names the accepted marker, its source and the unchanged error.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The decoder works on supplied bytes and performs no platform operation.
// @evidence contracts/performance.md#efficient-algorithms A constant prefix check precedes one decode of the body.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each manifest body is decoded for its caller.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained beyond the decoded value.
func Unmarshal(body []byte, value any) error {
  return json.Unmarshal(Text(body), value)
}

// Text returns a package.json body's JSON text, for a reader that needs its own
// decoder, such as one that keeps the order of an object's keys. A leading
// UTF-8 byte order mark is skipped, as Node and TypeScript skip it.
//
// @evidence contracts/common.md#principled-implementation Exactly the leading encoding marker Node's package reader strips is removed; the rest is the manifest's own text.
// @evidence contracts/common.md#clear-and-simple-design Unmarshal and every reader with its own decoder share this one marker rule.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No other byte is altered, so malformed manifests still fail in the caller's decoder.
// @evidence contracts/common.md#meaningful-documentation The comment names the accepted marker, its source and the reader it serves.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Text works on supplied bytes and performs no platform operation.
// @evidence contracts/performance.md#efficient-algorithms A constant prefix check returns a subslice without copying.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each manifest body is prepared for its caller.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result shares the caller's bytes and retains nothing else.
func Text(body []byte) []byte {
  return bytes.TrimPrefix(body, utf8BOM)
}

// NearestType mirrors Node's package-scope lookup for the nearest package.json
// above location: the walk stops at the FIRST manifest it finds, and a
// manifest declaring no "type" means "commonjs" rather than a reason to keep
// climbing. A manifest that does not parse still bounds the scope, and
// reaching the filesystem root without one also means "commonjs". The location
// is made absolute first, so a relative config path cannot end the walk at "."
// after a single step.
//
// @evidence contracts/common.md#principled-implementation The first manifest bounds the scope as Node's lookup does, and its "type" is decoded through Unmarshal.
// @evidence contracts/common.md#clear-and-simple-design The banner, strip and lint config evaluators share this one lookup instead of three copies.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Only a "module" type selects ES modules; every other outcome is Node's CommonJS default.
// @evidence contracts/common.md#meaningful-documentation The comment states the stop rule, the defaults and why the location is made absolute.
// @evidence contracts/portability.md#os-neutral-implementation filepath.Abs, Dir and Join follow native paths, and the walk ends at the native root.
// @evidence contracts/performance.md#efficient-algorithms One read per ancestor until the first manifest, then one decode.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work A manifest can change between config loads, so each call reads current bytes.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources os.ReadFile closes its handle and nothing is retained.
func NearestType(location string) string {
  absolute, err := filepath.Abs(location)
  if err != nil {
    absolute = location
  }
  for directory := filepath.Dir(absolute); ; {
    raw, err := os.ReadFile(filepath.Join(directory, "package.json"))
    if err == nil {
      var manifest struct {
        Type string `json:"type"`
      }
      if Unmarshal(raw, &manifest) == nil && manifest.Type == "module" {
        return "module"
      }
      return "commonjs"
    }
    parent := filepath.Dir(directory)
    if parent == directory {
      return "commonjs"
    }
    directory = parent
  }
}
