package evidence

import (
  "path/filepath"
  "strings"
)

// generalRelativeProjectPath is the form the shortcut stands in for, kept here
// so the comparison is against the rule rather than against a remembered answer.
func generalRelativeProjectPath(root string, absolute string) (string, bool) {
  if root == "" || absolute == "" {
    return "", false
  }
  relative, err := filepath.Rel(root, absolute)
  if err != nil {
    return "", false
  }
  relative = strings.ReplaceAll(relative, "\\", "/")
  if relative == ".." || strings.HasPrefix(relative, "../") {
    return "", false
  }
  return strings.TrimPrefix(relative, "./"), true
}
