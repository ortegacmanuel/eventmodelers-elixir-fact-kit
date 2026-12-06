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

const args = process.argv.slice(2);
const include = new Set();
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--include") include.add(args[++i]);
  else positional.push(args[i]);
}

const slicesDir = positional[0] || ".build-kit/.slices";
const output = positional[1] || ".build-kit/model.json";

function sliceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sliceFiles(full);
    return entry.name === "slice.json" ? [full] : [];
  });
}

const list = (value) => (Array.isArray(value) ? value : []);
const byTitle = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function inbound(element, type) {
  if (!element) return [];
  return list(element.dependencies)
    .filter((d) => d.type === "INBOUND" && d.elementType === type)
    .map((d) => d.title);
}

// `orderId` → `order`, `customerName` → `customer_name`.
function tagName(name) {
  return name
    .replace(/Id$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

// `tag access: token` lines in an element's description: field → tag name.
function aliases(element) {
  const out = new Map();
  const re = /^\s*`?tag\s+([a-z][a-z0-9_]*)\s*:\s*([A-Za-z][A-Za-z0-9]*)`?\s*$/gm;
  for (const m of String(element.description || "").matchAll(re)) out.set(m[2], m[1]);
  return out;
}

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
  const commands = new Set(list(json.commands).map((c) => c.title));
  return list(json.events)
    .filter((e) => inbound(e, "COMMAND").some((c) => commands.has(c)))
    .sort((a, b) => byTitle(a.title, b.title))
    .map((e) => {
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
const accessFile = path.resolve(slicesDir, "..", "access.json");
const accessTable = fs.existsSync(accessFile) ? JSON.parse(fs.readFileSync(accessFile, "utf8")) : null;
const unmappedLanes = new Map();

function access(json) {
  const lane = (list(json.screens)[0] || {}).lane;
  if (!accessTable || !lane) return undefined;
  if (Object.prototype.hasOwnProperty.call(accessTable, lane)) return accessTable[lane];
  if (!unmappedLanes.has(lane)) unmappedLanes.set(lane, []);
  unmappedLanes.get(lane).push(json.title);
  return undefined;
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

const jsons = sliceFiles(slicesDir).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));

// Every original element (not a copy), by id: a copy carries its original's id.
const originals = new Map();
for (const json of jsons) {
  for (const key of ["commands", "readmodels", "processors", "events"]) {
    for (const element of list(json[key])) {
      if (element.elementCopy !== true) originals.set(element.id, element);
    }
  }
}

// A scenario's element can come with its id but no title or type: the
// element it names, by id, gives them.
const names = new Map();
for (const json of jsons) {
  for (const [key, type] of [["commands", "COMMAND"], ["events", "EVENT"], ["readmodels", "READMODEL"]]) {
    for (const element of list(json[key])) {
      if (!element.title) continue;
      // A copy names its original too (`linkedId`): a scenario may name either.
      for (const id of [element.id, element.linkedId]) if (id) names.set(id, { title: element.title, type });
    }
  }
}
for (const json of jsons) {
  for (const spec of list(json.specifications)) {
    for (const key of ["given", "when", "then"]) {
      for (const element of list(spec[key])) {
        const name = !element.title && names.get(element.id);
        if (name) {
          element.title = name.title;
          if (!element.type) element.type = name.type;
        }
      }
    }
  }
}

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
