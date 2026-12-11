#!/usr/bin/env bash
# The kit end to end on a small board (test/fixtures/lending): a new Datumo
# app, the kit's scripts building its three slices in an order that needs the
# deferred read, the scenarios, and the checks a slice passes before its
# leaves are written.
#
#   test/e2e.sh [WORKDIR]       DATUMO_NEW="mix datumo.new" by default
set -euo pipefail

KIT=$(cd "$(dirname "$0")/.." && pwd)
WORK=${1:-$(mktemp -d)}
APP="$WORK/shop"
DATUMO_NEW=${DATUMO_NEW:-mix datumo.new}

rm -rf "$APP"
$DATUMO_NEW "$APP" --no-phoenix --install
cd "$APP"
git init -q && git add -A && git -c user.name=kit -c user.email=kit@example.com commit -qm app

mkdir -p .build-kit/lib
cp -r "$KIT/test/fixtures/lending/." .build-kit/
cp "$KIT"/templates/build-kit/lib/{board.cjs,gen-slice.cjs,datumo-reference.cjs,scenarios_from_board.exs} .build-kit/lib/

build() {
  local out revisit
  out=$(node .build-kit/lib/gen-slice.cjs "$1" --run)
  echo "$out"
  revisit=$(echo "$out" | sed -n 's/^# \(.*\): its scenarios name.*/\1/p')
  local titles=("$1")
  while IFS= read -r t; do [ -n "$t" ] && titles+=("$t"); done <<<"$revisit"
  mix run --no-start .build-kit/lib/scenarios_from_board.exs "${titles[@]}" --write || true
}

# An automation before its to-do view: put back for later (exit status 3).
set +e
node .build-kit/lib/gen-slice.cjs "Send reminder" --run
status=$?
set -e
[ "$status" -eq 3 ] || { echo "expected exit status 3, got $status"; exit 1; }

build "Lend book"
build "Overdue loans"      # reads BookLent now, ReminderSent later
build "Send reminder"      # gen.reads hands the view ReminderSent

grep -q "Slices.SendReminder.ReminderSent" lib/shop/model.ex
mix compile --warnings-as-errors
mix format --check-formatted
mix datumo.leaves "Lend book" >leaves.txt && grep -q "LendBook.generated/1" leaves.txt
mix datumo.leaves "Send reminder" >leaves.txt && grep -q "Processor.work/1" leaves.txt
rm leaves.txt

# The model against the board.
node .build-kit/lib/datumo-reference.cjs --include "Lend book" --include "Overdue loans" --include "Send reminder"
mix datumo.validate --reference .build-kit/model.json

echo "e2e: the kit built the board's three slices"
