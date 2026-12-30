//go:build windows

package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const defaultSteamPath = `C:\Program Files (x86)\Steam`

var (
	paksTail          = filepath.Join("ReadyOrNot", "Content", "Paks")
	libraryFoldersRe  = regexp.MustCompile(`(?i)"(?:path|[0-9]+)"\s*"([A-Za-z]:[^"]+)"`)
	installDirRe      = regexp.MustCompile(`(?i)"installdir"\s*"([^"/:\\]+)"`)
	trackedFileNameRe = regexp.MustCompile(`(?i)\.(pak(\.disabled)?|sig)$`)
)

// scanFile represents a scanned file entry returned to the frontend and --scan CLI.
type scanFile struct {
	RecycleToken *string `json:"recycleToken"`
	Path         string  `json:"f"`
	Name         string  `json:"name"`
	Size         int64   `json:"size"`
	LastModified int64   `json:"lastModified"`
}

type scanResult struct {
	Root    string     `json:"root"`
	Files   []scanFile `json:"files"`
	Skipped int        `json:"skipped"`
}

func readRegistryString(root registry.Key, subkey, name string) string {
	k, err := registry.OpenKey(root, subkey, registry.QUERY_VALUE)
	if err != nil {
		return ""
	}
	defer k.Close()
	val, _, err := k.GetStringValue(name)
	if err != nil {
		return ""
	}
	val = strings.TrimSpace(val)
	if val == "" {
		return ""
	}
	return filepath.Clean(filepath.FromSlash(val))
}

func parseLibraryFoldersVDF(text string) []string {
	matches := libraryFoldersRe.FindAllStringSubmatch(text, -1)
	if len(matches) == 0 {
		return nil
	}
	libs := make([]string, 0, len(matches))
	for _, m := range matches {
		p := strings.ReplaceAll(m[1], `\\`, `\`)
		p = filepath.Clean(filepath.FromSlash(strings.TrimSpace(p)))
		if p != "" {
			libs = append(libs, p)
		}
	}
	return libs
}

func parseInstallDirACF(text string) string {
	m := installDirRe.FindStringSubmatch(text)
	if len(m) < 2 {
		return ""
	}
	dir := strings.TrimSpace(m[1])
	if dir == "" || strings.HasPrefix(dir, ".") || strings.Contains(dir, "..") {
		return ""
	}
	return dir
}

func fixedDriveRoots() []string {
	mask, err := windows.GetLogicalDrives()
	if err != nil || mask == 0 {
		return nil
	}
	var roots []string
	for i := 0; i < 26; i++ {
		if (mask & (1 << i)) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		ptr, err := windows.UTF16PtrFromString(root)
		if err != nil {
			continue
		}
		if windows.GetDriveType(ptr) != windows.DRIVE_FIXED {
			continue
		}
		if _, err := os.Stat(root); err != nil {
			continue
		}
		roots = append(roots, root)
	}
	return roots
}

func discoverLibraries() []string {
	var libs []string
	steamRoots := []string{
		defaultSteamPath,
		readRegistryString(registry.CURRENT_USER, `Software\Valve\Steam`, "SteamPath"),
		readRegistryString(registry.LOCAL_MACHINE, `SOFTWARE\WOW6432Node\Valve\Steam`, "InstallPath"),
		readRegistryString(registry.LOCAL_MACHINE, `SOFTWARE\Valve\Steam`, "InstallPath"),
	}
	for _, steam := range steamRoots {
		if steam == "" {
			continue
		}
		libs = append(libs, steam)
		for _, folder := range []string{"steamapps", "config"} {
			data, err := os.ReadFile(filepath.Join(steam, folder, "libraryfolders.vdf"))
			if err != nil {
				continue
			}
			libs = append(libs, parseLibraryFoldersVDF(string(data))...)
		}
	}
	driveSubs := []string{
		"SteamLibrary",
		"Steam",
		filepath.Join("Games", "Steam"),
		filepath.Join("Games", "SteamLibrary"),
		filepath.Join("Program Files (x86)", "Steam"),
		filepath.Join("Program Files", "Steam"),
		"",
	}
	for _, drive := range fixedDriveRoots() {
		for _, sub := range driveSubs {
			if sub == "" {
				libs = append(libs, drive)
			} else {
				libs = append(libs, filepath.Join(drive, sub))
			}
		}
	}
	return libs
}

// candidatePaksDirs returns candidate Paks directories across Steam libraries.
// Active Steam installations with appmanifest_1144200.acf are prioritized ahead
// of fallback "Ready Or Not" directories that may be abandoned leftovers.
func candidatePaksDirs(libraries []string) []string {
	seenLibs := make(map[string]struct{}, len(libraries))
	uniqueLibs := make([]string, 0, len(libraries))
	for _, lib := range libraries {
		lib = strings.TrimSpace(lib)
		if lib == "" {
			continue
		}
		clean := filepath.Clean(filepath.FromSlash(lib))
		key := strings.ToLower(clean)
		if _, ok := seenLibs[key]; ok {
			continue
		}
		seenLibs[key] = struct{}{}
		uniqueLibs = append(uniqueLibs, clean)
	}

	seenCandidates := make(map[string]struct{}, len(uniqueLibs)*2)
	var candidates []string
	addCandidate := func(p string) {
		clean := filepath.Clean(p)
		key := strings.ToLower(clean)
		if _, ok := seenCandidates[key]; ok {
			return
		}
		seenCandidates[key] = struct{}{}
		candidates = append(candidates, clean)
	}

	// Pass 1: active installations backed by appmanifest_1144200.acf.
	for _, lib := range uniqueLibs {
		apps := filepath.Join(lib, "steamapps")
		data, err := os.ReadFile(filepath.Join(apps, "appmanifest_1144200.acf"))
		if err != nil {
			continue
		}
		if installDir := parseInstallDirACF(string(data)); installDir != "" {
			addCandidate(filepath.Join(apps, "common", installDir, paksTail))
		}
	}

	// Pass 2: fallback default install folder without manifest.
	for _, lib := range uniqueLibs {
		apps := filepath.Join(lib, "steamapps")
		addCandidate(filepath.Join(apps, "common", "Ready Or Not", paksTail))
	}

	return candidates
}

// scanLibraries scans candidate Steam libraries and returns the first non-empty
// Paks directory. When store is non-nil, one-time recycle tokens are minted and
// atomically swapped into store (replacing any prior scan's tokens). When store
// is nil (e.g. --scan CLI), no recycle tokens are minted.
func scanLibraries(libraries []string, store *recycleStore) *scanResult {
	var nextTokens map[string]removableEntry
	if store != nil {
		nextTokens = make(map[string]removableEntry)
		defer func() {
			store.replaceAll(nextTokens)
		}()
	}

	for _, root := range candidatePaksDirs(libraries) {
		st, err := os.Stat(root)
		if err != nil || !st.IsDir() {
			continue
		}

		var finalRoot string
		if store != nil {
			finalRoot, _ = resolveFinalDirPath(root)
		}

		files := make([]scanFile, 0)
		skipped := 0
		var candidateTokens map[string]removableEntry
		if store != nil {
			candidateTokens = make(map[string]removableEntry)
		}

		collectDir(root, finalRoot, root, "", &files, &skipped, candidateTokens)
		if len(files) == 0 && skipped == 0 {
			continue
		}
		if store != nil {
			nextTokens = candidateTokens
		}
		return &scanResult{
			Root:    root,
			Files:   files,
			Skipped: skipped,
		}
	}
	return nil
}

func collectDir(root, finalRoot, dir, prefix string, out *[]scanFile, skipped *int, tokens map[string]removableEntry) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		*skipped++
		return
	}

	var subDirs []string
	for _, entry := range entries {
		name := entry.Name()
		fullPath := filepath.Join(dir, name)
		fi, err := entry.Info()
		if err != nil {
			*skipped++
			continue
		}

		attrs := fileAttributesFromInfo(fi, fullPath)
		if (attrs & windows.FILE_ATTRIBUTE_DIRECTORY) != 0 {
			if (attrs & windows.FILE_ATTRIBUTE_REPARSE_POINT) == 0 {
				subDirs = append(subDirs, name)
			}
			continue
		}

		if !trackedFileNameRe.MatchString(name) {
			continue
		}

		var tokenPtr *string
		if tokens != nil {
			if tok, rec, ok := registerRemovable(root, finalRoot, fullPath); ok {
				tokens[tok] = rec
				tokenPtr = &tok
			}
		}

		*out = append(*out, scanFile{
			RecycleToken: tokenPtr,
			Path:         prefix + name,
			Name:         name,
			Size:         fi.Size(),
			LastModified: fi.ModTime().UTC().UnixMilli(),
		})
	}

	for _, sub := range subDirs {
		collectDir(root, finalRoot, filepath.Join(dir, sub), prefix+sub+"/", out, skipped, tokens)
	}
}

func fileAttributesFromInfo(fi os.FileInfo, fullPath string) uint32 {
	if fad, ok := fi.Sys().(*syscall.Win32FileAttributeData); ok && fad != nil {
		return fad.FileAttributes
	}
	ptr, err := windows.UTF16PtrFromString(fullPath)
	if err != nil {
		return 0
	}
	attrs, err := windows.GetFileAttributes(ptr)
	if err != nil {
		return 0
	}
	return attrs
}
