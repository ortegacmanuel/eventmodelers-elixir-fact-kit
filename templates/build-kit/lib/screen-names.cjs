#!/usr/bin/env node
//
// The board's screens whose names aren't the page a person sees, each with a
// proposed name (Datumo 0.7.102 names each step's screen from the board).
//
//   node .build-kit/lib/screen-names.cjs [slices-dir]
//
// A screen is named as the person would say it: not a module (`LendBook`),
// a command's, an event's or a read model's name, nor a placeholder ("UI").
// Copies of one screen named otherwise are one page: the original's name.
// Report only: the board's owner renames each, one write at a time, after
// confirming. Exit status 0 either way.

const board = require("./board.cjs");

const [slicesDir = ".build-kit/.slices"] = process.argv.slice(2);
const { jsons } = board.load(slicesDir);
const proposals = board.screenProposals(jsons);

if (proposals.length === 0) {
  console.log("Every screen on the board is named as the page a person sees.");
} else {
  for (const p of proposals) {
    console.log(`${p.slice}: screen ${JSON.stringify(p.screen)} is ${p.why}; propose ${JSON.stringify(p.proposed)}`);
  }
  console.log(`\n${proposals.length} screen name(s) to propose; the board's owner renames them.`);
}
