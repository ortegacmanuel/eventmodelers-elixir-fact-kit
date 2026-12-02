#!/usr/bin/env node
//
// A slice's tests are its board scenarios.
//
// For every `slice.json` with `specifications`, the slice's test folder
// (`test/<app>/slices/<folder>`, the folder being the slice's title as the
// blueprint names it) has one `describe` per scenario, titled the same, in
// `decider_test.exs` or `read_model_test.exs`, and nothing else. A test file
// tagged `@moduletag :extra` is outside the check. A slice whose scenarios
// are in the model (`lib/<app>/slices/<folder>/scenarios.ex`, or
// `<slice>_scenarios.ex` beside the read model it shares) is Datumo's to
// check (`:reference_model` compares them with the board); it's skipped here.
//
// What doesn't comply yet is listed in `.build-kit/pending.json` under
// "board_scenarios" (slice folders). The list only shrinks: an entry that
// complies is an error until it's taken out.
//
// Usage: node .build-kit/lib/check-scenarios.cjs   (exit 1 on any offence)

const fs = require("fs");
const path = require("path");

const slicesDir = ".build-kit/.slices";
const pendingFile = ".build-kit/pending.json";
const scenarioFiles = ["decider_test.exs", "read_model_test.exs"];

const app = (fs.readFileSync("mix.exs", "utf8").match(/app:\s*:(\w+)/) || [])[1];
if (!app) {
  console.error("check-scenarios: no `app:` in mix.exs");
  process.exit(1);
}

function sliceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sliceFiles(full);
    return entry.name === "slice.json" ? [full] : [];
  });
}

// "Lend a book" → lend_a_book; accents dropped.
function folder(title) {
  return title
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

const extra = (source) => /@moduletag :extra/.test(source);

function offences(dir, scenarios) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith("_test.exs"))
    .filter((f) => !extra(fs.readFileSync(path.join(dir, f), "utf8")));

  const source = scenarioFiles
    .map((f) => path.join(dir, f))
    .filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, "utf8"))
    .join("\n");

  const describes = [...source.matchAll(/^  describe "((?:[^"\\]|\\.)*)"/gm)].map((m) => m[1]);
  const loose = [...source.matchAll(/^  test "/gm)].length;

  return [
    ...files.filter((f) => !scenarioFiles.includes(f)).map((f) => `${f} is not a scenario test`),
    ...describes.filter((d) => !scenarios.includes(d)).map((d) => `describe not on the board: ${d}`),
    ...scenarios.filter((s) => !describes.includes(s)).map((s) => `scenario without its describe: ${s}`),
    ...(loose ? [`${loose} test(s) outside a describe`] : []),
  ];
}

const pending = new Set(
  fs.existsSync(pendingFile) ? JSON.parse(fs.readFileSync(pendingFile, "utf8")).board_scenarios || [] : []
);

// Slices whose scenarios are in the model: their folder's `scenarios.ex`, or
// `<slice>_scenarios.ex` in the folder of the read model they share.
const inModel = new Set(
  (fs.existsSync(`lib/${app}/slices`) ? fs.readdirSync(`lib/${app}/slices`) : []).flatMap((dir) => {
    const files = fs.existsSync(`lib/${app}/slices/${dir}`) && fs.statSync(`lib/${app}/slices/${dir}`).isDirectory()
      ? fs.readdirSync(`lib/${app}/slices/${dir}`)
      : [];
    return files
      .filter((f) => f === "scenarios.ex" || f.endsWith("_scenarios.ex"))
      .map((f) => (f === "scenarios.ex" ? dir : f.replace(/_scenarios\.ex$/, "")));
  })
);

const offending = new Set();
const messages = [];

for (const file of sliceFiles(slicesDir)) {
  const slice = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!Array.isArray(slice.specifications)) continue;
  const name = folder(slice.title);
  const dir = `test/${app}/slices/${name}`;
  if (!fs.existsSync(dir)) continue;
  if (inModel.has(name)) continue;

  const found = offences(dir, slice.specifications.map((s) => s.title));
  if (found.length === 0) continue;
  offending.add(name);
  if (!pending.has(name)) messages.push(...found.map((o) => `${dir}: ${o}`));
}

for (const name of pending) {
  if (!offending.has(name)) messages.push(`${name}: pending for board_scenarios, but it complies; take it out`);
}

if (messages.length > 0) {
  console.error([...new Set(messages)].join("\n"));
  process.exit(1);
}
console.log(`board scenarios: ok (${pending.size} pending)`);
