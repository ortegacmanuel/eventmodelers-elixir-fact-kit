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
  // The same read model on another screen: a copy, drawn without its events.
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
  assert.strictEqual(again.scenarios, undefined, "no scenarios on the board, none in the reference");
  assert.deepStrictEqual(loans.reads, ["BookLent"]);
  assert.deepStrictEqual(again.reads, ["BookLent"], "a copy reads what its original reads");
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

test("--include adds the slice being built", () => {
  const model = reference(board(), "--include", "Return book");
  assert.ok(model.chapters[0].slices.some((s) => s.name === "Return book"));
});

test("check-scenarios: one describe per board scenario, and pending only shrinks", () => {
  const root = board();
  fs.writeFileSync(path.join(root, "mix.exs"), "def project, do: [app: :shop]\n");
  const dir = path.join(root, "test", "shop", "slices", "lend_book");
  fs.mkdirSync(dir, { recursive: true });
  const check = () => {
    try {
      execFileSync("node", [path.join(lib, "check-scenarios.cjs")], { cwd: root, stdio: "pipe" });
      return "";
    } catch (e) {
      return e.stderr.toString();
    }
  };

  fs.writeFileSync(path.join(dir, "decider_test.exs"), '  describe "lends a book twice" do\n');
  const out = check();
  assert.match(out, /describe not on the board: lends a book twice/);
  assert.match(out, /scenario without its describe: lends a book/);

  fs.writeFileSync(path.join(root, ".build-kit", "pending.json"), '{"board_scenarios": ["lend_book"]}');
  assert.strictEqual(check(), "");

  fs.writeFileSync(
    path.join(dir, "decider_test.exs"),
    '  describe "lends a book" do\n  describe "an unknown book isn\'t lent" do\n'
  );
  assert.match(check(), /lend_book: pending for board_scenarios, but it complies; take it out/);

  // Scenarios in the model are Datumo's to check: the slice is skipped here.
  fs.writeFileSync(path.join(root, ".build-kit", "pending.json"), '{"board_scenarios": []}');
  fs.writeFileSync(path.join(dir, "decider_test.exs"), '  describe "something else" do\n');
  assert.match(check(), /describe not on the board: something else/);
  const lib_dir = path.join(root, "lib", "shop", "slices", "lend_book");
  fs.mkdirSync(lib_dir, { recursive: true });
  fs.writeFileSync(path.join(lib_dir, "scenarios.ex"), "");
  assert.strictEqual(check(), "");
});
