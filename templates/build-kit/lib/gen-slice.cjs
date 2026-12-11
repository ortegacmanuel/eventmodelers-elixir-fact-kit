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
// board says reads an event this slice produces. `--run` runs them (no
// shell), `--json` prints them as JSON.
//
// The app's model (`mix datumo.model`, run here; `--model file.json` to give
// it) says what's built. A view's read of an event no slice produces yet is
// left out, and added when its producer is built: a view and an automation
// may need each other (the automation's to-do view reads the event it
// produces). Without the model (`--no-model`), the calls take the board as
// it is. The slices built before this one whose board scenarios name an
// event it produces are listed (`revisit`): their scenarios waited for it.
//
// Deterministic: the same slice.json gives the same call. Whatever the call
// can't say faithfully stops it (exit status 1, every reason on stderr) instead
// of being guessed: the loop asks on the board. A slice that needs another
// built first (its to-do view, or any producer of what a view reads) exits
// with status 3: the loop puts it back for later.
//
// The board's notions, as Datumo's generators take them:
//
//   * a command or an event is its module name, then `name:type` fields.
//     The board's title must already be a module name (`LendBook`); an
//     event's title is its type, verbatim.
//   * field names: `bookId` → `book_id`. Types: String, UUID → string;
//     Int, Long → integer; Double → float; Decimal → decimal; Boolean →
//     boolean; Date → date; DateTime → utc_datetime; Time → time; a field
//     with subfields, or a JSON/Custom one → map. Cardinality List → array.
//   * an event's field with `idAttribute` or `tag` → `:tag`; a command's
//     field with `generated` → `:generated`, with `optional` → `:optional`.
//   * the events a slice produces: those with its command as an INBOUND
//     dependency (as `datumo-reference.cjs` reads them).
//   * a view reads its read model's INBOUND events (a copy: its original's);
//     the read model's title, when it isn't the slice's, is `--name`.
//   * an automation's processor is `--processor`, its INBOUND read model the
//     `--todo` (`none` when none is drawn).
//   * access: the screen's actor lane through `.build-kit/access.json`.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const board = require("./board.cjs");
const { list, inbound, snake } = board;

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

// The app model's slices by name, and the events they produce.
function built(model) {
  const slices = new Map();
  for (const chapter of list(model && model.chapters)) {
    for (const slice of list(chapter.slices)) slices.set(slice.name, slice);
  }
  const produced = new Set();
  for (const slice of slices.values()) for (const e of list(slice.produces)) produced.add(e.name);
  return { slices, produced };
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

// The calls for `json`: `{calls, deferred}`, or `{problems}`. `model` is the
// app's (`mix datumo.model`), or null to take the board as it is.
function plan(json, { jsons = [json], originals, access, model = null }) {
  const app = model && built(model);
  if (app && app.slices.has(json.title)) {
    return { problems: [`${json.title} is in the model already: nothing to generate`] };
  }

  const result = call(json, { originals, access, app });
  if (result.problems || result.waits) return result;

  const calls = [result.args];
  const revisit = [];
  // Views built before this slice that read, on the board, what it produces;
  // and slices built before it whose board scenarios name what it produces:
  // their scenarios waited for it (`scenarios_from_board.exs`).
  if (app) {
    const produces = new Set(board.producedEvents(json).map((e) => e.title));
    for (const other of jsons) {
      if (other === json || other.title === json.title || !app.slices.has(other.title)) continue;
      const named = list(other.specifications).some((spec) =>
        ["given", "then"].some((key) =>
          list(spec[key]).some((e) => e.type === "EVENT" && produces.has(e.title))
        )
      );
      if (named && !revisit.includes(other.title)) revisit.push(other.title);
    }
    for (const other of jsons) {
      if (other.sliceType !== "STATE_VIEW" || other === json) continue;
      const slice = app.slices.get(other.title);
      if (!slice) continue;
      const have = new Set(list(slice.reads));
      for (const event of boardReads(other, originals).reads) {
        if (produces.has(event) && !have.has(event)) calls.push(["datumo.gen.reads", other.title, event]);
      }
    }
  }
  return { calls, deferred: result.deferred || [], revisit };
}

// The generator call for `json`, or `{problems}`.
function call(json, { originals, access, app = null }) {
  const problems = [];
  const waits = [];
  const say = (message) => problems.push(message);
  // Not the board's to fix: another slice comes first.
  const wait = (message) => waits.push(message);
  const chapter = json.chapter || json.context;
  if (!chapter) say("the slice has no chapter");

  const field = (f, role) => {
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
  };

  const element = (e, role) => {
    const source = e.elementCopy === true ? originals.get(e.id) || e : e;
    if (!MODULE.test(e.title || "")) {
      say(
        `${role} ${JSON.stringify(e.title)} isn't a module name (LendBook): the generators take the ` +
          `board's title as the module${role.startsWith("event") ? " and the event's type" : ""}`
      );
    }
    if (role.startsWith("event") && board.aliases(source).size > 0) {
      say(`${role} ${e.title}: a tag named otherwise than its field (\`tag x: y\`) isn't a generator's yet`);
    }
    const fields = list(source.fields).map((f) => field(f, `${role} ${e.title}`));
    return [e.title, ...fields].join(" ");
  };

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
    if (commands[0]) args.push("--command", element(commands[0], "command"));
    for (const e of events) args.push("--event", element(e, "event"));
    return args;
  };

  const accessArgs = () => {
    const { access: name, lane } = board.laneAccess(json, access);
    if (lane) say(`the screen's lane ${JSON.stringify(lane)} isn't in .build-kit/access.json`);
    return name ? ["--access", name] : [];
  };

  let args;
  let deferred = [];
  switch (json.sliceType) {
    case "STATE_CHANGE":
      args = ["datumo.gen.state_change", json.title, "--chapter", chapter, ...decision(), ...accessArgs()];
      break;

    case "STATE_VIEW": {
      const { readModel, reads: all } = boardReads(json, originals);
      if (!readModel) {
        say("a state view has a read model; this one has none");
        break;
      }
      if (all.length === 0) say(`the read model ${readModel.title} reads no event (no INBOUND event)`);
      let reads = all;
      if (app) {
        reads = all.filter((e) => app.produced.has(e));
        deferred = all.filter((e) => !app.produced.has(e));
        if (all.length > 0 && reads.length === 0) {
          wait(`no slice built yet produces what the view reads (${all.join(", ")})`);
        }
      }
      args = ["datumo.gen.state_view", json.title, "--chapter", chapter, "--reads", reads.join(",")];
      if (readModel.title !== json.title) args.push("--name", readModel.title);
      args.push(...accessArgs());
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
      ];
      break;
    }

    default:
      say(`the kit generates state changes, state views and automations, not ${json.sliceType}`);
  }

  if (problems.length > 0) return { problems };
  return waits.length > 0 ? { waits } : { args, deferred };
}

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
  else if (!flags.has("--no-model")) {
    // To a file: compiling prints on stdout too.
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gen-slice-")), "model.json");
    execFileSync("mix", ["datumo.model", "--output", out], { stdio: ["ignore", "ignore", "inherit"] });
    model = JSON.parse(fs.readFileSync(out, "utf8"));
    fs.rmSync(path.dirname(out), { recursive: true, force: true });
  }

  const result = plan(json, { jsons, originals, access: board.accessTable(slicesDir), model });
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

  if (flags.has("--json")) {
    console.log(
      JSON.stringify({ calls: result.calls.map((c) => ["mix", ...c]), deferred: result.deferred, revisit: result.revisit })
    );
  } else {
    for (const c of result.calls) console.log(["mix", ...c].map(quote).join(" "));
    for (const e of result.deferred) console.log(`# ${e}: read once the slice producing it is built`);
    for (const t of result.revisit) console.log(`# ${t}: its scenarios name what this slice produces: translate them again`);
  }

  if (flags.has("--run")) {
    for (const c of result.calls) {
      try {
        execFileSync("mix", c, { stdio: "inherit" });
      } catch (_) {
        console.error(`${title}: \`mix ${c[0]}\` failed (above); the calls after it weren't run`);
        process.exit(1);
      }
    }
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { call, plan };
