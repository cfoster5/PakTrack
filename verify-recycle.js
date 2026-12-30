const { chromium } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const { once } = require("node:events");

(async () => {
  const lib = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "PakTrack-test-"));
  const dir = path.join(lib, "steamapps/common/Ready Or Not/ReadyOrNot/Content/Paks");
  fs.mkdirSync(path.join(dir,"~mods"),{recursive:true});
  const fixture = "~mods/PakTrack-test-"+Date.now()+".pak";
  for (const f of [fixture,"pakchunk0-Windows.pak","signed.pak","signed.sig","other.pak.disabled"]) {
    fs.writeFileSync(path.join(dir,f),"test");
  }
  const proc = cp.spawn(path.join(__dirname,"PakTrack.exe"),["--test",lib]);
  let browser;
  try {
    const [chunk] = await once(proc.stdout,"data");
    const url = chunk.toString().trim();
    const {root,files} = await (await fetch(url+"detect")).json();
    assert.equal(root,dir);
    const token = f=>files.find(x=>x.f===f).recycleToken;
    assert(!token("pakchunk0-Windows.pak"));
    assert(!token("signed.pak"));
    assert(!token("signed.sig"));
    assert(token(fixture));
    const post = (key,origin=new URL(url).origin)=>fetch(url+"recycle",{
      method:"POST", headers:{Origin:origin,"X-PakTrack-File":key}
    }).then(r=>r.status);
    assert.equal(await post(token(fixture),"https://example.org"),403);
    assert.equal(await post("../other.pak"),409);
    fs.appendFileSync(path.join(dir,"other.pak.disabled"),"changed");
    assert.equal(await post(token("other.pak.disabled")),409);
    browser=await chromium.launch({channel:"chrome"});
    const page=await browser.newPage();
    await page.route("https://api.nexusmods.com/**",r=>r.abort());
    page.setDefaultTimeout(5000); await page.goto(url);
    await page.waitForSelector(".row");
    await page.waitForFunction(()=>!document.getElementById("scan").disabled);
    assert.equal(await post(token(fixture)),409);
    await page.locator(".row").filter({hasText:"-test-"}).first().click();
    const button=page.locator("#delete-pak");
    page.once("dialog",d=>d.dismiss());
    await button.click();
    assert(fs.existsSync(path.join(dir,fixture)));
    page.once("dialog",d=>d.message().includes(path.join(dir,fixture))?d.accept():d.dismiss());
    await button.click();
    await page.waitForFunction(()=>!document.querySelector("dialog").open || document.querySelector("#delete-error").textContent,null,{timeout:8000});
    assert.equal(await page.locator("#delete-error").textContent(),"");
    assert(!fs.existsSync(path.join(dir,fixture)));
    assert(fs.existsSync(path.join(dir,"other.pak.disabled")));
    assert.equal(await page.locator(".row").count(),2);
    console.log("Recycle test passed:",fixture);
  } finally {
    proc.kill();
    if(browser) await browser.close();
    fs.rmSync(lib,{recursive:true,force:true});
  }
})();
