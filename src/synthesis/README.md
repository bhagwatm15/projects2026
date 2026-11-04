# Patient Feedback Synthesis

Three agents in sequence over a feedback JSON file, served at `/synthesis.html`.
The existing sentiment analyzer at `/` is untouched.

```
dataset ──▶ synthesis ──▶ validation ──┬─▶ routing ──▶ editable handoff docs
            (sonnet-5)    (opus-5)     │
                             ▲         ├─▶ clinical review   (bypasses routing)
                             └─ retry ─┤
                              (1 max)  └─▶ held / human call (never routed)
```

## Running it

```bash
node server.js        # the API proxy, port 3001
npm run dev           # vite, then open /synthesis.html
```

`ANTHROPIC_API_KEY` must be set for `server.js`. On Vercel the same key is read by
`api/analyze.js`; `vercel.json` raises that function's ceiling to 60s because the
validation stage runs Opus 5 over the whole dataset and will exceed the 10s default.

## Design decisions worth knowing

**Prompts are hard-coded** (`prompts.js`). A run is only reproducible if the prompt
that produced it is in version control, so changing one is a code change.

**Stage contracts are enforced by the API**, not by parsing prose. Each call sends
`output_config.format = {type: 'json_schema', schema}` (`schemas.js`), so the model
cannot return a shape the next stage can't read. `extractJson` in `client.js` is a
fallback for the case where structured output is unavailable.

**Mechanical checks run in code, not in a model** (`checkCitations`, `checkQuotes`).
Hallucinated item IDs, miscounts, duplicate citations, confidence-rule violations and
fabricated quotes are caught deterministically whether or not the validator noticed
them. These are displayed separately from the auditor's verdict, because an agent
agreeing with another agent is not evidence.

**Retry is bounded to one pass, and only for disagreements a retry can fix.** The
validator classifies each objection as `verifiable` or `judgment`. Verifiable ones
(a miscount, a bad ID) go back to synthesis once with the objection attached, then
get re-audited. Judgment ones (is two mentions a trend?) are *not* retried: the data
cannot settle them, so a second pass would only pressure the analyst into
capitulating — exactly what "you gain nothing by agreeing" exists to prevent. Those
surface to a human with both positions.

**Only VALIDATED themes reach routing**, enforced structurally: ineligible themes are
never put in the routing payload. A human-promoted theme is passed with
`validated_by: 'human_override'` so the override is visible rather than silent.
Everything withheld is named in a "Not routed" section — nothing disappears quietly.

## Files

| File | Role |
|---|---|
| `prompts.js` | The three system prompts, the worked example, the team roster |
| `schemas.js` | JSON schema contract per stage |
| `client.js` | One call to `/api/analyze`; model and effort per stage |
| `pipeline.js` | User-turn assembly, mechanical checks, disposition logic |
| `App.jsx` | The four-stage UI |
