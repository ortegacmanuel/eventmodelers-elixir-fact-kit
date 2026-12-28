#!/usr/bin/env bash
# The kit end to end on a small board (test/fixtures/lending): a new Datumo
# app, and the kit's scripts building its four slices and a repeat in REVERSE board order,
# consumers before their producers, as the runner may pick them; each lands
# in board order all the same (order.json). Before each
# turn sync-events.cjs puts the board's events in the model's contract; the
# one order left is an automation's to-do view, built before it.
#
#   test/e2e.sh [WORKDIR]       DATUMO_NEW="mix datumo.new" by default
#                               DATUMO_PATH=../datumo: the app on a local Datumo
set -euo pipefail

KIT=$(cd "$(dirname "$0")/.." && pwd)
WORK=${1:-$(mktemp -d)}
APP="$WORK/shop"
DATUMO_NEW=${DATUMO_NEW:-mix datumo.new}

rm -rf "$APP"
$DATUMO_NEW "$APP" --no-phoenix --install
cd "$APP"
if [ -n "${DATUMO_PATH:-}" ]; then
  sed -i -E "s|\{:datumo, \"[^\"]*\"\}|{:datumo, path: \"$DATUMO_PATH\", override: true}|" mix.exs
  mix deps.get >/dev/null
fi
git init -q -b master
git config user.name kit && git config user.email kit@example.com

mkdir -p .build-kit/lib
cp -r "$KIT/test/fixtures/lending/." .build-kit/
cp "$KIT"/templates/build-kit/lib/{board.cjs,gen-slice.cjs,screen-names.cjs,gen-actors.cjs,sync-events.cjs,datumo-reference.cjs,scenarios_from_board.exs} .build-kit/lib/
cat "$KIT/templates/root/.gitignore" >>.gitignore
echo "<!-- Generated from the slice-state event log. -->" >.build-kit/AGENTS.md
git add -A && git commit -qm "app and build kit"

# A turn refuses to start on uncommitted files.
touch stray.txt
set +e
node .build-kit/lib/sync-events.cjs --run 2>"$WORK/err.txt"
status=$?
set -e
rm stray.txt
[ "$status" -eq 2 ] && grep -q "stray.txt" "$WORK/err.txt" || { echo "expected exit status 2 naming stray.txt, got $status"; exit 1; }
rm "$WORK/err.txt"

turn() {
  node .build-kit/lib/sync-events.cjs --run >"$WORK/sync.txt"
  cat "$WORK/sync.txt"
  grep -q "^default branch: master$" "$WORK/sync.txt"
  if grep -q "^gap: \|^board: " "$WORK/sync.txt"; then echo "the board has gaps"; exit 1; fi
  rm "$WORK/sync.txt"
}

# A repeat: a line in the model and the reads drawn on the copy, no files.
repeat() {
  turn
  node .build-kit/lib/gen-slice.cjs "$1" --run
  # Its board scenarios are the original's: they go in the original's file.
  mix run --no-start .build-kit/lib/scenarios_from_board.exs "$1" --write >"$WORK/scen.txt"
  cat "$WORK/scen.txt"
  paths=$(sed -n 's/^paths: //p' "$WORK/scen.txt")
  mix compile --warnings-as-errors
  eval "git add -- lib/shop/model.ex $paths" && git commit -qm "repeat: $1"
}

build() {
  turn
  node .build-kit/lib/gen-slice.cjs "$1" --run >"$WORK/gen.txt"
  cat "$WORK/gen.txt"
  paths=$(sed -n 's/^paths: //p' "$WORK/gen.txt")
  [ -n "$paths" ] || { echo "gen-slice printed no paths"; exit 1; }
  # A fixture slice without scenarios is the one failure allowed.
  mix run --no-start .build-kit/lib/scenarios_from_board.exs "$1" --write >"$WORK/scen.txt" 2>"$WORK/err.txt" ||
    grep -q "no scenarios on the board" "$WORK/err.txt" || { cat "$WORK/err.txt"; exit 1; }
  cat "$WORK/scen.txt"
  paths="$paths $(sed -n 's/^paths: //p' "$WORK/scen.txt")"
  mix compile --warnings-as-errors
  # Only what the generators wrote: a learning left in the tree stays out.
  eval "git add -- $paths" && git commit -qm "scaffold: $1"
  if [ -n "$(git status --porcelain -- lib test)" ]; then git status --short; echo "the scaffold left slice files out"; exit 1; fi
}

# The first turn puts every event in the contract.
turn
git log --format=%s -1 | grep -q "^contract: 3 event(s) from the board$"
grep -q "event Slices.AddBook.BookAdded" lib/shop/model.ex
# The model derives a contract event's module (Datumo 0.7.101): no file.
if ls lib/shop/slices/*/*.ex >/dev/null 2>&1; then ls lib/shop/slices/*/*.ex; echo "the contract wrote module files"; exit 1; fi

# An automation before its to-do view: put back for later (exit status 3).
set +e
node .build-kit/lib/gen-slice.cjs "Send reminder" --run
status=$?
set -e
[ "$status" -eq 3 ] || { echo "expected exit status 3, got $status"; exit 1; }

# The CLI regenerates AGENTS.md after a turn: the next turn starts anyway.
echo "- a learning" >>.build-kit/AGENTS.md

# A repeat waits for the slice it shows again.
set +e
node .build-kit/lib/gen-slice.cjs "Reminded loans" --run >/dev/null 2>"$WORK/err.txt"
set -e
grep -q "isn't built yet" "$WORK/err.txt" || { cat "$WORK/err.txt"; exit 1; }

build "Overdue loans"      # reads BookLent, not built
repeat "Reminded loans"    # the view again, reading ReminderSent (its own arrow)
build "Send reminder"      # takes ReminderSent over
build "Lend book"          # its scenario is given BookAdded, not built
build "Add book"           # takes BookAdded over: the contract is empty

# The learning is still the person's to commit: no scaffold took it.
git status --porcelain | grep -q "^ M .build-kit/AGENTS.md$" || { echo "a scaffold commit took AGENTS.md"; exit 1; }

if grep -q "^    event " lib/shop/model.ex; then echo "events left in the contract"; exit 1; fi
# Each producer took its event over as its short line, the module derived.
for e in BookAdded BookLent ReminderSent; do
  grep -q "^      event $e," lib/shop/model.ex || { echo "no short line for $e"; exit 1; }
done
if ls lib/shop/slices/*/{book_added,book_lent,reminder_sent}.ex >/dev/null 2>&1; then echo "an event module file was written"; exit 1; fi
# A board error: `reason — words`, a blank line, why (Datumo 0.7.108).
tr -s ' \n' ' ' <lib/shop/slices/lend_book/scenarios.ex |
  grep -qF 'expect {:error, :book_already_lent}, says: "Someone has this book already.", because: "A BookLent for it, not returned yet."' ||
  { cat lib/shop/slices/lend_book/scenarios.ex; echo "the refusal's words or because aren't the board's"; exit 1; }
mix format --check-formatted
mix datumo.leaves "Lend book" >leaves.txt && grep -q "LendBook.Input.generated/2" leaves.txt
mix datumo.leaves "Send reminder" >leaves.txt && grep -q "Processor.work/1" leaves.txt
rm leaves.txt

# Built in reverse, told in board order (order.json, board-order.cjs): each
# slice went next to its built neighbour (--after/--before, Datumo 0.7.97).
order=$(grep -oE '^    (state_change|state_view|automation) "[^"]+"' lib/shop/model.ex | sed -E 's/.*"(.*)"/\1/' | paste -sd'|')
[ "$order" = "Add book|Lend book|Overdue loans|Send reminder" ] || { echo "not in board order: $order"; exit 1; }
# The board's examples on the lines (P14), cast to the board's types, the
# generators' markers kept.
squashed=$(tr -s ' \n' ' ' <lib/shop/model.ex)
for line in 'loan_id: generated("l1")' 'due_on: ~D[2026-12-20]' 'rows: [[loan_id: "l1", due_on: ~D[2026-12-20]]]' \
  'sent_at: generated(~U[2026-12-21 09:00:00Z])' 'row: [loan_id: "l1", due_on: ~D[2026-12-20]]'; do
  grep -qF "$line" <<<"$squashed" || { echo "no example value: $line"; exit 1; }
done
# The repeat after the automation, reading what it sends and showing nothing (R10c).
tail -n 12 lib/shop/model.ex | tr -s ' \n' ' ' |
  grep -q 'repeats "Overdue loans", as: "Reminded loans" do reads \[Slices.SendReminder.ReminderSent\] read_model Slices.OverdueLoans.ReadModel, rows: \[\] end' ||
  { tail -n 15 lib/shop/model.ex; echo "the repeat doesn't read ReminderSent after Send reminder"; exit 1; }

# Each step a person sees names the board's screen (Datumo 0.7.102): a new
# app names its screens; the view the board draws without one has none.
grep -q 'screen "Catalogue desk"' lib/shop/model.ex || { echo "Add book has no screen \"Catalogue desk\""; exit 1; }
grep -q 'screen "Desk"' lib/shop/model.ex || { echo "Lend book has no screen \"Desk\""; exit 1; }
[ "$(grep -c '^ *screen "' lib/shop/model.ex)" -eq 2 ] || { grep -n 'screen "' lib/shop/model.ex; echo "a screen the board doesn't draw"; exit 1; }
node .build-kit/lib/screen-names.cjs | tee "$WORK/screens.txt"
grep -q "Every screen on the board is named as the page a person sees." "$WORK/screens.txt"

# The model against the board.
node .build-kit/lib/datumo-reference.cjs --include "Add book" --include "Lend book" --include "Overdue loans" --include "Send reminder"
mix datumo.validate --reference .build-kit/model.json >"$WORK/validate.txt"
cat "$WORK/validate.txt"
if grep -q "^the reference: " "$WORK/validate.txt"; then echo "the board reads forward"; exit 1; fi

# Who uses it: the lanes' access names as the model's actors, and the
# :actors rule holds.
node .build-kit/lib/gen-actors.cjs --run
grep -q 'actor :librarian, "Librarian", lanes: \["Librarian"\], people: \["Ada"\]' lib/shop/model.ex
# Ada's lane (Datumo 0.7.105): the librarian's access, and the step's `by`.
grep -q '^ *by "Ada"$' lib/shop/model.ex || { echo "Lend book isn't by Ada"; exit 1; }
mix format --check-formatted
# The architecture rules hold, :left_only too: the reminder is read after
# it's sent. Its stories wait for its leaves (an agent's), so not the whole
# suite.
mix test test/shop/rules_test.exs | tee "$WORK/rules.txt"
if grep -q "derived_modules" "$WORK/rules.txt"; then echo "a module the model derives is written by hand"; exit 1; fi

echo "e2e: the kit built the board's four slices and a repeat in reverse order"
