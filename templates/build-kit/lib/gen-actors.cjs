#!/usr/bin/env node
//
// The board's actor lanes as the app's actors (Datumo 0.7.61): the
// `mix datumo.gen.actor` calls that declare them in model.ex.
//
//   node .build-kit/lib/gen-actors.cjs [--run] [--json] [--model file.json | --no-model] [slices-dir]
//
// A lane's label is prose ("Exportador · cooperativa o asociación"); the app's
// `.build-kit/access.json` already says which access each lane is
// (`{"<lane label>": "<access name>"}`). Each access name is one actor, with
// every lane that maps to it as its `--lane`s (the model's record of where it
// came from). Its people (Datumo 0.7.105) are the board's person lanes,
// `Bo (Student)` for the role lane "Student": a `--person` each. Its words are `.build-kit/actors.json`'s
// (`{"<access name>": "<words>"}`), else its first lane's label; actors.json's
// order is the order they're declared in, which is the order a person is
// matched in (someone who is several lands on the first's home), else
// access.json's.
//
// Only the actors the app's slices name (`mix datumo.model`, or `--model`)
// are declared: Datumo's `:actors` rule holds every declared actor is some
// slice's access. `public` always is (nobody signed in); `system` never.
// What an actor's home shows is the app's choice, not the board's: a call
// without `--home-*` keeps the home model.ex already gives it. `--run` runs
// the calls (no shell), `--json` prints them as JSON.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const board = require("./board.cjs");

// The calls, from the lane table, the words, the app's model (or null) and
// each access name's people (Datumo 0.7.105: the board's `Name (Role)`
// lanes, `board.boardPeople`), a `--person` each.
function plan(table, words, model, people = new Map()) {
  const lanes = new Map();
  for (const [lane, name] of Object.entries(table)) {
    if (name === "system") continue;
    if (!lanes.has(name)) lanes.set(name, []);
    lanes.get(name).push(lane);
  }

  const used = model ? accessNames(model) : null;
  const order = [...Object.keys(words || {}).filter((n) => lanes.has(n)), ...lanes.keys()];
  const names = [...new Set(order)].filter((n) => n === "public" || !used || used.has(n));

  return names.map((name) => {
    const call = ["datumo.gen.actor", name, (words || {})[name] || lanes.get(name)[0]];
    for (const lane of lanes.get(name)) call.push("--lane", lane);
    for (const person of people.get(name) || []) call.push("--person", person);
    return call;
  });
}

// The access names the model's slices give (its JSON, `mix datumo.model`).
function accessNames(model) {
  const names = new Set();
  for (const chapter of model.chapters || []) {
    for (const slice of chapter.slices || []) if (slice.access) names.add(slice.access);
  }
  return names;
}

const quote = (s) => (/^[A-Za-z0-9_.,:\/-]+$/.test(s) ? s : JSON.stringify(s));

function main(argv) {
  const flags = new Set();
  const positional = [];
  let modelFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") modelFile = argv[++i];
    else if (argv[i].startsWith("--")) flags.add(argv[i]);
    else positional.push(argv[i]);
  }
  const [slicesDir = ".build-kit/.slices"] = positional;

  const access = board.accessTable(slicesDir);
  if (!access) {
    console.error(
      `no ${path.relative(process.cwd(), path.resolve(slicesDir, "..", "access.json"))}: ` +
        "the lanes' access names come first (see the kit's README)"
    );
    process.exit(1);
  }
  const wordsFile = path.resolve(slicesDir, "..", "actors.json");
  const words = fs.existsSync(wordsFile) ? JSON.parse(fs.readFileSync(wordsFile, "utf8")) : {};

  let model = null;
  if (modelFile) model = JSON.parse(fs.readFileSync(modelFile, "utf8"));
  else if (!flags.has("--no-model")) model = board.appModel();

  const { jsons } = board.load(slicesDir);
  const calls = plan(access.table, words, model, board.boardPeople(jsons, access));

  if (flags.has("--json")) console.log(JSON.stringify({ calls: calls.map((c) => ["mix", ...c]) }));
  else for (const c of calls) console.log(["mix", ...c].map(quote).join(" "));

  if (flags.has("--run")) {
    for (const c of calls) {
      try {
        execFileSync("mix", c, { stdio: "inherit" });
      } catch (_) {
        console.error(`\`mix ${c.slice(0, 2).join(" ")}\` failed (above); the calls after it weren't run`);
        process.exit(1);
      }
    }
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { plan, accessNames };
