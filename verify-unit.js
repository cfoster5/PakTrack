const assert = require("node:assert/strict"),
  fs = require("fs"),
  os = require("os"),
  path = require("path"),
  cp = require("child_process"),
  { lookup, makeLibrary, selectRelease } = require("./nexus"),
  { scan } = require("./scan");

async function testReleaseSelectionAndMakeLibrary() {
  const mkFile = (name, size = 1000, f = "~mods/" + name) => ({
    f,
    name,
    size,
    mtimeMs: 1700000000000,
  });

  // 1. Current MAIN -> Up to date
  {
    const local = [mkFile("pakchunk99-Mod_Alpha.pak", 100)];
    const cache = {
      files: [{ name: "pakchunk99-Mod_Alpha.pak", size: 100, hits: [{ modId: 10, fileId: 101 }] }],
      mods: { 10: { modId: 10, name: "SWAT LSPD SCAR MWII Pack - BOILING POINT", author: "AuthorA", modCategory: { name: "Weapons" } } },
      releases: { 10: [{ fileId: 101, name: "Main", version: "2.0", date: 2000, category: "MAIN", groupId: 1, primary: 1 }] },
      time: 1234,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Up to date");
    // Preserves Nexus mod name verbatim (no acronym mangling or BOILING POINT stripping)
    assert.equal(lib.rows[0].title, "SWAT LSPD SCAR MWII Pack - BOILING POINT");
  }

  // 2. OLD_VERSION with matching groupId on multi-MAIN mod -> Update available (exact variant)
  {
    const rs = [
      { fileId: 1, name: "Var A", version: "1.0", date: 100, category: "OLD_VERSION", groupId: 50, primary: 0 },
      { fileId: 2, name: "Var A", version: "1.2", date: 300, category: "MAIN", groupId: 50, primary: 0 },
      { fileId: 3, name: "Var B", version: "9.9", date: 400, category: "MAIN", groupId: 60, primary: 1 },
    ];
    const sel = selectRelease(rs, [{ modId: 20, fileId: 1 }], 20);
    assert.equal(sel.current.version, "1.0");
    assert.equal(sel.latest.version, "1.2");
  }

  // 3. OLD_VERSION with NO groupId match on multi-MAIN mod -> Unverified, no unrelated variant comparison
  {
    const local = [mkFile("pakchunk99-Multi.pak", 200)];
    const cache = {
      files: [{ name: "pakchunk99-Multi.pak", size: 200, hits: [{ modId: 21, fileId: 1 }] }],
      mods: { 21: { modId: 21, name: "Multi Variant Mod", author: "A" } },
      releases: {
        21: [
          { fileId: 1, name: "Old Var", version: "1.0", date: 100, category: "OLD_VERSION", groupId: 99, primary: 0 },
          { fileId: 2, name: "Main A", version: "2.0", date: 300, category: "MAIN", groupId: 50, primary: 1 },
          { fileId: 3, name: "Main B", version: "2.1", date: 400, category: "MAIN", groupId: 60, primary: 0 },
        ],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Unverified");
    assert.equal(lib.rows[0].latest, undefined);
  }

  // 4. OLD_VERSION with NO groupId match on single-MAIN mod -> Update available
  {
    const local = [mkFile("pakchunk99-Single.pak", 201)];
    const cache = {
      files: [{ name: "pakchunk99-Single.pak", size: 201, hits: [{ modId: 22, fileId: 1 }] }],
      mods: { 22: { modId: 22, name: "Single Main Mod", author: "A" } },
      releases: {
        22: [
          { fileId: 1, name: "Old", version: "1.0", date: 100, category: "OLD_VERSION", groupId: 10, primary: 0 },
          { fileId: 2, name: "New", version: "2.0", date: 300, category: "MAIN", groupId: 20, primary: 1 },
        ],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Update available");
    assert.equal(lib.rows[0].installed, "1.0");
    assert.equal(lib.rows[0].latest, "2.0");
  }

  // 5. ARCHIVED without matching groupId -> Unverified (do NOT infer update from ARCHIVED alone)
  {
    const local = [mkFile("pakchunk99-ArchNoGroup.pak", 202)];
    const cache = {
      files: [{ name: "pakchunk99-ArchNoGroup.pak", size: 202, hits: [{ modId: 23, fileId: 1 }] }],
      mods: { 23: { modId: 23, name: "Archived Track", author: "A" } },
      releases: {
        23: [
          { fileId: 1, name: "Retired Optional", version: "1.0", date: 100, category: "ARCHIVED", groupId: 10, primary: 0 },
          { fileId: 2, name: "Main", version: "2.0", date: 300, category: "MAIN", groupId: 20, primary: 1 },
        ],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Unverified");
    assert.equal(lib.rows[0].latest, undefined);
  }

  // 6. ARCHIVED WITH matching groupId newer active release -> Update available
  {
    const local = [mkFile("pakchunk99-ArchSameGroup.pak", 203)];
    const cache = {
      files: [{ name: "pakchunk99-ArchSameGroup.pak", size: 203, hits: [{ modId: 24, fileId: 1 }] }],
      mods: { 24: { modId: 24, name: "Archived Same Group", author: "A" } },
      releases: {
        24: [
          { fileId: 1, name: "Main 1.0", version: "1.0", date: 100, category: "ARCHIVED", groupId: 77, primary: 0 },
          { fileId: 2, name: "Main 1.5", version: "1.5", date: 300, category: "MAIN", groupId: 77, primary: 1 },
        ],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Update available");
    assert.equal(lib.rows[0].latest, "1.5");
  }

  // 7. OPTIONAL without same-group newer release -> Unverified, no unrelated MAIN latest
  //    OPTIONAL WITH same-group newer release -> Update available
  {
    const local = [mkFile("opt-cur.pak", 301), mkFile("opt-old.pak", 302)];
    const cache = {
      files: [
        { name: "opt-cur.pak", size: 301, hits: [{ modId: 25, fileId: 10 }] },
        { name: "opt-old.pak", size: 302, hits: [{ modId: 25, fileId: 11 }] },
      ],
      mods: { 25: { modId: 25, name: "Optional Test", author: "A" } },
      releases: {
        25: [
          { fileId: 1, name: "Main", version: "5.0", date: 500, category: "MAIN", groupId: 1, primary: 1 },
          { fileId: 10, name: "Opt A", version: "1.0", date: 200, category: "OPTIONAL", groupId: 2, primary: 0 },
          { fileId: 11, name: "Opt B", version: "1.0", date: 200, category: "OPTIONAL", groupId: 3, primary: 0 },
          { fileId: 12, name: "Opt B", version: "1.1", date: 400, category: "OPTIONAL", groupId: 3, primary: 0 },
        ],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Unverified");
    assert.equal(lib.rows[0].latest, undefined);
    assert.equal(lib.rows[1].status, "Update available");
    assert.equal(lib.rows[1].latest, "1.1");
  }

  // 8. Newest candidate chosen when unchanged pak spans multiple historical releases
  {
    const rs = [
      { fileId: 1, name: "v1", version: "1.0", date: 100, category: "OLD_VERSION", groupId: 5, primary: 0 },
      { fileId: 2, name: "v2", version: "2.0", date: 200, category: "OLD_VERSION", groupId: 5, primary: 0 },
      { fileId: 3, name: "v3", version: "3.0", date: 300, category: "MAIN", groupId: 5, primary: 1 },
    ];
    const sel = selectRelease(rs, [{ modId: 30, fileId: 1 }, { modId: 30, fileId: 2 }], 30);
    assert.equal(sel.current.version, "2.0");
    assert.equal(sel.latest.version, "3.0");
  }

  // 9. Outdated regex: bracketed/trailing matches, descriptive "Fixes Outdated ..." does not
  {
    const local = [mkFile("a.pak", 401), mkFile("b.pak", 402)];
    const cache = {
      files: [
        { name: "a.pak", size: 401, hits: [{ modId: 41, fileId: 1 }] },
        { name: "b.pak", size: 402, hits: [{ modId: 42, fileId: 2 }] },
      ],
      mods: {
        41: { modId: 41, name: "M4 (MW4) (OUTDATED)", author: "A" },
        42: { modId: 42, name: "Fixes Outdated Attachments", author: "B" },
      },
      releases: {
        41: [{ fileId: 1, name: "M4", version: "1", date: 100, category: "MAIN", groupId: 1, primary: 1 }],
        42: [{ fileId: 2, name: "Fix", version: "1", date: 100, category: "MAIN", groupId: 2, primary: 1 }],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Outdated");
    assert.equal(lib.rows[1].status, "Up to date");
  }

  // 10. Multiple matches, truncated matches, unchecked files, and no one-off Calderone guess
  {
    const local = [
      mkFile("shared.pak", 501),
      mkFile("trunc.pak", 502),
      mkFile("unchecked.pak", 503),
      mkFile("pakchunk99-RoN_ExampleMap.pak", 504),
    ];
    const cache = {
      files: [
        { name: "shared.pak", size: 501, hits: [{ modId: 61, fileId: 1 }, { modId: 62, fileId: 2 }] },
        { name: "trunc.pak", size: 502, hits: [{ modId: 61, fileId: 1 }], truncated: true, totalHits: 512 },
        { name: "pakchunk99-RoN_ExampleMap.pak", size: 504, hits: [] },
      ],
      mods: {
        61: { modId: 61, name: "Mod One", author: "Auth1" },
        62: { modId: 62, name: "Mod Two", author: "Auth2" },
      },
      releases: {
        61: [{ fileId: 1, name: "M1", version: "1.0", date: 100, category: "MAIN", groupId: 1, primary: 1 }],
      },
      time: 1,
    };
    const lib = makeLibrary(local, "Paks", cache);
    assert.equal(lib.rows[0].status, "Multiple matches");
    assert.equal(lib.rows[0].candidates.length, 2);
    assert.equal(lib.rows[0].candidates[0].name, "Mod One");
    assert.equal(lib.rows[1].status, "Unverified");
    assert.equal(lib.rows[1].truncated, true);
    assert.equal(lib.rows[2].status, "Not checked");
    assert.equal(lib.rows[2].pending, true);
    assert.equal(lib.rows[3].status, "Unmatched");
    assert.equal(lib.rows[3].id, undefined);
  }
}

async function testLookupApiResilienceAndPagination() {
  const origFetch = global.fetch;
  try {
    // Test 1: Partial GraphQL error without `extensions`, HTTP 429 retry, pagination + truncation, shared dep mapping
    let attempts429 = 0;
    const queries = [];
    global.fetch = async (_url, opts) => {
      const { query } = JSON.parse(opts.body);
      queries.push(query);

      // Simulate 429 once on first size query with Retry-After: 0 (minimal delay -> falls back to 1s; use Retry-After: 0.01)
      if (query.includes("modFileContents") && attempts429 === 0) {
        attempts429++;
        return {
          ok: false,
          status: 429,
          headers: new Headers({ "retry-after": "0.01" }),
          json: async () => ({ message: "Too Many Requests" }),
        };
      }

      // Pagination test for size 9001 (totalCount 500 -> exceeds MAX_CONTENT_PAGES * 80 = 400 -> truncated: true)
      if (query.includes('fileSize:{value:"9001"')) {
        const isOffset = query.includes("offset:");
        const nodes = Array.from({ length: 80 }, (_, idx) => ({
          fileName: idx === 0 && !isOffset ? "huge.pak" : "other-" + idx + ".pak",
          fileSize: 9001,
          modId: 900,
          fileId: 9000,
        }));
        if (query.includes("{q:")) {
          return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: { q: { totalCount: 500, nodes } } }) };
        }
      }

      if (query.includes("modFileContents")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              q0: {
                totalCount: 2,
                nodes: [
                  { fileName: "pakchunk99-Mod_SimpleModMenu.pak", fileSize: 700, modId: 476, fileId: 11 },
                  { fileName: "pakchunk99-Mod_SimpleModMenu.pak", fileSize: 700, modId: 9999, fileId: 22 },
                ],
              },
              q1: {
                totalCount: 1,
                nodes: [{ fileName: "hidden.pak", fileSize: 701, modId: 888, fileId: 88 }],
              },
              q2: {
                totalCount: 500,
                nodes: Array.from({ length: 80 }, (_, idx) => ({
                  fileName: idx === 0 ? "huge.pak" : "other-" + idx + ".pak",
                  fileSize: 9001,
                  modId: 900,
                  fileId: 9000,
                })),
              },
            },
          }),
        };
      }

      // Mod query: mod 888 returns GraphQL error WITHOUT `extensions` while 476 and 900 succeed!
      if (query.includes("mod(gameId:4205")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              q0: { modId: 476, name: "Simple Mod Menu", author: "RareKiwi", modCategory: { name: "UI" } },
              q1: null,
              q2: { modId: 900, name: "Huge Mod", author: "Auth" },
            },
            errors: [{ message: "Mod is hidden" }], // deliberately missing `extensions`
          }),
        };
      }

      // modFiles query
      if (query.includes("modFiles(gameId:4205")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              q0: [{ fileId: 11, name: "Simple Mod Menu", version: "2.0", date: 200, category: "MAIN", groupId: 1, primary: 1 }],
              q1: [{ fileId: 9000, name: "Huge", version: "1.0", date: 100, category: "MAIN", groupId: 2, primary: 1 }],
            },
          }),
        };
      }

      throw Error("Unexpected query: " + query);
    };

    const input = [
      { f: "~mods/pakchunk99-Mod_SimpleModMenu.pak", name: "pakchunk99-Mod_SimpleModMenu.pak", size: 700, mtimeMs: 1 },
      { f: "~mods/hidden.pak", name: "hidden.pak", size: 701, mtimeMs: 1 },
      { f: "~mods/huge.pak", name: "huge.pak", size: 9001, mtimeMs: 1 },
    ];
    const res = await lookup(input);
    // Input objects must not be mutated
    assert.equal(input[0].hits, undefined);
    // 429 was retried cleanly
    assert.equal(attempts429, 1);
    // Partial error flagged, valid mods preserved
    assert.equal(res.partial, true);
    assert.equal(res.mods[476].name, "Simple Mod Menu");
    // Shared dependency narrowed 476 + 9999 -> 476 using archive evidence
    assert.deepEqual(res.files[0].hits.map((h) => h.modId), [476]);
    // Pagination fetched extra pages and marked truncated since 400 < 500
    assert.equal(res.files[2].truncated, true);
    assert.equal(res.files[2].totalHits, 500);
    assert(queries.some((q) => q.includes("offset:80")));

    // Test 2: Expected "Mod not found" (even without extensions.code) must NOT flag partial failure
    global.fetch = async (_url, opts) => {
      const { query } = JSON.parse(opts.body);
      if (query.includes("modFileContents")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: {
              q0: {
                totalCount: 2,
                nodes: [
                  { fileName: "good.pak", fileSize: 55, modId: 100, fileId: 1 },
                  { fileName: "good.pak", fileSize: 55, modId: 999, fileId: 2 },
                ],
              },
            },
          }),
        };
      }
      if (query.includes("mod(gameId:4205")) {
        // Simulate Nexus returning data: null for a batch containing a removed mod, forcing per-item retry
        if (query.includes("q0:") && query.includes("q1:")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              data: null,
              errors: [{ message: "Mod not found" }],
            }),
          };
        }
        if (query.includes("modId:999")) {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              data: null,
              errors: [{ message: "Mod not found" }],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            data: { q: { modId: 100, name: "Live Mod", author: "A" } },
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          data: {
            q0: [{ fileId: 1, name: "Live", version: "1.0", date: 100, category: "MAIN", groupId: 1, primary: 1 }],
          },
        }),
      };
    };
    const clean = await lookup([{ f: "~mods/good.pak", name: "good.pak", size: 55, mtimeMs: 1 }]);
    assert.equal(clean.partial, false, "Expected Mod not found must not set partial=true");
    assert.equal(clean.failed, 0);
    assert.equal(clean.mods[100].name, "Live Mod");
    assert.equal(clean.mods[999], null);
  } finally {
    global.fetch = origFetch;
  }
}

function testScanAndPackaging() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "PakScanUnit-"));
  try {
    fs.writeFileSync(path.join(tmp, "pakchunk0-Windows.pak"), "stock");
    fs.writeFileSync(path.join(tmp, "pakchunk0-Windows.sig"), "sig");
    fs.mkdirSync(path.join(tmp, "~mods"));
    fs.writeFileSync(path.join(tmp, "~mods", "modA.pak"), "12345");
    fs.writeFileSync(path.join(tmp, "~mods", "modB.pak.disabled"), "123456");
    // Directory ending in .pak must NOT be returned as a file
    fs.mkdirSync(path.join(tmp, "~mods", "fakeDir.pak"));

    const found = scan(tmp);
    assert.equal(found.length, 2);
    assert.deepEqual(
      found.map((x) => x.f).sort(),
      ["~mods/modA.pak", "~mods/modB.pak.disabled"],
    );
    assert.equal(found.find((x) => x.f.endsWith(".disabled")).name, "modB.pak");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Verify PakTrack.html and PakTrack.zip parity + Tailwind CSS + no CDN/leaks
  const html = fs.readFileSync(path.join(__dirname, "PakTrack.html"), "utf8");
  assert(html.includes("--color-tactical-bg"), "Tailwind theme tokens missing from PakTrack.html");
  assert(!/<link[^>]+rel="stylesheet"/i.test(html), "External stylesheet link found in PakTrack.html");
  assert(!/cdn\.tailwindcss\.com|unpkg\.com|jsdelivr/i.test(html), "CDN URL found in PakTrack.html");
  assert(!/Users[\\/]|steamapps|127\.0\.0\.1:43821|ExamplePack_v5|ExampleMap/i.test(html), "Leaked local/one-off string found in PakTrack.html");
  assert(html.includes("data:font/woff2;base64,") && html.includes("data:image/jpeg;base64,"), "Inlined assets missing");

  // Verify PakTrack.zip contains current PakTrack.html and PakTrack.exe
  const zipCheck = cp.execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Add-Type -AssemblyName System.IO.Compression.FileSystem
       $z = [System.IO.Compression.ZipFile]::OpenRead('${path.join(__dirname, "PakTrack.zip").replace(/'/g, "''")}')
       $out = $z.Entries | ForEach-Object { $_.FullName + ':' + $_.Length }
       $z.Dispose()
       $out -join ','`,
    ],
    { encoding: "utf8" },
  ).trim();
  const htmlLen = fs.statSync(path.join(__dirname, "PakTrack.html")).size;
  const exeLen = fs.statSync(path.join(__dirname, "PakTrack.exe")).size;
  assert(zipCheck.includes("PakTrack.html:" + htmlLen), "PakTrack.zip PakTrack.html out of sync: " + zipCheck);
  assert(zipCheck.includes("PakTrack.exe:" + exeLen), "PakTrack.zip PakTrack.exe out of sync: " + zipCheck);
}

(async () => {
  await testReleaseSelectionAndMakeLibrary();
  await testLookupApiResilienceAndPagination();
  testScanAndPackaging();
  console.log("verify-unit.js: ALL PASSED");
})();
