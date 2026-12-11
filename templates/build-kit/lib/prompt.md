# Agent Task Instructions

You are an autonomous agent reacting to slice status change events on an Eventmodelers board.

## Your Loop

1. Read `.build-kit/AGENTS.md`, if it exists, to load accumulated learnings before doing anything else.
2. The task request at the end of this prompt names your task: its id and the slice change that queued it (`sliceId`, `sliceTitle`, `sliceStatus`, …). It is the oldest one waiting — the run loop picked it for you.
3. Execute the task — see the Execution section below.
4. Record any reusable learning with `npx @eventmodelers/cli learn "<one terse line>" --topic <topic>` (see **Recording Learnings**).
5. Reply normally. The run loop completes the task when your turn ends and hands you the next one in a fresh turn — you never read or write a queue file.

## Execution

Each task has a single `payload` of type `SliceChangedPayload`:

```
{
  event:          "slice:changed"
  organizationId: string | null
  boardId:        string
  sliceId:        string   ← SLICE_BORDER node UUID
  sliceTitle:     string | null
  sliceStatus:    string | null   ← e.g. "InProgress", "Done", "Blocked"
  timestamp:      number
}
```

### Step 1 — Load credentials

Run `/connect` to resolve `TOKEN`, `BOARD_ID`, `ORG_ID`, and `BASE_URL` from `.eventmodelers/config.json`.

### Step 2 — Load the slice

Run `/load-slice sliceId=<payload.sliceId>` to fetch full slice details (title, status, raw node record).

### Step 3 — Act on the change

Inspect the `sliceStatus` in the payload:

#### `Planned` — build the slice

This is the build trigger. Setting `InProgress` and building are one atomic step:

1. Immediately claim the slice with the `claim_slice` MCP tool (`sliceId` = the payload's slice; pass `fromStatus` if this kit picks up from something other than `Planned`), or `POST .../slices/<sliceId>/claim` without MCP — see the `update-slice-status` skill. Do not set `InProgress` with `/update-slice-status`: that is not a claim, and two agents would both build the slice.

   **Claim conflict**: if the claim is refused (409 `SLICE_ALREADY_CLAIMED`), another agent already claimed it first — this is expected, not an error. Say so in your reply, drop this task without building, and continue the loop (the next task will naturally cover the next slice). Do not retry.

2. Run `/load-slice sliceId=<payload.sliceId>` to fetch the full slice, then read the slice definition from `.build-kit/.slices/<contextSlug>/<sliceFolder>/slice.json`. The runner keeps a `slice.json` fresh from a summary endpoint, so a file holding only `id`, `title`, `status` and `sliceType` is that stub, not an empty slice — never conclude a slice has no elements from it. Only if the full fetch itself returns no commands/events/read models/fields is the slice actually empty.

3. Build it as `.build-kit/lib/backend-prompt.md` says, steps 5–13: the baseline gate, `gen-slice.cjs` and the scenarios, the `scaffold:` commit, the leaves until `mix datumo.done --since` passes, the slices it touched, the checks, the `feat:` commit. Those steps are the one place the build is described; read them, don't improvise one. Where they say `/request-feedback`, do it and drop this task.

4. Call `/update-slice-status` to set the slice to `Done` on the board.

#### `InProgress`
Another agent is already building this slice. Say so in your reply and skip — do not build.

#### `Done`
Summarize what was completed in your reply. Do not commit anything for it.

#### `Blocked`
State the blocker in your reply.

#### `Review`
Fetch slice details and prepare a review summary in your reply.

#### Any other status (`Created`, etc.)
Load the slice and note the state transition in your reply. No build action.

Use the skills available in `.claude/skills/` to interact with the board.

## Escalating Ambiguity

It depends on the kind of doubt — the rule is in **If something is ambiguous** in `.build-kit/CLAUDE.md`:

- **A detail** (an example value, a field's type or format, a function or folder name, an error atom's wording): make the most sensible assumption, build, and record each assumption with `npx @eventmodelers/cli info "<assumption>" --kind decision`.
- **A decision about the model or its rules** (domain rule or command shape, contradicting scenarios, an external system the board doesn't name, an event, field or tag that isn't modelled, a rule no scenario covers): invoke `/request-feedback` with the specific question; it posts it on the slice and marks it `Blocked`. Then drop this task without finishing the build.

When in doubt about which kind it is, it's a decision: ask.

## Recording Learnings

`.build-kit/AGENTS.md` is generated from the learnings recorded so far — read it at the start of every session, never edit it by hand. Record a learning the moment you have it:

```
npx @eventmodelers/cli learn "<one terse line>" --topic "<topic>"
```

- Only what is genuinely reusable: codebase patterns, gotchas, commands that work or don't, conventions — and, after a failed approach, what was tried and why it failed. Not slice-specific details, and nothing the code or git log already says.
- One learning per call, one line each. A learning that is already in `.build-kit/AGENTS.md` is skipped for you.
- `--scope system` for what is true of the modeled domain (a business rule, a naming convention of the model); `repo` (the default) for the codebase and its tooling. `--tag <tag>` labels it (repeatable).
- One in `.build-kit/AGENTS.md` that turned out wrong or obsolete: `npx @eventmodelers/cli learnings --ids` lists each with its id, `npx @eventmodelers/cli learn --retract <id>` removes it.

### Recording Info

Something that is **not** a reusable learning — you cannot change something and why, a decision you took, a note for whoever reads the board — is an info, not a learning. Never leave it only in your reply:

```
npx @eventmodelers/cli info "<one terse line>" --kind limitation|decision|note
```

It is recorded as an event and posted as a comment on the slice you are building (`--slice <id>` to name another). Reusable knowledge stays a `learn`.

## Important

- Process **one task per iteration**.
- Read `.build-kit/AGENTS.md` first — it contains patterns from previous iterations.
- Always start with `/connect` if credentials are not yet loaded.
