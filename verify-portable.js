const { chromium } = require("playwright-core"),
  assert = require("node:assert/strict"),
  fs = require("fs"),
  os = require("os"),
  path = require("path"),
  { pathToFileURL } = require("url");

function createMockNexusHandler() {
  return async (route) => {
    const req = route.request();
    const { query } = JSON.parse(req.postData() || "{}");
    if (query.includes("modFileContents")) {
      const data = {};
      const matches = [...query.matchAll(/(q\d+):modFileContents\([^)]*fileSize:\{value:"(\d+)"/g)];
      for (const [, alias, sz] of matches) {
        const size = Number(sz);
        if (size === 11) {
          data[alias] = { totalCount: 1, nodes: [{ fileName: "pakchunk99-Mod_UpToDate.pak", fileSize: 11, modId: 101, fileId: 1001 }] };
        } else if (size === 12) {
          data[alias] = { totalCount: 1, nodes: [{ fileName: "pakchunk99-Mod_HasUpdate.pak", fileSize: 12, modId: 102, fileId: 2001 }] };
        } else if (size === 13) {
          data[alias] = {
            totalCount: 2,
            nodes: [
              { fileName: "pakchunk99-Mod_Ambiguous.pak", fileSize: 13, modId: 103, fileId: 3001 },
              { fileName: "pakchunk99-Mod_Ambiguous.pak", fileSize: 13, modId: 104, fileId: 4001 },
            ],
          };
        } else if (size === 14) {
          data[alias] = { totalCount: 1, nodes: [{ fileName: "pakchunk99-Mod_Archived.pak", fileSize: 14, modId: 105, fileId: 5001 }] };
        } else {
          data[alias] = { totalCount: 0, nodes: [] };
        }
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
    }
    if (query.includes("mod(gameId:4205")) {
      const mods = {
        101: { modId: 101, name: "SWAT Tactical Pack", author: "Alpha", modCategory: { name: "Weapons" }, summary: "Current mod" },
        102: { modId: 102, name: "LSPD Armor Overhaul", author: "Bravo", modCategory: { name: "Gear" }, summary: "Has newer release" },
        103: { modId: 103, name: "Candidate Mod One", author: "Charlie", modCategory: { name: "Maps" } },
        104: { modId: 104, name: "Candidate Mod Two", author: "Delta", modCategory: { name: "Maps" } },
        105: { modId: 105, name: "Archived Variant Mod", author: "Echo", modCategory: { name: "Gameplay" } },
      };
      const data = {};
      for (const [, alias, id] of query.matchAll(/(q\d+):mod\(gameId:4205,modId:(\d+)\)/g)) {
        data[alias] = mods[Number(id)] || null;
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
    }
    if (query.includes("modFiles(gameId:4205")) {
      const releases = {
        101: [{ fileId: 1001, name: "Main", version: "2.0", date: 200, category: "MAIN", groupId: 1, primary: 1 }],
        102: [
          { fileId: 2001, name: "Old", version: "1.0", date: 100, category: "OLD_VERSION", groupId: 2, primary: 0 },
          { fileId: 2002, name: "Main", version: "2.1", date: 300, category: "MAIN", groupId: 2, primary: 1 },
        ],
        105: [
          { fileId: 5001, name: "Archived Extra", version: "1.0", date: 100, category: "ARCHIVED", groupId: 50, primary: 0 },
          { fileId: 5002, name: "Main", version: "2.0", date: 300, category: "MAIN", groupId: 99, primary: 1 },
        ],
      };
      const data = {};
      for (const [, alias, id] of query.matchAll(/(q\d+):modFiles\(gameId:4205,modId:(\d+)\)/g)) {
        data[alias] = releases[Number(id)] || [];
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
    }
    return route.abort();
  };
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "PakTrack-"));
  const file = path.join(dir, "PakTrack.html");
  fs.copyFileSync(path.join(__dirname, "PakTrack.html"), file);

  const paks = path.join(dir, "Paks");
  fs.mkdirSync(path.join(paks, "~mods"), { recursive: true });
  // Signed stock chunk must be skipped
  fs.writeFileSync(path.join(paks, "pakchunk0-Windows.pak"), "stock-chunk-bytes");
  fs.writeFileSync(path.join(paks, "pakchunk0-Windows.sig"), "sig");
  // Active + disabled mod paks
  fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_UpToDate.pak"), "12345678901"); // 11 bytes
  fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_HasUpdate.pak"), "123456789012"); // 12 bytes
  fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_Ambiguous.pak"), "1234567890123"); // 13 bytes
  fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_Archived.pak"), "12345678901234"); // 14 bytes
  fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_Disabled.pak.disabled"), "12345"); // 5 bytes

  const pageErrors = [];
  const b = await chromium.launch({ channel: "chrome" });
  try {
    const p = await b.newPage({
      viewport: { width: 1240, height: 820 },
      deviceScaleFactor: 0.65,
    });
    p.on("pageerror", (e) => pageErrors.push(String(e)));

    await p.route("https://api.nexusmods.com/v2/graphql", createMockNexusHandler());
    await p.goto(pathToFileURL(file).href);

    // Verify Tailwind dark background and start screen hides dashboard elements
    const bg = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.equal(bg, "rgb(14, 16, 19)", "Expected Tailwind bg-tactical-bg");
    assert.equal(await p.locator("#stats").isVisible(), false, "#stats must be hidden on start screen");
    assert.equal(await p.locator("#change").isVisible(), false, "#change must be hidden on start screen");
    assert.equal(await p.locator(".table-panel").isVisible(), false, "table must be hidden on start screen");
    await p.screenshot({ path: path.join(__dirname, "portable.png") });

    // 1. Primary picker abort (simulates Chromium blocking Program Files) shows guidance
    await p.evaluate(() => {
      window.__pickerCalls = 0;
      window.showDirectoryPicker = async () => {
        window.__pickerCalls++;
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      };
    });
    await p.click("#scan");
    await p.waitForFunction(() => document.querySelector("#progress").textContent.includes("alternate folder picker"));

    // 2. Fallback picker works and stays reusable after scan
    await p.setInputFiles("#picker", paks);
    await p.waitForFunction(
      () => document.querySelector("#connected").textContent.includes("synced"),
      null,
      { timeout: 15000 },
    );

    assert.equal(await p.locator(".row").count(), 4);
    assert(await p.locator("#alt-picker").isVisible(), "Alternate picker button should remain accessible after scan");

    for (const [width, expected] of [[2048,144],[3413,192],[5120,192]]) {
      await p.setViewportSize({width,height:1000});
      const metrics = await p.evaluate(() => [
        document.documentElement.scrollWidth,
        document.querySelector(".thumb").getBoundingClientRect().width
      ]);
      assert.deepEqual(metrics,[width,expected]);
    }
    await p.setViewportSize({width:1400,height:980});
    // Verify statuses & preserved names
    const bodyText = await p.locator("#rows").innerText();
    assert(bodyText.includes("SWAT Tactical Pack"), "Should preserve SWAT uppercase name");
    assert(bodyText.includes("Up to date"));
    assert(bodyText.includes("Update available"));
    assert(bodyText.includes("Multiple matches"));
    assert(bodyText.includes("Unverified"));

    // Clicking #change or #scan after fallback must NOT call showDirectoryPicker again
    const callsBefore = await p.evaluate(() => window.__pickerCalls);
    await p.evaluate(() => {
      window.__inputClicks = 0;
      document.getElementById("picker").click = () => {
        window.__inputClicks++;
      };
    });
    await p.click("#change");
    await p.click("#scan");
    const [callsAfter, inputClicks] = await p.evaluate(() => [window.__pickerCalls, window.__inputClicks]);
    assert.equal(callsAfter, callsBefore, "Should not loop back to blocked showDirectoryPicker after fallback");
    assert.equal(inputClicks, 2, "Change folder and Rescan mods should reuse fallback picker");

    // Keyboard accessibility: Space opens details dialog for ambiguous match with named candidate links
    const ambRow = p.locator(".row", { hasText: "Multiple matches" });
    await ambRow.focus();
    await p.keyboard.press("Space");
    await p.waitForSelector("dialog[open]");
    assert.equal(await p.locator("#delete-pak").count(),0);
    const dlgText = await p.locator("#details").innerText();
    assert(dlgText.includes("Candidate Mod One") && dlgText.includes("Candidate Mod Two"));
    await p.click("#close");

    // Info modal discloses thumbnail CDN and disabled files
    await p.click("#info");
    await p.waitForSelector("dialog[open]");
    const infoText = await p.locator("#details").innerText();
    assert(infoText.includes("staticdelivery.nexusmods.com"));
    assert(infoText.includes(".pak.disabled"));
    await p.click("#close");

    // Include disabled toggle shows 5th row
    await p.check("#disabled");
    assert.equal(await p.locator(".row").count(), 5);

    // 3. Offline rescan of same folder + 1 new file preserves cached results AND marks only new file Not checked
    fs.writeFileSync(path.join(paks, "~mods", "pakchunk99-Mod_BrandNew.pak"), "brand-new");
    await p.unroute("https://api.nexusmods.com/v2/graphql");
    await p.context().setOffline(true);
    await p.setInputFiles("#picker", paks);
    await p.waitForFunction(
      () => document.querySelector("#connected").textContent.includes("cached"),
      null,
      { timeout: 10000 },
    );
    const offlineRows = await p.locator("#rows").innerText();
    assert(offlineRows.includes("SWAT Tactical Pack"), "Cached mod title should survive offline rescan");
    assert(offlineRows.includes("Not checked"), "New file should be marked Not checked");
    // Needs review filter must NOT include Not checked rows
    await p.selectOption("#status", "Needs review");
    const reviewText = await p.locator("#rows").innerText();
    assert(!reviewText.includes("Not checked"), "Needs review should exclude Not checked rows");
    await p.selectOption("#status", "");

    // 4. Offline scan of brand-new folder shows Local scan only + Not checked stat card
    const freshMods = path.join(dir, "New Mods");
    fs.mkdirSync(freshMods);
    fs.writeFileSync(path.join(freshMods, "Other.pak"), "demo");
    await p.setInputFiles("#picker", freshMods);
    await p.waitForFunction(
      () => document.querySelector("#connected").textContent === "Local scan only",
      null,
      { timeout: 10000 },
    );
    assert.equal(await p.locator(".row").count(), 1);
    const statsText = await p.locator("#stats").innerText();
    assert(statsText.includes("Not checked"), "All-unchecked offline scan should show Not checked stat");

    // 5. Unreadable folder entry via showDirectoryPicker is skipped and reported
    await p.evaluate(async () => {
      const mockDir = {
        name: "MockPaks",
        async *values() {
          yield {
            kind: "directory",
            name: "locked",
            values() {
              return {
                async next() {
                  throw new DOMException("Permission denied", "NotAllowedError");
                },
                [Symbol.asyncIterator]() {
                  return this;
                },
              };
            },
          };
          yield {
            kind: "file",
            name: "Readable.pak",
            async getFile() {
              return { name: "Readable.pak", size: 42, lastModified: Date.now() };
            },
          };
        },
      };
      const st = await walk(mockDir);
      await analyze("MockPaks", st.list, { skipped: st.skipped });
    });
    const noticeText = await p.locator("#notice").innerText();
    assert(noticeText.includes("Skipped 1 unreadable path"), "Should report skipped unreadable path: " + noticeText);

    // 6. Responsive mobile check: no horizontal overflow at 390px
    await p.setViewportSize({ width: 390, height: 844 });
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert(overflow <= 1, "Unexpected horizontal overflow on mobile: " + overflow);

    assert.deepEqual(pageErrors, [], "Unexpected page errors: " + pageErrors.join("; "));
    console.log("verify-portable.js: ALL PASSED");
  } finally {
    await b.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

