//go:build windows

package evidence

import "golang.org/x/sys/windows"

// denyListing puts an entry that denies the current user the list-directory
// right in front of a directory's access-control list, and returns the
// operation that writes the original list back.
func denyListing(directory string) (func() error, error) {
  user, err := windows.GetCurrentProcessToken().GetTokenUser()
  if err != nil {
    return nil, err
  }
  original, err := windows.GetNamedSecurityInfo(directory, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION)
  if err != nil {
    return nil, err
  }
  inherited, _, err := original.DACL()
  if err != nil {
    return nil, err
  }
  denied, err := windows.ACLFromEntries([]windows.EXPLICIT_ACCESS{{
    AccessPermissions: windows.FILE_LIST_DIRECTORY,
    AccessMode:        windows.DENY_ACCESS,
    Inheritance:       windows.NO_INHERITANCE,
    Trustee: windows.TRUSTEE{
      TrusteeForm:  windows.TRUSTEE_IS_SID,
      TrusteeType:  windows.TRUSTEE_IS_USER,
      TrusteeValue: windows.TrusteeValueFromSID(user.User.Sid),
    },
  }}, inherited)
  if err != nil {
    return nil, err
  }
  write := func(list *windows.ACL) error {
    return windows.SetNamedSecurityInfo(directory, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION, nil, nil, list, nil)
  }
  if err := write(denied); err != nil {
    return nil, err
  }
  return func() error { return write(inherited) }, nil
}
