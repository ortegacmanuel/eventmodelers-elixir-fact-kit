#!/usr/bin/env node
//
// The board as a Datumo reference model.
//
// Reads every `slice.json` the eventmodelers CLI wrote under
// `.build-kit/.slices/` and writes `.build-kit/model.json`: the board's
// built slices in Datumo's model format (`"datumo_model": 1`, the JSON
// `mix datumo.model` prints). `mix datumo.validate` and the
// `:reference_model` rule compare the model in code with it.
//
// Datumo doesn't know eventmodelers.ai; this file is where the board's
// notions become Datumo's:
//
//   * built = status `Done` (or none). `Created`, `Planned`, `Informational`
//     slices aren't expected in the code and stay out.
//   * STATE_CHANGE: the command, and the events its command produces (an
//     event with the command as an INBOUND dependency). Other events in the
//     file are a scenario's context.
//   * STATE_VIEW: the read model and the events it reads (INBOUND events). A
//     copy drawn without its events reads what its original reads.
//   * AUTOMATION: the processor, its to-do list (its INBOUND read model, or
//     `false` when none is drawn: the system starts it, `todo :none`), the
//     command and the events it produces.
//   * A copy (`elementCopy: true`) carries its original's `id`.
//   * An event's tags: its fields (and subfields) with `idAttribute: true` or
//     `tag: true`, named as Datumo.Event names them (`orderId` → `order`).
//     A tag named otherwise than its field (Datumo's `access: [:token]`) is
//     said in the event's description, one line each: `tag access: token`
//     (backticks optional). The field then counts as tagged, under that name.
//   * A slice's scenarios (`specifications`): the events `given`, the command
//     it decides (`when`, not for a view), the events `then` produces or the
//     `error` (the atom a SPEC_ERROR's description starts with). Datumo compares them with the
//     slice's `scenarios` in code, once the slice has them there. An element
//     of a scenario with an id but no title takes the title (and type) of the
//     element with that id.
//   * Access (Datumo 0.7.9): who may call a state change or a state view is
//     the actor lane its screen sits in. Lane labels are prose ("Exportador ·
//     cooperativa o asociación"), so the translation is a table the app keeps
//     in `.build-kit/access.json`: `{"<lane label>": "<access name>"}`.
//     A slice whose lane is in the table gets `"access"`; without the file,
//     no slice does. A slice with no screen (an internal to-do list) has no
//     lane and no access. Lanes missing from the table are listed when the
//     file exists, so none is left out by accident.
//
// Usage:
//   node .build-kit/lib/datumo-reference.cjs [--include "<Slice title>"] [slices-dir] [output]
//
// `--include` adds a slice whatever its status: the one being built, which the
// board doesn't have as `Done` yet. It can be given more than once.

const fs = require("fs");
const path = require("path");
const board = require("./board.cjs");
const { list, byTitle, inbound, tagName, aliases } = board;

const args = process.argv.slice(2);
const include = new Set();
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--include") include.add(args[++i]);
  else positional.push(args[i]);
}

const slicesDir = positional[0] || ".build-kit/.slices";
const output = positional[1] || ".build-kit/model.json";

function tags(event, originals) {
  const source = event.elementCopy === true ? originals.get(event.id) || event : event;
  if (!Array.isArray(source.fields)) return null;
  const alias = aliases(source);
  const names = new Set();
  for (const field of source.fields) {
    for (const f of [field, ...list(field.subfields)]) {
      if (alias.has(f.name)) names.add(alias.get(f.name));
      else if (f.idAttribute === true || f.tag === true) names.add(tagName(f.name));
    }
  }
  return [...names].sort(byTitle);
}

function produced(json, originals) {
  return board.producedEvents(json).map((e) => {
    const t = tags(e, originals);
    return t === null ? { name: e.title } : { name: e.title, tags: t };
  });
}

const named = (element) => (element ? { name: element.title } : undefined);

const titles = (elements, type) =>
  list(elements)
    .filter((e) => e.type === type)
    .map((e) => e.title);

function scenarios(json) {
  const view = json.sliceType === "STATE_VIEW";
  return list(json.specifications).map((spec) => {
    const s = { name: spec.title, given: titles(spec.given, "EVENT") };
    if (view) return s;
    const command = titles(spec.when, "COMMAND")[0];
    if (command !== undefined) s.when = command;
    const error = list(spec.then).find((t) => t.type === "SPEC_ERROR");
    if (error) {
      // `book_not_found`, or `book_not_found — why`: the atom first, as
      // scenarios_from_board.exs writes it. No atom, no error to compare.
      const m = (error.description || "").trim().match(/^([\p{Ll}_][\p{Ll}0-9_]*[?!]?)(?=$|\s*[:—–-])/u);
      if (m) s.error = m[1];
    } else {
      s.then = titles(spec.then, "EVENT");
    }
    return s;
  });
}

// The lane label → access name table, or null when the app has none.
const access_ = board.accessTable(slicesDir);
const accessFile = access_ ? access_.file : path.resolve(slicesDir, "..", "access.json");
const unmappedLanes = new Map();

function access(json) {
  const { access, lane } = board.laneAccess(json, access_);
  if (lane) {
    if (!unmappedLanes.has(lane)) unmappedLanes.set(lane, []);
    unmappedLanes.get(lane).push(json.title);
  }
  return access;
}

function slice(json, originals) {
  const base = { name: json.title };

  switch (json.sliceType) {
    case "STATE_CHANGE":
      return {
        ...base,
        type: "state_change",
        command: named(list(json.commands)[0]),
        produces: produced(json, originals),
        access: access(json),
      };

    case "STATE_VIEW": {
      const readModel = list(json.readmodels)[0];
      let reads = inbound(readModel, "EVENT");
      if (reads.length === 0 && readModel && readModel.elementCopy === true) {
        reads = inbound(originals.get(readModel.id), "EVENT");
      }
      return {
        ...base,
        type: "state_view",
        read_model: named(readModel),
        reads: reads.sort(byTitle),
        access: access(json),
      };
    }

    case "AUTOMATION": {
      const processor = list(json.processors)[0];
      const todo = inbound(processor, "READMODEL")[0];
      return {
        ...base,
        type: "automation",
        processor: named(processor),
        todo: todo === undefined ? false : todo,
        command: named(list(json.commands)[0]),
        produces: produced(json, originals),
      };
    }

    default:
      return null;
  }
}

const { jsons, originals } = board.load(slicesDir);

const chapters = new Map();
const seen = new Set();
for (const json of jsons) {
  const built = json.status == null || json.status === "Done";
  if (!built && !include.has(json.title)) continue;
  if (seen.has(json.title)) continue;
  const s = slice(json, originals);
  if (!s) continue;
  seen.add(json.title);
  s.scenarios = scenarios(json);
  for (const key of Object.keys(s)) {
    if (s[key] === undefined || (Array.isArray(s[key]) && s[key].length === 0)) delete s[key];
  }
  const chapter = json.chapter || json.context || "";
  if (!chapters.has(chapter)) chapters.set(chapter, []);
  chapters.get(chapter).push(s);
}

const model = {
  datumo_model: 1,
  name: path.basename(path.resolve(slicesDir, "..", "..")),
  produced_elsewhere: [],
  chapters: [...chapters.keys()].sort(byTitle).map((name) => ({
    name,
    slices: chapters.get(name).sort((a, b) => byTitle(a.name, b.name)),
  })),
};

fs.writeFileSync(output, JSON.stringify(model, null, 2) + "\n");
const count = model.chapters.reduce((n, c) => n + c.slices.length, 0);
console.log(`${output}: ${count} built slice(s) from ${slicesDir}`);
for (const [lane, titles] of unmappedLanes) {
  console.warn(
    `lane ${JSON.stringify(lane)} isn't in ${path.relative(process.cwd(), accessFile)}: ` +
      `${titles.length} slice(s) without access (${titles.slice(0, 3).join(", ")}${titles.length > 3 ? ", …" : ""})`
  );
}
