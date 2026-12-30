const NEXUS_ENDPOINT = "https://api.nexusmods.com/v2/graphql";
const CONTENT_PAGE_SIZE = 80;
const MAX_CONTENT_PAGES = 5;
const SHARED_DEPENDENCIES = {
  SimpleBlueprintLoader: 476,
  SimpleModMenu: 476,
  PlayerLimitEditor: 476,
  WeaponAttachmentsLoader: 6922,
};
const ACTIVE_CATEGORIES = new Set([
  "MAIN",
  "OPTIONAL",
  "UPDATE",
  "UPDATE_FILES",
  "MISCELLANEOUS",
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const byNewest = (a, b) =>
  (b.date || 0) - (a.date || 0) || (b.fileId || 0) - (a.fileId || 0);

function isExpectedNotFound(e) {
  const code = e?.extensions?.code;
  const msg = String(e?.message || "");
  return code === "NOT_FOUND" || /\bmod not found\b/i.test(msg);
}

function isNetworkFailure(err) {
  return (
    err?.name === "TimeoutError" ||
    err?.name === "AbortError" ||
    (err instanceof TypeError && !err.graphqlErrors)
  );
}

async function api(query, allowPartial = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(NEXUS_ENDPOINT, {
      signal: AbortSignal.timeout(12000),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
      if (attempt < 2) {
        const retryAfter = Number(res.headers.get("retry-after"));
        const delay =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 10000)
            : 1000 * 2 ** attempt;
        await sleep(delay);
        continue;
      }
      const err = Error("Nexus Mods HTTP " + res.status);
      err.status = res.status;
      err.rateLimited = res.status === 429;
      throw err;
    }
    if (!res.ok) {
      const err = Error("Nexus Mods HTTP " + res.status);
      err.status = res.status;
      throw err;
    }
    let j;
    try {
      j = await res.json();
    } catch {
      throw Error("Invalid JSON response from Nexus Mods");
    }
    const errors = Array.isArray(j?.errors) ? j.errors : [];
    const hardErrors = errors.filter((e) => !isExpectedNotFound(e));
    if (hardErrors.length && (!allowPartial || !j?.data)) {
      const err = Error(
        hardErrors
          .map((e) => e?.message || "GraphQL error")
          .join("; ")
          .slice(0, 300),
      );
      err.graphqlErrors = hardErrors;
      throw err;
    }
    if (!j || !j.data) {
      if (errors.length && hardErrors.length === 0) {
        const err = Error("Not found");
        err.notFoundOnly = true;
        throw err;
      }
      throw Error("Empty response from Nexus Mods");
    }
    return { data: j.data, errors: hardErrors };
  }
}

async function batch(items, query, state) {
  const result = {};
  for (let i = 0; i < items.length; i += 5) {
    const sub = items.slice(i, i + 5);
    const gql =
      "{" + sub.map((x, k) => "q" + k + ":" + query(x)).join(" ") + "}";
    try {
      const { data, errors } = await api(gql, true);
      if (errors.length) state.partial = true;
      state.succeeded++;
      for (const [k, x] of sub.entries()) {
        if (Object.prototype.hasOwnProperty.call(data, "q" + k)) {
          result[x] = data["q" + k];
        } else {
          result[x] = null;
          state.failed++;
        }
      }
    } catch (e) {
      if (e.rateLimited) state.rateLimited = true;
      if (isNetworkFailure(e) && state.succeeded === 0) throw e;
      if (e.rateLimited) {
        if (state.succeeded === 0) throw e;
        state.partial = true;
        for (const x of sub) {
          result[x] = null;
          state.failed++;
        }
        for (let j = i + 5; j < items.length; j++) {
          result[items[j]] = null;
          state.failed++;
        }
        break;
      }
      let recovered = false;
      for (const x of sub) {
        try {
          const { data } = await api("{q:" + query(x) + "}", false);
          result[x] = data.q;
          state.succeeded++;
          recovered = true;
        } catch (err) {
          if (err.notFoundOnly) {
            result[x] = null;
            state.succeeded++;
            recovered = true;
            continue;
          }
          if (err.rateLimited) state.rateLimited = true;
          result[x] = null;
          state.failed++;
          state.partial = true;
          if (err.rateLimited) break;
        }
      }
      if (!recovered && state.succeeded === 0) throw e;
    }
    if (state.onProgress) state.onProgress(Math.min(i + sub.length, items.length), items.length);
  }
  return result;
}

function contentQuery(size, offset = 0) {
  return (
    "modFileContents(count:" +
    CONTENT_PAGE_SIZE +
    (offset ? ",offset:" + offset : "") +
    ',filter:{gameId:{value:4205,op:EQUALS},fileExtensionExact:{value:".pak",op:EQUALS},fileSize:{value:"' +
    Number(size) +
    '",op:EQUALS}}){totalCount nodes{fileName fileSize modId fileId}}'
  );
}

async function lookup(files, onProgress) {
  const checked = files.map((x) => ({ ...x }));
  const sizes = [...new Set(checked.map((x) => Number(x.size)))];
  const state = {
    succeeded: 0,
    failed: 0,
    partial: false,
    rateLimited: false,
    onProgress: onProgress
      ? (done, total) => onProgress("sizes", done, total)
      : null,
  };
  const pages = await batch(sizes, (size) => contentQuery(size, 0), state);
  const bySize = {};
  for (const size of sizes) {
    const first = pages[size];
    if (!first) {
      bySize[size] = { nodes: null, totalCount: 0, truncated: false, failed: true };
      continue;
    }
    const nodes = Array.isArray(first.nodes) ? [...first.nodes] : [];
    const totalCount = Number(first.totalCount) || nodes.length;
    let truncated = totalCount > nodes.length;
    if (truncated && !state.rateLimited) {
      for (
        let page = 1;
        page < MAX_CONTENT_PAGES && nodes.length < totalCount;
        page++
      ) {
        const offset = page * CONTENT_PAGE_SIZE;
        try {
          const { data } = await api("{q:" + contentQuery(size, offset) + "}", false);
          const nextNodes = Array.isArray(data?.q?.nodes) ? data.q.nodes : [];
          if (!nextNodes.length) break;
          nodes.push(...nextNodes);
          state.succeeded++;
        } catch (err) {
          if (err.rateLimited) state.rateLimited = true;
          state.partial = true;
          state.failed++;
          break;
        }
      }
      truncated = nodes.length < totalCount;
    }
    bySize[size] = { nodes, totalCount, truncated, failed: false };
  }

  for (const x of checked) {
    const entry = bySize[Number(x.size)];
    if (!entry || entry.failed || !entry.nodes) {
      x.hits = [];
      x.failed = true;
      continue;
    }
    x.hits = entry.nodes.filter(
      (h) =>
        typeof h?.fileName === "string" &&
        h.fileName.toLowerCase() === x.name.toLowerCase(),
    );
    x.truncated = entry.truncated;
    x.totalHits = entry.totalCount;
    for (const [key, id] of Object.entries(SHARED_DEPENDENCIES)) {
      if (x.name.includes(key) && x.hits.some((h) => h.modId === id)) {
        x.hits = x.hits.filter((h) => h.modId === id);
      }
    }
  }

  const ids = [
    ...new Set(
      checked.flatMap((x) =>
        x.hits.map((h) => Number(h.modId)).filter(Number.isFinite),
      ),
    ),
  ];
  state.onProgress = onProgress
    ? (done, total) => onProgress("mods", done, total)
    : null;
  const mods = await batch(
    ids,
    (id) =>
      "mod(gameId:4205,modId:" +
      Number(id) +
      "){modId name author version pictureUrl updatedAt modCategory{name} summary}",
    state,
  );
  state.onProgress = onProgress
    ? (done, total) => onProgress("releases", done, total)
    : null;
  const validIds = ids.filter((id) => mods[id]);
  const releases = await batch(
    validIds,
    (id) =>
      "modFiles(gameId:4205,modId:" +
      Number(id) +
      "){fileId name version date category groupId primary}",
    state,
  );
  return {
    files: checked.filter((x) => !x.failed),
    mods,
    releases,
    time: Date.now(),
    partial: state.partial,
    rateLimited: state.rateLimited,
    failed: state.failed,
  };
}

function selectRelease(rs, hits, id) {
  const sorted = [...rs].sort(byNewest);
  const candidates = sorted.filter((r) =>
    hits.some((h) => h.modId === id && h.fileId === r.fileId),
  );
  const main = candidates.find((r) => r.category === "MAIN");
  const current =
    main ||
    candidates.find((r) => r.category === "OPTIONAL") ||
    candidates.find((r) => ACTIVE_CATEGORIES.has(r.category)) ||
    candidates.find((r) => r.category === "OLD_VERSION") ||
    candidates[0];
  const mains = sorted
    .filter((r) => r.category === "MAIN")
    .sort((a, b) => (b.primary ? 1 : 0) - (a.primary ? 1 : 0) || byNewest(a, b));

  let compatible = null;
  if (main) {
    compatible = main;
  } else if (current) {
    const sameGroup =
      current.groupId != null
        ? sorted.find(
            (r) =>
              r.groupId === current.groupId &&
              r.fileId !== current.fileId &&
              ACTIVE_CATEGORIES.has(r.category) &&
              (r.date || 0) > (current.date || 0),
          )
        : null;
    if (sameGroup) {
      compatible = sameGroup;
    } else if (
      current.category === "OLD_VERSION" &&
      mains.length === 1 &&
      (mains[0].date || 0) > (current.date || 0)
    ) {
      compatible = mains[0];
    }
  } else if (mains.length === 1) {
    compatible = mains[0];
  }

  return { main, current, latest: compatible };
}

function makeLibrary(local, root, cache) {
  const { files = [], mods = {}, releases = {}, time = 0 } = cache || {};
  const byFile = new Map();
  for (const x of files) {
    byFile.set(x.name.toLowerCase() + ":" + x.size, x);
  }
  const rows = local.map((file) => {
    const x = byFile.get(file.name.toLowerCase() + ":" + file.size);
    const hits = (x?.hits || []).filter((h) => mods[h.modId]);
    const ids = [...new Set(hits.map((h) => h.modId))];
    const truncated = Boolean(x?.truncated);
    const ambiguous = ids.length > 1;
    const id = ids.length === 1 ? ids[0] : undefined;
    const m = id != null ? mods[id] : undefined;
    const rs = id != null && Array.isArray(releases[id]) ? releases[id] : [];
    const { main, current, latest } = id != null
      ? selectRelease(rs, hits, id)
      : { main: null, current: null, latest: null };
    const outdated = Boolean(
      m?.name &&
        /[\[(]\s*(?:outdated|deprecated)\s*[\])]|(?:^|[-–—:\s])(?:outdated|deprecated)\s*$/i.test(
          m.name,
        ),
    );
    const hasUpdate = Boolean(
      !main &&
        current &&
        latest &&
        latest.fileId !== current.fileId &&
        (latest.date || 0) > (current.date || 0),
    );
    const status = !x
      ? "Not checked"
      : ambiguous
        ? "Multiple matches"
        : !m
          ? truncated
            ? "Unverified"
            : "Unmatched"
          : outdated
            ? "Outdated"
            : truncated
              ? "Unverified"
              : main
                ? "Up to date"
                : hasUpdate
                  ? "Update available"
                  : "Unverified";
    const simple = file.name
      .replace(/^pakchunk\d+-(?:Mods?_|Map_)?/i, "")
      .replace(/(_P)?\.pak$/i, "")
      .replaceAll("_", " ")
      .replace(/([a-z])([A-Z])/g, "$1 $2");
    const title = m?.name ? m.name.trim() : simple;
    const candidates = ambiguous
      ? ids.map((cid) => ({
          id: cid,
          name: mods[cid]?.name || "Nexus mod #" + cid,
          author: mods[cid]?.author || "",
        }))
      : [];
    return {
      ...file,
      simple,
      title,
      id,
      ids,
      candidates,
      author: m?.author || (ambiguous ? "Multiple Nexus mods" : "Local file"),
      category: m?.modCategory?.name || "Other",
      picture: m?.pictureUrl,
      summary: m?.summary,
      fullName: m?.name,
      updated: m?.updatedAt,
      installed: current?.version,
      latest: latest?.version,
      status,
      disabled: /disabled$/i.test(file.f),
      source: current?.name,
      sourceCategory: current?.category,
      fileId: current?.fileId,
      outdated,
      truncated,
      totalHits: x?.totalHits || 0,
      pending: !x,
    };
  });
  return { time, root, rows };
}

if (typeof module !== "undefined") {
  module.exports = {
    api,
    batch,
    lookup,
    makeLibrary,
    selectRelease,
    SHARED_DEPENDENCIES,
  };
}
