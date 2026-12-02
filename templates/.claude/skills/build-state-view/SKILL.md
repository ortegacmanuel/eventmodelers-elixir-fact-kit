---
name: build-state-view
description: Implements a read slice (a read model folded from events, no tables and no materialised projections) in Elixir with the FACT event store, from a slice.json
---

# Build a read slice

Written for **Datumo 0.6** (`{:datumo, "~> 0.6"}`). The framework's source is in
`deps/datumo/lib/datumo/`; its docs at https://hexdocs.pm/datumo.

> First, read the slice definition from `.slices/{Context}/{slicename}/slice.json` before doing anything else
> (in this kit, `.build-kit/.slices/…`). That file is the **source of
> truth** for every field and every piece of metadata. Never invent fields that
> aren't there.

> **A read model here is a fold, not a table.** No projection, no migration, no
> rebuild path — the read model *is* the events. That's the default and it's
> what to build. If the slice genuinely can't be served that way, read
> `references/materialised-projections.md` before inventing anything: it has the
> conditions, the mirror pattern, and the line that separates a projection from
> domain.

> **Comments**: every element carries `comments: string[]`. Use them as hints.
> If a comment raises an **open decision** rather than a hint — "rate limiting
> still undecided", "own stream or the main registry?" — don't decide it
> yourself: invoke `request-feedback`. Resolve the ones you consume:
> `POST <BASE_URL>/api/org/<ORG_ID>/boards/<BOARD_ID>/nodes/<nodeId>/comments/<commentId>/resolve`.

> And read `.build-kit/CLAUDE.md`, especially the tag rule: this is where it pays
> off or breaks.

---

## What a read slice is

A view that is **folded on the fly from the events**. In this stack there is **no
migration, no table, no materialised projection**: you read and reduce.

```
Context.read(args)  →  Datumo.StateView.read(db, ReadModel, args)
                              1. Reader.read(db, ReadModel.query(args))
                              2. fold with ReadModel.initial_state/0 + ReadModel.apply_event/2
                              3. ReadModel.next_query(state) → read what's new, fold again (optional)
                              4. ReadModel.project(state, args)                            (optional)
```

Two files, not four: `read_model.ex` and `context.ex`. No command, no event.

---

## Step 1 — Read the `slice.json`

- **`readmodels[]`** and their `fields[]`. Look at:
  - `mapping: "<Event>.<field>"` → **direct copy** when folding that event.
  - `mapping: "derived:…"` → **computed on read**. The prose says how.
  - `optional: true` → the event that carries it hasn't arrived yet.
  - `generated: true` → derived, comes from no event.
  - `cardinality: "List"` with `subfields` → a list of maps.
- **`specifications[]`** — the `given` are the events, the `then` is the expected
  state. **The scenario's `examples` are the final state**, and they're what goes
  into the test.
- **The read model's `description`** — it says what's computed and what's copied,
  and usually justifies why. Read all of it before writing anything.

---

## Step 2 — `read_model.ex`

**File:** `lib/my_app/slices/<slice>/read_model.ex`

```elixir
defmodule MyApp.Slices.<Slice>.ReadModel do
  @behaviour Datumo.StateView

  @impl true
  def query(<key>) do
    Datumo.Query.types(["<EventA>", "<EventB>"])
    |> Datumo.Query.tags(["<entity>:#{<key>}"])
  end

  @impl true
  def initial_state, do: %{field: nil, list: []}

  @impl true
  def apply_event(state, %{"event_type" => "<EventA>", "event_data" => d}) do
    %{state | field: d["field"]}
  end

  def apply_event(state, _), do: state

  @impl true
  def project(state, _args), do: state
end
```

Note `@behaviour` and not `use`: `StateView` injects nothing. **A view never
calls another view**, and never uses a fold shared with other slices: if it
needs the same events another view folds, it folds them itself. Like the write
side's `decider.ex`, **`read_model.ex` is the contract and nothing else**:
`query`, `initial_state`, `apply_event`, and when needed `next_query` and
`project`. No other `def` or
`defp`.

### When one query can't name it all: `next_query/1`

Sometimes the view needs events it can only name after reading others: the
plots of the receptions of a lot aren't tagged with the lot, because they
existed before it. Don't read in rounds by hand in `context.ex`.
`next_query(state)` returns every follow-up query the folded state implies;
`StateView.read/3` reads the ones it hasn't read yet, folds again, and stops
when none are new.

```elixir
@impl true
def next_query(state) do
  for id <- state.reception_ids,
      do: Datumo.Query.types(["ReceptionRegistered"]) |> Datumo.Query.tags(["reception:#{id}"])
end
```

### `project/2`: from folded state to read model

The read model's fields that **combine several events** — the worst result, a
count, an order — are computed in `project/2`, inline. The arguments are the
same the call got (a key, today's date). Without `project/2`, the folded state
is the read model.

### The query names EVERY type the view needs

This is the expensive failure of this slice shape. If the read model folds three
event types, `query/1` has to name all three. A missing one breaks nothing — it
leaves a field `nil` forever.

Derive the list from the fields' `mapping:` values — **and read the prose ones
too**.

Two shapes appear there, and only the first is structured:

```
mapping: "ComprobacionSolicitada.geometria"                    ← <Event>.<field>
mapping: "derived:presencia de DeforestacionEvaluadaConWhisp"  ← event name in a sentence
```

The second is the one that gets missed. A `derived:` mapping whose derivation is
*the presence of an event* still needs that event in `query/1`, and the type name
is buried in a human-written phrase rather than in a field of its own.

So don't pattern-match on `<Event>.<field>`. **Scan every `mapping` value — both
shapes — for any event name that exists in this context**, and put every one you
find in `query/1`. The context's event names are a known, closed list, so this is
a lookup, not a guess.

And don't lean on `events[]` for a state-view slice: on a read slice it is
routinely **empty**, because the events belong to the write slices that emit
them. `mapping` is the only place they appear.

### The tag scopes the view

`Datumo.Query.tags(["check:#{id}"])` answers "how is **this one** doing".
`tags(["session:#{id}"])` answers "what did **I** ask for". Different views even
though they fold the same events, and the board usually has both.

The tag comes from the same rule as on the write side: fields with
`idAttribute: true`. If you don't know which one scopes this view, look at which
read model field is the `idAttribute`.

**Exception: a TODO queue isn't scoped by tag.** Its consumer is a processor,
which has no session or any other identity to filter by. The query goes by types
alone, and that's correct — say so in a one-line comment on `query/1` so nobody "fixes" it.

> **And you can check which one this is.** Nothing in a read slice's own
> `slice.json` distinguishes a queue from a scoped view — same `sliceType`, same
> single `idAttribute`, same shape of specification. The signal lives in the
> *automation* slices of the same context: a processor declares the queue it
> consumes as a dependency with `"type": "INBOUND"` and
> `"elementType": "READMODEL"`, naming this read model. They're all on disk
> under `.build-kit/.slices/{Context}/`, so this is a lookup, not a guess.
>
> Don't lean on `listElement: true` — it's set on ordinary scoped list views
> too. And `todoList` on the processor is `false` even for real queues.

### Derived means computed here, not stored

A field with `mapping: "derived:presence of <Event>"` is
`%{state | status: "resolved"}` inside that event's `apply_event/2`. A `derived:`
that combines several is computed at the end, in `project/2`.

**Never store on the event something you can derive on read.** If it feels like a
field is missing, it almost always needs deriving.

### Lists

With `cardinality: "List"` the state carries a list and `apply_event/2` extends
it. Order it explicitly in `project/2` — the arrival order is log order, which
may not be what the screen wants.

---

## Step 3 — `context.ex`

```elixir
defmodule MyApp.Slices.<Slice>.Context do
  alias MyApp.Slices.<Slice>.ReadModel

  def read(<key>), do: Datumo.StateView.read(MyApp.Application.fact_db(), ReadModel, <key>)
end
```

Always `read`: `read/1` with the read model's args, `read/0` when it takes
none (`Datumo.StateView.read(db, ReadModel, nil)`).

One line. `StateView.read/3` reads through `Datumo.Reader` (indexes, never a
ledger scan), follows `next_query/1` and calls `project/2`.

**A TODO queue — a read model that feeds an AUTOMATION — exposes `pending/0`**,
whatever its title: the automation is built against that name, often before
this slice exists (see `/build-automation` Step 1). If what's pending depends on
the date, the `Context` reads the clock and passes it in; `ReadModel` stays pure.

```elixir
def pending, do: Datumo.StateView.read(MyApp.Application.fact_db(), ReadModel, Date.utc_today())
```

The `:automation_queue` rule (`Datumo.Rules`) fails if a processor's queue is built
without it.

No presentation formatting in `project/2` either: formatted strings, translated
text and rendering decisions belong to the screen, not the model.

---

## Step 4 — `scenarios.ex`

**Generate it, then read it:** `mix run .build-kit/lib/scenarios_from_board.exs
"<Slice Name>" --write` writes it from `slice.json` once the slice's modules
compile (`.build-kit/CLAUDE.md`, step 6). What follows is what it writes, and
what to check by hand.

**File:** `lib/my_app/slices/<slice>/scenarios.ex`, linked from the model
(`scenarios Slices.<Slice>.Scenarios` in the slice's block).

```elixir
defmodule MyApp.Slices.<Slice>.Scenarios do
  use Datumo.Model.Scenarios, slice: "<Slice Name>"

  alias MyApp.Slices.<OtherSlice>.<EventA>

  scenario "<the specification's literal title>" do
    given [%<EventA>{<entity>_id: "<example>", field: "value"}]
    read "<example>"
    expect %{field: "value"}
  end
end
```

- **One `scenario` per specification in `slice.json`, with its literal title,
  and nothing else**: not the empty state, not the order of arrival, not an
  event the view ignores. If a case matters, it goes on the board first. `mix
  datumo.validate` compares each scenario's title and `given` with the board's.
- **`given`, `read`, `expect` — and nothing else**, written literally; `read`
  takes the read model's args (`nil` when it takes none). The scenarios run as
  tests through `test/my_app/model_test.exs`: `read` runs the same code as
  `Datumo.StateView.read/3` — `query/1`, `next_query/1`, the fold and
  `project/2` — over the `given`, stored with the production tags. A query that
  doesn't select an event the scenario needs fails it, and the failure lists the
  `given` events nothing read.
- **The `given` events are the event structs** of the slices that write them
  (`scenarios.ex` is outside slice isolation). An event with no struct in the
  app goes in as `%{type: "<Event>", data: %{...}, tags: ["<entity>:<id>"]}`,
  its type in the model's `produced_elsewhere`.
- **The data comes from the scenario**, cast to each field's type: the `given`
  are the events, and the scenario's `then` is the pattern `expect` matches (a
  map names only the keys the scenario pins down).
- **Never compare `Map.keys/1` against a list.** The order **isn't guaranteed**
  and the assertion fails intermittently — it passes locally and breaks the gate
  later. To pin down a row's keys:

  ```elixir
  assert MapSet.new(Map.keys(row)) == MapSet.new([:a, :b, :c])
  ```

  Same goes for any comparison of collections with no defined order.

---

## Step 5 — Quality gate

```
mix precommit
mix test test/my_app/slices/<slice>/
```

---

## Final check against `slice.json`

- [ ] Every field in `readmodels[].fields[]` exists in the state or in `shape/1`.
- [ ] `query/1` names **every** event type that appears in the `mapping:` values.
- [ ] The `derived:` fields are computed, not stored.
- [ ] Every `specifications[]` has its `scenario` in `scenarios.ex`, and the model links it.
- [ ] Reads go through `Datumo.Reader.read/2`, not `Fact.read/2`.
- [ ] If the slice has `screens`, you have **not** written an interface: you have
      written the **screen brief** at `docs/screens/<slice>.md`, as
      `.build-kit/CLAUDE.md` requires.
