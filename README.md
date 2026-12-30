# PakTrack

PakTrack lists the Ready or Not mods in your Paks folder, shows how much space they use, and checks each file against Nexus Mods. It never installs, updates, or deletes mods.

## Run it on Windows

1. [Download PakTrack.zip](https://github.com/cfoster5/PakTrack/releases/latest/download/PakTrack.zip) and extract it anywhere outside your game folder.
2. Open `PakTrack.exe`. It looks for Ready or Not in the default Steam folder, then checks your other Steam libraries. Your browser opens a local dashboard.
3. Wait for the Nexus check to finish. Choose **Needs review** in the status filter to see which files need a closer look.

You don't need Node.js, a Nexus account, or an API key. To check new mods, click **Rescan mods**. After replacing the app with a newer version, run the new executable and use the tab it opens. Refreshing an old tab keeps you on the old version.

## Pick a folder yourself

If the launcher can't find the game, or you'd prefer to skip the executable, open `PakTrack.html` in Chrome or Edge.

In Steam, right-click Ready or Not and open **Manage**, then choose **Browse local files**. Inside that folder, follow `ReadyOrNot\Content\Paks`. Click **Choose Paks folder** in PakTrack and select that same folder. If your browser blocks access to Program Files, use the alternate folder picker.

Select the whole Paks folder. PakTrack checks subfolders like `~mods` and skips signed base game files.

## Read the results

Each row represents one PAK file. A mod can ship several files, so different components may link to the same Nexus page. Select a row to see the filename, exact size, and matching download. Click the size heading to find your largest files.

| Status | What it means |
| --- | --- |
| Up to date | A current main download includes a file with the same name and byte count. |
| Update available | PakTrack found a newer release for the matched file. Check the variant before downloading. |
| Outdated | The author marked the Nexus page outdated or deprecated. |
| Multiple matches | Several Nexus pages include this file. Open the row to compare them. |
| Unverified | PakTrack couldn't confirm the version. This can happen with optional files or incomplete search results. |
| Unmatched | PakTrack couldn't identify the file on Nexus. Renaming a PAK can prevent a match. |
| Not checked | PakTrack hasn't checked this file yet. Try rescanning when you're online. |

A match tells you about the download. It doesn't guarantee identical contents or compatibility with your game version. The summary counts active files only. Select **Include disabled** to see files ending in `.pak.disabled`.

## What leaves your computer

PakTrack sends file sizes, including sizes of disabled files, and public mod IDs to Nexus Mods. It compares filenames locally and loads thumbnails from Nexus. Your paths, filenames, and PAK contents stay on your computer.

You can still see local sizes offline. If a rescan fails, PakTrack keeps previous matches in memory for that session. Closing the tab clears them.

## Build from source

On Windows, install Node.js 22 or newer. The launcher needs the .NET Framework C# compiler at `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`. Run these commands in PowerShell from the repository root.

```powershell
npm.cmd ci
.\package.ps1
```

The script builds the HTML page with Tailwind CSS. It embeds the page in the launcher and puts both files in `PakTrack.zip`. If PowerShell blocks scripts, run the build commands below in the same window.

```powershell
node build.js
if ($LASTEXITCODE) {throw "HTML build failed"}
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll /resource:PakTrack.html /out:PakTrack.exe PakTrack.cs
if ($LASTEXITCODE) {throw "Launcher build failed"}
Compress-Archive -LiteralPath PakTrack.exe,PakTrack.html -DestinationPath PakTrack.zip -Force
```

For the HTML page alone, run `npm.cmd run build`.

Run the tests after building the ZIP. The browser tests use an installed copy of Chrome.

```powershell
npm.cmd run test:unit
npm.cmd run test:portable
npm.cmd run test:launcher
```

PakTrack is an unofficial tool. The banner uses [Ready or Not artwork from Steam](https://store.steampowered.com/app/1144200/Ready_or_Not/). The Inter, Barlow, and Lucide licenses are in [public](public/).
