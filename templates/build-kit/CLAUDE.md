# Blueprint: an Eventmodelers board, built with Datumo

This is "how we build things here" for this kit: what it adds to Datumo.
The app is a [Datumo](https://hexdocs.pm/datumo) app (`mix datumo.new`); how a
slice is built is Datumo's, for the version in `mix.lock`:
`deps/datumo/usage-rules.md`, pointed to by the block in `AGENTS.md`. Read it
before your first leaf. What follows is only what this kit adds: the board.

## Who writes what

- **The person**: the board — the slices, their fields and their scenarios —
  and `.build-kit/access.json`.
- **The kit**: the board, turned into Datumo's generator calls
  (`.build-kit/lib/gen-slice.cjs`) and into each slice's `scenarios.ex`
  (`.build-kit/lib/scenarios_from_board.exs`).
- **Datumo's generators**: the model (`lib/<app>/model.ex`) and every module
  that follows from it, leaves as stubs.
- **The agent**: the leaves `mix datumo.leaves` lists, until `mix datumo.done
  --since <scaffold>` passes. Nothing else.

`config :<app>, Datumo.Rules` is the project's: never add a slice to
`pending:` or a rule to `off:` to get past a failing check. Don't touch
`deps/`.

## The board, as the kit reads it

`gen-slice.cjs`'s header has the whole mapping; the parts that decide what
code you get:

- **Names.** An event's board title is its module name and its type
  (`BookLent`); a title that isn't a module name is refused: the board is
  fixed, not the code. A command's title is its module name (`LendBook`), or
  a readable title the module is made from (`Prestar un libro` →
  `PrestarUnLibro`, accents and punctuation dropped), kept in the model as
  the command's name.
- **Informational slices** are the board's record (a tombstone, a retired
  view): never built, and their events never put in the model. An event the
  model lists as `retired` is never put back either.
- **Repeats.** A slice whose command or read model is a linked copy of
  another slice's is that step shown again: `gen-slice.cjs` gives
  `mix datumo.gen.repeat "<original>" --as "<title>"`, a line in the model,
  no code, whatever the copy's status (`Done` or `Informational`). A copy of
  a slice that isn't built, or in another lane than its original, is
  reported: a step with access of its own is a slice of its own.
- **Order.** The story's order is the board's columns, which `slice.json`
  doesn't carry: `node .build-kit/lib/board-order.cjs` reads them from the
  API (read-only) into `.build-kit/order.json`. Run it before a build
  session and after moving slices on the board. With it, `gen-slice.cjs`
  places each slice and repeat next to its built neighbour (`--after` /
  `--before`), whatever order slices are built in; without it, at the
  chapter's end. Never reorder `model.ex` by hand to fix the order: move the
  slice on the board, run it again, and say so.
- **Examples.** A slice's story values are the board's: `gen-slice.cjs`
  follows each generator with `mix datumo.gen.story`, taking the first
  accepting scenario's examples (else the elements' own), cast to the
  board's types. It writes only where `model.ex` has none and prints
  `differs: …` for the rest: never edit a person's value to match the
  board; report the difference.
- **Refusals.** A scenario's error element says `reason — the words a
  person reads`, then a blank line, then why the step refuses. The kit
  writes `expect {:error, :reason}, says: "…", because: "…"` (Datumo
  0.7.108). A reason without words, with two wordings in a slice, or with
  words that read like an explanation is reported: the board is fixed (with
  approval), the words aren't invented in the code.
- **Reads go left.** A view step reads only events produced to its left
  (Datumo's `:left_only`, an error). On the board, an event a view shows
  after a later step is an arrow into a copy of the view placed after that
  step, never into the original: `gen-slice.cjs` gives the repeat that read
  (`mix datumo.gen.story "<copy>" --reads …`), and `mix datumo.validate`
  prints each forward arrow as `the reference: …`. Fix those on the board
  (with approval), not in `model.ex`.
- **Screens.** Each step a person sees names its screen, the board's screen
  element's name (Datumo's `screen "…"`): `gen-slice.cjs` passes it once
  the app's model names its screens (a new app does); a model whose steps
  don't name screens gets none, and switching it is the person's decision,
  all at once. A name that isn't the page a person sees (a module, a
  command's name, "UI", a copy renamed) is reported with a proposal;
  `node .build-kit/lib/screen-names.cjs` lists them all. Report only: rename
  on the board only after the person confirms each write, never in
  `model.ex` to differ from the board.
- **Fields.** `bookId` → `book_id`. `UUID` and `String` → `:string`,
  `DateTime` → `:utc_datetime`, `Int` → `:integer`, `Double` → `:float`, a
  field with subfields → `:map`; cardinality `List` → `{:array, type}`.
- **Tags.** `slice.json` ships `tags: []` on every element: **tags aren't
  empty, they're underived.** An event's field with `idAttribute: true` or
  `tag: true` is a tag (`book_id` → `book:<id>`).
- **Generated and optional.** A command's field marked `generated` is one the
  server fills (an id, an instant): the model says so and the command gets a
  `generated/1` leaf. `optional` may be left out by the caller.
- **What a slice produces.** The events with the slice's command as an
  INBOUND dependency. Other events in `slice.json` are a scenario's context.
- **Who may call it.** The actor lane its screen sits in, through
  `.build-kit/access.json` (`{"Librarian": "librarian"}`): the lane's label →
  the access name in the model. A lane missing from it is the person's to add.
- **Who, by name.** A person's lane is labelled `Name (Role)`, Adam's users:
  `Bo (Librarian)`, the role's lane label in parentheses. It's the role's
  access, and the step gets `by "Bo"` (Datumo 0.7.105): the lanes its
  screens or its processor sit in, a list when several. The actor declares
  its people (`people:`) from the board's person lanes: `gen-slice.cjs` does
  it before the first step that names a new one. A lane per person is a
  picture, not access: a role lane works as before.
- **Who uses the system.** The model's `actors` (Datumo 0.7.61) are the
  access names, in a person's words (`.build-kit/actors.json`, else the
  first lane's label), with the lanes each stands for:
  `node .build-kit/lib/gen-actors.cjs --run`. Once the model declares them,
  `gen-slice.cjs` declares a new slice's actor with it. What an actor's home
  shows (`home:`) is the person's choice, never the board's: re-declaring
  keeps it.
- **Order.** None, for events: before each turn `sync-events.cjs` puts
  every event of a slice in Planned or later in the model's contract (an
  `event` in its chapter, its module in its producer's folder), so views read
  them and scenarios are given them before their producer is built; the
  producer takes them over. An event used but not produced by any slice in
  Planned or later is a gap in the board: ask. The one order left is a
  slice's: an automation's to-do view is built before the automation.

## The model against the board

After a slice is built, the model and the board must still agree:

```
node .build-kit/lib/datumo-reference.cjs --include "<Slice title>" && mix datumo.validate
```

`--include`: the board doesn't have the slice as `Done` yet. The slice you
built must not appear in the output; if it does, the code is off the board
(a name, an event, a read, a tag). Fix it with the generators, never by hand.
An `order: …` line (Datumo 0.7.103) is a warning: the chapter's steps stand
in another order than the board's columns. `mix datumo.reorder` puts them in
the board's order (`--dry-run` first); it refuses an order that breaks the
model.

## Screens: not in the first pass

`slice.json` carries the screen as metadata — `title`, `fields`, `dependencies`
and the prose in `description` — but **not as a design**. Whatever HTML lives on
the board never travels in the payload.

If the slice has `screens`: **build the domain, write the screen brief, stop.**
Don't invent an interface. With datumo_live in the app, the slice already has
its default page: `gen-slice.cjs` ran `mix datumo.live.gen.page`, and the page
shows the slice from the model (its form, columns, words, row actions). With
handover on, the slice is recorded `Waiting` and comes back for a second pass,
which makes the page what the brief says with the `build-screen` skill and a
fresh reviewer (`backend-prompt.md`, «The screen pass»).

### The screen brief

This is step 12's `ui-prompt.md`. Here it's `docs/screens/<slice-in-kebab>.md`,
it's **version controlled** — unlike `.build-kit/`, which is regenerated — and
it's the contract between the domain and whoever builds the view.

**Worked example:** `.build-kit/screen-brief-example.md`. It's a real brief
from another system, so you can see how much detail is worth writing.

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

<The slice's page: its module (`lib/<app>_web/pages/…`, written by `mix
datumo.live.gen.page`) and its path (`/<slice-in-kebab>`). Whose home shows it
(the model's `actors`, their `home:`). If the brief needs it somewhere else
(inside another page, a new navigation entry), say so here and stop there:
that is the product owner's decision, not the builder's.>

## How it's entered

<Who may reach it (the slice's `access`) and the URL: the query it takes (a
view's `args:`, a form's fields filled in from the query) and who links to it:
row actions of which views (the state changes whose ids a row carries), a
home, a `next_step:`. Every other read the screen needs (whose it is, what
goes in the header), each a view of the model by its title.>

## What it returns

| field | type | | what it is |
|---|---|---|---|
| `field` | `String` | | <from the board's description, not invented> |

<Mark as optional the ones that may not be there yet, and say **why** — almost
always "the event that carries it hasn't arrived".>

## What it sends back

<Only if the slice has a command. Its fields (generated ones never on the
form) and **the refusals it can return**, with the sentence each has in the
model (`refusals`, `vocabulary`); one without a sentence is the model's to
fix, not the page's.>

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
from asking the domain for them without cause. And what the default page
already shows, so the screen pass changes only the rest.>
```

Rule while writing it: **everything comes from `slice.json` and from the code
you just wrote.** If you don't know what a field means, quote the board's
`description` instead of paraphrasing. Don't propose layout, copy or colours.

### When the screen gets built

The second pass (a `Waiting` slice) changes the slice's page with the
`build-screen` skill. The page holds presentation only, like the domain's
leaves hold the rules:

- **Through the model only.** A page `use`s `Datumo.Live.Page`: its form is
  the command's, its rows the view's, its row actions and refusals the
  model's. It never reads the store or a slice's modules, and never decides
  access (the model does).
- **Words belong to the model.** A label, a value's words, a refusal's
  sentence go in the model's `vocabulary` or the slice's `refusals`, not in
  the page; a column the view doesn't return is the read model's `fields:`;
  what a row leads to depending on its state, a `next_step:` field.
- **The page's own:** `render/1` (layout, order, grouping, what the mockup
  adds), `after_success/2` (where a person goes next) and `actions/2` (a
  view's row actions, when the default isn't the brief's).
- **No prose:** a comment only for what the board doesn't carry.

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

Read the whole `slice.json` and `deps/datumo/usage-rules.md` first: most
slices are fully specified. If something is still unclear, it depends on **what kind of doubt**
it is.

**A detail — assume it, build, and say so.** Pick the most sensible reading from
`slice.json`, its scenarios and the surrounding model, and record each
assumption as one line with `npx @eventmodelers/cli info "<assumption>" --kind
decision`, which posts it on the slice where whoever reads the board will see
it. Details are things like:

- an example value, or a field's type or format the board doesn't give;
- the name of a private helper module in the slice's folder;
- an error atom's exact wording when the scenario names the case but not the atom.

**A decision about the model or its rules — ask and stop.** Invoke
`request-feedback` with the specific question: it posts it on the slice and
marks it `Blocked`. Record no status and stop. These are the project's to
decide, never the agent's:

- whether a check is a **domain rule** (a `SPEC_ERROR`, in the decider) or the
  command's **shape** (its changeset);
- two scenarios, or a scenario and the description, that **contradict** each
  other;
- an **external system** the slice talks to that the board doesn't name;
- an **event, field or tag** the slice needs that isn't modelled, or anything
  `gen-slice.cjs` or `scenarios_from_board.exs` refuses;
- a rule the description states that **no scenario covers**, or the other way
  round.

When in doubt about which kind it is, it's a decision: ask.
