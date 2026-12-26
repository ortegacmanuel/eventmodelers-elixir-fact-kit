#!/usr/bin/env node
//
// The board's slice order, from the eventmodelers.ai API (read-only).
//
//   node .build-kit/lib/board-order.cjs [output]
//
// Writes `.build-kit/order.json`: for each chapter, its slices left to right
// as the board's columns have them (`{"chapters": {"<chapter>": ["<slice>",
// …]}}`). `gen-slice.cjs` places each new slice and repeat next to its
// built neighbour from it (`--after`/`--before`, Datumo 0.7.97), and
// `datumo-reference.cjs` writes the reference in that order. Run it before a
// build session, or after moving slices on the board. Without the file both
// fall back to title order.
//
// The slice export (`slice.json`) has no column, and the API's slice list
// isn't in board order: the order is the chapter's `columns[]`, each slice a
// SLICE_BORDER node whose `meta.colId` names its column. Empty columns
// (notes, screens) are skipped; a border not in the slice list (stale) is
// ignored. It reads `.eventmodelers/config.json` as the CLI does and never
// prints its token. About 3 GETs plus one per chapter; it backs off on 429.

const fs = require("fs");
const path = require("path");

// The order from the three answers: {chapters: {title: [slice titles]}}, and
// what didn't fit (a slice without a column, two in one).
function orderFrom({ slices, borders, columns }) {
  const colOf = new Map(borders.filter((b) => b.meta && b.meta.colId).map((b) => [b.id, b.meta.colId]));
  const chapters = {};
  const problems = [];
  const byChapter = new Map();
  for (const s of slices) {
    if (!byChapter.has(s.chapterId)) byChapter.set(s.chapterId, { title: s.chapterTitle, slices: [] });
    byChapter.get(s.chapterId).slices.push(s);
  }
  for (const [chapterId, { title, slices: own }] of byChapter) {
    const index = new Map((columns[chapterId] || []).map((c, i) => [c.id, i]));
    const placed = [];
    for (const s of own) {
      const col = colOf.get(s.id);
      if (col === undefined || !index.has(col)) {
        problems.push(`${title} / ${s.title}: no column on the board`);
        continue;
      }
      placed.push({ title: s.title, at: index.get(col) });
    }
    placed.sort((a, b) => a.at - b.at);
    for (let i = 1; i < placed.length; i++) {
      if (placed[i].at === placed[i - 1].at) {
        problems.push(`${title}: ${placed[i - 1].title} and ${placed[i].title} share a column`);
      }
    }
    chapters[title] = placed.map((p) => p.title);
  }
  return { chapters, problems };
}

async function get(config, route) {
  const url = `${config.baseUrl.replace(/\/$/, "")}/api/org/${config.organizationId}/boards/${config.boardId}${route}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(url, { headers: { "x-token": config.token, accept: "application/json" } });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, 15000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error(`GET ${route}: ${res.status}`);
    return res.json();
  }
  throw new Error(`GET ${route}: rate limited`);
}

async function fetchOrder(config) {
  const data = await get(config, "/slicedata/slices");
  const slices = (data.slices || []).filter((s) => s.chapterId);
  const borders = await get(config, "/nodes?type=SLICE_BORDER");
  const columns = {};
  for (const chapterId of new Set(slices.map((s) => s.chapterId))) {
    const cells = await get(config, `/nodes/${chapterId}?projection=cells`);
    columns[chapterId] = cells.columns || [];
  }
  return orderFrom({ slices, borders: Array.isArray(borders) ? borders : borders.nodes || [], columns });
}

async function main(argv) {
  const output = argv[0] || ".build-kit/order.json";
  const configFile = path.resolve(".eventmodelers", "config.json");
  if (!fs.existsSync(configFile)) {
    console.error(`no ${path.relative(process.cwd(), configFile)}: run the eventmodelers CLI's init first`);
    process.exit(1);
  }
  const config = JSON.parse(fs.readFileSync(configFile, "utf8"));
  for (const key of ["baseUrl", "organizationId", "boardId", "token"]) {
    if (!config[key]) {
      console.error(`.eventmodelers/config.json has no ${key}`);
      process.exit(1);
    }
  }
  const { chapters, problems } = await fetchOrder(config);
  fs.writeFileSync(output, JSON.stringify({ chapters }, null, 2) + "\n");
  const n = Object.values(chapters).reduce((sum, c) => sum + c.length, 0);
  console.log(`${output}: ${n} slice(s) in ${Object.keys(chapters).length} chapter(s), in board order`);
  for (const p of problems) console.warn(`  * ${p}`);
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}

module.exports = { orderFrom };
