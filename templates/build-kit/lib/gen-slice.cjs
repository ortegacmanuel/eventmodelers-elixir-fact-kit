#!/usr/bin/env node
//
// A board slice as the `mix datumo.gen.*` call that adds it to the app.
//
//   node .build-kit/lib/gen-slice.cjs "<Slice title>" [--run] [--json] [slices-dir]
//
// Reads the slice's `slice.json` under `.build-kit/.slices/` and prints the
// calls: `mix datumo.gen.state_change`, `…state_view` or `…automation`, with
// its chapter, command, events, fields, tags, access, processor and to-do
// view; then a `mix datumo.gen.reads` for each view already built that the
// board says reads an event this slice produces; when the model declares
// actors and the slice's access isn't one yet, the `mix datumo.gen.actor`
// that declares it (gen-actors.cjs); when the app has datumo_live and the
// slice is a state change or a view someone may call (`--access`), the
// `mix datumo.live.gen.page` that gives it its page. `--run` runs them (no
// shell), `--json` prints them as JSON.
//
// The app's model (`mix datumo.model`, run here; `--model file.json` to give
// it) says what's there: the events slices produce and the events of the
// contract (`sync-events.cjs` puts the board's in the model before each
// build), so a view reads what it reads whatever the order slices are built
// in. A read of an event the model has neither way is a gap in the board's
// committed design. Without the model (`--no-model`), the calls take the
// board as it is.
//
// Deterministic: the same slice.json gives the same call. Whatever the call
// can't say faithfully stops it (exit status 1, every reason on stderr) instead
// of being guessed: the loop asks on the board. An automation whose to-do
// view isn't built yet exits with status 3: the view is a slice, not an
// event, and comes first; the loop puts the automation back for later.
//
// The board's notions, as Datumo's generators take them:
//
//   * a command or an event is its module name, then `name:type` fields.
//     An event's title must already be a module name (`BookLent`): it's its
//     type, verbatim. A command's title is its module (`LendBook`) or a
//     readable title the module is made from (`Lend a book` → `LendABook`),
//     then kept as the command's name (`--command-name`).
//   * field names: `bookId` → `book_id`. Types: String, UUID → string;
//     Int, Long → integer; Double → float; Decimal → decimal; Boolean →
//     boolean; Date → date; DateTime → utc_datetime; Time → time; a field
//     with subfields, or a JSON/Custom one → map. Cardinality List → array.
//   * an event's field with `idAttribute` or `tag` → `:tag`; a command's
//     field with `generated` → `:generated`, with `optional` → `:optional`.
//   * the events a slice produces: those with its command as an INBOUND
//     dependency (as `datumo-reference.cjs` reads them).
//   * a view reads its read model's INBOUND events (a copy: its original's);
//     the read model's title, when it isn't the slice's, is `--name`; its
//     fields a row's (`--fields`).
//   * an automation's processor is `--processor`, its INBOUND read model the
//     `--todo` (`none` when none is drawn).
//   * access: the screen's actor lane through `.build-kit/access.json`.
//   * its screen (Datumo 0.7.102): the board's screen element's name,
//     `--screen`, when the app's model names its screens (every step a person
//     sees has one; a new app does); `--no-screen` when none is drawn. A name
//     that isn't the page a person sees (a module, a command, "UI") is
//     reported with a proposal, never written to the board
//     (`screen-names.cjs` lists them all).
//   * a slice whose command or read model is a copy of another slice's is a
//     repeat: `mix datumo.gen.repeat "<original>" --as "<title>"`, no code;
//     a view's copy with arrows of its own then reads them (`mix
//     datumo.gen.story "<title>" --reads A,B`, Datumo 0.7.99).
//   * where it goes: with `.build-kit/order.json` (`board-order.cjs`), right
//     after the nearest step before it on the board that the model has in
//     its chapter (`--after`), or before the nearest after it (`--before`);
//     without it, at the chapter's end.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const board = require("./board.cjs");
const actors = require("./gen-actors.cjs");
const { list, inbound, snake, moduleName } = board;

const MODULE = /^[A-Z][A-Za-z0-9]*$/;
const FIELD = /^[a-z_][a-z0-9_]*$/;

const TYPES = {
  String: "string",
  UUID: "string",
  Int: "integer",
  Integer: "integer",
  Long: "integer",
  Double: "float",
  Float: "float",
  Decimal: "decimal",
  Boolean: "boolean",
  Date: "date",
  DateTime: "utc_datetime",
  Time: "time",
  JSON: "map",
  Json: "map",
  Custom: "map",
};

// The app model's slices by name, and the events it has: produced by a
// slice, in the contract (an `event` in a chapter), produced elsewhere or
// retired.
function built(model) {
  const slices = new Map();
  const chapters = new Map();
  const available = new Set([...list(model && model.produced_elsewhere)]);
  for (const r of list(model && model.retired)) available.add(r.type || r.name);
  for (const chapter of list(model && model.chapters)) {
    for (const slice of list(chapter.slices)) slices.set(slice.name, slice);
    chapters.set(chapter.name, new Set(list(chapter.slices).map((s) => s.name)));
    for (const e of list(chapter.events)) available.add(e.name);
  }
  for (const slice of slices.values()) for (const e of list(slice.produces)) available.add(e.name);
  return { slices, available, chapters };
}

// `--after`/`--before` for `json` in its chapter, from the board's order and
// the steps the model has there.
function place(json, order, app) {
  const chapter = json.chapter || json.context;
  const here = (app && app.chapters.get(chapter)) || new Set();
  return board.placement(order, chapter, json.title, here);
}

// A view's reads, as the board has them: its read model's INBOUND events
// (a copy: its original's).
function boardReads(json, originals) {
  const readModels = list(json.readmodels).filter((r) => r.elementCopy !== true);
  const readModel = readModels[0] || list(json.readmodels)[0];
  if (!readModel) return { readModel: null, reads: [] };
  let reads = inbound(readModel, "EVENT");
  if (reads.length === 0 && readModel.elementCopy === true) {
    reads = inbound(originals.get(readModel.id), "EVENT");
  }
  return { readModel, reads: [...new Set(reads)].sort(board.byTitle) };
}

// The calls for `json`: `{calls}`, `{waits}` or `{problems}`. `model` is the
// app's (`mix datumo.model`), or null to take the board as it is.
function plan(json, { jsons = [json], originals, access, model = null, words = {}, pages = false, order = null }) {
  const app = model && built(model);
  if (app && app.slices.has(json.title)) {
    return { problems: [`${json.title} is in the model already: nothing to generate`] };
  }

  // A copy of another slice's command or view: the same step shown again,
  // a line in the model and no code (Datumo's `repeats`).
  const original = board.repeatOf(json, jsons);
  if (original) {
    const chapter = json.chapter || json.context;
    if (!chapter) return { problems: ["the slice has no chapter"] };
    if (board.retiredChapter(json, jsons)) {
      return { problems: ["a copy in a retired chapter (all its slices Informational): no repeat there"] };
    }
    if (app && !app.slices.has(original.title)) {
      return { waits: [`it repeats ${JSON.stringify(original.title)}, which isn't built yet`] };
    }
    const mine = board.laneAccess(json, access).access;
    const theirs = board.laneAccess(original, access).access;
    if (mine && theirs && mine !== theirs) {
      return {
        problems: [
          `it's a copy of ${JSON.stringify(original.title)} in another lane (${mine}, not ${theirs}): ` +
            `a repeat has the original's access; give it its own command or view, or move it`,
        ],
      };
    }
    const by = board.lanePeople(json, access).flatMap((p) => ["--by", p]);
    const calls = [["datumo.gen.repeat", original.title, "--as", json.title, "--chapter", chapter, ...place(json, order, app), ...by]];
    // A view shown again reads its own arrows; the copy's example is what
    // this step shows (Datumo 0.7.99's gen.story, one call: a repeat's lines
    // are written once).
    const reads = original.sliceType === "STATE_VIEW" ? board.inbound(list(json.readmodels)[0], "EVENT") : [];
    const story = storyCall(json, original.sliceType);
    const args = [...(reads.length > 0 ? ["--reads", reads.sort().join(",")] : []), ...(story ? story.slice(2) : [])];
    if (args.length > 0) calls.push(["datumo.gen.story", json.title, ...args]);
    return { calls: withActor(calls, [], newPeople(json, access, model, words, jsons)) };
  }

  const result = call(json, { originals, access, app, screens: board.screenModel(model) });
  if (result.problems || result.waits) return result;
  const at = place(json, order, app);
  if (at.length > 0) result.args.splice(4, 0, ...at);
  const story = storyCall(json, json.sliceType);
  return {
    calls: withActor(
      [result.args, ...(story ? [story] : []), ...page(result.args, pages)],
      newActor(result.args, access, model, words),
      newPeople(json, access, model, words, jsons)
    ),
  };
}

// The step's example values (P14): the first accepting scenario drawn on the
// slice (its command and events, a view's row, an automation's to-do row),
// else the examples on the elements' own fields. As `mix datumo.gen.story`,
// which writes them only where the model has none and reports the rest:
// a board's example never overwrites what a person wrote. null when none.
function storyCall(json, kind) {
  const byId = new Map();
  for (const key of ["commands", "events", "readmodels"]) for (const e of list(json[key])) byId.set(e.id, e);
  const title = (step) => step.title || (byId.get(step.id) || {}).title;
  const values = (fields) => {
    const out = {};
    for (const f of list(fields)) if (f.example !== undefined && f.example !== null && f.example !== "") out[snake(f.name)] = f.example;
    return out;
  };
  const steps = (spec, key) => list(spec[key]);
  const isType = (t) => (step) => (step.type || (byId.get(step.id) ? elementType(byId.get(step.id), json) : "")) === t;
  const view = kind === "STATE_VIEW";
  const spec = list(json.specifications).find((sp) => steps(sp, "then").some(isType(view ? "READMODEL" : "EVENT")));

  const args = [];
  const empty = (o) => Object.keys(o).length === 0;
  if (view) {
    const shown = spec ? steps(spec, "then").find(isType("READMODEL")) : null;
    // A view drawn with no fields in a scenario's then shows nothing: `rows: []`.
    const row = shown ? values(shown.fields) : values((list(json.readmodels)[0] || {}).fields);
    if (!empty(row)) args.push("--rows", JSON.stringify([row]));
    else if (shown && list(shown.fields).length === 0) args.push("--rows", "[]");
  } else {
    const when = spec ? steps(spec, "when").find(isType("COMMAND")) : null;
    const command = when ? values(when.fields) : values((list(json.commands)[0] || {}).fields);
    if (!empty(command)) args.push("--command", JSON.stringify(command));
    const events = spec
      ? steps(spec, "then").filter(isType("EVENT")).map((e) => [title(e), values(e.fields)])
      : list(json.events).map((e) => [e.title, values(e.fields)]);
    for (const [t, v] of events) if (t && !empty(v)) args.push("--event", `${t}=${JSON.stringify(v)}`);
    if (kind === "AUTOMATION" && spec) {
      const todo = steps(spec, "given").find(isType("READMODEL"));
      const row = todo ? values(todo.fields) : {};
      if (!empty(row)) args.push("--todo-row", JSON.stringify(row));
    }
  }
  return args.length > 0 ? ["datumo.gen.story", json.title, ...args] : null;
}

function elementType(element, json) {
  if (list(json.commands).includes(element)) return "COMMAND";
  if (list(json.events).includes(element)) return "EVENT";
  if (list(json.readmodels).includes(element)) return "READMODEL";
  return "";
}

// With datumo_live, a served state change or view gets its page: the first
// pass's, so the screen pass only changes what the default doesn't show.
function page(args, pages) {
  const served = args.includes("--access");
  const kind = args[0] === "datumo.gen.state_change" || args[0] === "datumo.gen.state_view";
  return pages && served && kind ? [["datumo.live.gen.page", args[1]]] : [];
}

// Whether the app (the current directory) has datumo_live.
function hasPages(dir = ".") {
  const mix = path.join(dir, "mix.exs");
  return fs.existsSync(mix) && /:datumo_live\b/.test(fs.readFileSync(mix, "utf8"));
}

// When the model declares actors and the slice's access isn't one yet, the
// call that declares it (gen-actors.cjs's), so Datumo's `:actors` rule holds.
function newActor(args, access, model, words) {
  const at = args.indexOf("--access");
  const name = at >= 0 ? args[at + 1] : null;
  const declared = (model && model.actors) || [];
  if (!name || !access || declared.length === 0 || name === "public") return [];
  if (declared.some((a) => a.name === name)) return [];
  return actors.plan(access.table, words, null).filter((c) => c[1] === name);
}

// The people the step sits with (Datumo 0.7.105, its `Name (Role)` lanes)
// that their role's actor doesn't have yet: the call that declares that
// actor (again) with all the board's people for it (its home stays). Even
// in a model with no actors yet: the model refuses a `by` no actor has.
function newPeople(json, access, model, words, jsons) {
  if (!access || !model) return [];
  const names = new Set();
  for (const el of [...list(json.screens), ...list(json.processors)]) {
    const p = board.personLane(el.lane, access);
    if (!p) continue;
    const actor = list(model.actors).find((a) => a.name === p.access);
    if (!actor || !list(actor.people).includes(p.person)) names.add(p.access);
  }
  if (names.size === 0) return [];
  const people = board.boardPeople(jsons, access);
  return actors.plan(access.table, words, null, people).filter((c) => names.has(c[1]));
}

// The slice's calls and its actor's: the people first (the model refuses a
// `by` no actor's `people:` has), a new actor after.
function withActor(calls, actor, people = []) {
  const named = new Set(people.map((c) => c[1]));
  return [...people, ...calls, ...actor.filter((c) => !named.has(c[1]))];
}

// A board field as a generator's `name:type[:mark]`, or null (said).
function fieldSpec(f, role, say) {
  const name = snake(f.name || "");
  if (!FIELD.test(name)) {
    say(`${role}: field ${JSON.stringify(f.name)} isn't a field name once in snake case (${name})`);
    return null;
  }

  let type = list(f.subfields).length > 0 ? "map" : TYPES[f.type];
  if (!type) {
    say(`${role}: field ${f.name} has the type ${JSON.stringify(f.type)}, which the kit doesn't map`);
    return null;
  }
  if (f.cardinality === "List") type = `array:${type}`;

  const marks = [];
  if (role.startsWith("event") && (f.idAttribute === true || f.tag === true)) marks.push("tag");
  if (role.startsWith("command") && f.generated === true) marks.push("generated");
  if (role.startsWith("command") && f.optional === true) marks.push("optional");
  return [name, type, ...marks].join(":");
}

// A command's module: its title when it's a module name (`LendBook`), or the
// module a readable title makes (`Lend a book` → `LendABook`), the title then
// kept as the command's name in the model (`--command-name`). An event's title
// is its type, so it has to be a module name already.
function commandModule(title) {
  if (MODULE.test(title || "")) return title;
  const derived = moduleName(title);
  return MODULE.test(derived) ? derived : null;
}

// A board command or event as a generator's `Module field:type…`.
function elementSpec(e, role, originals, say) {
  const source = e.elementCopy === true ? originals.get(e.id) || e : e;
  const isCommand = role.startsWith("command");
  const module = isCommand ? commandModule(e.title) : e.title;
  if (!MODULE.test(module || "")) {
    say(
      isCommand
        ? `${role} ${JSON.stringify(e.title)} makes no module name (LendBook): give it a title with letters`
        : `${role} ${JSON.stringify(e.title)} isn't a module name (LendBook): the generators take the ` +
            "board's title as the module and the event's type"
    );
  }
  if (role.startsWith("event") && board.aliases(source).size > 0) {
    say(`${role} ${e.title}: a tag named otherwise than its field (\`tag x: y\`) isn't a generator's yet`);
  }
  const fields = list(source.fields).map((f) => fieldSpec(f, `${role} ${e.title}`, say));
  return [module || e.title, ...fields].join(" ");
}

// The generator call for `json`, or `{problems}`.
function call(json, { originals, access, app = null, screens = true }) {
  const problems = [];
  const waits = [];
  const say = (message) => problems.push(message);
  // Not the board's to fix: another slice comes first.
  const wait = (message) => waits.push(message);
  const chapter = json.chapter || json.context;
  if (!chapter) say("the slice has no chapter");
  const element = (e, role) => elementSpec(e, role, originals, say);

  const decision = () => {
    const commands = list(json.commands);
    if (commands.length !== 1) say(`a slice with a decision has one command; this one has ${commands.length}`);
    const events = board.producedEvents(json);
    if (events.length === 0) say("the command produces no event (none has it as an INBOUND dependency)");
    const copies = events.filter((e) => e.elementCopy === true).map((e) => e.title);
    if (copies.length > 0) {
      say(
        `the command produces ${copies.join(", ")}, an event of another slice: the generators add new ` +
          "events only; produce an existing one by hand in the model"
      );
    }
    const args = [];
    if (commands[0]) {
      args.push("--command", element(commands[0], "command"));
      const title = commands[0].title;
      if (title && !MODULE.test(title) && commandModule(title)) args.push("--command-name", title);
    }
    for (const e of events) args.push("--event", element(e, "event"));
    return args;
  };

  const accessArgs = () => {
    const { access: name, lane } = board.laneAccess(json, access);
    if (lane) say(`the screen's lane ${JSON.stringify(lane)} isn't in .build-kit/access.json`);
    return name ? ["--access", name] : [];
  };

  // The people at the step (Datumo 0.7.105): the `Name (Role)` lanes its
  // screens or processor sit in.
  const byArgs = () => board.lanePeople(json, access).flatMap((p) => ["--by", p]);

  // The board's screen (Datumo 0.7.102): its name, in a model that names its
  // screens; none drawn, none written. A model whose steps don't name
  // screens gets none: one line would switch its pages to screen pages.
  const screenArgs = () => {
    const names = board.boardScreens(json);
    if (names.length > 1) say(`the slice shows ${names.length} screens (${names.join(", ")}); a step shows one`);
    if (names.length === 0) return ["--no-screen"];
    return screens ? ["--screen", names[0]] : [];
  };

  let args;
  switch (json.sliceType) {
    case "STATE_CHANGE":
      args = ["datumo.gen.state_change", json.title, "--chapter", chapter, ...decision(), ...accessArgs(), ...byArgs(), ...screenArgs()];
      break;

    case "STATE_VIEW": {
      const { readModel, reads: all } = boardReads(json, originals);
      if (!readModel) {
        say("a state view has a read model; this one has none");
        break;
      }
      if (all.length === 0) say(`the read model ${readModel.title} reads no event (no INBOUND event)`);
      if (app) {
        const missing = all.filter((e) => !app.available.has(e));
        if (missing.length > 0) {
          say(
            `the view reads ${missing.join(", ")}, which the model neither produces nor has in its ` +
              "contract: run sync-events.cjs; if it reports a gap, the slice producing it isn't Planned yet"
          );
        }
      }
      args = ["datumo.gen.state_view", json.title, "--chapter", chapter, "--reads", all.join(",")];
      if (readModel.title !== json.title) args.push("--name", readModel.title);
      // A row's fields and their types are the board's (a copy: its original's).
      const shape = readModel.elementCopy === true ? originals.get(readModel.id) || readModel : readModel;
      const fields = list(shape.fields).map((f) => fieldSpec(f, `read model ${readModel.title}`, say));
      if (fields.length > 0 && fields.every(Boolean)) args.push("--returns", "list", "--fields", fields.join(" "));
      args.push(...accessArgs(), ...byArgs(), ...screenArgs());
      break;
    }

    case "AUTOMATION": {
      const processor = list(json.processors)[0];
      if (!processor) {
        say("an automation has a processor; this one has none");
        break;
      }
      const todo = inbound(processor, "READMODEL")[0];
      if (app && todo !== undefined && !app.slices.has(todo)) {
        wait(`the to-do view ${JSON.stringify(todo)} isn't built yet`);
      }
      args = [
        "datumo.gen.automation",
        json.title,
        "--chapter",
        chapter,
        "--processor",
        processor.title,
        "--todo",
        todo === undefined ? "none" : todo,
        ...decision(),
        ...byArgs(),
      ];
      break;
    }

    default:
      say(`the kit generates state changes, state views and automations, not ${json.sliceType}`);
  }

  if (problems.length > 0) return { problems };
  return waits.length > 0 ? { waits } : { args };
}

// The files a porcelain status lists (every untracked file, not its folder).
const files = (porcelain) =>
  porcelain.split("\n").filter((line) => line.length > 3).map((line) => line.slice(3).replace(/^.* -> /, ""));

// What the generators changed: listed after the calls, not before them.
function changed(before, after) {
  const was = new Set(files(before));
  return files(after).filter((file) => !was.has(file));
}

const status = () => execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { encoding: "utf8" });

// Shell words, for printing.
const quote = (word) => (/^[A-Za-z0-9_.,:\/=-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

function main(argv) {
  const flags = new Set();
  const positional = [];
  let modelFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--model") modelFile = argv[++i];
    else if (argv[i].startsWith("--")) flags.add(argv[i]);
    else positional.push(argv[i]);
  }
  const [title, slicesDir = ".build-kit/.slices"] = positional;
  if (!title) {
    console.error('usage: gen-slice.cjs "<Slice title>" [--run] [--json] [--model file.json | --no-model] [slices-dir]');
    process.exit(2);
  }

  const { jsons, originals } = board.load(slicesDir);
  const json = board.find(jsons, title);
  if (!json) {
    console.error(`${title}: no slice.json with this title under ${slicesDir}`);
    process.exit(1);
  }

  let model = null;
  if (modelFile) model = JSON.parse(fs.readFileSync(modelFile, "utf8"));
  else if (!flags.has("--no-model")) model = board.appModel();

  const wordsFile = path.resolve(slicesDir, "..", "actors.json");
  const words = fs.existsSync(wordsFile) ? JSON.parse(fs.readFileSync(wordsFile, "utf8")) : {};
  const result = plan(json, {
    jsons,
    originals,
    access: board.accessTable(slicesDir),
    model,
    words,
    pages: hasPages(),
    order: board.boardOrder(slicesDir),
  });
  if (result.problems) {
    console.error(`${title}: the generators can't build it as the board and the app have it:`);
    for (const p of result.problems) console.error(`  * ${p}`);
    process.exit(1);
  }
  if (result.waits) {
    console.error(`${title}: build it later, another slice comes first:`);
    for (const w of result.waits) console.error(`  * ${w}`);
    process.exit(3);
  }

  // Names to propose for its screen: reported, never written to the board.
  for (const p of board.screenProposals([json])) {
    console.error(`${title}: screen ${JSON.stringify(p.screen)} is ${p.why}; propose ${JSON.stringify(p.proposed)} (the board's owner renames it)`);
  }

  if (flags.has("--json")) {
    console.log(JSON.stringify({ calls: result.calls.map((c) => ["mix", ...c]) }));
  } else {
    for (const c of result.calls) console.log(["mix", ...c].map(quote).join(" "));
  }

  if (flags.has("--run")) {
    const before = status();
    for (const c of result.calls) {
      try {
        execFileSync("mix", c, { stdio: "inherit" });
      } catch (_) {
        console.error(`${title}: \`mix ${c[0]}\` failed (above); the calls after it weren't run`);
        process.exit(1);
      }
    }
    // The scaffold commit takes these, nothing else in the tree.
    console.log(`paths: ${changed(before, status()).map(quote).join(" ")}`);
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {
  storyCall, call, plan, elementSpec, built, boardReads, changed, hasPages, place };
