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
//     copy drawn without its events reads what its original reads. An event
//     drawn into a repeat's read model is a read of the original too, and
//     each view step says its own (`step_reads`, Datumo 0.7.99): the owner's
//     arrows, a repeat's arrows.
//   * AUTOMATION: the processor, its to-do list (its INBOUND read model, or
//     `false` when none is drawn: the system starts it, `todo :none`), the
//     command and the events it produces.
//   * A copy (`elementCopy: true`) carries its original's `id`.
//   * A repeat (Datumo 0.7.75): a slice whose command or read model is a copy
//     of another slice's is that slice shown again, `{"type": "repeat",
//     "repeats": "<original>"}`, whatever its status (the board marks such
//     narrative steps `Informational` as often as `Done`). It's reported,
//     not written, when its original isn't built, or when its lane gives it
//     other access than the original's: a step with access of its own is a
//     slice of its own. Nor in a retired chapter (every slice in it that
//     isn't a copy is Informational): it records what was taken out, with no
//     story left to repeat a step in. The scenarios the board draws on a repeat are the
//     original's (a specification goes with its command or view): they're
//     added to the original's.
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
//   * People (Datumo 0.7.105): a person's lane is labelled `Name (Role)`, Adam's
//     USR: `Bo (Student)`, the role's lane label in parentheses (that label in
//     access.json, as above). A step whose screens or processor sit in person
//     lanes gets `"by"`: those people, in board order. A repeat too.
//   * Screen (Datumo 0.7.102): a state change's or view's screen element's
//     name, once the app's model.ex names a screen (`screen "…"`); before
//     that, none (a model without screens keeps its pages per slice).
//
// Usage:
//   node .build-kit/lib/datumo-reference.cjs [--include "<Slice title>"] [slices-dir] [output]
//
// `--include` adds a slice whatever its status: the one being built, which the
// board doesn't have as `Done` yet. It can be given more than once.

const fs = require("fs");
const path = require("path");
const board = require("./board.cjs");
const { list, byTitle, inbound, tagName, aliases, repeatOf } = board;

const args = process.argv.slice(2);
const include = new Set();
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--include") include.add(args[++i]);
  else positional.push(args[i]);
}

const slicesDir = positional[0] || ".build-kit/.slices";
const order = board.boardOrder(slicesDir);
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

// A step's screen (Datumo 0.7.102 compares it): the board's screen name,
// once the app's model names screens (`screen "…"` in model.ex). A model
// whose steps don't name screens keeps its pages per slice: nothing to
// compare yet.
const comparesScreens = board.namesScreens();
function screen(json) {
  const names = board.boardScreens(json);
  return comparesScreens && names.length === 1 ? { screen: names[0] } : {};
}

// A step's people (Datumo 0.7.105's `by`): the person lanes it sits in.
function by(json) {
  const people = board.lanePeople(json, access_);
  return people.length ? { by: people } : {};
}

function slice(json, originals) {
  const base = { name: json.title, ...by(json) };

  switch (json.sliceType) {
    case "STATE_CHANGE":
      return {
        ...base,
        type: "state_change",
        command: named(list(json.commands)[0]),
        produces: produced(json, originals),
        access: access(json),
        ...screen(json),
      };

    case "STATE_VIEW": {
      const readModel = list(json.readmodels)[0];
      let reads = inbound(readModel, "EVENT");
      if (reads.length === 0 && readModel && readModel.elementCopy === true) {
        reads = inbound(originals.get(readModel.id), "EVENT");
      }
      // What this step itself reads (Datumo 0.7.99 compares it): its own
      // arrows; the view's `reads` adds its repeats'.
      return {
        ...base,
        type: "state_view",
        read_model: named(readModel),
        reads: [...reads].sort(byTitle),
        step_reads: [...reads].sort(byTitle),
        access: access(json),
        ...screen(json),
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
const isBuilt = (json) => json.status == null || json.status === "Done" || include.has(json.title);
const reported = [];

function repeat(json, original) {
  if (board.retiredChapter(json, jsons)) {
    reported.push(`${json.title}: a copy in a retired chapter (all its slices Informational): no repeat there`);
    return null;
  }
  if (!isBuilt(original)) {
    reported.push(`${json.title}: repeats ${JSON.stringify(original.title)}, which isn't built (${original.status})`);
    return null;
  }
  const mine = board.laneAccess(json, access_).access;
  const theirs = board.laneAccess(original, access_).access;
  if (mine && theirs && mine !== theirs) {
    reported.push(
      `${json.title}: a copy of ${JSON.stringify(original.title)} in another lane (${mine}, not ${theirs}): ` +
        `a repeat has the original's access; with access of its own it's a slice of its own`
    );
    return null;
  }
  for (const s of scenarios(json)) movedScenarios.push({ to: original.title, scenario: s });
  // An arrow drawn into a repeat's read model is a read of the original: the
  // step shows the original's view, later in the story.
  // What the step reads is its own arrows (Datumo 0.7.99's step_reads).
  const own = inbound(list(json.readmodels)[0], "EVENT").sort(byTitle);
  for (const e of own) movedReads.push({ to: original.title, event: e });
  const r = { name: json.title, type: "repeat", repeats: original.title, ...by(json) };
  return original.sliceType === "STATE_VIEW" ? { ...r, step_reads: own } : r;
}
const movedScenarios = [];
const movedReads = [];

for (const json of jsons) {
  if (seen.has(json.title)) continue;
  const original = repeatOf(json, jsons);
  if (original) {
    const r = repeat(json, original);
    if (!r) continue;
    seen.add(json.title);
    const chapter = json.chapter || json.context || "";
    if (!chapters.has(chapter)) chapters.set(chapter, []);
    chapters.get(chapter).push(r);
    continue;
  }
  if (!isBuilt(json)) continue;
  const s = slice(json, originals);
  if (!s) continue;
  seen.add(json.title);
  s.scenarios = scenarios(json);
  for (const key of Object.keys(s)) {
    if (key === "step_reads") continue;
    if (s[key] === undefined || (Array.isArray(s[key]) && s[key].length === 0)) delete s[key];
  }
  const chapter = json.chapter || json.context || "";
  if (!chapters.has(chapter)) chapters.set(chapter, []);
  chapters.get(chapter).push(s);
}

for (const { to, scenario } of movedScenarios) {
  const original = [...chapters.values()].flat().find((s) => s.name === to && s.type !== "repeat");
  if (original) original.scenarios = [...(original.scenarios || []), scenario];
}

for (const { to, event } of movedReads) {
  const original = [...chapters.values()].flat().find((s) => s.name === to && s.type === "state_view");
  if (original && !(original.reads || []).includes(event)) original.reads = [...(original.reads || []), event].sort(byTitle);
}

const model = {
  datumo_model: 1,
  name: path.basename(path.resolve(slicesDir, "..", "..")),
  produced_elsewhere: [],
  // Chapters by title (the model's order is its own, EM2); slices in board
  // order when `order.json` is there (board-order.cjs), else by title.
  chapters: [...chapters.keys()].sort(byTitle).map((name) => {
    const steps = new Map(chapters.get(name).map((s) => [s.name, s]));
    return { name, slices: board.inBoardOrder(order, name, steps.keys()).map((n) => steps.get(n)) };
  }),
};

fs.writeFileSync(output, JSON.stringify(model, null, 2) + "\n");
const all = model.chapters.flatMap((c) => c.slices);
const repeats = all.filter((s) => s.type === "repeat").length;
console.log(`${output}: ${all.length - repeats} built slice(s), ${repeats} repeat(s) from ${slicesDir}`);
for (const r of reported) console.warn(`not a repeat: ${r}`);
for (const [lane, titles] of unmappedLanes) {
  console.warn(
    `lane ${JSON.stringify(lane)} isn't in ${path.relative(process.cwd(), accessFile)}: ` +
      `${titles.length} slice(s) without access (${titles.slice(0, 3).join(", ")}${titles.length > 3 ? ", …" : ""})`
  );
}
