# Build kit: Elixir · Phoenix · FACT

Turns slices from an [eventmodelers.ai](https://eventmodelers.ai) board into
Elixir code, using **event sourcing on [`fact`](https://hex.pm/packages/fact)**
— files on disk, no database — and vertical slice architecture.

```
npx @eventmodelers/cli init --stack elixir-fact \
  --git https://github.com/ortegacmanuel/eventmodelers-elixir-fact-kit
```

**Worked example:** [eventmodelers-elixir-fact-library](https://github.com/ortegacmanuel/eventmodelers-elixir-fact-library),
a lending library built with this kit — the board's model, the eight slices the
loop built from it, and the screens written afterwards.

## What it installs

| | |
|---|---|
| `.claude/skills/build-*` | four skills for the domain — state-change, state-view, automation, webhook — and `build-screen` for the screen pass |
| `.claude/skills/build-*/references/` | the deep material: finding tags, materialised projections |
| `.build-kit/CLAUDE.md` | the blueprint — "how we build things here" |
| `.build-kit/LEARNED.md` | the traps this kit has already paid for, read before every slice. `AGENTS.md` is not shipped: the CLI generates it from what the loop learns |
| `.build-kit/lib/*.md` | the ralph loop prompts, and `AGENT.md`: a pointer to where each thing lives, since its old content is now in the prompts, `LEARNED.md` and the generated `AGENTS.md` |
| project root | a real Phoenix app: endpoint, router, layouts, assets, supervision tree — compiles and its tests pass as installed |
| `{:datumo, "~> 0.7.3"}` | the framework, from Hex: [Datumo](https://github.com/ortegacmanuel/datumo). `Decide`, `StateChange`, `StateView`, `Event`, `Command`, `Query`, `Scenario`, `Rules`, `Processor`, `App` |
| `lib/my_app/application.ex` | starts FACT and `Datumo.App`, which runs every automation of the model; the only framework code the app keeps |
| `lib/my_app/model.ex` | the event model in code (`Datumo.Model`): the agent declares each slice in it before building it; empty until the first one |
| `.build-kit/lib/datumo-reference.cjs` | the board as a Datumo reference model (`.build-kit/model.json`): Datumo doesn't know eventmodelers.ai, this kit translates it. `mix datumo.validate` compares the model in code with it |
| `.build-kit/lib/check-scenarios.cjs` | for slices whose scenarios are still tests (built before 0.7.1): their tests are their board scenarios, one `describe` each; what doesn't comply yet is in `.build-kit/pending.json` |
| `.build-kit/lib/scenarios_from_board.exs` | a slice's board scenarios as its `scenarios.ex` (`mix run … "<Slice>" --write`): example values cast to each field's type, modules from the model |
| `test/my_app/model_test.exs` | every slice's scenarios (`scenarios.ex`, `Datumo.Model.Scenarios`) as tests (`Datumo.Model.Test`) |
| `test/my_app/rules_test.exs` | the architecture rules (`Datumo.Rules`): slice isolation, the slice contract, scenario tests are the board's, events match the board, a hand-written processor's queue exposes `pending/0`, no persistence, the model in code matches the board |
| `config :my_app, Datumo.Rules` | the project's declared domain modules, and what doesn't comply with a rule yet |
| `docs/screens/` | a worked example of a screen brief |

The shared skills — `connect`, `learn-eventmodelers-api`, `update-slice-status`,
`request-feedback` — come from the CLI itself.

**A framework on Hex and 1,750 lines of instructions.** The framework is what
runs; the instructions are what makes an agent produce the same shape every time.
This kit is written for Datumo 0.7; the skills say so, and Datumo's
[CHANGELOG](https://github.com/ortegacmanuel/datumo/blob/main/CHANGELOG.md)
says what each version changes in a slice.

## Phoenix + fact + what, exactly

`fact` is an event store. It gives you two things: **append** and **read**, plus
indices by type and by tag. It does *not* tell you how a command decides, what
happens when two writes race, how a read model gets built, how a domain struct
becomes storable, or where any of it lives.

Datumo is that gap:

| module | what it solves |
|---|---|
| `Datumo.Decide` | **the whole write path**: read → fold → decide → append. Optimistic concurrency (DCB), retry on conflict, and a wait until the write is visible to a subsequent read |
| `Datumo.Reader` | **the read path**: uses `fact`'s indices instead of scanning the ledger. Measured: 235 ms → 0.07 ms over 20,000 events |
| `Datumo.StateChange` | the contract for a write slice: `query`, `append_condition`, `initial_state`, `apply_event`, `execute`, and optionally `next_query` to follow a reference read in the first pass |
| `Datumo.StateView` | the contract for a read slice: `query`, `initial_state`, `apply_event`, and optionally `next_query` and `project` (shape the folded state for the screen) |
| `Datumo.Event` | protocol: domain struct → `fact` map (`type`, `data`, **`tags`**), declared with `@derive` on the struct |
| `Datumo.Command` | `use Datumo.Command`: an `embedded_schema` with `new/2` and `changeset/2`, required fields unless the board says optional |
| `Datumo.Rules` | the architecture rules, run from one test file and configured in `config/` |

**What you don't get, and that's half the point:** no database, no migrations,
no Ecto schemas, no `Repo`, no projection tables. **Read models are folded on
the fly** every time you ask. A read slice is two files and zero SQL.

Without the framework each slice would call `Fact.append` and `Fact.read` its own
way. With it there is *one* write path and *one* read path, so every slice looks
the same — which is the precondition for an agent generating them unattended.

## Before installing

**Nothing.** Install into an empty directory and you get a Phoenix project that
compiles and whose `mix precommit` passes: endpoint, router, layouts, assets
with esbuild and Tailwind, and the FACT framework already in the supervision
tree. One `sed` to rename the namespace and you're building slices.

**Already have a project? Don't run `init`.** It copies `templates/root/` over
your files before it prompts about anything — the one question it asks is about
`.build-kit/`, by which point `mix.exs` and `config/` are already gone. Install
into an empty directory, copy across `.build-kit/`, the `build-*` skills and
`docs/screens/`, and run `mix igniter.install datumo` in your project for the
rest (`INSTALL.md`, step 2).

**And `--hooks` now installs something.** `.githooks/pre-commit` runs the slice
commit-scope guard: a commit that touches two slices, or that changes the
framework while building a slice, is refused. `--no-verify` gets past it, on
purpose.

**On OTP 27, assets need a hand.** GitHub's release CDN serves a certificate OTP
rejects with `key_usage_mismatch`, so `mix tailwind.install` fails —
`./scripts/ensure-asset-binaries.sh` pulls the same binaries with `curl`. It
surfaces as a runtime error on the first page load, with the server already up,
so it doesn't read like a build problem.

**Keep the path short.** FACT takes its lock through a Unix domain socket, and
those cap at ~104 characters. A deep project path fails at boot with a
`Fact.Database … :einval` that says nothing about the real cause.

**Don't test on a copy of a store.** A FACT store records its absolute path
when it's created, inside its first event, so a copy opened from another folder
reads and writes the **original**. Restore a backup at the same path; to
experiment, create a new store.

`--no-ecto` on purpose: the domain has no database. If you need Ecto for
something else — forms via `phoenix_ecto`, a throwaway mirror of an external
system — add it later, but **keep it out of the domain**.

## After installing

One step: rename the namespace. It ships as `MyApp` / `my_app` because the CLI
copies files without templating, so it's a one-line `sed` — `INSTALL.md`, which
the kit drops in your project root, has it ready.

```bash
mix setup && mix precommit
```

## The four slice shapes

| `slice.json` has | skill | files |
|---|---|---|
| `commands` / `events` | `build-state-change` | command, event, `decider`, `context` |
| `readmodels` / `queries` | `build-state-view` | `read_model`, `context` |
| non-empty `processors` | `build-automation` | command, event, `decider` + `processor` (no `context`) |
| an inbound external event | `build-webhook` | those four + controller and plug |

**An automation reads a TODO list, it doesn't react to an event.** That is
Event Modeling's automation pattern, and what the board draws: events open and
close items on a read model, the `READMODEL → AUTOMATION` edge feeds the
processor, the processor issues the command. Here the model names that read
model (`todo`) and `Datumo.Processor` works its rows: it wakes when an event
the view reads is appended, and on a slow sweep, and the slice only writes
`work(row)` → command. Most other build kits subscribe the processor to a
trigger event instead, and rebuild whatever list they need inside it.

## Three ideas, one slice

The kit puts three well-known ideas together. They aren't the same thing — each
answers a different question:

| | the question it answers | where it comes from |
|---|---|---|
| **[Decider](https://thinkbeforecoding.com/post/2021/12/17/functional-event-sourcing-decider)** | What shape does the pure write logic have? An initial state, *evolve* (folds one event into the state) and *decide* (command + state → new events, or a rejection). | Jérémie Chassaing, 2021 |
| **[Functional core, imperative shell](https://www.destroyallsoftware.com/talks/boundaries)** | Where do the side effects live? The decisions are pure; the clock, ids, the store and retries sit in a thin shell around them. | Gary Bernhardt, 2012 ("Boundaries") |
| **[Vertical slice](https://www.jimmybogard.com/vertical-slice-architecture/)** | How is the code grouped? By feature, from the screen down to storage, not by technical layer. | Jimmy Bogard; in Event Modeling, one slice = one command, read model or automation on the board |

They fit together without overlapping: the slice is the folder; inside it, the
pure part is the functional core; in a write slice that core has the Decider's
shape; and the shell runs it.

| file | which idea | what it is |
|---|---|---|
| `slices/<slice>/` | vertical slice | one board slice, everything in one folder |
| `decider.ex` (write) | functional core, Decider shape | `initial_state` = initial state, `apply_event` = *evolve*, `execute` = *decide* — plus three DCB callbacks the classic Decider doesn't have: `query` (what to read), `append_condition` and `next_query` |
| `read_model.ex` (read) | functional core | a fold (`initial_state` + `apply_event`) plus `project` — the read-side twin: *evolve* with no *decide* |
| `context.ex` | imperative shell (the slice's part) | the clock, generated ids, error handling |
| `Datumo.Decide` / `Datumo.StateView` | imperative shell (shared) | reading the store, the fold loop, the append, retries, the visibility wait |
| `processor.ex` | imperative shell | the external system: `work(row)` → command. The loop is `Datumo.Processor`'s |

That's why the pure module is named for its role, not its layer: the call says
what happens — `Datumo.Decide.execute(db, Decider, cmd)`,
`Datumo.StateView.read(db, ReadModel, args)`.

## Screens: a second pass

`slice.json` carries a screen as metadata and prose — **not as a design**. The
rendered HTML from the board never travels in the payload; the mockup stays on
the screen node, and the screen pass reads it from there.

**First pass** (a `Planned` slice): the agent builds the domain and writes a
**screen brief** at `docs/screens/<slice>.md` — the contract for whoever builds
the view: how it reads, what it sends back and the error atoms, where it lives,
what follows the interaction, and **"What the domain does NOT give you"**. With
handover off, that's where it stops (`Done`). With **handover on** it records
the slice as `Waiting` instead.

**Second pass** (a `Waiting` slice): the agent leaves the domain alone, builds
the LiveView with the `build-screen` skill — brief, slice, mockup, and the
project's visual language (its `learn-styleguide` skill if it has one,
otherwise `core_components.ex` and the existing LiveViews) — has a fresh
reviewer check it, commits `feat: <slice> · screen` and records `Done`. The
browser check stays a human's QA.

To use it, turn handover on and run two loops — at the same time (each gets
its own agent; mind your plan's agent limit) or one after the other:

```bash
npx @eventmodelers/cli config --handover on        # or "handover": true in .eventmodelers/config.json
npx @eventmodelers/cli run                          # Planned → domain + brief → Waiting
npx @eventmodelers/cli run --status-trigger Waiting # Waiting → screen → Done
```

The kit doesn't use the CLI's `ui-contract` skill: it assumes an HTTP endpoint,
and here the brief is the handover.

## What this kit does NOT do

**Example slices in your project.** Some kits ship a sample slice to imitate
and delete. This one doesn't, on purpose: every slice's code here traces back to
a slice on the board, and the rules fail on events and tests the board doesn't
have — an example without a board would be exactly that. The model the agent
imitates is the skill for the slice's type: each `build-*` skill carries the
code of its shape. To see real slices, see the worked example above.
The scaffold itself is checked on every push (`.github/workflows/scaffold.yml`):
it compiles with warnings as errors, is formatted, and its rules pass.

## Concurrent writes: the append condition holds from FACT 0.4.2

`Datumo.Decide` appends with a DCB condition: *fail if anything matching my query
was written after the position I read*. FACT checks that condition against its
**index files**, which it updates asynchronously. Up to FACT 0.4.1, a second
conflicting write arriving within about a millisecond of the first could slip
through: the index didn't show the first one yet, and both were accepted,
silently. Measured: two conflicting writes back to back, both accepted 20 times
out of 20.

FACT 0.4.2 fixes it ([evntd/fact#82](https://github.com/evntd/fact/pull/82)):
before checking a condition, the writer waits until every index has caught up
with the ledger. With 10 simultaneous loans of the same book, the
[worked example](https://github.com/ortegacmanuel/eventmodelers-elixir-fact-library)
now lends it exactly once, every time. That is why the kit requires
`~> 0.4.2`.

What it means for you:

- **A new error, retried for you.** If the indices don't catch up within half
  the append's timeout, `Fact.append` returns `{:error, :index_timeout}` and
  writes nothing. Datumo retries it like a conflict.
- **Writes wait for the indices.** Unnoticeable at human pace. Under 1,000
  events/s of other writes, a guarded append went from ~110 to ~150 ms (median).
- **The wait after each write stays.** The fix makes the check see every
  earlier write; it doesn't make the new event readable the moment
  `Fact.append` returns. Datumo still waits for that.

## Three rules `slice.json` doesn't tell you

They live in `.build-kit/CLAUDE.md` and they are the reason this kit exists. You
can't derive them by reading other build kits — they came from building a slice
by hand and hitting them:

1. **Tags come from `idAttribute: true`.** `slice.json` ships `tags: []` on every
   element: they aren't empty, they're **underived**. And tags are the query keys
   for the entire system — a made-up tag doesn't fail, it silently stops finding
   events downstream. The scenario tests catch it: `Datumo.Scenario` stores the
   `given` with the production tags and reads it back through the slice's own
   query, so a query that misses an event fails the test and names the event.
2. **Generated fields travel on the command.** A `derived:append instant` looks
   like it's produced at write time; doing that inside the `Decider` breaks purity and
   leaves the decision impossible to test without a clock.
3. **Validation doesn't get split** between `Decider` and `Context`. The board's
   `SPEC_ERROR` scenarios run through `Datumo.Scenario` against the `Decider`, which
   never goes through `Context`.

## Loop quirks worth knowing

Not bugs in this kit — behaviour of the ralph loop that will bite you:

- **The loop owns the slice's status.** Since CLI 2.0 it claims the slice
  before the build and pushes the outcome after; the agent only records it,
  with `eventmodelers slice-status`. The prompts in `.build-kit/lib/` say so —
  a kit whose prompts still have the agent set statuses itself pays an extra
  turn per slice. They were checked against **@eventmodelers/cli 2.0.64**; if
  the CLI's release notes list a breaking change for kits, check them again.
- **A `slice.json` of ~230 bytes is a stub** from the summary endpoint: no
  `fields`, no `events`, no `specifications`, no board comments. The loop
  fetches the full slice before each build, and Step 0 of `CLAUDE.md` still
  checks, because a stub builds nothing and fails silently.
- **An idle loop may not notice a slice you mark `Planned`** if the realtime
  event doesn't arrive. Refreshing the local index unblocks it.
- **Planned slices are built in no particular order.** The loop takes the
  first Planned slice in the order the server returns them, which is neither
  the board's columns nor the dependencies, and changes over time. An
  automation can come before its TODO queue: the model's `todo` must name a
  built view, so `/build-automation` builds the queue's slice first.
- **An automation's external system must be written on the board.** Name it in
  the AUTOMATION's description (a real API, or a fake that only logs). Without
  it, the processor records the fact and sends nothing.
- **The canonical folder name keeps accents and `·`**: it's `title` with spaces
  removed, lowercased. Normalising to ASCII creates a parallel folder the loop
  never looks at.

## Provenance

Derived from building the first chapter of [NAMU](https://namupartner.com) — EUDR
traceability for Venezuelan cocoa and coffee — slice by slice.

The kit was validated by using it: five real defects surfaced from running it,
none from reading it. All five are closed, in the blueprint or in the skills.

## License

MIT — see [LICENSE](LICENSE).

The loop prompts in `templates/build-kit/lib/` are adapted from the `blank`
stack template of [@eventmodelers/cli](https://www.npmjs.com/package/@eventmodelers/cli)
2.0.64, © Martin Dilger, and stay under the CLI's own licence (CC BY-NC 4.0).
