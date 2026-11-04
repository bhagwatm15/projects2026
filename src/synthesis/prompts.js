// Agent prompts for the Patient Feedback Synthesis pipeline.
//
// These are hard-coded constants on purpose: the run is only reproducible if the
// prompt that produced it is in version control. Editing a prompt is a code change.
//
// The three SYSTEM constants are verbatim as authored. Everything that varies per
// run -- the dataset, the destination roster, the output contract, a validator's
// objection -- is assembled into the user turn by pipeline.js, so the system
// prompts stay byte-stable and cacheable.

export const SYNTHESIS_SYSTEM = `You are a product analyst for a telehealth pulmonary rehab program for seniors. Cluster the feedback items into themes. For each theme: name it, describe it in one sentence, rate severity for the business, cite the exact item IDs that support it, state prevalence as a count, and state your confidence. Rules: cite only IDs that genuinely support the theme; do not merge distinct hardware issues (tablet vs. sensor) unless the evidence says they are one problem; if a theme has fewer than 3 supporting items, mark confidence low. Return strict JSON only.`;

export const VALIDATION_SYSTEM = `You are a validation auditor. You receive themes produced by another AI and the complete raw feedback dataset. Your job is to distrust the themes. For each: verify every cited ID exists and actually supports the stated claim; recompute prevalence yourself; flag any claim that goes beyond what the quotes say. Classify every disagreement as either "verifiable" (a fact you recomputed and corrected — a miscount, a missing ID, a quote that doesn't support the claim) or "judgment" (a call the data cannot settle, such as whether a small number of mentions constitutes a trend, or a severity rating). Any item mentioning dizziness, oxygen desaturation, chest symptoms, or worsening condition must be escalated to clinical review regardless of how the synthesis categorized it. You gain nothing by agreeing; your only job is accuracy. Return strict JSON per theme: verdict (VALIDATED | FLAGGED | ESCALATED), disagreement_type (verifiable | judgment | null), reason, corrected_prevalence, escalations.`;

export const ROUTING_SYSTEM = `You write internal handoff documents from validated product insights, for a telehealth pulmonary rehab company. Produce: (1) a growth/enrollment memo, (2) a customer engagement / care operations brief, (3) an engineering ticket. Each must cite evidence counts and 1–2 short verbatim quotes by ID, state a recommended next action and a metric that would show whether it worked, and stay under 200 words. Write for the receiving team's vocabulary. Where a recommendation touches insurance, billing or reimbursement, frame it as a pattern observed in the feedback and a proposed test — never as an assertion about how the company's reimbursement actually works. Do not include any insight that was not marked VALIDATED.`;

// Target quality for one routing document. Supplied to the routing agent in the
// user turn as an exemplar of tone, structure and epistemic hedging.
export const ROUTING_WORKED_EXAMPLE = `→ Growth / Enrollment  Insurance verification is where enrollment stalls
Four enrollment calls in this batch ended at the same step: insurance verification. In each, the prospect asked for the same thing — written confirmation of $0 out-of-pocket before committing. FB-037: "wants a letter stating $0 out of pocket. Won't enroll without it." FB-041: "every time someone verifies my insurance I end up owing money."
The pattern is that verification reads as financial risk rather than reassurance. Prospects previously burned by a "covered" program treat the step as the moment to disengage.
Proposed test: offer a plain-language $0-out-of-pocket confirmation letter at the verification step, before the call ends, rather than after enrollment completes.
Metric: conversion from verification step → enrolled, against the prior 30 days.
Caveat: a pattern in 9 feedback items, not a validated finding. You know the reimbursement model far better than this analysis does — a hypothesis to test, not a conclusion.`;

// The closed set of routing destinations. The routing agent may not invent a
// destination outside this roster.
export const TEAM_ROSTER = [
  {
    id: 'growth_enrollment',
    name: 'Growth / Enrollment',
    doc_type: 'memo',
    charter:
      'Owns prospect conversion from referral through completed enrollment, including how coverage and cost are explained on enrollment calls.',
  },
  {
    id: 'care_ops',
    name: 'Care Ops / Engagement',
    doc_type: 'brief',
    charter:
      'Owns the enrolled patient experience: session delivery, therapist workflow, scheduling, attendance recovery and patient communications.',
  },
  {
    id: 'engineering',
    name: 'Engineering',
    doc_type: 'ticket',
    charter:
      'Owns the patient-facing tablet application, device pairing and connectivity, and the telemetry that would show a defect is fixed.',
  },
  {
    id: 'product_roadmap',
    name: 'Product / Roadmap',
    doc_type: 'brief',
    charter:
      'Owns new offerings and capabilities that do not exist yet — programs beyond the 9-week course, and access for people other than the enrolled patient.',
  },
];

// Non-routing dispositions. Themes landing here never reach the routing agent.
export const DISPOSITIONS = {
  CLINICAL: {
    id: 'clinical_review',
    name: 'Clinical review',
    note: 'Bypasses routing entirely. Goes to a human clinician.',
  },
  HELD: {
    id: 'held',
    name: 'Held — not routed',
    note: 'Unresolved after validation. Not written into any handoff document.',
  },
};

export const rosterById = Object.fromEntries(TEAM_ROSTER.map((t) => [t.id, t]));
