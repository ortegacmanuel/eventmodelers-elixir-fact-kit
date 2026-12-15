---
name: build-screen
description: Makes a slice's page (datumo_live) what its screen brief, its slice.json and the board mockup say, where the default page doesn't. The second pass of the kit — the slice is Waiting for its screen.
---

# Build a slice's screen

Written for **Datumo 0.7.64 and datumo_live 0.1.6**. Their source is in
`deps/datumo/` and `deps/datumo_live/`; docs at https://hexdocs.pm/datumo and
https://hexdocs.pm/datumo_live. Datumo's rules for this version:
`deps/datumo/usage-rules.md`.

The domain is built and tested, and the slice **already has its page**: the
first pass ran `mix datumo.live.gen.page`, which writes
`lib/<app>_web/pages/<slice>.ex`, a LiveView that `use`s `Datumo.Live.Page`.
Its fields, columns, words, row actions, access and refusals come from the
model at runtime. Your job is what the default page doesn't do, and nothing
else: **presentation only**. The model, the slice's leaves and their
scenarios are not yours to change.

## What you read, in this order

1. **The brief: `docs/screens/<slice-in-kebab>.md`.** It is the contract:
   what the screen shows, what it sends, the refusals, where it lives, what
   follows the interaction, the states, and *what the model does not give
   you*. If there is no brief, stop: the first pass didn't finish
   (`request-feedback`). When the brief and the code disagree, **the code
   wins**; say so in your report.
2. **The page as it is.** Open it in the browser (`mix phx.server`, then
   the bar at the top to act as the slice's actor) and read its module. Much
   of the brief is often there already: the form from the command, the
   columns from the view's `fields:`, the row actions, the refusals in the
   model's words.
3. **The slice: `.build-kit/.slices/<Context>/<slice>/slice.json`** and the
   slice in `lib/<app>/model.ex` (its `access`, its read model's `returns:`,
   `fields:`, `next_step:`).
4. **The mockup.** The brief says whether one exists and gives the screen
   node's id. If it does, `mcp__eventmodelers__get_node` with that id: the HTML
   is in `meta.pages`. It gives **structure, content and order**, never style.
5. **The project's visual language:** the `learn-styleguide` skill if the
   project has one; otherwise `<App>Web.UI` (its components) and the tokens in
   `assets/css/app.css`. Never copy the mockup's classes, colours or styles.

## Where a change goes

In the model, when it's the model's (ask, don't do it; `request-feedback`):

- a label, a value's words, a refusal's sentence: the model's `vocabulary`
  or the slice's `refusals` (`mix datumo.gen.words`);
- a column the view doesn't return: its read model's `fields:`
  (`mix datumo.gen.shape`), then its projection and scenarios;
- what a row leads to depending on its state: a `next_step:` field on the
  view («Its next step» in `Datumo.Model.read_model/2`);
- who reaches the page: the slice's `access` and the model's `actors`.

In the page module, yours to write:

- **`render/1`**: the layout, the order, what's grouped, anything the brief
  adds around the default (`<.command_form>`, `<.view>` from
  `<App>Web.ModelComponents`, or your own markup over `@datumo` and `@form`).
- **`after_success/2`**: where a person goes after the state change went
  through, with which flash (default: back where they came from,
  `?return_to=`, with the `:done` message).
- **`actions/2`**: a view's row actions, when the default (the state changes
  the actor may call whose ids the row carries) isn't the brief's.

In `<App>Web.UI` and `<App>Web.ModelComponents`: only what every page
shares, and only if the brief needs it everywhere. A new **navigation entry**
is never yours: the nav comes from the model (homes per actor, chapters).

## How it's built

- **Through the model only.** Every value comes from `@datumo` (`view`,
  `rows`, `columns`, `actions`, `fields`, `errors`, `refusal`, `allowed?`) or
  `@form`; nothing reads the store, nothing calls a slice's modules.
- **Never decide access in the page.** It asks `can?` and the model refuses
  anyway; a role that can't do something never sees it.
- **A form is the command's** (`@form`, `as: "command"`): generated fields
  never appear; errors under their field, in the model's words.
- **States:** every state the brief lists renders: empty (`@datumo.empty`),
  refused, the view's rows, a record or none.
- **Copy** in the project's language, from the board and the brief; words
  that belong to the model go in its vocabulary, not in the page.
- **No prose:** no `@moduledoc` changes beyond what's there; a comment only
  for what the board doesn't carry.

## How you check it

- `mix datumo.live.check`: every served slice has a page, every page names a
  slice the model serves.
- A LiveView test of the page when the brief asks for behaviour beyond the
  default (`Phoenix.LiveViewTest`, signed in as the slice's actor: the
  app's tests show how).
- In the browser, as the actor and as someone who may not: every state of the
  brief.
- `mix compile --warnings-as-errors`, `mix format --check-formatted`,
  `mix test`.

## When you're done

Report in a few lines: the page, what the default already did, what you
changed and where (page, model words asked for, components), each state you
checked and how, and anything you stopped on.
