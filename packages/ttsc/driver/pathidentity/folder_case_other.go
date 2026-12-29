//go:build !windows && !darwin

package pathidentity

// folderCase is nil because names always differ by letter case.
var folderCase func(folder string) LetterCase
