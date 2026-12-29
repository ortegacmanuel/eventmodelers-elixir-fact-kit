> **Retired on 2026-12-29.** This kit is no longer maintained and the repository
> is archived. Datumo apps now model in `model.ex` with Datumo's generators and
> look at the model in the Datumo IDE; no board is synced. See the
> [Datumo guides](https://hexdocs.pm/datumo). The code stays here, read-only,
> for reference.

# Build kit: Elixir · Datumo · FACT

Builds an app from an [eventmodelers.ai](https://eventmodelers.ai) board, one
slice at a time, with [Datumo](https://github.com/ortegacmanuel/datumo): event
sourcing on [`fact`](https://hex.pm/packages/fact) — files on disk, no
database — and vertical slices.

**The board is the model; the generators write the code; the agent writes
only the leaves.** For each slice the loop turns the board into Datumo's
generator calls and the board's scenarios into the slice's `scenarios.ex`;
what's left (the bodies of a decider's, a read model's or a processor's
functions) is the agent's, until `mix datumo.done` says the slice is done.

**Worked example:** [eventmodelers-elixir-fact-library](https://github.com/ortegacmanuel/eventmodelers-elixir-fact-library),
a lending library: the board's eight slices generate, in board order, into a
new app with the same files as its hand-built code, and its board scenarios
run against it.

## Install

The app first, then the kit inside it:

```bash
mix archive.install hex datumo_new      # 0.7.36 or later
mix datumo.new library --install        # --no-phoenix: no web layer, no screens
cd library
npx @eventmodelers/cli init --stack elixir-fact \
  --git https://github.com/ortegacmanuel/eventmodelers-elixir-fact-kit
```

`mix datumo.new` makes the app: Datumo, the FACT store, an empty model, the
scenario and rules tests, and Datumo's block in `AGENTS.md`. The kit adds
only its own files; its `.gitignore` lines are merged with the app's.

Then tell the kit who may call what: `.build-kit/access.json` maps each actor
lane on the board to an access name in the model (`{"Librarian":
"librarian"}`). Optionally `.build-kit/actors.json` says each access name
in a person's words, in the order people are matched in (`{"librarian":
"Librarian", "member": "Member"}`); then `node .build-kit/lib/gen-actors.cjs
--run` declares the model's actors (Datumo 0.7.61), each with the lanes it
stands for. A lane labelled `Name (Role)`, `Bo (Librarian)`, is a person
of that role (Datumo 0.7.105): the role's access, the actor's `people:`, and
`by` on the steps drawn in it. **Commit the install** (`git add -A && git commit -m "build
kit"`): a build turn refuses to start on uncommitted files, since a slice's
commit may touch only its own folder. And mark slices `Planned` on the board.

## What it installs

| | |
|---|---|
| `.build-kit/lib/gen-slice.cjs` | a board slice as the `mix datumo.gen.*` calls that add it: names, field types, tags, generated and optional fields, access, the screen (once the app's model names screens), a view's reads, an automation's processor and to-do view |
| `.build-kit/lib/board-order.cjs` | the board's slice order (its columns, read from the API) into `.build-kit/order.json`: `gen-slice.cjs` places each new slice and repeat next to its built neighbour, the reference model follows it |
| `.build-kit/lib/screen-names.cjs` | the board's screens whose names aren't the page a person sees (a module, an element's name, a placeholder, a renamed copy), each with a proposed name: report only, the board's owner renames them |
| `.build-kit/lib/gen-actors.cjs` | the board's actor lanes as the model's `actors` (`mix datumo.gen.actor`): one per access name, its lanes, words and people (its `Name (Role)` lanes); only those the app's slices name; an actor's home stays the app's |
| `.build-kit/lib/sync-events.cjs` | the board's events into the model's contract before each turn: every event of a slice in Planned or later, in its chapter, its module in its producer's folder; gaps in the committed design said |
| `.build-kit/lib/scenarios_from_board.exs` | a slice's board scenarios as its `scenarios.ex`, example values cast to each field's type; a board error `reason — words`, blank line, why → `expect {:error, :reason}, says:, because:` |
| `.build-kit/lib/datumo-reference.cjs` | the board's built slices as a Datumo reference model (`.build-kit/model.json`), which `mix datumo.validate` compares with the model in code |
| `.build-kit/lib/board.cjs` | the board's notions both scripts share |
| `.build-kit/lib/*.md` | the loop's prompts: `backend-prompt.md` builds a Planned slice, `prompt.md` handles a queued slice change |
| `.build-kit/CLAUDE.md` | what the kit adds to Datumo: who writes what, the board as the kit reads it, screens, when to ask |
| `.build-kit/LEARNED.md` | the traps this kit has already paid for, read before every slice |
| `.claude/skills/build-screen` | the screen pass |

How a slice is built is Datumo's, for the version in the app's `mix.lock`:
`deps/datumo/usage-rules.md`. The kit doesn't repeat it.

## How a slice gets built

For a Planned slice the loop runs `backend-prompt.md`:

0. `node .build-kit/lib/sync-events.cjs --run` — the contract: the board's
   events the model doesn't have yet, committed as `contract: …`.
1. `node .build-kit/lib/gen-slice.cjs "<Slice>" --run` — the generators add
   the slice to the model and write its modules, leaves as stubs (and, when
   the model declares actors, the slice's actor if it's a new one). What the
   board doesn't say clearly enough stops it, and the agent asks on the
   board instead of guessing.
2. `mix run --no-start .build-kit/lib/scenarios_from_board.exs "<Slice>" --write`
   — the spec. Committed with the scaffold as `scaffold: <Slice>`.
3. `mix datumo.leaves "<Slice>"` — what's left to write; the agent writes
   those bodies, nothing else.
4. `mix datumo.done "<Slice>" --since <scaffold>` — the scenarios pass, no
   leaf is unwritten, and nothing outside the slice's folder changed (the
   model and the scenarios are the person's). Committed as `feat: <Slice>`.

**Order.** The runner picks Planned slices in its own order, and that's
fine: slices are coupled only by their events, and the sync puts every
event of the committed design in the model before each turn (Datumo's
contract: an `event` in a chapter, no slice producing it yet). A view reads
it and a scenario is given it before its producer is built; the producer
takes it over, same module. An event a Planned slice uses that no slice in
Planned or later produces is a gap in the board, and the agent asks. The one
order left: an automation needs its to-do view, a slice, built first; it's
put back for later. Where the model's steps and the board's columns
disagree in a chapter, `mix datumo.validate` prints `order: …` (a warning,
Datumo 0.7.103) and `mix datumo.reorder` moves `model.ex` into the board's
order. A slice changed on
the board after it was built goes through Datumo's change generators
(`gen.fields`, `gen.event`, `gen.reads`); a change to a deployed event is the
person's to decide.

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

## Loop quirks worth knowing

Not bugs in this kit — behaviour of the loop that will bite you:

- **The loop owns the slice's status.** It claims the slice before the build
  and pushes the outcome after; the agent only records it, with
  `eventmodelers slice-status`. The prompts were checked against
  **@eventmodelers/cli 2.0.94**; if the CLI's release notes list a breaking
  change for kits, check them again.
- **`init` copies the kit's root files over the project.** This kit's root is
  only a `.gitignore`, which the CLI merges; install it after `mix
  datumo.new`, never before.
- **A `slice.json` of ~230 bytes is a stub** from the summary endpoint: no
  `fields`, no `events`, no `specifications`. The loop fetches the full slice
  before each build, and the prompt still checks.
- **An idle loop may not notice a slice you mark `Planned`** if the realtime
  event doesn't arrive. Refreshing the local index unblocks it.
- **An automation's external system must be written on the board.** Name it in
  the AUTOMATION's description (a real API, or a fake that only logs).
- **Keep the path short.** FACT takes its lock through a Unix domain socket,
  capped at ~104 characters; a deep project path fails at boot with a
  `Fact.Database … :einval` that says nothing about the real cause.
- **Don't test on a copy of a store.** A FACT store records its absolute path
  when it's created, so a copy opened from another folder reads and writes the
  **original**.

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
