package driver

import "github.com/microsoft/typescript-go/shim/tspath"

func (fs casePolicyFS) CaseSensitivity() tspath.CaseSensitivity {
  return fs.policy
}
