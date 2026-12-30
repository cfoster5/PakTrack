//go:build windows

package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modExtRe     = regexp.MustCompile(`(?i)\.pak(\.disabled)?$`)
	stockChunkRe = regexp.MustCompile(`(?i)^pakchunk\d+-Windows(?:NoEditor|Client)?(?:[^a-z0-9]|$)`)

	errRecycleAborted = errors.New("recycle operation aborted")

	ole32DLL                    = windows.NewLazySystemDLL("ole32.dll")
	shell32DLL                  = windows.NewLazySystemDLL("shell32.dll")
	procCoInitializeEx          = ole32DLL.NewProc("CoInitializeEx")
	procCoUninitialize          = ole32DLL.NewProc("CoUninitialize")
	procCoCreateInstance        = ole32DLL.NewProc("CoCreateInstance")
	procSHCreateItemFromParsing = shell32DLL.NewProc("SHCreateItemFromParsingName")
	clsidFileOperation          = windows.GUID{Data1: 0x3AD05575, Data2: 0x8857, Data3: 0x4850, Data4: [8]byte{0x92, 0x77, 0x11, 0xB8, 0x5B, 0xDB, 0x8E, 0x09}}
	iidFileOperation            = windows.GUID{Data1: 0x947AAB5F, Data2: 0x0A5C, Data3: 0x4C13, Data4: [8]byte{0xB4, 0xD6, 0x4B, 0xF7, 0x83, 0x6F, 0xC9, 0xF8}}
	iidShellItem                = windows.GUID{Data1: 0x43826D1E, Data2: 0xE718, Data3: 0x42EE, Data4: [8]byte{0xBC, 0x55, 0xA1, 0xE2, 0x61, 0xC3, 0x7B, 0xFE}}
)

const (
	coinitApartmentThreaded = 0x2
	coinitDisableOLE1DDE    = 0x4
	clsctxAll               = 0x17

	sOK                  = 0x00000000
	sFalse               = 0x00000001
	rpcEChangedMode      = 0x80010106
	eAbort               = 0x80004004
	copyEngineUserCancel = 0x80270000

	// Operation flags for IFileOperation::SetOperationFlags.
	// Never set FOF_NOCONFIRMATION (0x0010) and never fall back to permanent deletion.
	fofSilent              = 0x0004
	fofAllowUndo           = 0x0040
	fofNoErrorUI           = 0x0400
	fofNoConnectedElements = 0x2000
	fofWantNukeWarning     = 0x4000
	fofxRecycleOnDelete    = 0x00080000
	fofxEarlyFailure       = 0x00100000

	recycleOpFlags = fofxRecycleOnDelete | fofAllowUndo | fofWantNukeWarning | fofNoConnectedElements | fofNoErrorUI | fofSilent | fofxEarlyFailure

	// IUnknown and IFileOperation COM vtable method indices.
	vtRelease                 = 2
	vtSetOperationFlags       = 5
	vtDeleteItem              = 18
	vtPerformOperations       = 21
	vtGetAnyOperationsAborted = 22
)

type removableEntry struct {
	root          string
	finalRoot     string
	path          string
	finalPath     string
	size          int64
	modTime       windows.Filetime
	createTime    windows.Filetime
	volumeSerial  uint32
	fileIndexHigh uint32
	fileIndexLow  uint32
}

type recycleStore struct {
	mu        sync.Mutex
	tokens    map[string]removableEntry
	recycleFn func(path string) error
}

func newRecycleStore() *recycleStore {
	return &recycleStore{
		tokens:    make(map[string]removableEntry),
		recycleFn: recycleToBin,
	}
}

func (s *recycleStore) replaceAll(next map[string]removableEntry) {
	if next == nil {
		next = make(map[string]removableEntry)
	}
	s.mu.Lock()
	s.tokens = next
	s.mu.Unlock()
}

func (s *recycleStore) recycle(token string) int {
	if token == "" {
		return http.StatusConflict
	}

	s.mu.Lock()
	entry, ok := s.tokens[token]
	if ok {
		delete(s.tokens, token)
	}
	fn := s.recycleFn
	s.mu.Unlock()

	if !ok {
		return http.StatusConflict
	}

	current, valid := inspectEligibleMod(entry.root, entry.finalRoot, entry.path)
	if !valid || !sameFileIdentity(entry, current) {
		return http.StatusConflict
	}

	if err := fn(entry.path); err != nil {
		if errors.Is(err, errRecycleAborted) {
			return http.StatusConflict
		}
		return http.StatusInternalServerError
	}

	if _, err := os.Lstat(entry.path); !errors.Is(err, os.ErrNotExist) {
		return http.StatusConflict
	}
	return http.StatusNoContent
}

func sameFileIdentity(a, b removableEntry) bool {
	return strings.EqualFold(a.finalPath, b.finalPath) &&
		a.size == b.size &&
		a.modTime == b.modTime &&
		a.createTime == b.createTime &&
		a.volumeSerial == b.volumeSerial &&
		a.fileIndexHigh == b.fileIndexHigh &&
		a.fileIndexLow == b.fileIndexLow
}

func randomHex(numBytes int) (string, error) {
	buf := make([]byte, numBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func registerRemovable(root, finalRoot, fullPath string) (string, removableEntry, bool) {
	entry, ok := inspectEligibleMod(root, finalRoot, fullPath)
	if !ok {
		return "", removableEntry{}, false
	}
	token, err := randomHex(16)
	if err != nil {
		return "", removableEntry{}, false
	}
	return token, entry, true
}

func isPathStrictlyUnder(base, target string) bool {
	cleanBase := filepath.Clean(base)
	cleanTarget := filepath.Clean(target)
	if strings.EqualFold(cleanBase, cleanTarget) {
		return false
	}
	prefix := cleanBase
	if !strings.HasSuffix(prefix, `\`) {
		prefix += `\`
	}
	return len(cleanTarget) > len(prefix) && strings.EqualFold(cleanTarget[:len(prefix)], prefix)
}

func isDriveLetterPath(p string) (string, bool) {
	vol := filepath.VolumeName(p)
	if len(vol) != 2 || vol[1] != ':' {
		return "", false
	}
	c := vol[0]
	if !((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
		return "", false
	}
	return vol + `\`, true
}

func hasNoReparsePointAncestors(fullPath string) bool {
	dir := filepath.Dir(fullPath)
	for {
		ptr, err := windows.UTF16PtrFromString(dir)
		if err != nil {
			return false
		}
		attrs, err := windows.GetFileAttributes(ptr)
		if err != nil {
			return false
		}
		if (attrs&windows.FILE_ATTRIBUTE_DIRECTORY) == 0 || (attrs&windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
			return false
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return true
		}
		dir = parent
	}
}

func getFinalPathByHandle(h windows.Handle) (string, error) {
	// FILE_NAME_NORMALIZED (0x0) | VOLUME_NAME_DOS (0x0).
	const flags uint32 = 0
	buf := make([]uint16, windows.MAX_PATH)
	for {
		n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), flags)
		if err != nil {
			return "", err
		}
		if int(n) < len(buf) {
			return windows.UTF16ToString(buf[:n]), nil
		}
		buf = make([]uint16, n+1)
	}
}

func resolveFinalDirPath(dir string) (string, error) {
	ptr, err := windows.UTF16PtrFromString(filepath.Clean(dir))
	if err != nil {
		return "", err
	}
	h, err := windows.CreateFile(
		ptr,
		windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return "", err
	}
	defer windows.CloseHandle(h)

	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return "", err
	}
	if (info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY) == 0 || (info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
		return "", errors.New("root is not a regular directory")
	}
	finalPath, err := getFinalPathByHandle(h)
	if err != nil {
		return "", err
	}
	if !isLocalDOSFinalPath(finalPath) {
		return "", errors.New("root is not on a local DOS volume")
	}
	return finalPath, nil
}

func isLocalDOSFinalPath(p string) bool {
	if !strings.HasPrefix(p, `\\?\`) || len(p) < 7 {
		return false
	}
	c := p[4]
	return ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) && p[5] == ':' && p[6] == '\\'
}

func inspectEligibleMod(root, finalRoot, fullPath string) (removableEntry, bool) {
	if root == "" || finalRoot == "" || fullPath == "" {
		return removableEntry{}, false
	}
	cleanRoot := filepath.Clean(root)
	cleanPath := filepath.Clean(fullPath)
	if !filepath.IsAbs(cleanRoot) || !filepath.IsAbs(cleanPath) {
		return removableEntry{}, false
	}
	if !isPathStrictlyUnder(cleanRoot, cleanPath) {
		return removableEntry{}, false
	}

	name := filepath.Base(cleanPath)
	if !modExtRe.MatchString(name) {
		return removableEntry{}, false
	}
	if stockChunkRe.MatchString(name) {
		return removableEntry{}, false
	}

	// Protect any PAK accompanied by a .sig file (fail closed on stat errors).
	sigPath := modExtRe.ReplaceAllString(cleanPath, ".sig")
	if _, err := os.Lstat(sigPath); !errors.Is(err, os.ErrNotExist) {
		return removableEntry{}, false
	}

	// Require standard local fixed drive (reject UNC, removable, network, RAM disks).
	driveRoot, ok := isDriveLetterPath(cleanPath)
	if !ok {
		return removableEntry{}, false
	}
	drivePtr, err := windows.UTF16PtrFromString(driveRoot)
	if err != nil || windows.GetDriveType(drivePtr) != windows.DRIVE_FIXED {
		return removableEntry{}, false
	}

	// Reject reparse points on any ancestor directory up to the volume root.
	if !hasNoReparsePointAncestors(cleanPath) {
		return removableEntry{}, false
	}

	// Open the exact entry without traversing symlinks and read file identity.
	pathPtr, err := windows.UTF16PtrFromString(cleanPath)
	if err != nil {
		return removableEntry{}, false
	}
	h, err := windows.CreateFile(
		pathPtr,
		windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil,
		windows.OPEN_EXISTING,
		windows.FILE_FLAG_OPEN_REPARSE_POINT,
		0,
	)
	if err != nil {
		return removableEntry{}, false
	}
	defer windows.CloseHandle(h)

	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return removableEntry{}, false
	}
	const disallowedAttrs = windows.FILE_ATTRIBUTE_DIRECTORY |
		windows.FILE_ATTRIBUTE_REPARSE_POINT |
		windows.FILE_ATTRIBUTE_SYSTEM |
		windows.FILE_ATTRIBUTE_READONLY
	if (info.FileAttributes & disallowedAttrs) != 0 {
		return removableEntry{}, false
	}
	// Protect hard-linked files.
	if info.NumberOfLinks > 1 {
		return removableEntry{}, false
	}

	finalPath, err := getFinalPathByHandle(h)
	if err != nil || !isLocalDOSFinalPath(finalPath) {
		return removableEntry{}, false
	}
	if !isPathStrictlyUnder(finalRoot, finalPath) {
		return removableEntry{}, false
	}

	size := int64(info.FileSizeHigh)<<32 | int64(info.FileSizeLow)
	return removableEntry{
		root:          cleanRoot,
		finalRoot:     finalRoot,
		path:          cleanPath,
		finalPath:     finalPath,
		size:          size,
		modTime:       info.LastWriteTime,
		createTime:    info.CreationTime,
		volumeSerial:  info.VolumeSerialNumber,
		fileIndexHigh: info.FileIndexHigh,
		fileIndexLow:  info.FileIndexLow,
	}, true
}

// COM exposes a pointer to a table of native method addresses.
type shellObject struct{ vtable *[23]uintptr }

func comRelease(obj *shellObject) {
	syscall.SyscallN(obj.vtable[vtRelease], uintptr(unsafe.Pointer(obj)))
}

func hresultFailed(hr uintptr) bool {
	return int32(hr) < 0
}

// recycleToBin moves path to the Windows Recycle Bin using IFileOperation.
// It never auto-confirms permanent deletion and never falls back to os.Remove.
func recycleToBin(path string) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()

	hr, _, _ := procCoInitializeEx.Call(0, coinitApartmentThreaded|coinitDisableOLE1DDE)
	switch uint32(hr) {
	case sOK, sFalse:
		defer procCoUninitialize.Call()
	case rpcEChangedMode:
		// Thread already initialized in another apartment; proceed without matching CoUninitialize.
	default:
		if hresultFailed(hr) {
			return fmt.Errorf("CoInitializeEx failed: 0x%08x", uint32(hr))
		}
	}

	var op *shellObject
	hr, _, _ = procCoCreateInstance.Call(
		uintptr(unsafe.Pointer(&clsidFileOperation)),
		0,
		clsctxAll,
		uintptr(unsafe.Pointer(&iidFileOperation)),
		uintptr(unsafe.Pointer(&op)),
	)
	if hresultFailed(hr) || op == nil {
		return fmt.Errorf("CoCreateInstance(IFileOperation) failed: 0x%08x", uint32(hr))
	}
	defer comRelease(op)

	pathPtr, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return err
	}
	var item *shellObject
	hr, _, _ = procSHCreateItemFromParsing.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		0,
		uintptr(unsafe.Pointer(&iidShellItem)),
		uintptr(unsafe.Pointer(&item)),
	)
	if hresultFailed(hr) || item == nil {
		return fmt.Errorf("SHCreateItemFromParsingName failed: 0x%08x", uint32(hr))
	}
	defer comRelease(item)

	if hr, _, _ = syscall.SyscallN(op.vtable[vtSetOperationFlags], uintptr(unsafe.Pointer(op)), recycleOpFlags); hresultFailed(hr) {
		return fmt.Errorf("IFileOperation.SetOperationFlags failed: 0x%08x", uint32(hr))
	}
	if hr, _, _ = syscall.SyscallN(op.vtable[vtDeleteItem], uintptr(unsafe.Pointer(op)), uintptr(unsafe.Pointer(item)), 0); hresultFailed(hr) {
		return fmt.Errorf("IFileOperation.DeleteItem failed: 0x%08x", uint32(hr))
	}

	hr, _, _ = syscall.SyscallN(op.vtable[vtPerformOperations], uintptr(unsafe.Pointer(op)))
	if hresultFailed(hr) {
		code := uint32(hr)
		if code == copyEngineUserCancel || code == eAbort {
			return errRecycleAborted
		}
		return fmt.Errorf("IFileOperation.PerformOperations failed: 0x%08x", code)
	}

	var aborted int32
	if hr, _, _ = syscall.SyscallN(op.vtable[vtGetAnyOperationsAborted], uintptr(unsafe.Pointer(op)), uintptr(unsafe.Pointer(&aborted))); hresultFailed(hr) {
		return fmt.Errorf("IFileOperation.GetAnyOperationsAborted failed: 0x%08x", uint32(hr))
	}
	if aborted != 0 {
		return errRecycleAborted
	}
	return nil
}
