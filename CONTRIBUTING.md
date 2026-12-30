# Contributing to PakTrack

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for new commits. Start the subject with the change type. Write the description in the imperative mood. Use verbs such as `add`, `fix`, or `remove`.

```text
feat: add a Recycle Bin action for individual mods
fix: skip signed game files during scans
docs: explain how to restore a deleted mod
```

## Test changes on Windows

Run `npm.cmd ci` and build the app with `package.ps1`. Run `npm.cmd run test:unit`, `npm.cmd run test:portable` and `npm.cmd run test:launcher`. The browser tests use Chrome.

Run `npm.cmd run test:recycle` when you change file removal. It creates a temporary Steam library and moves one test PAK into your Windows Recycle Bin. Never test deletion on installed mods.
