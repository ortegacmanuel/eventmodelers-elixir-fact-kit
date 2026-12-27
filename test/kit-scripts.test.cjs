// The kit's scripts against a small board on disk: node --test test/
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const lib = path.join(__dirname, "..", "templates", "build-kit", "lib");
const dep = (type, title, elementType) => ({ type, title, elementType });

function board() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kit-"));
  const write = (folder, json) => {
    const dir = path.join(root, ".build-kit", ".slices", "lending", folder);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "slice.json"), JSON.stringify(json));
  };

  write("lend", {
    title: "Lend book", status: "Done", sliceType: "STATE_CHANGE", chapter: "Lending",
    commands: [{ id: "c1", title: "LendBook" }],
    events: [
      { id: "e0", title: "BookAdded", dependencies: [] },
      {
        id: "e1", title: "BookLent", dependencies: [dep("INBOUND", "LendBook", "COMMAND")],
        fields: [
          { name: "bookId", idAttribute: true },
          { name: "memberId", tag: true },
          { name: "loanId" },
        ],
      },
    ],
    specifications: [
      {
        title: "lends a book",
        given: [{ type: "EVENT", title: "BookAdded" }],
        when: [{ type: "COMMAND", title: "LendBook" }],
        then: [{ type: "EVENT", title: "BookLent" }],
      },
      {
        title: "an unknown book isn't lent",
        given: [],
        when: [{ type: "COMMAND", title: "LendBook" }],
        then: [{ type: "SPEC_ERROR", title: "an unknown book isn't lent", description: " book_not_found — the board explains why " }],
      },
    ],
  });
  write("loans", {
    title: "Loans", status: "Done", sliceType: "STATE_VIEW", chapter: "Lending",
    readmodels: [{ id: "r1", title: "Loans", dependencies: [dep("INBOUND", "BookLent", "EVENT")] }],
    specifications: [
      { title: "a lent book is listed", given: [{ type: "EVENT", title: "BookLent" }], when: [], then: [{ type: "READMODEL", title: "Loans" }] },
    ],
  });
  // The same read model on another screen: a copy, drawn without its events,
  // is the step shown again (a repeat).
  write("loans_again", {
    title: "Loans again", status: "Done", sliceType: "STATE_VIEW", chapter: "Lending",
    readmodels: [{ id: "r1", title: "Loans", elementCopy: true, dependencies: [] }],
  });
  write("seed", {
    title: "Seed", status: "Done", sliceType: "AUTOMATION", chapter: "Lending",
    processors: [{ id: "p1", title: "Seeder", dependencies: [] }],
    commands: [{ id: "c2", title: "SeedBooks" }],
    events: [{ id: "e2", title: "BookAdded", dependencies: [dep("INBOUND", "SeedBooks", "COMMAND")], fields: [] }],
  });
  write("planned", { title: "Return book", status: "Planned", sliceType: "STATE_CHANGE", chapter: "Lending" });
  return root;
}

const reference = (root, ...args) => {
  execFileSync("node", [path.join(lib, "datumo-reference.cjs"), ...args], { cwd: root });
  return JSON.parse(fs.readFileSync(path.join(root, ".build-kit", "model.json"), "utf8"));
};

test("datumo-reference writes the built slices in Datumo's format", () => {
  const model = reference(board());
  assert.strictEqual(model.datumo_model, 1);
  const [chapter] = model.chapters;
  assert.strictEqual(chapter.name, "Lending");
  assert.deepStrictEqual(
    chapter.slices.map((s) => s.name),
    ["Lend book", "Loans", "Loans again", "Seed"]
  );

  const [lend, loans, again, seed] = chapter.slices;
  assert.deepStrictEqual(lend, {
    name: "Lend book", type: "state_change", command: { name: "LendBook" },
    produces: [{ name: "BookLent", tags: ["book", "member"] }],
    scenarios: [
      { name: "lends a book", given: ["BookAdded"], when: "LendBook", then: ["BookLent"] },
      { name: "an unknown book isn't lent", given: [], when: "LendBook", error: "book_not_found" },
    ],
  });
  assert.deepStrictEqual(loans.scenarios, [{ name: "a lent book is listed", given: ["BookLent"] }]);
  // Each view step says what it reads itself (Datumo 0.7.99): the copy,
  // drawn without arrows, nothing new.
  assert.deepStrictEqual(again, { name: "Loans again", type: "repeat", repeats: "Loans", step_reads: [] });
  assert.deepStrictEqual(loans.reads, ["BookLent"]);
  assert.deepStrictEqual(loans.step_reads, ["BookLent"]);
  assert.strictEqual(seed.todo, false, "no to-do list drawn: todo :none");
  assert.deepStrictEqual(seed.produces, [{ name: "BookAdded", tags: [] }]);
});

test("an event's description names a tag otherwise than its field: `tag access: token`", () => {
  const root = board();
  const file = path.join(root, ".build-kit", ".slices", "lending", "lend", "slice.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const lent = json.events.find((e) => e.title === "BookLent");
  lent.fields.push({ name: "token" }, { name: "previousToken" });
  lent.description = "A loan.\n\n`tag access: token`\ntag access: previousToken\n";
  fs.writeFileSync(file, JSON.stringify(json));
  const [lend] = reference(root).chapters[0].slices;
  assert.deepStrictEqual(lend.produces, [{ name: "BookLent", tags: ["access", "book", "member"] }]);
});

test("an event drawn into a repeat's view is a read of the original", () => {
  const root = board();
  const dir = path.join(root, ".build-kit", ".slices", "lending", "loans_again");
  const json = JSON.parse(fs.readFileSync(path.join(dir, "slice.json"), "utf8"));
  json.readmodels[0].dependencies = [dep("INBOUND", "BookReturned", "EVENT")];
  fs.writeFileSync(path.join(dir, "slice.json"), JSON.stringify(json));
  const model = reference(root);
  const loans = model.chapters[0].slices.find((s) => s.name === "Loans");
  assert.deepStrictEqual(loans.reads, ["BookLent", "BookReturned"]);
});

test("a copy of another slice's command or view is a repeat, whatever its status; reported when it can't be", () => {
  const root = board();
  const slices = path.join(root, ".build-kit", ".slices", "lending");
  const put = (folder, json) => {
    fs.mkdirSync(path.join(slices, folder), { recursive: true });
    fs.writeFileSync(path.join(slices, folder, "slice.json"), JSON.stringify(json));
  };
  put("lend_from_action", {
    title: "Lend from an action", status: "Informational", sliceType: "STATE_CHANGE", chapter: "Focus",
    commands: [{ id: "c1", title: "LendBook", elementCopy: true }],
    screens: [{ id: "s2", title: "Action", lane: "Member" }],
    specifications: [
      { title: "lends from an action", given: [], when: [{ type: "COMMAND", title: "LendBook" }], then: [{ type: "EVENT", title: "BookLent" }] },
    ],
  });
  put("returns_again", {
    title: "Returns again", status: "Done", sliceType: "STATE_CHANGE", chapter: "Focus",
    commands: [{ id: "c9", title: "ReturnBook", elementCopy: true }],
  });
  put("return", {
    title: "Return book", status: "Informational", sliceType: "STATE_CHANGE", chapter: "Returns",
    commands: [{ id: "c9", title: "ReturnBook" }],
  });
  put("lend_as_staff", {
    title: "Lend as staff", status: "Done", sliceType: "STATE_CHANGE", chapter: "Focus",
    commands: [{ id: "c1", title: "LendBook", elementCopy: true }],
    screens: [{ id: "s3", title: "Desk", lane: "Staff" }],
  });
  put("old_lend", {
    title: "Lend, the old way", status: "Informational", sliceType: "STATE_CHANGE", chapter: "Retired",
    commands: [{ id: "c7", title: "LendOldWay" }],
  });
  put("loans_after_old", {
    title: "Loans after the old way", status: "Informational", sliceType: "STATE_VIEW", chapter: "Retired",
    readmodels: [{ id: "r1", title: "Loans", elementCopy: true }],
  });
  const lend = path.join(slices, "lend", "slice.json");
  const json = JSON.parse(fs.readFileSync(lend, "utf8"));
  json.screens = [{ id: "s1", title: "Lend", lane: "Member" }];
  fs.writeFileSync(lend, JSON.stringify(json));
  fs.writeFileSync(path.join(root, ".build-kit", "access.json"), JSON.stringify({ Member: "member", Staff: "staff" }));

  const run = require("child_process").spawnSync("node", [path.join(lib, "datumo-reference.cjs")], {
    cwd: root, encoding: "utf8",
  });
  assert.match(run.stdout, /3 built slice\(s\), 2 repeat\(s\)/);
  assert.match(run.stderr, /not a repeat: Returns again: repeats "Return book", which isn't built \(Informational\)/);
  assert.match(run.stderr, /not a repeat: Loans after the old way: a copy in a retired chapter/);
  assert.match(run.stderr, /not a repeat: Lend as staff: a copy of "Lend book" in another lane \(staff, not member\)/);

  const model = JSON.parse(fs.readFileSync(path.join(root, ".build-kit", "model.json"), "utf8"));
  const focus = model.chapters.find((c) => c.name === "Focus");
  assert.deepStrictEqual(focus.slices, [{ name: "Lend from an action", type: "repeat", repeats: "Lend book" }]);
  const lendSlice = model.chapters.find((c) => c.name === "Lending").slices.find((s) => s.name === "Lend book");
  assert.deepStrictEqual(lendSlice.scenarios.at(-1), {
    name: "lends from an action", given: [], when: "LendBook", then: ["BookLent"],
  }, "a repeat's scenarios are the original's");

  const { plan } = require(path.join(lib, "gen-slice.cjs"));
  const board_ = require(path.join(lib, "board.cjs"));
  const { jsons, originals } = board_.load(path.join(root, ".build-kit", ".slices"));
  const access = board_.accessTable(path.join(root, ".build-kit", ".slices"));
  const find = (t) => jsons.find((j) => j.title === t);
  assert.deepStrictEqual(plan(find("Lend from an action"), { jsons, originals, access }).calls, [
    ["datumo.gen.repeat", "Lend book", "--as", "Lend from an action", "--chapter", "Focus"],
  ]);
  assert.match(plan(find("Lend as staff"), { jsons, originals, access }).problems[0], /in another lane/);
});

test("a scenario's element with only an id takes its title from that element, or a copy's original", () => {
  const root = board();
  const file = path.join(root, ".build-kit", ".slices", "lending", "lend", "slice.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  // The board writes a scenario's steps as {id, fields}; BookAdded is named by
  // the original a copy here links to.
  json.events[0] = { id: "e0-copy", title: "BookAdded", elementCopy: true, linkedId: "e0-original", dependencies: [] };
  json.specifications.push({
    title: "named by id",
    given: [{ id: "e0-original", title: "", type: "", fields: [] }],
    when: [{ id: "c1", title: "", type: "", fields: [] }],
    then: [{ id: "e1", title: "", type: "", fields: [] }],
  });
  fs.writeFileSync(file, JSON.stringify(json));

  const lend = reference(root).chapters[0].slices.find((s) => s.name === "Lend book");
  assert.deepStrictEqual(lend.scenarios.find((s) => s.name === "named by id"), {
    name: "named by id", given: ["BookAdded"], when: "LendBook", then: ["BookLent"],
  });
});

test("access comes from the screen's actor lane, through the app's table", () => {
  const root = board();
  const file = path.join(root, ".build-kit", ".slices", "lending", "lend", "slice.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  json.screens = [{ id: "s1", title: "Lend", lane: "Member · of the library" }];
  fs.writeFileSync(file, JSON.stringify(json));

  const without = reference(root).chapters[0].slices.find((s) => s.name === "Lend book");
  assert.strictEqual(without.access, undefined, "no table, no access");

  const table = path.join(root, ".build-kit", "access.json");
  fs.writeFileSync(table, JSON.stringify({ "Member · of the library": "member" }));
  const slices = reference(root).chapters[0].slices;
  assert.strictEqual(slices.find((s) => s.name === "Lend book").access, "member");
  assert.strictEqual(slices.find((s) => s.name === "Loans").access, undefined, "no screen, no lane");

  fs.writeFileSync(table, JSON.stringify({}));
  const run = require("child_process").spawnSync("node", [path.join(lib, "datumo-reference.cjs")], {
    cwd: root, encoding: "utf8",
  });
  assert.match(run.stderr, /lane "Member · of the library" isn't in .*access\.json: 1 slice\(s\) without access \(Lend book\)/);
  const lend = JSON.parse(fs.readFileSync(path.join(root, ".build-kit", "model.json"), "utf8"))
    .chapters[0].slices.find((s) => s.name === "Lend book");
  assert.strictEqual(lend.access, undefined, "a lane missing from the table gives no access");
});

test("a person's lane `Bo (Member)` is its role's access and the step's `by` (0.7.105)", () => {
  const root = board();
  const slices = path.join(root, ".build-kit", ".slices", "lending");
  const edit = (dir, f) => {
    const file = path.join(slices, dir, "slice.json");
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    f(json);
    fs.writeFileSync(file, JSON.stringify(json));
  };
  edit("lend", (j) => (j.screens = [{ id: "s1", title: "Lend", lane: "Bo (Member)" }]));
  edit("loans", (j) => (j.screens = [
    { id: "s2", title: "Loans", lane: "Bo (Member)" },
    { id: "s3", title: "Loans", lane: "Ana (Member)" },
  ]));
  edit("loans_again", (j) => (j.screens = [{ id: "s4", title: "Loans", lane: "Ana (Member)" }]));
  edit("seed", (j) => (j.processors[0].lane = "Cy (Member)"));
  fs.writeFileSync(path.join(root, ".build-kit", "access.json"), JSON.stringify({ Member: "member" }));

  const got = Object.fromEntries(reference(root).chapters[0].slices.map((s) => [s.name, s]));
  assert.strictEqual(got["Lend book"].access, "member");
  assert.deepStrictEqual(got["Lend book"].by, ["Bo"]);
  assert.deepStrictEqual(got["Loans"].by, ["Bo", "Ana"], "a view several people share");
  assert.deepStrictEqual(got["Loans again"].by, ["Ana"], "a repeat too");
  assert.deepStrictEqual(got["Seed"].by, ["Cy"], "an automation: its processor's lane");

  // a lane whose label is in the table, parentheses and all, is a role lane
  const access = { table: { "Member (paying)": "member", Member: "member" } };
  assert.strictEqual(kitBoard.personLane("Member (paying)", access), null);
  assert.deepStrictEqual(kitBoard.personLane("Bo (Member)", access), { person: "Bo", role: "Member", access: "member" });
  assert.strictEqual(kitBoard.personLane("Bo (Stranger)", access), null);

  // gen-actors: each access name's people, a --person each, in board order
  const people = kitBoard.boardPeople(kitBoard.load(path.join(root, ".build-kit", ".slices")).jsons, {
    table: { Member: "member" },
  });
  assert.deepStrictEqual(actors.plan({ Member: "member" }, {}, null, people), [
    ["datumo.gen.actor", "member", "Member", "--lane", "Member",
      ...people.get("member").flatMap((p) => ["--person", p])],
  ]);
  assert.deepStrictEqual([...people.get("member")].sort(), ["Ana", "Bo", "Cy"]);
});

test("--include adds the slice being built", () => {
  const model = reference(board(), "--include", "Return book");
  assert.ok(model.chapters[0].slices.some((s) => s.name === "Return book"));
});

// gen-slice: a board slice as the generator calls, against the app's model.
const { plan } = require(path.join(lib, "gen-slice.cjs"));
const kitBoard = require(path.join(lib, "board.cjs"));

function genBoard() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kit-gen-"));
  const dir = path.join(root, ".slices", "lending");
  const write = (folder, json) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.writeFileSync(path.join(dir, folder, "slice.json"), JSON.stringify({ chapter: "Lending", ...json }));
  };
  const out = (type, title, elementType) => ({ type, title, elementType });

  write("lend", {
    title: "Lend book", sliceType: "STATE_CHANGE",
    screens: [{ title: "Desk", lane: "Librarian" }],
    commands: [{
      id: "c1", title: "LendBook",
      fields: [
        { name: "loanId", type: "UUID", generated: true },
        { name: "bookId", type: "UUID" },
        { name: "note", type: "String", optional: true },
        { name: "labels", type: "String", cardinality: "List" },
        { name: "lentAt", type: "DateTime", generated: true },
      ],
    }],
    events: [{
      id: "e1", title: "BookLent", dependencies: [out("INBOUND", "LendBook", "COMMAND")],
      fields: [
        { name: "loanId", type: "UUID" },
        { name: "bookId", type: "UUID", idAttribute: true },
        { name: "lentAt", type: "DateTime" },
      ],
    }],
  });
  write("remind", {
    title: "Send reminder", sliceType: "AUTOMATION",
    processors: [{ id: "p1", title: "Reminder sender", dependencies: [out("INBOUND", "Overdue loans", "READMODEL")] }],
    commands: [{ id: "c2", title: "SendReminder", fields: [{ name: "loanId", type: "UUID" }] }],
    events: [{
      id: "e2", title: "ReminderSent", dependencies: [out("INBOUND", "SendReminder", "COMMAND")],
      fields: [{ name: "loanId", type: "UUID", tag: true }],
    }],
  });
  write("overdue", {
    title: "Overdue loans", sliceType: "STATE_VIEW",
    readmodels: [{
      id: "r1", title: "Overdue loans",
      dependencies: [out("INBOUND", "BookLent", "EVENT"), out("INBOUND", "ReminderSent", "EVENT")],
    }],
  });
  write("odd", {
    title: "Odd", sliceType: "STATE_CHANGE",
    commands: [{ id: "c3", title: "¿?", fields: [{ name: "x", type: "Money" }] }],
    events: [],
  });
  fs.writeFileSync(path.join(root, "access.json"), JSON.stringify({ Librarian: "librarian" }));

  const slicesDir = path.join(root, ".slices");
  const { jsons, originals } = kitBoard.load(slicesDir);
  const ctx = (model) => ({ jsons, originals, access: kitBoard.accessTable(slicesDir), model });
  return { root, jsons, originals, ctx, json: (title) => kitBoard.find(jsons, title) };
}

const appModel = (slices) => ({ chapters: [{ name: "Lending", slices }] });

test("gen-slice: a state change, with types, cardinality, tags, generated, optional and access", () => {
  const b = genBoard();
  const result = plan(b.json("Lend book"), b.ctx(null));
  assert.deepStrictEqual(result.calls, [[
    "datumo.gen.state_change", "Lend book", "--chapter", "Lending",
    "--command",
    "LendBook loan_id:string:generated book_id:string note:string:optional labels:array:string lent_at:utc_datetime:generated",
    "--event", "BookLent loan_id:string book_id:string:tag lent_at:utc_datetime",
    "--access", "librarian",
    "--screen", "Desk",
  ]]);
});

test("gen-slice: with datumo_live, a served slice gets its page; one without access doesn't", () => {
  const b = genBoard();
  const calls = plan(b.json("Lend book"), { ...b.ctx(null), pages: true }).calls;
  assert.deepStrictEqual(calls[calls.length - 1], ["datumo.live.gen.page", "Lend book"]);

  const view = plan(b.json("Overdue loans"), { ...b.ctx(null), pages: true }).calls;
  assert.ok(!view.some((c) => c[0] === "datumo.live.gen.page"));
});

test("gen-slice: a view reads what the model has, produced or in its contract", () => {
  const b = genBoard();
  const contract = {
    chapters: [{
      name: "Lending",
      slices: [{ name: "Lend book", produces: [{ name: "BookLent" }] }],
      events: [{ name: "ReminderSent", module: "App.Slices.SendReminder.ReminderSent" }],
    }],
  };

  const view = plan(b.json("Overdue loans"), b.ctx(contract));
  assert.deepStrictEqual(view.calls, [[
    "datumo.gen.state_view", "Overdue loans", "--chapter", "Lending", "--reads", "BookLent,ReminderSent",
    "--no-screen",
  ]]);

  // Without the app's model, the board as it is.
  assert.deepStrictEqual(plan(b.json("Overdue loans"), b.ctx(null)).calls[0].slice(-2), ["BookLent,ReminderSent", "--no-screen"]);

  // An event the model has neither way is the board's gap, not a wait.
  const lent = appModel([{ name: "Lend book", produces: [{ name: "BookLent" }] }]);
  const gap = plan(b.json("Overdue loans"), b.ctx(lent));
  assert.match(gap.problems[0], /reads ReminderSent, which the model neither produces nor has in its contract/);
});

test("gen-slice: an automation waits for its to-do view, a slice; then takes its event over", () => {
  const b = genBoard();
  const contract = (slices) => ({
    chapters: [{ name: "Lending", slices, events: [{ name: "ReminderSent", module: "App.Slices.SendReminder.ReminderSent" }] }],
  });

  const early = plan(b.json("Send reminder"), b.ctx(contract([{ name: "Lend book", produces: [{ name: "BookLent" }] }])));
  assert.strictEqual(early.problems, undefined);
  assert.match(early.waits.join("\n"), /to-do view "Overdue loans" isn't built yet/);

  const withView = contract([
    { name: "Lend book", produces: [{ name: "BookLent" }] },
    { name: "Overdue loans", reads: ["BookLent", "ReminderSent"] },
  ]);
  assert.deepStrictEqual(plan(b.json("Send reminder"), b.ctx(withView)).calls, [[
    "datumo.gen.automation", "Send reminder", "--chapter", "Lending",
    "--processor", "Reminder sender", "--todo", "Overdue loans",
    "--command", "SendReminder loan_id:string",
    "--event", "ReminderSent loan_id:string:tag",
  ]]);
});

test("gen-slice: what the generators can't say stops it, every reason given", () => {
  const b = genBoard();
  const { problems } = plan(b.json("Odd"), b.ctx(null));
  assert.match(problems.join("\n"), /command "¿\?" makes no module name/);
  assert.match(problems.join("\n"), /the type "Money", which the kit doesn't map/);
  assert.match(problems.join("\n"), /the command produces no event/);

  const built = appModel([{ name: "Lend book", produces: [{ name: "BookLent" }] }]);
  assert.match(plan(b.json("Lend book"), b.ctx(built)).problems[0], /in the model already/);

  const nothing = plan(b.json("Overdue loans"), b.ctx(appModel([])));
  assert.match(nothing.problems[0], /reads BookLent, ReminderSent, which the model neither produces/);
});

// sync-events: the board's events into the model's contract.
const { sync, shape, moduleName } = require(path.join(lib, "sync-events.cjs"));

function syncBoard(statuses) {
  const b = genBoard();
  for (const [title, status] of Object.entries(statuses)) b.json(title).status = status;
  const run = (model) => sync(b.jsons, b.originals, model);
  return { ...b, run };
}

test("sync: every event of a slice in Planned or later, by its producer", () => {
  const b = syncBoard({ "Lend book": "Planned", "Send reminder": "InProgress", "Overdue loans": "Planned", Odd: "Created" });
  const { declare, gaps, problems } = b.run(appModel([]));

  assert.deepStrictEqual(declare, [
    { chapter: "Lending", spec: "BookLent loan_id:string book_id:string:tag lent_at:utc_datetime", by: "Lend book", type: "BookLent", again: false },
    { chapter: "Lending", spec: "ReminderSent loan_id:string:tag", by: "Send reminder", type: "ReminderSent", again: false },
  ]);
  assert.deepStrictEqual(gaps, []);
  // Odd is a draft: its problems aren't the sync's.
  assert.deepStrictEqual(problems, []);
});

test("sync: what the model has is left alone; a changed contract is put again", () => {
  const b = syncBoard({ "Lend book": "Planned", "Send reminder": "Planned", "Overdue loans": "Done" });
  const model = {
    chapters: [{
      name: "Lending",
      slices: [{ name: "Overdue loans", reads: ["BookLent", "ReminderSent"] }],
      events: [
        {
          name: "BookLent", module: "App.Slices.LendBook.BookLent", tags: ["book"],
          fields: [{ name: "loan_id", type: "string" }, { name: "book_id", type: "string" }, { name: "lent_at", type: "utc_datetime" }],
        },
        { name: "ReminderSent", module: "App.Slices.SendReminder.ReminderSent", tags: [], fields: [{ name: "loan_id", type: "string" }] },
      ],
    }],
  };
  const { declare } = b.run(model);
  assert.deepStrictEqual(declare.map((d) => [d.type, d.again]), [["ReminderSent", true]]);

  // Built: its events are the slice's, never the sync's.
  const built = { chapters: [{ name: "Lending", slices: [{ name: "Lend book", produces: [{ name: "BookLent" }] }] }] };
  assert.ok(!b.run(built).declare.some((d) => d.type === "BookLent"));
});

test("sync: an event used whose producer is a draft is a gap, said, not waited on", () => {
  const b = syncBoard({ "Lend book": "Created", "Send reminder": "Planned", "Overdue loans": "Planned" });
  const { declare, gaps } = b.run(appModel([]));
  assert.deepStrictEqual(declare.map((d) => d.type), ["ReminderSent"]);
  assert.deepStrictEqual(gaps, ["Overdue loans: uses BookLent; Lend book produces it and is Created, not Planned yet"]);
});

test("sync: the contract another slice's module has is the board's move, said", () => {
  const b = syncBoard({ "Lend book": "Planned" });
  const model = { chapters: [{ name: "Lending", slices: [], events: [{ name: "BookLent", module: "App.Slices.Other.BookLent" }] }] };
  const { declare, problems } = b.run(model);
  assert.deepStrictEqual(declare, []);
  assert.match(problems[0], /Lend book: the model's contract has BookLent as App.Slices.Other.BookLent/);
});

test("sync: the shape of a spec, and a slice's module name", () => {
  assert.deepStrictEqual(shape("BookAdded book_id:string:tag tags:array:string"), {
    fields: [{ name: "book_id", type: "string" }, { name: "tags", type: "array:string" }],
    tags: ["book"],
  });
  assert.strictEqual(moduleName("Añadir libro · rápido"), "AnadirLibroRapido");
});

test("gen-slice: a readable command title makes the module and stays the command's name", () => {
  const b = genBoard();
  // The board renames the command: its events' links name it the new way.
  const json = JSON.parse(JSON.stringify(b.json("Lend book")).split('"LendBook"').join('"Prestar un libro · ya"'));
  const result = plan(json, b.ctx(null));
  assert.deepStrictEqual(result.problems, undefined);
  const { calls } = result;
  const args = calls[0];
  assert.strictEqual(args[args.indexOf("--command") + 1].split(" ")[0], "PrestarUnLibroYa");
  assert.strictEqual(args[args.indexOf("--command-name") + 1], "Prestar un libro · ya");

  // A module-name title needs no name.
  assert.ok(!plan(b.json("Lend book"), b.ctx(null)).calls[0].includes("--command-name"));
});

test("sync: an Informational slice is the board's record, not the design: its events stay out", () => {
  const b = syncBoard({ "Lend book": "Informational", "Send reminder": "Planned" });
  const { declare, problems } = b.run(appModel([]));
  assert.deepStrictEqual(declare.map((d) => d.type), ["ReminderSent"]);
  assert.deepStrictEqual(problems, []);
});

test("sync: a type the model retired is never put back, and a slice producing it is said", () => {
  const b = syncBoard({ "Lend book": "Planned", "Send reminder": "Planned" });
  const model = { ...appModel([]), retired: [{ type: "BookLent", because: "fields" }] };
  const { declare, problems } = b.run(model);
  assert.deepStrictEqual(declare.map((d) => d.type), ["ReminderSent"]);
  assert.match(problems[0], /Lend book: BookLent is retired in the model/);
});

test("sync: a stub's events can't be seen: said, and a gap says why it may be one", () => {
  const b = syncBoard({ "Lend book": "Planned", "Overdue loans": "Planned" });
  const stub = { id: "s9", title: "Send reminder", status: "Planned", sliceType: "AUTOMATION", contextName: "Lending" };
  const jsons = b.jsons.map((j) => (j.title === "Send reminder" ? stub : j));
  const { gaps, stubs } = sync(jsons, b.originals, appModel([]));
  assert.deepStrictEqual(stubs, ["Send reminder"]);
  assert.match(gaps[0], /Overdue loans: uses ReminderSent; no slice on the board produces it, as far as the slices that aren't stubs say \(Send reminder\)/);
});

test("sync: the CLI's AGENTS.md isn't an uncommitted file, wherever git lists it", () => {
  const { uncommitted } = require(path.join(lib, "sync-events.cjs"));
  assert.deepStrictEqual(uncommitted(" M .build-kit/AGENTS.md\n"), []);
  assert.deepStrictEqual(uncommitted(" M .build-kit/AGENTS.md\n?? stray.txt\n"), ["stray.txt"]);
  assert.deepStrictEqual(uncommitted("?? stray.txt\n M .build-kit/AGENTS.md\n"), ["stray.txt"]);
});

test("gen-slice: the paths a run wrote are the ones listed after it, not before", () => {
  const { changed } = require(path.join(lib, "gen-slice.cjs"));
  const before = " M .build-kit/AGENTS.md\n";
  const after = " M .build-kit/AGENTS.md\n M lib/shop/model.ex\n?? lib/shop/slices/add_book/add_book.ex\n";
  assert.deepStrictEqual(changed(before, after), ["lib/shop/model.ex", "lib/shop/slices/add_book/add_book.ex"]);
  assert.deepStrictEqual(changed("", "R  old.ex -> lib/shop/new.ex\n"), ["lib/shop/new.ex"]);
});

// gen-actors: the lanes' access names as the app's actors.
const actors = require(path.join(lib, "gen-actors.cjs"));

test("gen-actors: an actor per access name, its lanes, its words; the model's only", () => {
  const table = {
    "Exportador · cooperativa": "exportador",
    Visitante: "public",
    "Quien escanea el saco": "public",
    Admin: "admin",
    Sembrador: "system",
    Importador: "importador",
  };
  const model = {
    chapters: [{ name: "C", slices: [{ name: "A", access: "exportador" }, { name: "B", access: "admin" }] }],
  };

  assert.deepStrictEqual(actors.plan(table, { admin: "Administración" }, model), [
    ["datumo.gen.actor", "admin", "Administración", "--lane", "Admin"],
    ["datumo.gen.actor", "exportador", "Exportador · cooperativa", "--lane", "Exportador · cooperativa"],
    ["datumo.gen.actor", "public", "Visitante", "--lane", "Visitante", "--lane", "Quien escanea el saco"],
  ]);

  // Without the app's model, every access name the table has.
  assert.deepStrictEqual(
    actors.plan(table, {}, null).map((c) => c[1]),
    ["exportador", "public", "admin", "importador"]
  );
});

test("gen-slice: a slice whose access isn't a declared actor yet declares it", () => {
  const b = genBoard();
  const declared = { chapters: [], actors: [{ name: "member", label: "Member" }] };
  const result = plan(b.json("Lend book"), { ...b.ctx(declared), words: { librarian: "Librarian" } });
  assert.deepStrictEqual(result.calls.slice(1), [
    ["datumo.gen.actor", "librarian", "Librarian", "--lane", "Librarian"],
  ]);

  // A model without actors, or with this one: only the slice.
  assert.strictEqual(plan(b.json("Lend book"), b.ctx({ chapters: [] })).calls.length, 1);
  const has = { chapters: [], actors: [{ name: "librarian", label: "L" }] };
  assert.strictEqual(plan(b.json("Lend book"), b.ctx(has)).calls.length, 1);
});

test("gen-slice: a step in a person's lane gets --by; their actor is declared with them first (0.7.105)", () => {
  const b = genBoard();
  const json = { ...b.json("Lend book"), screens: [{ title: "Desk", lane: "Bo (Librarian)" }] };
  const jsons = b.jsons.map((j) => (j.title === "Lend book" ? json : j));
  const ctx = (model) => ({ ...b.ctx(model), jsons });

  const [slice] = plan(json, ctx(null)).calls;
  assert.deepStrictEqual(slice.slice(slice.indexOf("--access"), slice.indexOf("--access") + 4), [
    "--access", "librarian", "--by", "Bo",
  ]);

  // the actor without Bo: declared again with the board's people, before
  const declared = { chapters: [], actors: [{ name: "librarian", label: "Librarian", people: [] }] };
  const calls = plan(json, ctx(declared)).calls;
  assert.deepStrictEqual(calls[0], ["datumo.gen.actor", "librarian", "Librarian", "--lane", "Librarian", "--person", "Bo"]);
  assert.strictEqual(calls[1][0], "datumo.gen.state_change");

  // with Bo: only the slice
  const has = { chapters: [], actors: [{ name: "librarian", label: "Librarian", people: ["Bo"] }] };
  assert.strictEqual(plan(json, ctx(has)).calls.length, 1);

  // a model with no actors yet: declared too (the model refuses a `by` no actor has)
  assert.strictEqual(plan(json, ctx({ chapters: [], actors: [] })).calls[0][0], "datumo.gen.actor");
});

// The board's order (board-order.cjs), and where new steps go from it.
const { orderFrom } = require(path.join(lib, "board-order.cjs"));

test("board order: a chapter's slices by column, empty columns and stale borders skipped", () => {
  const { chapters, problems } = orderFrom({
    slices: [
      { id: "a", title: "Return book", chapterId: "ch", chapterTitle: "Lending" },
      { id: "b", title: "Add book", chapterId: "ch", chapterTitle: "Lending" },
      { id: "c", title: "Catalogue", chapterId: "ch", chapterTitle: "Lending" },
      { id: "d", title: "Lost", chapterId: "ch", chapterTitle: "Lending" },
    ],
    borders: [
      { id: "a", meta: { colId: "k4" } },
      { id: "b", meta: { colId: "k1" } },
      { id: "c", meta: { colId: "k2" } },
      { id: "stale", meta: { colId: "k9" } },
    ],
    columns: { ch: [{ id: "k0" }, { id: "k1" }, { id: "k2" }, { id: "k3" }, { id: "k4" }] },
  });
  assert.deepStrictEqual(chapters, { Lending: ["Add book", "Catalogue", "Return book"] });
  assert.deepStrictEqual(problems, ["Lending / Lost: no column on the board"]);
});

test("placement: after the nearest built step before it, else before the nearest after it", () => {
  const order = { Lending: ["Add book", "Catalogue", "Lend book", "Loans", "Return book"] };
  const built = new Set(["Add book", "Return book"]);
  assert.deepStrictEqual(kitBoard.placement(order, "Lending", "Catalogue", built), ["--after", "Add book"]);
  assert.deepStrictEqual(kitBoard.placement(order, "Lending", "Add book", new Set(["Loans"])), ["--before", "Loans"]);
  assert.deepStrictEqual(kitBoard.placement(order, "Lending", "Catalogue", new Set()), []);
  assert.deepStrictEqual(kitBoard.placement(null, "Lending", "Catalogue", built), []);
});

test("gen-slice: with the board's order, a slice and a repeat go next to their built neighbour", () => {
  const b = genBoard();
  const order = { Lending: ["Lend book", "Overdue loans", "Send reminder"] };
  const model = appModel([
    { name: "Lend book", type: "state_change", produces: [{ name: "BookLent" }] },
    { name: "Send reminder", type: "automation", produces: [{ name: "ReminderSent" }] },
  ]);
  const [view] = plan(b.json("Overdue loans"), { ...b.ctx(model), order }).calls;
  assert.deepStrictEqual(view.slice(0, 6), ["datumo.gen.state_view", "Overdue loans", "--chapter", "Lending", "--after", "Lend book"]);

  const [appended] = plan(b.json("Overdue loans"), b.ctx(model)).calls;
  assert.deepStrictEqual(appended.slice(4, 6), ["--reads", "BookLent,ReminderSent"]);
});

test("datumo-reference writes a chapter's slices in board order when order.json is there", () => {
  const root = board();
  fs.writeFileSync(
    path.join(root, ".build-kit", "order.json"),
    JSON.stringify({ chapters: { Lending: ["Seed", "Loans", "Lend book", "Loans again"] } })
  );
  const [chapter] = reference(root).chapters;
  assert.deepStrictEqual(chapter.slices.map((s) => s.name), ["Seed", "Loans", "Lend book", "Loans again"]);
});

test("a view's copy with arrows of its own reads them: gen.story --reads, step_reads", () => {
  const root = board();
  const file = path.join(root, ".build-kit", ".slices", "lending", "loans_again", "slice.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  json.readmodels[0].dependencies = [{ type: "INBOUND", title: "BookAdded", elementType: "EVENT" }];
  fs.writeFileSync(file, JSON.stringify(json));

  const { plan } = require(path.join(lib, "gen-slice.cjs"));
  const board_ = require(path.join(lib, "board.cjs"));
  const { jsons, originals } = board_.load(path.join(root, ".build-kit", ".slices"));
  const again = jsons.find((j) => j.title === "Loans again");
  assert.deepStrictEqual(plan(again, { jsons, originals, access: null }).calls, [
    ["datumo.gen.repeat", "Loans", "--as", "Loans again", "--chapter", "Lending"],
    ["datumo.gen.story", "Loans again", "--reads", "BookAdded"],
  ]);

  const slices = reference(root).chapters[0].slices;
  const loans = slices.find((s) => s.name === "Loans");
  assert.deepStrictEqual(loans.reads, ["BookAdded", "BookLent"], "the view reads its steps' union");
  assert.deepStrictEqual(loans.step_reads, ["BookLent"]);
  assert.deepStrictEqual(slices.find((s) => s.name === "Loans again").step_reads, ["BookAdded"]);
});

test("the first accepting scenario's examples become gen.story values (P14)", () => {
  const { storyCall } = require(path.join(lib, "gen-slice.cjs"));
  const change = {
    title: "Lend book", sliceType: "STATE_CHANGE",
    commands: [{ id: "c1", title: "LendBook" }],
    events: [{ id: "e1", title: "BookLent" }],
    specifications: [
      { title: "refused", given: [], when: [{ type: "COMMAND", title: "LendBook", fields: [] }], then: [{ type: "SPEC_ERROR", title: "x" }] },
      {
        title: "lends", given: [],
        when: [{ id: "c1", title: "", fields: [{ name: "bookId", example: "b1" }, { name: "note", example: "" }] }],
        then: [{ type: "EVENT", title: "BookLent", fields: [{ name: "bookId", example: "b1" }] }],
      },
    ],
  };
  assert.deepStrictEqual(storyCall(change, "STATE_CHANGE"), [
    "datumo.gen.story", "Lend book", "--command", '{"book_id":"b1"}', "--event", 'BookLent={"book_id":"b1"}',
  ]);

  const empty = {
    title: "Nothing due", sliceType: "STATE_VIEW", readmodels: [{ id: "r1", title: "Loans" }],
    specifications: [{ title: "none", given: [], when: [], then: [{ type: "READMODEL", title: "Loans", fields: [] }] }],
  };
  assert.deepStrictEqual(storyCall(empty, "STATE_VIEW"), ["datumo.gen.story", "Nothing due", "--rows", "[]"]);
  assert.strictEqual(storyCall({ title: "Bare", sliceType: "STATE_VIEW" }, "STATE_VIEW"), null);
});

test("gen-slice: the board's screen, in a model that names screens; none in one that doesn't (0.7.102)", () => {
  const b = genBoard();
  const screens = appModel([{ name: "Open", type: "state_change", access: "librarian", screen: "Desk" }]);
  const named = plan(b.json("Lend book"), b.ctx(screens)).calls[0];
  assert.deepStrictEqual(named.slice(-2), ["--screen", "Desk"]);

  // A model whose steps a person sees don't name screens (pack slices don't count).
  const none = appModel([
    { name: "Open", type: "state_change", access: "librarian" },
    { name: "Register", type: "state_change", access: "public", pack: { name: "Auth" } },
  ]);
  const plain = plan(b.json("Lend book"), b.ctx(none)).calls[0];
  assert.ok(!plain.includes("--screen") && !plain.includes("--no-screen"), plain.join(" "));
  assert.ok(kitBoard.screenModel(appModel([{ name: "Seats", type: "state_view" }])), "no access: no page");

  const two = { ...b.json("Lend book"), screens: [{ title: "Desk", lane: "Librarian" }, { title: "Shelf", lane: "Librarian" }] };
  assert.match(plan(two, b.ctx(null)).problems[0], /shows 2 screens \(Desk, Shelf\); a step shows one/);
});

test("screen names: a module, an element's name, a placeholder or a renamed copy get a proposal", () => {
  const jsons = [
    { title: "Lend book", sliceType: "STATE_CHANGE", commands: [{ title: "LendBook" }], screens: [{ id: "s1", title: "LendBook" }] },
    { title: "Loans", sliceType: "STATE_VIEW", screens: [{ id: "s2", title: "UI" }] },
    { title: "Return book", sliceType: "STATE_CHANGE", screens: [{ id: "s3", title: "Desk" }] },
    { title: "Renew loan", sliceType: "STATE_CHANGE", screens: [{ id: "s3", title: "Front desk", elementCopy: true }] },
    { title: "Add book", sliceType: "STATE_CHANGE", screens: [{ id: "s4", title: "Catalogue desk" }] },
    { title: "Send reminder", sliceType: "AUTOMATION", screens: [{ id: "s5", title: "Robot" }] },
  ];
  assert.deepStrictEqual(kitBoard.screenProposals(jsons).map((p) => [p.slice, p.screen, p.proposed]), [
    ["Lend book", "LendBook", "Lend book"],
    ["Loans", "UI", "Loans"],
    ["Renew loan", "Front desk", "Desk"],
  ]);
});

test("datumo-reference: a step's screen once the app's model.ex names screens", () => {
  const root = board();
  const file = path.join(root, ".build-kit", ".slices", "lending", "lend", "slice.json");
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  json.screens = [{ id: "s1", title: "Desk", lane: "Member" }];
  fs.writeFileSync(file, JSON.stringify(json));
  const lend = () => reference(root).chapters[0].slices.find((s) => s.name === "Lend book");

  assert.strictEqual(lend().screen, undefined, "no model.ex naming screens: nothing to compare");
  fs.mkdirSync(path.join(root, "lib", "app"), { recursive: true });
  fs.writeFileSync(path.join(root, "lib", "app", "model.ex"), 'state_change "X" do\n  screen "X"\nend\n');
  assert.strictEqual(lend().screen, "Desk");
});
