const $ = (id) => document.getElementById(id),
  icon = (n, cls = "") =>
    '<i data-lucide="' + n + '"' + (cls ? ' class="' + cls + '"' : "") + "></i>",
  esc = (v) =>
    String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
const size = (n) => {
  let i = Math.max(0, Math.min(4, Math.floor(Math.log10(n || 1) / 3)));
  let v = +(n / 1000 ** i).toFixed(i === 3 ? 2 : 1);
  if (v >= 1000 && i < 4) {
    i++;
    v = +(n / 1000 ** i).toFixed(i === 3 ? 2 : 1);
  }
  return v + " " + ["B", "KB", "MB", "GB", "TB"][i];
};
const sum = (rows) => size(rows.reduce((s, x) => s + x.size, 0));
const url = (id) =>
  "https://www.nexusmods.com/readyornot/mods/" + encodeURIComponent(Number(id));
const safePicture = (src) =>
  typeof src === "string" && /^https:\/\/[^"'<>\s]+$/i.test(src) ? src : "";
let data,
  key = "title",
  dir = 1;

function opts(id, label, values) {
  let el = $(id),
    old = el.value;
  el.innerHTML =
    '<option value="">' +
    esc(label) +
    "</option>" +
    [...new Set(values)]
      .sort()
      .map((v) => "<option>" + esc(v) + "</option>")
      .join("");
  el.value = old;
  if (el.selectedIndex < 0) el.selectedIndex = 0;
}
function age() {
  if (!data?.time) {
    $("updated").textContent = "";
    $("updated").title = "";
    return;
  }
  let minutes = Math.floor((Date.now() - data.time) / 60000);
  $("updated").textContent =
    "Last checked " +
    (minutes < 1
      ? "just now"
      : minutes < 60
        ? minutes + " min ago"
        : minutes < 1440
          ? Math.floor(minutes / 60) + " hr ago"
          : new Date(data.time).toLocaleDateString());
  $("updated").title = new Date(data.time).toLocaleString();
}
setInterval(age, 30000);

function draw() {
  $("folder").textContent = data.root;
  $("folder").title = data.root;
  age();
  const active = data.rows.filter((x) => !x.disabled),
    checked = active.filter((x) => x.status !== "Not checked"),
    good = checked.filter((x) => x.status === "Up to date").length,
    review = checked.length - good,
    unchecked = active.length - checked.length;
  const thirdCard =
    checked.length === 0 && unchecked > 0
      ? ["clock", "#aeb5c0", unchecked, "Not checked"]
      : ["triangle-alert", "#ffb756", review, "Needs review"];
  $("stats").innerHTML = [
    ["package", "#ff6060", active.length, "Active PAKs"],
    [
      "circle-check",
      "#54d99b",
      checked.length === 0 && unchecked > 0 ? "Unknown" : good,
      "Up to date",
    ],
    thirdCard,
    ["hard-drive", "#87aeff", sum(active), "Total size"],
  ]
    .map(
      ([i, c, n, l]) =>
        '<div class="stat flex items-center gap-[9px] md:gap-4 px-[7%] lg:px-[12%] border-r border-[#33363d] even:border-r-0 md:even:border-r last:border-r-0"><div class="symbol grid place-items-center rounded-[10px] w-[34px] h-[34px] md:w-[44px] md:h-[44px] shrink-0" style="color:' +
        c +
        '">' +
        icon(i, "w-[19px] h-[19px] md:w-[23px] md:h-[23px]") +
        '</div><div><b class="block text-xl md:text-[25px] tracking-[-0.8px] mb-[3px] tabular-nums">' +
        esc(n) +
        '</b><small class="text-[11px] md:text-[13px] text-tactical-mute whitespace-nowrap">' +
        esc(l) +
        "</small></div></div>",
    )
    .join("");
  opts(
    "category",
    "All categories",
    data.rows.map((x) => x.category),
  );
  opts("status", "All statuses", [
    "Needs review",
    ...data.rows.map((x) => x.status),
  ]);
  $("notice").textContent = data.rows.some((x) => x.pending)
    ? "Some files have not been checked on Nexus Mods yet. Rescan when online to match them."
    : "";
  render();
}
async function load(refresh = false) {
  $("scan").disabled = true;
  $("scan").querySelector("span").textContent = refresh
    ? "Scanning..."
    : "Loading...";
  try {
    const res = await fetch(refresh ? "/refresh" : "/library", {
      method: refresh ? "POST" : "GET",
    });
    if (!res.ok) throw Error();
    data = await res.json();
    $("connected").textContent = "Nexus Mods " + (refresh ? "synced" : "cache");
    $("connected").classList.remove("off");
    draw();
  } catch (e) {
    console.error(e);
    $("connected").classList.add("off");
    $("connected").textContent = "Scan unavailable";
    $("notice").textContent = data
      ? "Could not refresh Nexus data. Showing the previous scan."
      : "Could not read the library. Check the Paks folder and reopen PakTrack.";
  } finally {
    $("scan").disabled = false;
    $("scan").querySelector("span").textContent = "Rescan mods";
  }
}
const badge = (x) =>
  '<span class="badge inline-flex items-center gap-1.5 rounded-md text-[10px] md:text-xs font-medium px-1.5 py-1.5 md:px-2.5 w-fit ' +
  (x.status === "Up to date"
    ? "good text-tactical-good"
    : x.status === "Unmatched" || x.status === "Not checked"
      ? "none text-[#aeb5c0]"
      : "text-tactical-warn") +
  '">' +
  esc(x.status) +
  "</span>";
function sort(k) {
  dir = key === k ? -dir : k === "size" ? -1 : 1;
  key = k;
  render();
}
function render() {
  if (!data) return;
  let q = $("search").value.trim().toLowerCase(),
    cat = $("category").value,
    status = $("status").value;
  const idCounts = new Map();
  for (const r of data.rows) {
    if (r.id != null) idCounts.set(r.id, (idCounts.get(r.id) || 0) + 1);
  }
  let rows = data.rows.map(x => {
    x.title = x.fullName && idCounts.get(x.id) > 1 && x.simple ? x.simple : x.fullName || x.title;
    return x;
  }).filter(
    (x) =>
      (!x.disabled || $("disabled").checked) &&
      (!cat || x.category === cat) &&
      (!status ||
        (status === "Needs review"
          ? x.status !== "Up to date" && x.status !== "Not checked"
          : x.status === status)) &&
      [x.title, x.fullName, x.author, x.f, x.id]
        .join(" ")
        .toLowerCase()
        .includes(q),
  );
  rows.sort((a, b) => {
    if (key === "size") return dir * (a.size - b.size);
    const av = a[key] || "",
      bv = b[key] || "";
    if (!av && bv) return 1;
    if (av && !bv) return -1;
    return dir * String(av).localeCompare(String(bv), undefined, { numeric: true });
  });
  $("count").textContent = rows.length;
  const cols = [
    ["title", "Mod name", ""],
    ["category", "Category", "hidden lg:inline-flex"],
    ["installed", "Installed", "hidden md:inline-flex"],
    ["latest", "Latest", "hidden md:inline-flex"],
    ["size", "Size", ""],
    ["status", "Status", ""],
  ];
  $("head").innerHTML =
    cols
      .map(
        ([k, v, vis]) =>
          '<button type="button" data-key="' +
          k +
          '" class="' +
          (vis ? vis + " " : "inline-flex ") +
          'items-center justify-start gap-1.5 text-[10px] md:text-[11px] uppercase tracking-[1px] font-semibold text-[#a4abb6] hover:text-white bg-transparent border-0 p-0 cursor-pointer">' +
          v +
          (k === key
            ? icon(dir === 1 ? "arrow-up" : "arrow-down", "w-[14px] h-[14px]")
            : "") +
          "</button>",
      )
      .join("") + '<span class="hidden md:block"></span>';
  $("rows").innerHTML =
    rows
      .map((x) => {
        const pic = safePicture(x.picture);
        const multiPak = x.id != null && idCounts.get(x.id) > 1;
        const subtitle =
          (x.disabled ? "Disabled · " : "") +
          x.author +
          (multiPak && x.fullName ? " · " + x.fullName : "");
        return (
          '<div tabindex="0" role="button" class="row grid items-center gap-[5px] md:gap-2.5 px-3 lg:px-[21px] min-h-[80px] py-3 border-t border-tactical-line cursor-pointer text-[#c2c7d0] text-[11px] md:text-[13px] hover:bg-[#1e2228] focus-visible:outline focus-visible:outline-1 focus-visible:outline-tactical-mute grid-cols-[minmax(0,1fr)_72px_95px] md:grid-cols-[minmax(0,3fr)_1fr_1fr_1fr_1.4fr_32px] lg:grid-cols-[minmax(0,3.3fr)_1.12fr_1fr_1fr_1fr_1.34fr_40px]" data-index="' +
          data.rows.indexOf(x) +
          '"><div class="mod flex flex-col items-start sm:flex-row sm:items-center gap-2 md:gap-[15px] min-w-0">' +
          (pic
            ? '<img class="thumb w-[96px] max-w-full h-[54px] sm:w-[104px] sm:h-[60px] lg:w-[128px] lg:h-[72px] xl:w-[144px] xl:h-[81px] object-cover rounded-md bg-[#282b31] shrink-0" alt="" loading="lazy" referrerpolicy="no-referrer" src="' +
              esc(pic.replace("/images/", "/images/thumbnails/")) +
              '">'
            : '<span class="thumb w-[96px] max-w-full h-[54px] sm:w-[104px] sm:h-[60px] lg:w-[128px] lg:h-[72px] xl:w-[144px] xl:h-[81px] rounded-md bg-[#282b31] shrink-0 grid place-items-center text-tactical-mute">' +
              icon("package") +
              "</span>") +
          '<div class="min-w-0 max-w-full"><b class="block text-[#f1f2f6] text-xs md:text-sm font-semibold mb-1 md:mb-1.5 whitespace-normal [overflow-wrap:anywhere] line-clamp-3" title="' +
          esc(x.title) +
          '">' +
          esc(x.title) +
          '</b><small class="block text-[11px] md:text-xs text-tactical-mute truncate">' +
          esc(subtitle) +
          '</small></div></div><span class="hidden lg:block truncate">' +
          esc(x.category) +
          '</span><span class="version hidden md:block break-words tabular-nums">' +
          esc(x.installed || "Unknown") +
          '</span><span class="version hidden md:block break-words tabular-nums">' +
          esc(x.latest || "Unknown") +
          '</span><span class="tabular-nums" title="' +
          x.size.toLocaleString() +
          ' bytes">' +
          size(x.size) +
          "</span>" +
          badge(x) +
          (x.id != null
            ? '<a class="link hidden md:inline-flex items-center justify-center text-[#abb1bb] hover:text-white bg-transparent border-0 p-1 rounded-md" aria-label="Open ' +
              esc(x.title) +
              ' on Nexus Mods" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="' +
              url(x.id) +
              '">' +
              icon("external-link") +
              "</a>"
            : '<button type="button" class="link hidden md:inline-flex items-center justify-center text-[#abb1bb] hover:text-white bg-transparent border-0 p-1 rounded-md cursor-pointer" aria-label="Details">' +
              icon("chevron-right") +
              "</button>") +
          "</div>"
        );
      })
      .join("") ||
    '<div class="empty text-center py-[30px] text-tactical-mute">No files match these filters.</div>';
  $("total").textContent = rows.length + " files shown · " + sum(rows);
  lucide.createIcons();
}
$("details").addEventListener("error", (e) => { if (e.target.tagName === "IMG") e.target.hidden = true; }, true);
function show(html) {
  $("details").innerHTML = html;
  document.querySelector("dialog").showModal();
}
function details(x) {
  const pic = safePicture(x.picture);
  const preview = pic
    ? '<img class="mt-4 w-full max-h-72 rounded-lg object-contain bg-black/25" alt="" referrerpolicy="no-referrer" src="' + esc(pic) + '">'
    : "";
  const note =
    x.pending || x.status === "Not checked"
      ? "Rescan when online to check this file against Nexus Mods."
      : x.status === "Multiple matches"
        ? "Several mods include a file with this name and size. Compare the links below."
        : x.truncated
          ? "At least " +
            (x.totalHits || 400) +
            " files on Nexus have this size. PakTrack checked only some of them."
          : x.fileId
            ? "The filename and byte count match a Nexus download. Nexus lists it under " +
              (x.sourceCategory || "release") +
              ". " +
              (x.outdated
                ? "The author marked this page outdated."
                : x.status === "Update available"
                  ? "A compatible newer release is available on Nexus Mods."
                  : "The version comes from that download.")
            : x.id != null
              ? "The file matches this Nexus page, but the download no longer appears in its history."
              : "PakTrack could not identify this file on Nexus Mods.";
  const links =
    x.id != null
      ? '<a class="primary mt-4 h-[42px] px-5 rounded-[7px] bg-tactical-red hover:bg-tactical-red-bright text-white font-semibold border-0 inline-flex items-center justify-center gap-2 no-underline" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="' +
        url(x.id) +
        '?tab=files">View files on Nexus Mods</a>'
      : x.candidates?.length
        ? '<div class="flex flex-col gap-2 mt-4">' +
          x.candidates
            .map(
              (c) =>
                '<a class="min-h-[42px] px-3.5 py-2 rounded-[7px] border border-tactical-border bg-tactical-surface hover:bg-tactical-hover text-tactical-text no-underline inline-flex items-center justify-between gap-3 text-[13px]" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer" href="' +
                url(c.id) +
                '"><span class="truncate">' +
                esc(c.name) +
                (c.author ? " · " + esc(c.author) : "") +
                '</span><span class="text-tactical-mute shrink-0">#' +
                esc(c.id) +
                "</span></a>",
            )
            .join("") +
          "</div>"
        : "";
  show(
    '<div class="kicker kicker-bar flex items-center gap-2.5 text-tactical-red-kicker text-[11px] font-bold tracking-[2.2px]">' +
      esc(x.category) +
      '</div><h2 class="text-[22px] tracking-[-0.6px] font-semibold my-3">' +
      esc(x.title) +
      "</h2>" +
      badge(x) + preview +
      '<p class="text-[#babfc9] leading-relaxed my-3">' +
      esc(note) +
      "</p><dl>" +
      Object.entries({
        "Local file": x.f,
        Size: size(x.size) + " (" + x.size.toLocaleString() + " bytes)",
        "File modified": new Date(x.mtimeMs).toLocaleString(),
        "Installed version": x.installed || "Unknown",
        "Compatible latest": x.latest || "Unknown",
        "Nexus page": x.fullName,
        "Matching archive": x.source,
        "Page updated": x.updated && new Date(x.updated).toLocaleDateString(),
      })
        .filter(([, v]) => v)
        .map(
          ([k, v]) =>
            '<dt class="text-xs text-tactical-mute mt-4">' +
            esc(k) +
            '</dt><dd class="my-1 text-sm text-tactical-text">' +
            esc(v) +
            "</dd>",
        )
        .join("") +
      "</dl>" +
      (x.summary
        ? '<p class="text-[#babfc9] leading-relaxed mt-4">' +
          esc(x.summary) +
          "</p>"
        : "") +
      links +
      (x.recycleToken
        ? '<button type="button" id="delete-pak" class="flex mt-5 items-center gap-2 rounded-lg border border-red-400/40 text-red-300 hover:bg-red-500/10 cursor-pointer px-4 py-2">Delete PAK</button><p id="delete-error" role="alert" class="mt-2 text-red-300"></p>'
        : '<p class="mt-5 text-xs text-tactical-mute">Read only. The Windows launcher can remove eligible mods after it finds your Steam installation.</p>'),
  );
  if (x.recycleToken) $("delete-pak").onclick = () => recyclePak(x);
}

async function recyclePak(x) {
  const button = $("delete-pak");
  const error = $("delete-error");
  if ($("scan").disabled || !data.rows.includes(x)) {
    error.textContent = "Wait for the scan to finish, then reopen this file.";
    return;
  }
  const path = data.root + "\\" + x.f.replaceAll("/", "\\");
  if (!confirm("Move this file to the Recycle Bin?\n\n" + path + "\n" + size(x.size) +
    "\n\nOther mods may depend on this file. Close Ready or Not first. Cancel if Windows asks to delete it permanently.")) return;
  button.disabled = true;
  $("close").disabled = true;
  dialog.oncancel = (event) => event.preventDefault();
  dialog.onclick = null;
  try {
    const response = await fetch("recycle", {method:"POST", headers:{"X-PakTrack-File":x.recycleToken}});
    if (response.status !== 204) throw Error();
    data.rows = data.rows.filter(row => row !== x);
    dialog.close();
    draw();
    $("notice").textContent = "Removed " + x.f + ". To undo, restore it from the Recycle Bin and rescan.";
  } catch {
    error.textContent = "Could not confirm removal. Check the folder, close the game and rescan before trying again.";
  } finally {
    $("close").disabled = false;
    dialog.oncancel = null;
    dialog.onclick = closeBackdrop;
  }
}
$("rows").onclick = (e) => {
  const row = e.target.closest(".row");
  if (row && !e.target.closest("a")) details(data.rows[row.dataset.index]);
};
$("rows").onkeydown = (e) => {
  if ((e.key === "Enter" || e.key === " ") && e.target.matches(".row")) {
    e.preventDefault();
    e.target.click();
  }
};
$("rows").addEventListener(
  "error",
  (e) => {
    if (e.target.tagName === "IMG") {
      const img = e.target;
      if (navigator.onLine && img.src.includes("/thumbnails/"))
        img.src = img.src.replace("/thumbnails/", "/");
      else
        img.outerHTML =
          '<span class="thumb w-[96px] max-w-full h-[54px] sm:w-[104px] sm:h-[60px] lg:w-[128px] lg:h-[72px] xl:w-[144px] xl:h-[81px] rounded-md bg-[#282b31] shrink-0 grid place-items-center text-[11px] font-semibold text-tactical-mute">PAK</span>';
    }
  },
  true,
);
$("head").onclick = (e) => {
  const k = e.target.closest("button")?.dataset.key;
  if (k) sort(k);
};
$("sort").onclick = () => sort("size");
$("scan").onclick = () =>
  window.portableScan ? window.portableScan() : load(true);
const dialog = document.querySelector("dialog");
$("close").onclick = () => dialog.close();
function closeBackdrop(e) { if (e.target === dialog) dialog.close(); }
dialog.onclick = closeBackdrop;
$("info").onclick = () =>
  show(
    '<h2 class="text-[22px] tracking-[-0.6px] font-semibold my-3">About this scan</h2>' +
      '<p class="text-[#babfc9] leading-relaxed my-3">PakTrack scans Paks and its subfolders. It skips signed base game files. Select "Include disabled" to see .pak.disabled files. The summary counts active files only.</p>' +
      '<p class="text-[#babfc9] leading-relaxed my-3">PakTrack sends file sizes, including those of disabled files, and mod IDs to Nexus Mods. Thumbnails load from staticdelivery.nexusmods.com. Your PAK files stay on your computer. The Windows launcher can move individual mods to the Recycle Bin after you confirm.</p>' +
      '<p class="text-[#babfc9] leading-relaxed my-3">"Up to date" means a current main download contains a file with the same name and size. "Update available" means PakTrack found a newer release for that file. If several mods include it, open the row to compare the matches.</p>' +
      '<p class="text-[#babfc9] leading-relaxed my-3">Select a row or press Enter to see the exact byte count and the matching Nexus download.</p>',
  );
for (let id of ["search", "category", "status", "disabled"])
  $(id).oninput = render;
if (!window.portableScan) load();
