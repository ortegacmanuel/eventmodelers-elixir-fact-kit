#!/usr/bin/env node
//
// The board's events into the app's model, before each build turn.
//
//   node .build-kit/lib/sync-events.cjs [--run] [--json] [--model file.json] [slices-dir]
//
// Every event a board slice in Planned or later produces (the design the team
// has committed to build), while that slice isn't built, goes in the model's
// contract: `mix datumo.gen.event --chapter "<chapter>" "<Event> field:type…"
// --by "<slice>"`, an `event` in its chapter whose module is in its
// producer's folder. Other slices can then use it, whatever the order the
// runner builds them in; the producer takes it over when it's built. An
// event of the contract whose fields or tags changed on the board is put
// again. Events slices produce are never touched here: a built slice changes
// through the changed-slice flow, and frozen events stay frozen.
//
// What a slice in Planned or later uses (a scenario's given or expected
// event, a view's read) that neither the model nor this sync has is a gap in
// the committed design: its producer is still Created or Ready, or nothing on
// the board produces it. Gaps are said (`gap: <slice>: …`), not waited on:
// the turn building that slice asks on the board.
//
// `--run` first checks the working tree: anything uncommitted but the CLI's
// generated `.build-kit/AGENTS.md` stops it (exit status 2, the files named;
// commit the kit install). It checks out the default branch, runs the calls,
// and commits what they wrote as `contract: …`. It prints `default branch:
// <name>` first: the branch slices start from and merge back into.
//
// A slice.json the runner wrote from the summary endpoint is a stub (its
// title and status, no elements): its events can't be seen. `--run` fetches
// every context with a stub first (`npx @eventmodelers/cli fetch --context`,
// the run loop's own CLI); one still a stub is said as `stub: <slice>`.
//
// What the board says that the generators can't (an event title that isn't a
// module name, a type the kit doesn't map, two slices producing one event)
// is said as `board: <slice>: …`; that event isn't put in the contract.
//
// Exit status: 0, also with gaps and board lines (each slice's turn handles
// the lines naming it); 2 on an uncommitted tree.

const { execFileSync } = require("child_process");
const board = require("./board.cjs");
const { elementSpec, built, boardReads } = require("./gen-slice.cjs");
const { list } = board;

// Before Planned: drafts, not the design the team committed to. A slice in
// Informational is the board's record, not the design either, and an event
// the model lists as retired is never put back in the contract.
const DRAFT = new Set(["Created", "Ready"]);
// Informational: on the board for the record (a tombstone, a retired view, a
// note), never to build.
const RECORD = new Set(["Informational"]);
const committed = (json) => Boolean(json.status) && !DRAFT.has(json.status) && !RECORD.has(json.status);
const producers = new Set(["STATE_CHANGE", "AUTOMATION"]);
const ELEMENTS = ["commands", "events", "readmodels", "processors", "screens", "specifications"];
const isStub = (json) => !ELEMENTS.some((key) => key in json);

const { moduleName } = board;

// `BookAdded book_id:string:tag title:string` → its fields and tag names,
// as the model's JSON has them.
function shape(spec) {
  const [, ...words] = spec.split(" ");
  const fields = [];
  const tags = [];
  for (const word of words) {
    const parts = word.split(":");
    const marks = new Set();
    while (["tag", "generated", "optional"].includes(parts[parts.length - 1])) marks.add(parts.pop());
    const [name, ...type] = parts;
    fields.push({ name, type: type.join(":") });
    if (marks.has("tag")) tags.push(name.replace(/_id$/, ""));
  }
  return { fields, tags: [...new Set(tags)].sort() };
}

const sameShape = (a, b) =>
  JSON.stringify(a.fields) === JSON.stringify(b.fields) && JSON.stringify(a.tags) === JSON.stringify(b.tags);

// What the sync does for the board (`jsons`) and the app's model:
// `{declare: [{chapter, spec, by, type, again}], gaps: [...], problems: [...]}`.
function sync(jsons, originals, model) {
  const app = built(model);
  const contract = new Map();
  for (const chapter of list(model && model.chapters)) {
    for (const e of list(chapter.events)) contract.set(e.name, { chapter: chapter.name, ...e });
  }
  // Retired in the model: its type is never put back, whatever the board says.
  const retired = new Set(list(model && model.retired).map((r) => r.type));
  const producedInModel = new Set();
  for (const slice of app.slices.values()) for (const e of list(slice.produces)) producedInModel.add(e.name);

  const declare = [];
  const problems = [];
  const owner = new Map();
  const toBuild = jsons.filter((j) => committed(j) && !app.slices.has(j.title));

  for (const json of toBuild.filter((j) => producers.has(j.sliceType))) {
    for (const e of board.producedEvents(json)) {
      if (e.elementCopy === true || producedInModel.has(e.title)) continue;
      if (retired.has(e.title)) {
        problems.push(`${json.title}: ${e.title} is retired in the model: a retired type isn't produced again; name the new event otherwise`);
        continue;
      }
      const said = [];
      const spec = elementSpec(e, "event", originals, (m) => said.push(m));
      const chapter = json.chapter || json.context;
      if (!chapter) said.push("the slice has no chapter");
      if (owner.has(e.title) && owner.get(e.title) !== json.title) {
        said.push(`${owner.get(e.title)} produces it too: an event has one producer`);
      }
      if (said.length > 0) {
        for (const m of said) problems.push(`${json.title}: ${m}`);
        continue;
      }
      owner.set(e.title, json.title);

      const have = contract.get(e.title);
      const module = `.Slices.${moduleName(json.title)}.${e.title}`;
      if (have && have.module && !have.module.endsWith(module)) {
        problems.push(
          `${json.title}: the model's contract has ${e.title} as ${have.module}, another slice's: ` +
            "the board moved it; change the model by hand"
        );
        continue;
      }
      const fresh = !have || !have.module || !sameShape(shape(spec), { fields: list(have.fields), tags: list(have.tags) });
      if (fresh) declare.push({ chapter, spec, by: json.title, type: e.title, again: Boolean(have) });
    }
  }

  // What the slices to build use that nothing will give them.
  const available = new Set([...app.available, ...declare.map((d) => d.type), ...owner.keys()]);
  const stubs = jsons.filter((j) => committed(j) && isStub(j)).map((j) => j.title);
  const status = (title) => {
    const producer = jsons.find((j) => board.producedEvents(j).some((e) => e.title === title && e.elementCopy !== true));
    if (!producer && stubs.length > 0) return `no slice on the board produces it, as far as the slices that aren't stubs say (${stubs.join(", ")})`;
    if (!producer) return "no slice on the board produces it";
    return `${producer.title} produces it and is ${producer.status || "without a status"}, not Planned yet`;
  };
  const gaps = [];
  for (const json of toBuild) {
    const own = new Set(board.producedEvents(json).map((e) => e.title));
    const used = new Set();
    for (const spec of list(json.specifications)) {
      for (const key of ["given", "then"]) {
        for (const el of list(spec[key])) if (el.type === "EVENT" && el.title && !own.has(el.title)) used.add(el.title);
      }
    }
    if (json.sliceType === "STATE_VIEW") for (const e of boardReads(json, originals).reads) used.add(e);
    for (const title of [...used].sort()) {
      if (!available.has(title)) gaps.push(`${json.title}: uses ${title}; ${status(title)}`);
    }
  }

  return { declare, gaps, problems, stubs };
}

// Fetches the full slices of every context with a stub in Planned or later.
function fetchStubs(jsons) {
  const contexts = [...new Set(jsons.filter((j) => committed(j) && isStub(j)).map((j) => j.contextName || j.chapterTitle))];
  for (const context of contexts.filter(Boolean)) {
    try {
      execFileSync("npx", ["@eventmodelers/cli", "fetch", "--context", context], { stdio: ["ignore", process.stderr, process.stderr] });
    } catch (_) {
      console.error(`${context}: fetch failed; its stubs stay stubs`);
    }
  }
  return contexts.length > 0;
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function defaultBranch() {
  try {
    return git("symbolic-ref", "--short", "refs/remotes/origin/HEAD").replace(/^origin\//, "");
  } catch (_) {
    const branches = git("branch", "--format=%(refname:short)").split("\n");
    return ["main", "master"].find((b) => branches.includes(b)) || git("rev-parse", "--abbrev-ref", "HEAD");
  }
}

// The files `git status --porcelain` lists, but the CLI's generated
// `.build-kit/AGENTS.md`: the learnings it regenerates after each turn. The
// output isn't trimmed: its lines start with a two-letter status.
function uncommitted(porcelain = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" })) {
  return porcelain
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => line.slice(3))
    .filter((file) => file !== ".build-kit/AGENTS.md");
}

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
  const run = flags.has("--run");

  if (run) {
    const dirty = uncommitted();
    if (dirty.length > 0) {
      console.error("uncommitted files: commit the kit install (or what they are) before a build turn:");
      for (const f of dirty) console.error(`  * ${f}`);
      process.exit(2);
    }
    const branch = defaultBranch();
    if (git("rev-parse", "--abbrev-ref", "HEAD") !== branch) git("checkout", "-q", branch);
    console.log(`default branch: ${branch}`);
  }

  let { jsons, originals } = board.load(slicesDir);
  if (run && fetchStubs(jsons)) ({ jsons, originals } = board.load(slicesDir));
  const model = modelFile ? JSON.parse(require("fs").readFileSync(modelFile, "utf8")) : board.appModel();
  const result = sync(jsons, originals, model);

  if (flags.has("--json")) {
    console.log(JSON.stringify(result));
  } else {
    for (const d of result.declare) {
      console.log(`mix datumo.gen.event --chapter '${d.chapter}' '${d.spec}' --by '${d.by}'`);
    }
    for (const g of result.gaps) console.log(`gap: ${g}`);
    for (const p of result.problems) console.log(`board: ${p}`);
    for (const t of result.stubs) console.log(`stub: ${t}`);
  }

  if (run && result.declare.length > 0) {
    for (const d of result.declare) {
      execFileSync("mix", ["datumo.gen.event", "--chapter", d.chapter, d.spec, "--by", d.by], { stdio: "inherit" });
    }
    git("add", "-A", "lib");
    const n = result.declare.length;
    git("commit", "-q", "-m", `contract: ${n} event(s) from the board\n\n${result.declare.map((d) => `${d.type} (${d.by})`).join("\n")}`);
    console.log(`contract: ${n} event(s) committed`);
  }
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { sync, shape, moduleName, uncommitted };
