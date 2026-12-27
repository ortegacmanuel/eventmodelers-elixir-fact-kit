// The board as the kit reads it: the `slice.json` files the eventmodelers CLI
// writes under `.build-kit/.slices/`, and the board's notions the kit's
// scripts share (`datumo-reference.cjs`, `gen-slice.cjs`). Datumo doesn't know
// any of this; the kit translates it.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const list = (value) => (Array.isArray(value) ? value : []);

// `Add book` → `AddBook`, as Datumo names a slice's modules (accents and
// punctuation dropped: `Añadir libro · rápido` → `AnadirLibroRapido`).
function moduleName(title) {
  return String(title || "")
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join("");
}
const byTitle = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sliceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sliceFiles(full);
    return entry.name === "slice.json" ? [full] : [];
  });
}

// Every slice.json under `dir`, with the board's cross-references resolved:
// `originals` (a copy, `elementCopy: true`, carries its original's id), and a
// scenario's element given only by id takes that element's title and type.
function load(dir) {
  const jsons = sliceFiles(dir).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));

  const originals = new Map();
  for (const json of jsons) {
    for (const key of ["commands", "readmodels", "processors", "events"]) {
      for (const element of list(json[key])) {
        if (element.elementCopy !== true) originals.set(element.id, element);
      }
    }
  }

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

  return { jsons, originals };
}

// A slice by title. A slice can be fetched from two contexts (an older
// chapter keeps a copy): the one marked Done wins, then the first.
function find(jsons, title) {
  return (
    jsons.find((j) => j.title === title && j.status === "Done") || jsons.find((j) => j.title === title)
  );
}

function inbound(element, type) {
  if (!element) return [];
  return list(element.dependencies)
    .filter((d) => d.type === "INBOUND" && d.elementType === type)
    .map((d) => d.title);
}

// `orderId` → `order`, `customerName` → `customer_name`: as Datumo.Event
// names a tag.
function tagName(name) {
  return snake(name.replace(/Id$/, ""));
}

// `bookId` → `book_id`, `dueOn` → `due_on`.
function snake(name) {
  return name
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

// The events a slice's command produces: those with the command as an
// INBOUND dependency. Other events in the file are a scenario's context.
function producedEvents(json) {
  const commands = new Set(list(json.commands).map((c) => c.title));
  return list(json.events)
    .filter((e) => inbound(e, "COMMAND").some((c) => commands.has(c)))
    .sort((a, b) => byTitle(a.title, b.title));
}

// A repeat (Datumo 0.7.75): a slice whose command (a state change) or read
// model (a view) is a copy of another slice's: the same step, shown again
// later in the story. The original slice (the one marked Done first), or
// null when the slice isn't a copy of another.
function repeatOf(json, jsons) {
  const key = { STATE_CHANGE: "commands", STATE_VIEW: "readmodels" }[json.sliceType];
  const element = key && list(json[key])[0];
  if (!element || element.elementCopy !== true) return null;
  const owners = jsons.filter(
    (j) => j !== json && j.title !== json.title && list(j[key]).some((e) => e.elementCopy !== true && e.id === element.id)
  );
  return owners.find((j) => j.status === "Done") || owners[0] || null;
}

// A retired chapter: every slice in it that isn't a copy is Informational
// (the board's record of what was taken out). No story to repeat a step in.
function retiredChapter(json, jsons) {
  const chapter = json.chapter || json.context;
  const own = jsons.filter((j) => (j.chapter || j.context) === chapter && !repeatOf(j, jsons));
  return own.length > 0 && own.every((j) => j.status === "Informational");
}

// The lane label → access name table (`.build-kit/access.json`), or null.
function accessTable(slicesDir) {
  const file = path.resolve(slicesDir, "..", "access.json");
  return fs.existsSync(file) ? { file, table: JSON.parse(fs.readFileSync(file, "utf8")) } : null;
}

// A person's lane (Datumo 0.7.105, Adam's USR): `Bo (Student)`, the
// person's name, then their role's lane label in parentheses. Only when the
// role's label is in the table and the whole label isn't: a role lane may
// have parentheses of its own.
function personLane(label, access) {
  const lane = String(label || "").trim();
  if (!access || !lane || has(access.table, lane)) return null;
  const m = lane.match(/^(.+?)\s*\(([^()]+)\)$/);
  if (!m || !has(access.table, m[2].trim())) return null;
  return { person: m[1].trim(), role: m[2].trim(), access: access.table[m[2].trim()] };
}

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Who may call a slice: the actor lane its screen sits in, through the
// table; a person's lane is their role's. `{lane}` when the lane isn't in
// the table; `{}` when there's no table or no screen.
function laneAccess(json, access) {
  const lane = (list(json.screens)[0] || {}).lane;
  if (!access || !lane) return {};
  if (has(access.table, lane)) return { access: access.table[lane] };
  const person = personLane(lane, access);
  if (person) return { access: person.access };
  return { lane };
}

// The people at a step (Datumo 0.7.105's `by`): the person lanes its
// screens or its processor sit in, in board order, once each.
function lanePeople(json, access) {
  const people = [];
  for (const el of [...list(json.screens), ...list(json.processors)]) {
    const p = personLane(el.lane, access);
    if (p && !people.includes(p.person)) people.push(p.person);
  }
  return people;
}

// Each access name's people (Datumo 0.7.105's `people:`), from the person
// lanes of every slice, in board order.
function boardPeople(jsons, access) {
  const people = new Map();
  for (const json of jsons) {
    for (const el of [...list(json.screens), ...list(json.processors)]) {
      const p = personLane(el.lane, access);
      if (!p) continue;
      if (!people.has(p.access)) people.set(p.access, []);
      if (!people.get(p.access).includes(p.person)) people.get(p.access).push(p.person);
    }
  }
  return people;
}

// The slice's screens on the board: its screen elements' titles, once each.
function boardScreens(json) {
  return [...new Set(list(json.screens).map((s) => String(s.title || "").trim()).filter(Boolean))];
}

// Whether the app's model names its screens (Datumo 0.7.102,
// `Datumo.Gen.screen_model?/1`): every state change or view of its own with
// access has a `screen`. No model: the board as it is.
function screenModel(model) {
  if (!model) return true;
  return list(model.chapters).every(
    (c) =>
      c.pack ||
      list(c.slices).every(
        (s) => !["state_change", "state_view"].includes(s.type) || s.pack || !s.access || s.screen
      )
  );
}

// Whether the app's model.ex names a screen (a `screen "…"` line), for the
// scripts that don't run mix: a model with none keeps its pages per slice.
function namesScreens(dir = ".") {
  const lib = path.join(dir, "lib");
  if (!fs.existsSync(lib)) return false;
  return fs.readdirSync(lib).some((app) => {
    const file = path.join(lib, app, "model.ex");
    return fs.existsSync(file) && /^\s*screen "/m.test(fs.readFileSync(file, "utf8"));
  });
}

const TECHNICAL = /(ReadModel|Projector|Projection|Controller|Handler|Component|LiveView|Live)$/;
const GENERIC = /^(ui|screen|page|view|form|wireframe|mockup)$/i;
const CAMEL = /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+$/;

// Names to propose for the board's screens (report only: the board is fixed
// by its owner, one write at a time). A screen is the page a person sees,
// named as they'd say it: not a module, a command or an event, nor a word
// like "UI". Copies of one screen named otherwise are one page: the
// original's name. `[{slice, screen, proposed, why}]`.
function screenProposals(jsons) {
  const out = [];
  const originals = new Map();
  for (const json of jsons) {
    for (const s of list(json.screens)) {
      if (s.id && s.elementCopy !== true && s.title) originals.set(s.id, String(s.title).trim());
    }
  }
  for (const json of jsons) {
    if (!["STATE_CHANGE", "STATE_VIEW"].includes(json.sliceType)) continue;
    for (const s of list(json.screens)) {
      const name = String(s.title || "").trim();
      const elements = [...list(json.commands), ...list(json.events), ...list(json.readmodels)].map((e) => e.title);
      const original = s.elementCopy === true ? originals.get(s.id) : null;
      let why = null;
      let proposed = json.title;
      if (original && original !== name) {
        why = `a copy of the screen ${JSON.stringify(original)}: one page, one name`;
        proposed = original;
      } else if (!name || GENERIC.test(name)) why = "a placeholder, not the page a person sees";
      else if (elements.includes(name) && name !== json.title) why = "a command's, an event's or a read model's name";
      else if (name.includes("_") || TECHNICAL.test(name) || (CAMEL.test(name) && !name.includes(" ")))
        why = "a technical name";
      if (why && proposed !== name) out.push({ slice: json.title, screen: name, proposed, why });
    }
  }
  return out;
}

// The board's order (`board-order.cjs`): chapter → slice titles, or null
// when `.build-kit/order.json` isn't there.
function boardOrder(slicesDir) {
  const file = path.resolve(slicesDir, "..", "order.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).chapters || {} : null;
}

// Sorts a chapter's steps in board order, those the board order doesn't
// know after them by title; by title alone without an order.
function inBoardOrder(order, chapter, names) {
  const at = new Map(((order && order[chapter]) || []).map((t, i) => [t, i]));
  const key = (n) => (at.has(n) ? at.get(n) : Infinity);
  return [...names].sort((a, b) => key(a) - key(b) || byTitle(a, b));
}

// Where a new step goes (Datumo 0.7.97): right after the nearest step before
// it on the board that the model has in the same chapter, or before the
// nearest after it; [] to append (no order, or no built neighbour).
function placement(order, chapter, title, built) {
  const row = (order && order[chapter]) || [];
  const i = row.indexOf(title);
  if (i < 0) return [];
  for (let j = i - 1; j >= 0; j--) if (built.has(row[j])) return ["--after", row[j]];
  for (let j = i + 1; j < row.length; j++) if (built.has(row[j])) return ["--before", row[j]];
  return [];
}

// The app's model as JSON (`mix datumo.model`, run in the app). To a file:
// compiling prints on stdout too.
function appModel() {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kit-model-")), "model.json");
  try {
    execFileSync("mix", ["datumo.model", "--output", out], { stdio: ["ignore", "ignore", "inherit"] });
    return JSON.parse(fs.readFileSync(out, "utf8"));
  } finally {
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }
}

module.exports = {
  appModel,
  list,
  moduleName,
  byTitle,
  sliceFiles,
  load,
  find,
  inbound,
  tagName,
  snake,
  aliases,
  producedEvents,
  accessTable,
  laneAccess,
  personLane,
  lanePeople,
  boardPeople,
  boardScreens,
  screenModel,
  namesScreens,
  screenProposals,
  repeatOf,
  retiredChapter,
  boardOrder,
  inBoardOrder,
  placement,
};
