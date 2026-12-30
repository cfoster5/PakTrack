# PakTrack

PakTrack lists the Ready or Not mods in your Paks folder, shows how much space they use, and checks each file against Nexus Mods. The Windows launcher also lets you move individual mods to the Recycle Bin.

## Choose how to run PakTrack

Choose one based on the features you want. Each works on its own.

* [PakTrack.zip](https://github.com/cfoster5/PakTrack/releases/latest/download/PakTrack.zip) includes all features on Windows. Extract it outside your game folder and run **PakTrack.exe**. It finds Ready or Not in your Steam libraries, checks mod versions and file sizes, and lets you move mods to the Recycle Bin.
* [PakTrack.html](https://github.com/cfoster5/PakTrack/releases/latest/download/PakTrack.html) is read-only. Open it in Chrome or Edge and choose your Paks folder to check mod versions and file sizes.

Neither version needs an installer, a Nexus account, or an API key. After you change your mods, click **Rescan mods**.

## Optional folder selection

Skip this step if the Windows launcher found your game. Choose the Paks folder yourself if you opened PakTrack.html or the launcher couldn't find Ready or Not.

In Steam, right-click Ready or Not and open **Manage**, then choose **Browse local files**. Inside that folder, follow `ReadyOrNot\Content\Paks`. Click **Choose Paks folder** in PakTrack and select that same folder. If your browser blocks access to Program Files, use the alternate folder picker.

Select the whole Paks folder. PakTrack checks subfolders like `~mods` and skips signed base game files.

## Read the results

Once the Nexus check finishes, select **Needs review** in the status filter to see which files need a closer look.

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

## Delete a mod

Close Ready or Not and run `PakTrack.exe`. Let the launcher find your Steam installation. Open a row, choose **Delete PAK**, and check the full path before you confirm. PakTrack asks Windows to move only that file to the Recycle Bin. If Windows asks to delete it permanently, cancel.

Other mods may depend on the file. To undo a deletion, restore the file in the Windows Recycle Bin and click **Rescan mods**.

Manual folder scans and the standalone HTML page are read-only. PakTrack also protects signed files, numbered Windows game chunks, and files that changed since the scan.

## What leaves your computer

PakTrack sends file sizes, including sizes of disabled files, and public mod IDs to Nexus Mods. It compares filenames locally and loads thumbnails from Nexus. Your paths, filenames, and PAK contents stay on your computer.

You can still see local sizes offline. If a rescan fails, PakTrack keeps previous matches in memory for that session. Closing the tab clears them.

## Credits

PakTrack is an unofficial tool. The banner uses [Ready or Not artwork from Steam](https://store.steampowered.com/app/1144200/Ready_or_Not/). The Inter, Barlow, and Lucide licenses are in [public](public/).
