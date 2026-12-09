//go:build !ttsc_typescript_7_1

package driver

func (fs casePolicyFS) UseCaseSensitiveFileNames() bool {
  return fs.policy
}
