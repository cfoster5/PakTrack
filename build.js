const fs = require("fs"),
  path = require("path"),
  cp = require("child_process");

const root = __dirname;
const at = (...parts) => path.join(root, ...parts);
const read = (file) => fs.readFileSync(at(file), "utf8");

// Compile Tailwind CSS locally into public/style.css
cp.execFileSync(
  process.execPath,
  [
    at("node_modules/@tailwindcss/cli/dist/index.mjs"),
    "-i",
    at("src/input.css"),
    "-o",
    at("public/style.css"),
    "--minify",
  ],
  { cwd: root, stdio: "inherit" },
);

const css = read("public/style.css").replace(
  /url\(["']?(inter\.woff2|barlow\.woff2|hero\.jpg)["']?\)/g,
  (_, name) =>
    "url(data:" +
    (name.endsWith("jpg") ? "image/jpeg" : "font/woff2") +
    ";base64," +
    fs.readFileSync(at("public", name)).toString("base64") +
    ")",
);

let html = read("public/index.html")
  .replace(
    /<link rel="stylesheet"[\s\S]*?<\/head>/,
    () => "<style>" + css + "</style></head>",
  )
  .replace(
    /<body([^>]*)class="([^"]*)"/,
    '<body$1class="start $2"',
  )
  .replace(
    /(<span id="folder"[^>]*><\/span>)/,
    '$1<button id="change" type="button" class="h-[30px] px-3 text-xs font-medium rounded-md border border-tactical-border bg-tactical-elevated text-tactical-text hover:bg-tactical-hover hover:text-white cursor-pointer inline-flex items-center gap-1.5 shrink-0">Change folder</button><button id="alt-picker" type="button" class="h-[30px] px-2.5 text-xs font-medium rounded-md border border-tactical-border bg-transparent text-[#cbd1dd] hover:bg-tactical-hover hover:text-white cursor-pointer inline-flex items-center gap-1.5 shrink-0">Alternate picker</button>',
  )
  .replace(
    '<div id="stats"',
    `
<input type="file" webkitdirectory multiple id="picker" class="hidden">
<div role="status" id="progress" class="empty:hidden mt-[18px] text-[#ffc16f] text-[13px]"></div>
<section id="intro" class="py-[26px] text-[#acb3bf] leading-[1.65] max-w-[760px] space-y-3"><h2 class="text-white text-[22px] tracking-[-0.6px] font-semibold">Find your mods</h2>
<p>In Steam, right-click <strong class="text-[#eee]">Ready or Not</strong> and open Manage. Choose Browse local files. Look for the Paks folder inside ReadyOrNot\\Content. In PakTrack, click Choose Paks folder and select Paks. PakTrack scans its subfolders too.</p>
<p>PakTrack checks file sizes and mod IDs with Nexus Mods, including sizes of disabled files. Nexus also supplies the thumbnails. Your file names and game files stay on this computer.</p>
<button id="fallback" type="button" class="text-[#cbd1dd] hover:text-white p-0 border-0 bg-transparent underline text-[13px] cursor-pointer">Use alternate folder picker</button>
<p class="text-[13px]">If your browser blocks Program Files, try the alternate picker. Your browser may call this an upload. PakTrack reads the folder locally.</p></section>
<div id="stats"`,
  );

const code = ["public/icons.js", "nexus.js", "public/app.js", "portable.js"]
  .map((f) => read(f).replace(/\/\/# sourceMappingURL=.*/g, ""))
  .join("\n;\n")
  .replace("if(!window.portableScan)load();", "")
  .replace(/if \(!window.portableScan\) load\(\);/, "")
  .replace(/<\/script/gi, "<\\/script");

const licenses = ["barlow", "inter", "lucide"]
  .map((n) => read("public/" + n + "-license.txt"))
  .join("\n")
  .replace(/<\/script/gi, "<\\/script");

html = html.replace(
  "</body>",
  () =>
    "<script>window.portableScan=true;\n" +
    code +
    '</script><script type="text/plain" id="licenses">' +
    licenses +
    "</script></body>",
);

fs.writeFileSync(at("PakTrack.html"), html);


