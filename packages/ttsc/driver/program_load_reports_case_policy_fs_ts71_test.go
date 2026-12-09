//go:build ttsc_typescript_7_1

package driver

import "github.com/microsoft/typescript-go/shim/tspath"

func (fs casePolicyFS) CaseSensitivity() tspath.CaseSensitivity {
  return fs.policy
}
