# Blueprint: Elixir + Phoenix + FACT (event sourcing, no database)

This is "how we build things here". Not a style guide: it's the contract that
lets an agent implement a slice without anyone having to review where each file
goes or what each thing is called.

Domain events live in `lib/my_app/slices/<slice>/`, one per file. The framework
is [Datumo](https://hexdocs.pm/datumo) (`{:datumo, "~> 0.7.1"}`; this blueprint is
written for 0.7.1). Its source is in `deps/datumo/lib/datumo/` — read it before
your first slice: `decide.ex`, `reader.ex`, `state_change.ex`, `state_view.ex`,
`event.ex`, `command.ex`, `scenario.ex`, `model.ex`, `model/scenarios.ex`.

## File constraints

- **Strict path:** work inside `lib/my_app/slices/<slice>/*` and
  `test/my_app/slices/<slice>/*` (only `@moduletag :extra` tests), plus the
  slice's block in `lib/my_app/model.ex`. Nothing else, unless the skill you're running
  says so explicitly.
- **One slice, one folder.** Never files from two slices mixed together.
- **`config :my_app, Datumo.Rules` is the project's, not the loop's.** Never add
  a slice to `pending:`, a module to `domain:` or a rule to `off:` to get past a
  failing rule: fix the slice. Taking an entry *out* of `pending:` once the
  slice complies is expected (the rule fails until you do).
- **`lib/my_app/model.ex` is written slice by slice**: you declare the slice
  you're building (step 3 below) and touch no other slice's entry.
- **Don't touch `deps/datumo/` (the framework), `lib/my_app/application.ex`**
  or `lib/my_app_web/` unless asked. This kit doesn't build screens — see below.

## Standards

- **Language:** Elixir. **Framework:** Phoenix 1.8+. **Store:** `fact` 0.4.2,
  files, no database.
- **Domain names follow the board.** If the model is written in another
  language, keep it: slice titles, event names and field names come from
  `slice.json` and are the shared vocabulary with the people who modelled it.
  The framework modules keep their English names.
- **Ecto for commands, never for storage.** A command is an `embedded_schema`
  validated by an `Ecto.Changeset` (rule 3 below). No `ecto_sql`, no `Repo`, no
  `schema "..."`, no migrations: the store is `fact` and read models are
  folded. `decider.ex`, `read_model.ex` and events never touch Ecto. Identifiers:
  `Ecto.UUID.generate/0`, called in the command's `generated/1` (rule 2).
- **No prose in slices.** The board is the documentation: everyone reads the
  model, and the code is generated from it. No `@moduledoc`, no `@doc`, no
  comment that restates a field, a rule or a scenario. A comment is one line,
  and only for what the board doesn't carry: an assumption you made, where a
  constant comes from, a quirk of an external system.
- **HTTP:** `Req`. Never `httpoison`, `tesla` or `httpc`.
- **Never nest modules in one file**: it causes cyclic dependency errors.

## Architecture rules

- **The event model is code.** `lib/my_app/model.ex` (`use Datumo.Model`)
  declares every built slice in the board's words: a `state_change` with its
  command, decider and events, a `state_view` with its read model and the
  events it reads, an `automation` with its processor and to-do list. It's
  checked when it compiles (a decider that isn't a `Datumo.StateChange`, an
  event a view reads that no slice produces…). Datumo doesn't know this board:
  this kit translates it. `node .build-kit/lib/datumo-reference.cjs` writes
  the board's built slices as a Datumo **reference model**
  (`.build-kit/model.json`), and `mix datumo.validate` (and the
  `:reference_model` rule) compare the model in code with it: same slices,
  same names, same event tags. That's why the names below matter.

- **The model is the entry point** (Datumo 0.7.9). When `model.ex` names a
  `store:` and an `identity:`, everything outside the slices — a LiveView, a
  controller, a script — calls `MyApp.Model.execute("<slice title>", params,
  actor)` or `MyApp.Model.read("<slice title>", args, actor)`, and slices have
  **no `context.ex`**. Each `state_change` and `state_view` with a screen
  declares `access :<name>`: the name is the one `.build-kit/access.json`
  gives the lane its screen sits in, and `datumo-reference.cjs` puts it in the
  reference model, so `mix datumo.validate` catches a mismatch. A lane missing
  from that table is the project's decision: `request-feedback`. A slice
  without a screen gets no `access` and can't be called from outside. A model
  without `identity:` keeps the older shape: one `context.ex` per slice (see
  "Slice shape").

- **A slice's pure module is named for its role.** A write slice has a
  `Decider` (`decider.ex`): it decides whether a command becomes events. A read
  slice has a `ReadModel` (`read_model.ex`): it folds the events into what a
  screen or an automation reads. So the call says what happens —
  `Decide.execute(db, Decider, cmd)`, `StateView.read(db, ReadModel, args)`.
- **All invariants live in the `Decider`, which is pure.** No side effects, no
  network, no store access. `execute/2` returns `{:ok, [events]}` or
  `{:error, atom}`. The `ReadModel` is just as pure.
- **`decider.ex` and `read_model.ex` are the contract and nothing else.** A
  `Decider`: `query`, `initial_state`, `apply_event`, `execute`, and when needed
  `next_query` and an overridden `append_condition`. A `ReadModel`: `query`,
  `initial_state`, `apply_event`, and when needed `next_query` and `project`.
  No other `def` or `defp`; the `:slice_contract` rule (`Datumo.Rules`) enforces it.
- **Every read model goes through `Datumo.StateView.read/3`**: the model's
  `read/3` calls it (or, without `identity:`, a one-line `context.ex`). A view
  that shows only the caller's rows declares `scope(actor)` in its read model:
  the args it returns override the caller's.
- **Every write goes through `Datumo.Decide.execute/4`.** Never call
  `Fact.append` directly: `Decide` is what retries on concurrency conflicts and
  what waits until the write is visible.
- **Every read goes through `Datumo.Reader.read/2`**, not `Fact.read` directly:
  it picks an index instead of scanning the ledger.
- **A slice names only itself, the framework and the declared domain
  modules.** Slices share only the events — their type and fields as on the
  board — read as raw maps (`%{"event_type" => ..., "event_data" => ...}`),
  never another slice's struct. No view calls another view; no module outside
  `slices/` folds events for several slices: each slice folds its own.
  - **An automation's `processor.ex`** (`use Datumo.Processor`) names only its
    own slice's command: `work(row)` returns it and Datumo decides it with the
    model's decider. Its queue comes from the model's `todo`, never from a
    `Context`. If it must consult another view, it calls
    `MyApp.Model.read(view, args, :system)` (or that view's `Context`) —
    never a `Decider`, a `ReadModel` or a struct — and what it
    reads that way is not in the command's append condition, so any rule that
    matters is checked again in that command's `execute/2`.
  - **Declared domain modules** are shared knowledge that folds no events: a
    catalogue, a version, a calendar rule. They are pure (no store, no clock)
    and listed under `domain:` in `config :my_app, Datumo.Rules`. Declaring one
    is the project's decision, never the loop's: if you need one, `request-feedback`.

  The `:slice_isolation` rule (`Datumo.Rules`, run by
  `test/my_app/rules_test.exs`) enforces all of it.
- **Pure `append` by default.** Re-evaluating must be free; the last event in
  log order wins.

## Which tests get written

- **The board's scenarios, and nothing else — in the model, not in tests.**
  Each slice's `lib/my_app/slices/<slice>/scenarios.ex` (`use
  Datumo.Model.Scenarios`), linked from its block in the model (`scenarios
  Slices.<Slice>.Scenarios`), has one `scenario` per board scenario, titled
  exactly as on the board:
  - a write slice: `given events` / `decide cmd` / `expect then` — the events,
    or `{:error, :<reason>}` for a `SPEC_ERROR`;
  - a read slice: `given events` / `read args` / `expect then`.

  `test/my_app/model_test.exs` (`use Datumo.Model.Test`) runs every scenario
  through `Datumo.Scenario` (`deps/datumo/lib/datumo/scenario.ex`): the
  `given` is stored with the production tags and read through the slice's own
  `query/1` and `next_query/1`, so a wrong query fails the scenario. The model
  checks each scenario when it compiles, and `mix datumo.validate` compares
  them with the board (title, `given`, command, `then`, error). No helper
  functions, never a hand-folded state.

  Slices built before 0.7.1 may still have `decider_test.exs` /
  `read_model_test.exs` with one `describe` per scenario; `node
  .build-kit/lib/check-scenarios.cjs` checks those (what doesn't comply yet is
  in `.build-kit/pending.json`, and the list only shrinks). A slice moved to
  `scenarios.ex` loses its scenario test files.
- **Never tests of screens, controllers or plugs** (`test/my_app_web/`): they
  aren't written and aren't rebuilt.
- Anything that is not one of those — the mapping of an external response, a
  TODO queue, an adapter — carries `@moduletag :extra`. The default suite
  excludes it; run it with `mix test --include extra`.
- The test `fact` store is emptied at the start of every `mix test`
  (`datumo.reset`). The whole suite takes seconds: there is no reason to skip it.

## Building a slice

**Always use the matching skill. Never implement a slice by hand.**
**Every field, event name, command name and business rule comes EXCLUSIVELY from
`slice.json`.** Don't invent anything that isn't there.

0. **Check the `slice.json` is complete before anything else.** The run loop
   fetches the full slice before your turn, but the slice list it refreshes
   comes from a **summary** endpoint: six fields (`id`, `title`, `status`,
   `sliceType`, `contextId`, `contextName`), **no `fields`, no `events`, no
   `specifications`**. A ~230-byte file is that stub and you cannot build from
   it. If it is one, refresh with the CLI:

   ```
   npx @eventmodelers/cli fetch --context <context>
   ```

   It writes the full definition, with the board comments the skills read as
   hints, into the same `.build-kit/.slices/` and the same folder names.

1. Read `.build-kit/.slices/<context>/<slice>/slice.json`.
2. **Declare the slice in the model first.** In `lib/my_app/model.ex`, in its
   chapter, in the board's words: a `state_change` (command, decider,
   `produces`), a `state_view` (read model, `reads`) or an `automation`
   (processor, `todo` — `todo :none` when the board draws no to-do list —
   command, decider, `produces`), and `scenarios Slices.<Slice>.Scenarios`.
   Module names follow the blueprint below. It won't compile until the slice's
   modules exist: it's the spec you build to.
3. Work out the shape and call the skill:
   - `sliceType == "TRANSLATION"` → read `description` and `notes`; default to
     `/build-automation`. In this stack translation happens **inline** inside
     the processor, never as a separate slice.
   - **an inbound external event** (the outside system starts it: a confirmation
     that arrives, a result another service returns later) → `/build-webhook`.
     The `description` says so; if you're torn between this and an automation,
     the question is **who starts**.
   - non-empty `processors` → `/build-automation`
   - non-empty `readmodels` or `queries` → `/build-state-view`
   - default (has `commands` / `events`) → `/build-state-change`
4. Follow the whole skill. Don't deviate.
5. **Verify against `slice.json`**: every command field, every event field and
   every specification must appear in the code. If it isn't in `slice.json` it
   must not be in the code — with **one exception**, generated fields, below.
6. **The scenarios from the board.** Once the slice's command, events and read
   model compile, write its `scenarios.ex` from the board:

   ```
   mix run .build-kit/lib/scenarios_from_board.exs "<Slice Name>" --write
   ```

   One `scenario` per specification, with the board's example values cast to
   each field's type (the command's Ecto schema, else the board's type). Read
   what it says on stderr: a field the struct doesn't have is a naming slip in
   the code or on the board. A view's rows keep dates as strings; if the read
   model returns a `Date`, fix that value by hand. Never change a value or a
   title to make a scenario pass: a scenario that fails is the slice not doing
   what the board says.
7. **Check the model against the board.** Refresh the reference and compare:

   ```
   node .build-kit/lib/datumo-reference.cjs --include "<Slice Name>" && mix datumo.validate
   node .build-kit/lib/check-scenarios.cjs
   ```

   (`--include`: the board doesn't have the slice as `Done` yet.) The slice
   you're building must not appear in either output. If it does,
   the model or the code is off the board (a name, an event, a read, a tag):
   fix it; never add it to `pending:` or `.build-kit/pending.json`.
8. `mix precommit` (compiles with `--warnings-as-errors`, formats, runs tests).
   Then the slice's own tests.
9. If it passes, two commits — the slice, then the model (the commit hook
   keeps `lib/my_app/*.ex` out of slice commits):
   `git commit -m "feat: <Slice Name>"` with the slice's folders, then
   `git commit -m "model: <Slice Name>"` with `lib/my_app/model.ex`. Set the
   status `Done`.

## Three rules `slice.json` doesn't tell you

They came from building the first slice **by hand**, before this kit existed.
Without them an agent produces code that compiles and is wrong. The examples are
from that slice; the rules are general.

### 1. Tags come from `idAttribute: true` and `tag: true`

`slice.json` ships `tags: []` on every element. **Tags aren't empty, they're
underived.** The rule is mechanical:

> Every event field — or subfield — with `idAttribute: true` or `tag: true`
> produces a tag `<name without the Id suffix, in snake_case>:<value>`. A tag
> that doesn't come from the board is invented.

**The event carries all of them; a query picks one.** An event says everything
it is about — `ComprobacionSolicitada` writes both `comprobacion:` and
`sesion:` — while a query names the single tag that scopes it: the write side
picks the one that is its consistency boundary, and each read model picks the
one its view is about. That's how two views fold the same events and answer
different questions.

The consequence worth remembering: **a query can only scope by a tag its events
actually carry.** Scope by one nothing writes and the query finds nothing, in
silence.

`checkId` and `sessionId` → `["check:#{e.check_id}", "session:#{e.session_id}"]`.

This matters more than anything else here: **tags are the query keys of the
whole system**. `query/1`, the read models and the TODO queues all ask by them.
A made-up tag doesn't fail — it silently stops finding events downstream.

If an event has no `idAttribute: true` and no `tag: true` at all, **stop and invoke
`request-feedback`**: an event with no tags can't be queried.

### 2. Generated fields travel on the command

`slice.json` marks fields `generated: true` or with `mapping: "derived:..."`. A
`derived:append instant` on the event looks like it's produced at write time —
**don't do that in the `Decider`**. It is pure, and a `DateTime.utc_now()` inside
`execute/2` makes the decision impossible to test without a clock.

> Identifiers and timestamps are generated by the command and travel on the
> command struct: `use Datumo.Command, generated: [:loan_id, :lent_at]` lists
> the fields `generated: true` on the board, and the command's
> `generated(actor)` fills them. The model's entry point drops them from the
> caller's params, so a form or a request can never set them. A field that
> says who is acting (a member id, an exporter id) is generated too, from the
> actor; whether that actor may act on *this* record is the decider's rule,
> with its scenarios.

This is the only authorised deviation from "if it isn't in `slice.json`, it
isn't in the code".

### 3. Shape is the command's job; `decider.ex` holds the domain

The modeling rule this kit builds against, from Nebulit's modeling kit
(`eventmodeling-elaborating-scenarios`, 2026-10-07):

> **Scenarios specify business rules, not technical guarantees.** Every rejection must name a rule a domain expert would recognise and could argue about ("a closed day takes no new todos"). Do not write scenarios for: duplicate or colliding ids, retries/idempotency of the same request, missing or malformed required fields, type/format checks, or infrastructure failures — the implementation handles those and they say nothing about the domain. Rules the brief states explicitly (e.g. "adding on a closed day is rejected") are the core of the coverage and must all be present.

So the board's `SPEC_ERROR` scenarios are **domain rules**, and the shape of a
command is not on the board as scenarios — it is in the command's
`fields[]`. The build splits along the same line:

- **Shape → the command.** A command is `use Datumo.Command` plus an
  `embedded_schema` with the board's fields: every field is required unless
  it's `optional: true` on the board. `<Command>.new/2` returns `{:ok, cmd}` or
  `{:error, %Ecto.Changeset{}}`. A closed list or a format stated in the
  field's `description` → `validate_inclusion` / `validate_format`. Nothing
  else, and no messages: the error is a key, the screen picks the words.
- **Domain → `decider.ex`.** `execute/2` assumes a well-formed command and holds
  only the rules a domain expert would state: the `SPEC_ERROR` scenarios. A
  rule needing no history is still domain if it relates fields to each other
  or to a reference the business or a regulation sets ("the EORI prefix must be
  the declared country's").
- **The command is built before `Decide`** (by the model's `execute/3`, or
  `context.ex`). An ill-formed command
  never reads the store. The form shows the changeset's errors on each field
  (`to_form/1`); domain atoms are translated by the screen, as before.
- **Tie-break:** if the rule's wording would change when the screen or the API
  changed, it is shape.
- **An older board may still carry shape scenarios.** Don't build them as
  domain rules: invoke `request-feedback` to have them removed from the board.

## Screens: not in the first pass

`slice.json` carries the screen as metadata — `title`, `fields`, `dependencies`
and the prose in `description` — but **not as a design**. Whatever HTML lives on
the board never travels in the payload.

If the slice has `screens`: **build the domain, write the screen brief, stop.**
Don't invent an interface. With handover on, the slice is recorded `Waiting`
and comes back for a second pass, which builds the screen from the brief with
the `build-screen` skill and a fresh reviewer (`backend-prompt.md`, «The screen
pass»).

### The screen brief

This is step 12's `ui-prompt.md`. Here it's `docs/screens/<slice-in-kebab>.md`,
it's **version controlled** — unlike `.build-kit/`, which is regenerated — and
it's the contract between the domain and whoever builds the view.

**Worked example:** `docs/screens/EXAMPLE-check-a-plot.md`, which the kit leaves
in the project. It's a real brief from another system, so you can see how much
detail is worth writing. Delete it once you have your own.

It is not a design or a proposal. It's **what's available and what isn't**, so
whoever builds the view doesn't have to read the whole slice or make things up.

> **Link the mockup, if the board has one.** A screen is often designed on the
> board before it's built — the modeling kit's `html-screen` skill renders real
> HTML and CSS onto an `HTML_SCREEN` node. That markup does **not** travel in
> `slice.json`: `screens[]` carries only `title`, `description` and `fields`,
> and `screenImages` is usually empty. The pages live on the node, behind
> `mcp__eventmodelers__get_node` with the screen's id.
>
> So put the node id in the brief and say the mockup is there. Otherwise the
> design and the build never meet: whoever builds the view has the contract and
> not the picture, and reinvents a layout somebody already decided.
>
> Say plainly whether one exists. "No mockup on the board" is useful; silence
> reads as "there isn't one" and is wrong half the time.

Template:

```markdown
# Screen: <the screen's title on the board>

Slice `<title>` · node `<screen node id>` · written by the loop on <date>.

<Mockup: "designed on the board — `get_node` with the id above", or
"no mockup on the board".>

## Where it lives

<The route and LiveView that already host this slice or its read model (look
in `router.ex` and the LiveViews that call it through the model, or its Context). A new slice's screen
almost always goes into an existing LiveView. If it needs a new route or a new
entry in the navigation, say so here and stop there: that is the product
owner's decision, not the builder's.>

## How it's entered

<The call: `MyApp.Model.execute/read` with the slice's title (or the
Context's public function), with what it returns. Verbatim.
Every read the screen needs, not only the slice's own: whose it is (the not-found
case) and what goes in the header, each with its Context function. And the URL:
the params it takes and who links to it (`grep` the path, including paths built
as strings).>

## What it returns

| field | type | | what it is |
|---|---|---|---|
| `field` | `String` | | <from the board's description, not invented> |

<Mark as optional the ones that may not be there yet, and say **why** — almost
always "the event that carries it hasn't arrived".>

## What it sends back

<Only if the slice has a command. The function, its arguments, and **the error
atoms it can return**, which the screen has to translate into messages.>

## After the interaction

<Only if the slice has a command. The main path: the interaction (which button
or form), what follows when it succeeds — navigate to `<route>`, or stay and
repaint `<read model>` — the flash message if there is one, and the screen it
ends on. Cancelling and a failed validation are left to the builder. Take it
from the board's description and the slice's flow; if the board doesn't say,
write "the board doesn't say" rather than inventing a destination.>

## States to render

<Empty, partial, complete, error. A read model with no events must be
renderable: say what shows then.>

## What the board says about this screen

<The screen node's `description`, quoted. It's the design intent, and the only
thing that survives from the board, because the HTML doesn't travel.>

## What the domain does NOT give you

<The most important section. Fields the screen might want that don't exist, and
whether that's deliberate. Stops whoever builds the view from inventing them, or
from asking the domain for them without cause.>
```

Rule while writing it: **everything comes from `slice.json` and from the code
you just wrote.** If you don't know what a field means, quote the board's
`description` instead of paraphrasing. Don't propose layout, copy or colours.

### When the screen gets built

The second pass (a `Waiting` slice) builds it with the `build-screen` skill.
Whoever builds the LiveView follows the same idea as the domain: the screen
holds presentation only.

- **One form, from the command.** `to_form(<Command>.changeset(params, derived))`
  in `mount` and on every `phx-change`, with `action: :validate`. The values the
  screen derives (ids from the URL, the session's account, a field assembled
  from several inputs) go as the second argument; the user's inputs stay the
  form's params. No parallel map of values, no form that starts as `nil`.
- **Errors per field, with `used_input?/1`**, the way Phoenix's `<.input>` shows
  them: an error appears once the field was touched or the form submitted. The
  words come from `translate_error/1` (Gettext).
- **Uploads:** `allow_upload/3` rejects size and type; show `upload_errors/2`
  under the input as soon as a file is picked. Check the form's shape before
  consuming the upload, so a missing field doesn't cost the user their file.
- **No domain or catalogue knowledge in the screen.** A list of types, a rule,
  a threshold: read it from where the domain keeps it. The domain's error
  atoms are translated into words, nothing more.
- **No prose:** no `@moduledoc` or `@doc`, a comment only for what the board
  doesn't carry.

## Slice shape

```
lib/my_app/slices/<slice>/
├── <slice>.ex         # command struct         (write slices only)
├── <event>.ex         # @derive {Datumo.Event, type:, tags:} + defstruct
├── decider.ex         # use Datumo.StateChange — the invariants (write slices)
├── read_model.ex      # @behaviour Datumo.StateView — the fold    (read slices)
├── context.ex         # only when model.ex names no `identity:` (not for an automation)
├── processor.ex       # automations only: use Datumo.Processor, work(row) → command
└── scenarios.ex       # the board's specifications (Datumo.Model.Scenarios)

```

A read slice is `read_model.ex` and its `scenarios.ex`. With the model as the
entry point, that's all; a model without `identity:` adds a `context.ex`:

**A `Context` exposes its role's function, always with the same name**, so a
screen or a controller can call it before the slice is built —
the slice's name is already in the module:

| slice | function | e.g. |
|---|---|---|
| write | `execute/1` — params in, `{:ok, id}` or `{:error, _}` out | `LendBook.Context.execute(params)` |
| read | `read/0` or `read/1`, with the read model's args | `Catalogue.Context.read()` |

The `:context_api` rule (`Datumo.Rules`) fails on a `context.ex` without it.

**Once you have a slice built, read it before the next one.** Existing code
beats these templates: if they diverge, the template is stale.

## Before you start

Read `.build-kit/LEARNED.md` before every slice: the traps this kit has already
paid for, written by hand.

Then read `.build-kit/AGENTS.md` if it exists: what the loop has learned in
this project. It is generated — record what you learn with
`npx @eventmodelers/cli learn`, never by editing either file.

**The run loop owns the slice's status.** It claims the slice (`InProgress`)
before your turn and pushes the outcome after it. You record the outcome with
`npx @eventmodelers/cli slice-status Done` once the slice is committed; never
call `update-slice-status` for the slice you are building. A slice you could
not finish needs no status: the loop discards the attempt and puts it back.

## If something is ambiguous

Read the whole `slice.json` and the whole skill first: most slices are fully
specified. If something is still unclear, it depends on **what kind of doubt**
it is.

**A detail — assume it, build, and say so.** Pick the most sensible reading from
`slice.json`, its scenarios and the surrounding model, and record each
assumption as one line with `npx @eventmodelers/cli info "<assumption>" --kind
decision`, which posts it on the slice where whoever reads the board will see
it. Details are things like:

- an example value, or a field's type or format the board doesn't give;
- the name of a function, a module or a folder;
- an error atom's exact wording when the scenario names the case but not the atom.

**A decision about the model or its rules — ask and stop.** Invoke
`request-feedback` with the specific question: it posts it on the slice and
marks it `Blocked`. Record no status and stop. These are the project's to
decide, never the agent's:

- whether a check is a **domain rule** (a `SPEC_ERROR`, in the `Decider`) or the
  command's **shape** (its changeset) — rule 3 of «Three rules `slice.json`
  doesn't tell you»;
- two scenarios, or a scenario and the description, that **contradict** each
  other;
- an **external system** the slice talks to that the board doesn't name;
- an **event, field or tag** the slice needs that isn't modelled, or a tag that
  can't be derived (see `finding-tags.md`);
- a rule the description states that **no scenario covers**, or the other way
  round.

When in doubt about which kind it is, it's a decision: ask.
