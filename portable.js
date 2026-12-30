let handle;
let useFallback = !window.showDirectoryPicker;
let lastCache = { files: [], mods: {}, releases: {}, time: 0 };
const picker = $("picker"),
  change = $("change"),
  altPicker = $("alt-picker"),
  fallbackBtn = $("fallback"),
  scanButton = $("scan");

function message(text) {
  $("progress").textContent = text;
}
function setDisabled(running) {
  scanButton.disabled = change.disabled = running;
  if (fallbackBtn) fallbackBtn.disabled = running;
  if (altPicker) altPicker.disabled = running;
}
function busy(running) {
  setDisabled(running);
  scanButton.querySelector("span").textContent = running
    ? "Scanning..."
    : data
      ? "Rescan mods"
      : "Choose Paks folder";
}
function mergeCache(base, next) {
  const fileMap = new Map();
  for (const f of base?.files || []) {
    fileMap.set(f.name.toLowerCase() + ":" + f.size, f);
  }
  for (const f of next?.files || []) {
    fileMap.set(f.name.toLowerCase() + ":" + f.size, f);
  }
  return {
    files: [...fileMap.values()],
    mods: { ...(base?.mods || {}), ...(next?.mods || {}) },
    releases: { ...(base?.releases || {}), ...(next?.releases || {}) },
    time: next?.time || base?.time || 0,
  };
}
async function walk(dir, prefix = "", state = { list: [], skipped: 0 }) {
  try {
    for await (const item of dir.values()) {
      const f = prefix + item.name;
      if (item.kind === "directory") {
        await walk(item, f + "/", state);
      } else if (/\.(pak(\.disabled)?|sig)$/i.test(f)) {
        state.list.push({ f, read: () => item.getFile() });
      }
    }
  } catch (e) {
    console.warn("Skipped unreadable folder:", prefix || dir.name, e);
    state.skipped++;
  }
  return state;
}
function skippedNotice(skipped) {
  return skipped > 0
    ? "Skipped " +
        skipped +
        " unreadable " +
        (skipped === 1 ? "path" : "paths") +
        " during scan."
    : "";
}
async function analyze(root, entries, options = {}) {
  const detected =
    typeof options === "boolean" ? options : Boolean(options.detected);
  let skipped = typeof options === "object" ? Number(options.skipped) || 0 : 0;
  const paths = new Set(entries.map((e) => e.f.toLowerCase()));
  const local = [];
  for (const { f, read } of entries) {
    if (!/\.pak(\.disabled)?$/i.test(f)) continue;
    if (
      /(^|\/)pakchunk\d+-Windows\.pak$/i.test(f) &&
      paths.has(f.toLowerCase().replace(/pak$/, "sig"))
    )
      continue;
    try {
      const file = await read();
      local.push({
        f,
        name: file.name.replace(/\.disabled$/i, ""),
        size: file.size,
        mtimeMs: file.lastModified,
        recycleToken: detected ? file.recycleToken : null,
      });
    } catch (e) {
      console.warn("Skipped unreadable file:", f, e);
      skipped++;
    }
  }
  if (!local.length && !detected) {
    message(
      (skipped ? skippedNotice(skipped) + " " : "") +
        "PakTrack found no mods here. Choose the Paks folder inside Content.",
    );
    return false;
  }
  $("intro").hidden = true;
  document.body.classList.remove("start");
  if (data?.root !== root) {
    $("search").value = "";
    $("category").value = "";
    $("status").value = "";
    $("disabled").checked = false;
  }
  data = makeLibrary(local, root, lastCache);
  draw();
  $("notice").textContent = skippedNotice(skipped);
  if (!local.length) {
    message("PakTrack found no mods in this installation.");
    $("connected").textContent = "Local scan";
    $("connected").classList.remove("off");
    return true;
  }
  $("connected").textContent = "Checking Nexus Mods";
  $("connected").classList.remove("off");
  message("Checking " + local.length + " files against Nexus Mods…");
  try {
    const result = await lookup(local, (stage, done, total) => {
      if (!total) return;
      const label =
        stage === "sizes"
          ? "Matching file sizes"
          : stage === "mods"
            ? "Loading mod details"
            : "Checking versions";
      message(label + ": " + done + " of " + total + "…");
    });
    lastCache = mergeCache(lastCache, result);
    data = makeLibrary(local, root, lastCache);
    draw();
    $("notice").textContent = skippedNotice(skipped);
    if (result.rateLimited) {
      $("connected").textContent = "Partial Nexus results";
      $("connected").classList.add("off");
      message(
        "Nexus Mods limited the number of requests. Rescan later to check the remaining files.",
      );
    } else if (result.partial) {
      $("connected").textContent = "Partial Nexus results";
      $("connected").classList.add("off");
      message(
        "Nexus Mods returned only some results. Rescan later to try again.",
      );
    } else {
      $("connected").textContent = "Nexus Mods synced";
      $("connected").classList.remove("off");
      message("");
    }
  } catch (e) {
    console.warn(e);
    data = makeLibrary(local, root, lastCache);
    draw();
    $("notice").textContent = skippedNotice(skipped);
    const hasCached = data.rows.some((x) => !x.pending);
    $("connected").textContent = hasCached
      ? "Using cached matches"
      : "Local scan only";
    $("connected").classList.add("off");
    message(
      hasCached
        ? "Nexus Mods did not respond. Showing saved matches for files we checked earlier."
        : "PakTrack could only read local files. Check your connection and rescan for Nexus matches.",
    );
  }
  return true;
}
async function run(fn, initialMessage = "Reading file names and sizes…") {
  busy(true);
  if (initialMessage) message(initialMessage);
  try {
    await fn();
  } catch (e) {
    console.warn(e);
    if (e.name === "AbortError") {
      message(
        "No folder selected. If your browser blocks Program Files, try the alternate folder picker.",
      );
    } else {
      message(
        "Unable to read this folder. Choose a readable Paks folder or use the alternate folder picker.",
      );
    }
  } finally {
    busy(false);
  }
}
function openFallbackPicker() {
  useFallback = true;
  picker.click();
}
window.portableScan = async function (choose = false) {
  if (!choose && automatic) return detect();
  if (useFallback || !window.showDirectoryPicker) {
    picker.click();
    return;
  }
  let selected = handle;
  if (choose || !handle) {
    setDisabled(true);
    try {
      selected = await window.showDirectoryPicker({
        id: "paktrack",
        mode: "read",
      });
    } catch (e) {
      console.warn(e);
      if (e.name === "AbortError") {
        message(
          "No folder selected. If your browser blocks Program Files, try the alternate folder picker.",
        );
      } else {
        message(
          "The folder picker failed to open. Try the alternate folder picker.",
        );
      }
      setDisabled(false);
      return;
    }
    setDisabled(false);
  }
  await run(async () => {
    const { list, skipped } = await walk(selected);
    if (await analyze(selected.name, list, { skipped })) {
      handle = selected;
      automatic = false;
      useFallback = false;
    }
  });
};
picker.onchange = () => {
  const files = Array.from(picker.files);
  picker.value = "";
  if (!files.length) {
    message("PakTrack found no mods here. Choose the Paks folder inside Content.");
    return;
  }
  run(async () => {
    const list = files.map((file) => ({
      f: file.webkitRelativePath.split("/").slice(1).join("/"),
      read: () => file,
    }));
    if (await analyze(files[0].webkitRelativePath.split("/")[0], list)) {
      handle = null;
      automatic = false;
      useFallback = true;
    }
  });
};
change.onclick = () => window.portableScan(true);
if (fallbackBtn) {
  if (!window.showDirectoryPicker) fallbackBtn.hidden = true;
  fallbackBtn.onclick = openFallbackPicker;
}
if (altPicker) {
  if (!window.showDirectoryPicker) altPicker.hidden = true;
  altPicker.onclick = openFallbackPicker;
}
$("connected").textContent = "Local scanner";
$("folder").textContent = "Choose the Paks folder inside ReadyOrNot\\Content.";
busy(false);
lucide.createIcons();

let automatic =
  location.protocol === "http:" && location.hostname === "127.0.0.1";
async function detect() {
  await run(async () => {
    message("Looking for Ready or Not in Steam libraries…");
    try {
      const response = await fetch("detect", { cache: "no-store" });
      if (!response.ok) throw Error("Scanner unavailable");
      const result = await response.json();
      if (result) {
        await analyze(
          result.root,
          (result.files || []).map((file) => ({ f: file.f, read: () => file })),
          { detected: true, skipped: result.skipped || 0 },
        );
        return;
      }
      message(
        "No Ready or Not installation found. Choose the Paks folder manually.",
      );
    } catch (e) {
      console.warn(e);
      message(
        "Automatic scan unavailable. Choose the Paks folder or reopen PakTrack.exe.",
      );
    }
    automatic = false;
    data = null;
    $("intro").hidden = false;
    document.body.classList.add("start");
    $("folder").textContent =
      "Choose the Paks folder inside ReadyOrNot\\Content.";
    $("connected").textContent = "Local scanner";
    $("connected").classList.remove("off");
    $("updated").textContent = "";
  }, "");
}
if (automatic) {
  $("folder").textContent = "Searching Steam libraries…";
  $("intro").hidden = true;
  detect();
  setInterval(() => fetch("alive").catch(() => {}), 60000);
}
