# Contributing to PakTrack

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for new commits. Start the subject with the change type. Write the description in the imperative mood. Use verbs such as `add`, `fix`, or `remove`.

```text
feat: add a Recycle Bin action for individual mods
fix: skip signed game files during scans
docs: explain how to restore a deleted mod
```

## Build on Windows

Both downloads use the same HTML file. The browser handles Nexus lookups and keeps the results in memory. The Go launcher embeds that page, finds Steam libraries and handles Recycle Bin requests on a local port.

Install Node.js 24 and Go 1.27. Run `npm.cmd ci` once. For the browser edition alone, run `npm.cmd run build`. For both editions, run `.\package.ps1`. The script builds the HTML first because Go embeds it at compile time.

## Test changes

Run `go test ./...` and `go vet ./...` after building. Run `npm.cmd run test:unit`, `npm.cmd run test:portable` and `npm.cmd run test:launcher`. The browser tests use Chrome.

Run `npm.cmd run test:recycle` when you change file removal. It creates a temporary Steam library and moves one test PAK into your Windows Recycle Bin. Never test deletion on installed mods.

GitHub Actions builds and tests changes to main and pull requests. Pushing a new version tag such as `v1.2.0` publishes the tested ZIP and standalone HTML. Run the Recycle Bin test locally before tagging a release.
