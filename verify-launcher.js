const { chromium } = require("playwright-core"),
  assert = require("node:assert/strict"),
  fs = require("fs"),
  os = require("os"),
  path = require("path"),
  cp = require("child_process");

const exe = path.join(__dirname, "PakTrack.exe");
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "PakTest-"));
const scan = () =>
  JSON.parse(cp.execFileSync(exe, ["--scan", testDir], { encoding: "utf8" }));

try {
  assert.equal(scan(), null);
  const root = path.join(
    testDir,
    "steamapps/common/Custom Name/ReadyOrNot/Content/Paks",
  );
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(
    path.join(testDir, "steamapps/appmanifest_1144200.acf"),
    '"installdir" "Custom Name"',
  );
  fs.writeFileSync(path.join(root, "test.pak"), "hello");
  fs.mkdirSync(path.join(root, "fakeDir.pak"));
  const scanned = scan();
  assert.equal(scanned.files.length, 1);
  assert.equal(scanned.files[0].size, 5);
  assert.equal(scanned.skipped, 0);
} catch (error) {
  fs.rmSync(testDir, { recursive: true, force: true });
  throw error;
}

(async () => {
  const proc = cp.spawn(exe, ["--test", testDir]);
  proc.stderr.on("data", (d) => console.error(d.toString()));
  const timer = setTimeout(() => proc.kill(), 65000);
  const pageErrors = [];
  let b;
  try {
    const [chunk] = await require("events").once(proc.stdout, "data");
    const url = chunk.toString().trim();
    b = await chromium.launch({ channel: "chrome" });
    const p = await b.newPage();
    p.on("pageerror", (e) => pageErrors.push(String(e)));

    // Mock Nexus GraphQL so launcher test is deterministic and fast
    await p.route("https://api.nexusmods.com/v2/graphql", async (route) => {
      const { query } = JSON.parse(route.request().postData() || "{}");
      if (query.includes("modFileContents")) {
        const data = {};
        for (const [, alias] of query.matchAll(/(q\d+):modFileContents/g)) {
          data[alias] = { totalCount: 0, nodes: [] };
        }
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data }) });
      }
      return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data: {} }) });
    });

    const pageResponse = await p.goto(url);
    assert((await pageResponse.body()).equals(fs.readFileSync(path.join(__dirname, "PakTrack.html"))), "Embedded HTML differs from standalone file");
    // Automatic Steam detection should run on launch (or show intro if RoN isn't installed on this host)
    await p.waitForFunction(
      () =>
        document.querySelectorAll(".row").length > 0 ||
        !document.getElementById("intro").hidden,
      null,
      { timeout: 15000 },
    );
    await p.waitForFunction(
      () => !document.getElementById("scan").disabled,
      null,
      { timeout: 25000 },
    );

    // Verify skipped unreadable paths reported when /detect reports skipped > 0
    await p.route("**/detect", (r) =>
      r.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          root: "C:\\Games\\ReadyOrNot\\Content\\Paks",
          files: [{ f: "~mods/Demo.pak", name: "Demo.pak", size: 123, lastModified: Date.now() }],
          skipped: 2,
        }),
      }),
    );
    await p.click("#scan");
    await p.waitForFunction(() =>
      document.getElementById("notice").textContent.includes("Skipped 2 unreadable paths"),
    );

    // Verify fallback to #intro when /detect returns null
    await p.unroute("**/detect");
    await p.route("**/detect", (r) =>
      r.fulfill({ body: "null", contentType: "application/json" }),
    );
    await p.click("#scan");
    await p.waitForFunction(() => !document.getElementById("intro").hidden, null, { timeout: 5000 });
    assert(
      (await p.locator("#progress").innerText()).includes("No Ready or Not installation found"),
    );

    assert.deepEqual(pageErrors, [], "Unexpected page errors: " + pageErrors.join("; "));
    console.log("verify-launcher.js: ALL PASSED");
  } finally {
    proc.kill();
    clearTimeout(timer);
    if (b) await b.close();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
})();
