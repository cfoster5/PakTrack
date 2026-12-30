const fs = require("fs"),
  path = require("path"),
  { lookup } = require("./nexus");

const root =
  process.env.PAKTRACK_ROOT ||
  String.raw`C:\Program Files (x86)\Steam\steamapps\common\Ready Or Not\ReadyOrNot\Content\Paks`;
const cachePath = path.join(__dirname, "cache.json");

function walkDir(dir, prefix = "", out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? prefix + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      walkDir(full, rel, out);
    } else if (entry.isFile() && /\.(pak(\.disabled)?|sig)$/i.test(entry.name)) {
      out.push({ rel, full, name: entry.name });
    }
  }
  return out;
}

function scan(dir = root) {
  const entries = walkDir(dir);
  const paths = new Set(entries.map((e) => e.rel.toLowerCase()));
  const local = [];
  for (const { rel, full, name } of entries) {
    if (!/\.pak(\.disabled)?$/i.test(rel)) continue;
    if (
      /(^|\/)pakchunk\d+-Windows\.pak$/i.test(rel) &&
      paths.has(rel.toLowerCase().replace(/pak$/, "sig"))
    )
      continue;
    try {
      const { size, mtimeMs } = fs.statSync(full);
      local.push({
        f: rel,
        size,
        mtimeMs,
        name: name.replace(/\.disabled$/i, ""),
      });
    } catch {
      // skip unreadable file
    }
  }
  return local;
}

async function refresh(dir = root) {
  const cache = await lookup(scan(dir));
  const tmp = cachePath + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(cache));
  fs.renameSync(tmp, cachePath);
  return cache;
}

module.exports = { refresh, scan, root, cachePath };
if (require.main === module) refresh();
