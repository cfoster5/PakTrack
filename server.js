const fs = require("fs"),
  http = require("http"),
  path = require("path");
const { scan, root, refresh, cachePath } = require("./scan");
const host = "127.0.0.1:43821";
const { makeLibrary } = require("./nexus");

function readCache() {
  if (!fs.existsSync(cachePath)) {
    return { files: [], mods: {}, releases: {}, time: 0 };
  }
  try {
    return JSON.parse(fs.readFileSync(cachePath, "utf8"));
  } catch (e) {
    console.warn("Ignoring unreadable cache.json:", e.message);
    return { files: [], mods: {}, releases: {}, time: 0 };
  }
}

function inventory() {
  return makeLibrary(scan(), root, readCache());
}
let job;
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== host) {
      res.writeHead(403).end();
      return;
    }
    if (req.url === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(fs.readFileSync(path.join(__dirname, "PakTrack.html")));
      return;
    }
    if (req.url === "/alive") {
      res.writeHead(204).end();
      return;
    }
    if (req.url === "/detect") {
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      res.end(
        require("child_process").execFileSync(
          path.join(__dirname, "PakTrack.exe"),
          ["--scan"],
          { windowsHide: true, timeout: 20000, maxBuffer: 4000000 },
        ),
      );
      return;
    }
    if (req.url === "/library" || req.url === "/refresh") {
      if (req.url === "/refresh") {
        if (req.method !== "POST" || req.headers.origin !== "http://" + host) {
          res.writeHead(403).end();
          return;
        }
        job ??= refresh().finally(() => (job = null));
        await job;
      }
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-store");
      res.end(JSON.stringify(inventory()));
      return;
    }
    const file = req.url === "/" ? "index.html" : req.url.slice(1);
    const fullPath = path.join(__dirname, "public", file);
    if (
      !/^[\w.-]+\.(html|css|js|woff2|jpg)$/.test(file) ||
      !fs.existsSync(fullPath)
    ) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      {
        html: "text/html; charset=utf-8",
        css: "text/css",
        js: "application/javascript",
        woff2: "font/woff2",
        jpg: "image/jpeg",
      }[file.split(".").pop()],
    );
    res.end(fs.readFileSync(fullPath));
  } catch (e) {
    console.error(e);
    res.writeHead(500).end("Scan failed");
  }
});
server.on("error", (e) => {
  if (e.code !== "EADDRINUSE") throw e;
});
server.listen(43821, "127.0.0.1", () => console.log("http://" + host));
