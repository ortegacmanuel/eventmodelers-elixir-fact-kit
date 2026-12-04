---
name: build-automation
description: Implements an automation slice (a processor that works a TODO queue, calls an external system and records the result as our own fact) in Elixir with the FACT event store, from a slice.json
---

# Build an automation slice

Written for **Datumo 0.7.3** (`{:datumo, "~> 0.7.3"}`). The framework's source is in
`deps/datumo/lib/datumo/`; its docs at https://hexdocs.pm/datumo
(`Datumo.Processor`, `Datumo.App`).

> First, read the slice definition from `.slices/{Context}/{slicename}/slice.json` before doing anything else
> (in this kit, `.build-kit/.slices/…`). That file is the **source of
> truth**. Never invent fields that aren't there.

> **Comments**: every element carries `comments: string[]`. Use them as hints.
> If a comment raises an **open decision** rather than a hint — "rate limiting
> still undecided", "own stream or the main registry?" — don't decide it
> yourself: invoke `request-feedback`. Resolve the ones you consume:
> `POST <BASE_URL>/api/org/<ORG_ID>/boards/<BOARD_ID>/nodes/<nodeId>/comments/<commentId>/resolve`.

> And read `.build-kit/CLAUDE.md`. This slice shape deviates most from what the
> board appears to say, so those three rules matter double here.

---

## What an automation slice is

Nobody clicks anything. A processor works a **TODO queue** — which is a read
model, not a table — does the work, and **writes a fact of our own**.

```
TODO queue (state view)  →  Datumo.Processor  (wakes on the queue's events + a sweep)
                              → work(row): the external call, then the command
                              → Datumo decides it with the model's decider → event
```

**Datumo runs the processor; the slice writes only `work/1`.** The waking, the
reading of the queue, the in-flight limit, never running a row twice at once,
parking a failed row and logging it once: all in `Datumo.Processor`, started
by `Datumo.App` from the model. Don't write a GenServer, a poll loop, a
`Task.Supervisor` call or an in-flight map.

Five files: `<command>.ex`, `decider.ex`, the event(s), `scenarios.ex`, and
`processor.ex`. **Build the command, decider and events with
`/build-state-change`, without its `context.ex`**: nobody calls this command
but the processor, and Datumo decides it. Then come back here for the
processor.

---

## Step 1 — The TODO queue is another slice, named in the model

`processors[].dependencies` points at a READMODEL that is the queue: the
board's `READMODEL → AUTOMATION` edge. It's a separate state-view slice, with
its own `slice.json`.

**The model names it**: the automation's `todo "<Queue read model>"` in
`lib/my_app/model.ex`. Datumo reads the queue through that state view
(`Datumo.StateView.read/3`) and wakes the processor on the events the view
`reads`. The processor never names the queue's modules.

**Build the queue first.** The model doesn't compile while `todo` names a
view it doesn't have, so if the queue slice isn't built, build it now with
`/build-state-view` (it is on the board, so this is not blocking on anyone),
then come back. Invoke `request-feedback` only if the queue isn't on the
board at all.

A TODO queue is "what was asked minus what was resolved": it folds the event that
opens the work and the one that closes it, and leaves out the ones already
closed. **It's a query, not a subtraction** — don't keep a counter. Its
`project/2` returns **a list of rows**; each row is what `work/1` gets.

If the queue depends on the time ("overdue" is relative to today), the view
takes it as an argument and the processor passes it in `todo_args/0`: the
view stays pure, the clock stays at the edge.

---

## Step 2 — The anti-corruption layer, and which way it points

**The board has to name the external system.** The AUTOMATION's description says
what is called and with what (a mailer, an API, a file), or that it's a fake
(e.g. a mailer that only logs). If the slice doesn't say, don't skip the call:
build it as a fake that logs one line per call, and leave a comment on the slice
saying the external system is a fake until the board names it. A processor that
records our fact without making the call passes every scenario and does nothing.

When the slice calls an external system, the temptation is to model "we received
this". **Don't.**

> **Our domain fact leads and the external response fills it in**, not the other
> way round.

This isn't a style preference. If the event is "X's response minus some fields",
a change in X propagates through the whole system. If the event is our fact and X
is the input, a change in X only moves the mapping, in one place.

Concrete consequences:

- **One event, not two.** Don't emit an `XResponseReceived` alongside the domain
  fact: "we received this" isn't a business fact, and giving it its own node
  drags the foreign shape onto the timeline — which is exactly what an
  anti-corruption layer prevents.
- **The raw body travels as a technical attribute** (`rawResponse`,
  `technicalAttribute: true`) for forensics and for re-derivation. It is not
  projected into any view.
- **Field names are domain names**, not the external API's. Never `risk_pcrop`:
  `verdict`. Which layer measured it travels in a provenance field, not in the
  name.
- **The event name's preposition matters.** `…EvaluatedWithX` says X computed and
  we judged. `…EvaluatedByX` would say X made our judgement. The board already
  chose: match it exactly.

### Where the source goes: in the name or in a field

| who judges | where it goes |
|---|---|
| a third party evaluates and returns a verdict | in the **event name** |
| we compute it ourselves against a file | in a **provenance field** (`dataVersion`) |

In the second case there is **no `source` field**: it would be a category error,
implying an external evaluator where there is none. And the provenance field is
self-describing — `"Provita ANP 2023-07-29"`, not `"2023-07-29"`.

#### If you compute against a file, the file is an interface

A data file you read at runtime is as much an external system as an HTTP API —
it has a shape you don't control, and it can drift from what your code expects.
The difference is that HTTP gives you a status code and a file gives you
`nil`.

**Never hand-write the fixture for a reader of a deployed artefact.** Derive it
from the artefact, and add a test that compares the two:

```elixir
test "the fixture's keys are the real file's keys" do
  path = Application.get_env(:my_app, :layer, [])[:path]

  if File.exists?(path) do
    keys = path |> File.read!() |> Jason.decode!() |> ... |> MapSet.new()

    assert MapSet.new(@keys_from_the_file) == keys,
           "the deployed file changed vocabulary: #{inspect(MapSet.to_list(keys))}"
  else
    # A large artefact often lives outside the repo. Absent is not a failure.
    assert true
  end
end
```

The failure this prevents is worth spelling out, because it is quiet and it
passes review. A hand-written fixture asserts the reader against *itself*: both
sides of the test share the author's belief about the file's shape, so the test
proves the reader is self-consistent and proves nothing about the file. If the
belief is wrong, every test is green and every field comes back `""`.

Then watch where those empty fields go. If the write command validates required
fields — and it should — the command rejects, the item stays in the queue, and
**the automation silently never produces a result**. Worse, it usually splits:
the empty path (nothing found, no fields to fill) keeps working while the
populated path (something found) hangs. The half that works is the half nobody
was worried about.

And write the guard so it **skips** when the artefact is absent rather than
failing. A clean clone that doesn't ship a 30 MB layer is not a broken build.

### Translation happens inline

The board may show four or six slices for one external call (request → external
event → response view → translator → internal command → internal event). **In
code it's one processor that calls and records.** The model prioritises
conceptual clarity and making the system boundary visible; the implementation
prioritises not having handlers that do nothing.

If the external call were genuinely asynchronous — an inbound webhook — the entry
point is a **Phoenix controller**, not a processor. Use `/build-webhook`.

---

## Step 3 — `processor.ex`

**File:** `lib/my_app/slices/<slice>/processor.ex`

```elixir
defmodule MyApp.Slices.<Slice>.Processor do
  # 1 unless there is evidence for more — see "How many at a time".
  # <where the number comes from: none stated, so 1 | the board: "…" | the provider's docs: "…">
  use Datumo.Processor, max_in_flight: 1

  require Logger

  alias MyApp.Slices.<Slice>.<Command>

  # Only when the queue's view takes arguments (the date, for "overdue").
  @impl true
  def todo_args, do: Date.utc_today()

  # What tells one row from another: its id.
  @impl true
  def key(row), do: row.<id>

  # The external call, then the command. Datumo decides it with the decider
  # the model names. {:error, reason} leaves the row in the queue.
  @impl true
  def work(row) do
    with {:ok, response} <- call_external(row) do
      <Command>.new(to_domain(row, response))
    end
  end

  # Pure: the external response as our domain's fields. Tested on its own.
  def to_domain(row, response), do: %{...}
end
```

What Datumo does with it (`Datumo.Processor`):

- **Wakes** when an event the queue's view reads is appended, and on a slow
  **sweep** (`:sweep`, default one minute) — for a wake-up that was missed and
  for rows that become due with time alone.
- Runs up to `max_in_flight` rows at once, each in its own task, and **never
  the same row twice at once** (by `key/1`).
- A row that fails — `work/1` or the decider returns `{:error, reason}`, or
  the task crashes — **is tried again later, each time later**: one sweep,
  then two, four… up to `:max_backoff` (one hour). Its failure is logged once.
- After `:max_attempts` failures (10; `:infinity` never gives up) the row is
  **parked**: logged as an error and not tried again until
  `Datumo.Processor.retry/2` or a restart; `Datumo.Processor.parked/1` lists
  them (Datumo 0.7.7). The row stays in the queue, which is durable: a
  restart loses nothing.
- When a row ends, the next rows start at once.

Non-negotiable rules:

- **`work/1` returns the command (`{:ok, struct}`) or `{:error, reason}`**.
  It never calls `Datumo.Decide`, another slice's `Context` or the store.
  The processor may name only its own slice's command.
- **`work/1` may run again for a row already decided** (a crash between the
  call and the append, a queue slow to drop the row). The decider refuses the
  repeat — write that scenario — and the external call is safe to repeat or
  checks first.
- **`Req`, never anything else**, with an explicit `receive_timeout` if the
  call is slow.
- **Secrets come from `config/runtime.exs`**, never from code. If the key is
  missing, `work/1` returns `{:error, :no_credentials}` — the app still boots.
- **Nothing to add to the supervision tree.** `Datumo.App` (already in
  `lib/my_app/application.ex`) starts every automation of the model whose
  processor uses `Datumo.Processor`. Declaring the slice in the model is what
  starts it. In tests, `config :my_app, Datumo.App, start?: false` keeps every
  processor idle (already in `config/test.exs`).
- **Per-slice settings** override the module's in config, by slice name:
  `config :my_app, Datumo.App, slices: %{"<Slice Name>" => [max_in_flight: 2]}`.

### How many at a time

A processor that wakes with a deep queue — on boot, after an outage — starts
as many rows as it's allowed at once. That is the moment the limit of the
external system shows up, and it shows up in production.

Assume the service has a concurrency or rate limit **and that it is not
documented**. Most aren't. You find them by hitting them: a burst comes back
`429`, and the same call made alone succeeds — which is exactly the shape that
makes it look like the service is broken rather than that you are being rude.

So **`max_in_flight` is 1 unless there is evidence for more**, with a comment
saying where the number came from. Evidence is one of two things:

- **the board says so** — the AUTOMATION's description states a limit or a
  volume that needs more ("up to 5 calls at a time", "the provider allows
  10/s");
- **the external system documents it** — its rate or concurrency limit, cited
  in the comment.

Without either, it's 1. If the volume clearly needs more and nothing says how
much, that's a decision for the board — ask with `request-feedback`.

**Don't build a second queue in memory.** The TODO read model is the durable
one: a row Datumo doesn't start yet stays there, so a restart loses nothing
and doesn't replay a burst.

### What a pass costs

Every pass reads the queue's view, and a view **reads its whole history**:
every event that ever opened or closed an item, folded from scratch. The cost
grows with the history, not with what is pending. That is the right default —
no state of its own, so a restart can't make it forget or repeat anything —
and while the history is small the read takes milliseconds. If a queue's read
becomes slow, say so in the progress log; don't keep a list of "done" ids
next to the store.

### What every row of a pass shares

When every row needs the same costly input — a whole view to compare each row
against — read it once, not once per row: define `pass/0` and `work/2`
instead of `work/1` (Datumo 0.7.6).

```elixir
@impl true
def pass, do: MyApp.Slices.CheckedGeometries.Context.all()

@impl true
def work(plot, others), do: …
```

Datumo calls `pass/0` when it starts rows and has no value at hand, and hands
that value to every `work/2` while it is busy; it drops it when nothing is in
flight and at every sweep, so a long queue is worked with one value, never
older than a sweep. It is an observation like the rest of `work`: what it
reads goes into the command, and the decider judges.

### The external system failing is a domain case

If `slice.json` models a failure event, `work/1` returns the command that
records it. If it doesn't, return `{:error, reason}`: Datumo logs it, tries
the row again later and, if it keeps failing, parks it. The row stays in the
queue. Don't invent a failure event: that's a modelling decision, and it
belongs to the board. A parked row is a question for the board: if the
business has to see it, it is an outcome the decider should write.

And if the external system failing produces a **reassuring** result rather than a
visible error, say so in a one-line comment where it's handled. That's the class of
failure nobody discovers in time.

---

## Step 4 — Tests

**The processor isn't tested with the network.** What gets tested:

- The slice's **scenarios** (`scenarios.ex`, from the board): its decider,
  including the refusal of a repeat.
- The queue's scenarios, in its own slice: what's pending, and that it **stops
  being pending** once resolved.
- The mapping from external response to domain fields (`to_domain/2`), as a
  pure function.
- Optionally, one pass end to end with the external call faked:
  `Datumo.Processor.run_once(automation, MyApp.Application.fact_db())`, with
  `[automation] = Datumo.App.automations(MyApp.Model)` filtered by name.

The in-flight limit and the "never twice at once" rule are Datumo's, tested
there: don't test them again.

None of these but the scenarios is a board scenario, so they go in their own
file with `@moduletag :extra`, outside the default suite
(`mix test --include extra`).

---

## Step 5 — Quality gate

```
mix precommit
mix test test/my_app/slices/<slice>/
```

---

## Final check against `slice.json`

- [ ] Command, decider, events and `scenarios.ex` exist, built with
      `/build-state-change`, with **no `context.ex`**.
- [ ] The automation is in the model, with `todo` naming the queue's read
      model (built first), its command, decider and `produces`.
- [ ] `processor.ex` is `use Datumo.Processor` with `work/1`: no GenServer, no
      poll, no `Task.Supervisor`, no in-flight map.
- [ ] `work/1` returns the command or `{:error, reason}`, and names no other
      slice.
- [ ] **One domain event**, not a "response received" one.
- [ ] Field names are domain names, not the external API's.
- [ ] The raw body is a technical attribute and is **not** projected.
- [ ] The event name's preposition matches the board (`With…` / `By…`).
- [ ] A repeat of the same row is refused by the decider, with a scenario.
- [ ] Secrets come from `runtime.exs`.
- [ ] The response → domain mapping is a pure function and has a test.
- [ ] If the slice reads a deployed file: the fixture is derived from it, and a
      guard test compares their vocabulary (skipping when the file is absent).
- [ ] `max_in_flight` is 1, or more only with the evidence (the board, or the
      provider's documented limit) cited in its comment.
