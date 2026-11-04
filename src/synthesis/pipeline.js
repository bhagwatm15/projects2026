import { callStage } from './client.js';
import { SEGMENTATION_SCHEMA, VALIDATION_SCHEMA, ROUTING_SCHEMA } from './schemas.js';
import {
  SYNTHESIS_SYSTEM,
  VALIDATION_SYSTEM,
  ROUTING_SYSTEM,
  ROUTING_WORKED_EXAMPLE,
  TEAM_ROSTER,
  rosterById,
} from './prompts.js';

export const MAX_RETRIES = 1;

/* ------------------------------------------------------------------ *
 * Dataset handling
 * ------------------------------------------------------------------ */

export function normalizeDataset(raw) {
  const items = Array.isArray(raw) ? raw : raw?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(
      'Expected an object with an "items" array (or a bare array of feedback items).',
    );
  }
  const missingId = items.findIndex((item) => !item?.id);
  if (missingId !== -1) {
    throw new Error(
      `Every feedback item needs an "id" — the item at position ${missingId} has none. IDs are what the validator audits against.`,
    );
  }
  const seen = new Set();
  const duplicates = [];
  for (const item of items) {
    if (seen.has(item.id)) duplicates.push(item.id);
    seen.add(item.id);
  }
  if (duplicates.length) {
    throw new Error(`Duplicate item IDs in the dataset: ${duplicates.join(', ')}.`);
  }

  return {
    name: raw?.dataset_name ?? 'Untitled dataset',
    note: raw?.note ?? null,
    sources: raw?.sources ?? [...new Set(items.map((i) => i.source).filter(Boolean))],
    items,
    itemsById: Object.fromEntries(items.map((item) => [item.id, item])),
  };
}

export function datasetSummary(dataset) {
  const bySource = {};
  const byAuthor = {};
  let rated = 0;
  let ratingTotal = 0;
  for (const item of dataset.items) {
    if (item.source) bySource[item.source] = (bySource[item.source] ?? 0) + 1;
    if (item.author) byAuthor[item.author] = (byAuthor[item.author] ?? 0) + 1;
    if (typeof item.rating === 'number') {
      rated += 1;
      ratingTotal += item.rating;
    }
  }
  const weeks = dataset.items.map((i) => i.week).filter((w) => typeof w === 'number');
  return {
    total: dataset.items.length,
    bySource,
    byAuthor,
    rated,
    meanRating: rated ? (ratingTotal / rated).toFixed(1) : null,
    weekRange: weeks.length ? [Math.min(...weeks), Math.max(...weeks)] : null,
  };
}

const datasetForPrompt = (dataset) => JSON.stringify({ items: dataset.items }, null, 1);

/* ------------------------------------------------------------------ *
 * Mechanical checks — run in code, independent of what any model claims.
 * A hallucinated ID is caught here whether or not the validator noticed.
 * ------------------------------------------------------------------ */

export function checkCitations(theme, itemsById) {
  const ids = theme.supporting_ids ?? [];
  const unknown = ids.filter((id) => !(id in itemsById));
  const seen = new Set();
  const duplicated = [];
  for (const id of ids) {
    if (seen.has(id)) duplicated.push(id);
    seen.add(id);
  }
  const distinct = seen.size;
  return {
    unknown,
    duplicated,
    distinct,
    countMatchesCitations: theme.prevalence === distinct,
    lowConfidenceRuleHolds: distinct >= 3 || theme.confidence === 'low',
    clean:
      unknown.length === 0 &&
      duplicated.length === 0 &&
      theme.prevalence === distinct &&
      (distinct >= 3 || theme.confidence === 'low'),
  };
}

export function checkAllCitations(themes, itemsById) {
  return Object.fromEntries(themes.map((t) => [t.id, checkCitations(t, itemsById)]));
}

/** Items no theme cited — the validator is asked to sweep these for safety signals. */
export function uncitedItems(themes, dataset) {
  const cited = new Set(themes.flatMap((t) => t.supporting_ids ?? []));
  return dataset.items.filter((item) => !cited.has(item.id));
}

/* ------------------------------------------------------------------ *
 * Stage 1 — segmentation
 * ------------------------------------------------------------------ */

function segmentationUser(dataset) {
  return [
    'Segment the following patient feedback dataset into themes.',
    '',
    'Each item has: id, source, author, week (0 = pre-enrollment), rating (1-5 or null), text.',
    'Cite items by their exact "id" value. Every id you cite must appear in the dataset below.',
    '',
    `Dataset (${dataset.items.length} items):`,
    datasetForPrompt(dataset),
  ].join('\n');
}

export async function runSegmentation({ dataset, signal }) {
  const { parsed, trace } = await callStage({
    stage: 'segmentation',
    system: SYNTHESIS_SYSTEM,
    user: segmentationUser(dataset),
    schema: SEGMENTATION_SCHEMA,
    signal,
  });
  const themes = (parsed.themes ?? []).map((theme, index) => ({
    ...theme,
    id: theme.id || `theme_${index + 1}`,
    revision: 0,
  }));
  if (!themes.length) throw new Error('Segmentation returned no themes.');
  return { themes, trace };
}

/* ------------------------------------------------------------------ *
 * Stage 2 — validation
 * ------------------------------------------------------------------ */

function validationUser(dataset, themes) {
  const orphans = uncitedItems(themes, dataset);
  return [
    'Audit the themes below against the complete raw dataset.',
    '',
    'Themes under audit:',
    JSON.stringify({ themes }, null, 1),
    '',
    `Complete dataset (${dataset.items.length} items — the ground truth for every check):`,
    datasetForPrompt(dataset),
    '',
    orphans.length
      ? `For reference, ${orphans.length} items were cited by no theme at all: ${orphans
          .map((i) => i.id)
          .join(', ')}. Sweep these for clinical safety signals too — escalation does not depend on a theme having picked the item up.`
      : 'Every item in the dataset was cited by at least one theme.',
    '',
    'Return one result object per theme under audit, keyed by that theme\'s "id" value in theme_id.',
    'Put safety items that no theme cited, or that were filed under an unrelated theme, in unassigned_escalations.',
  ].join('\n');
}

export async function runValidation({ dataset, themes, signal }) {
  const { parsed, trace } = await callStage({
    stage: 'validation',
    system: VALIDATION_SYSTEM,
    user: validationUser(dataset, themes),
    schema: VALIDATION_SCHEMA,
    signal,
  });
  return {
    results: parsed.results ?? [],
    unassignedEscalations: parsed.unassigned_escalations ?? [],
    trace,
  };
}

/* ------------------------------------------------------------------ *
 * Disposition — what happens to each theme after an audit round
 * ------------------------------------------------------------------ */

export const DISPOSITION = {
  ROUTABLE: 'routable',
  RETRYABLE: 'retryable',
  HUMAN: 'human',
  CLINICAL: 'clinical',
  HELD: 'held',
};

/**
 * A FLAGGED theme is only worth sending back to synthesis when the objection is
 * something a rewrite can fix. "verifiable" means the validator recomputed a
 * fact -- regenerate and it can be corrected. "judgment" means the data cannot
 * settle the disagreement, so a retry would only pressure the synthesis agent
 * into capitulating, which is precisely what the validator's "you gain nothing
 * by agreeing" rule exists to prevent. Those go to a human instead.
 */
export function dispositionFor(result, theme) {
  if (!result) return DISPOSITION.HELD;
  if (result.verdict === 'ESCALATED') return DISPOSITION.CLINICAL;
  if (result.verdict === 'VALIDATED') return DISPOSITION.ROUTABLE;
  const exhausted = (theme?.revision ?? 0) >= MAX_RETRIES;
  if (result.disagreement_type === 'judgment') return DISPOSITION.HUMAN;
  return exhausted ? DISPOSITION.HELD : DISPOSITION.RETRYABLE;
}

/* ------------------------------------------------------------------ *
 * Stage 2b — bounded retry
 * ------------------------------------------------------------------ */

function retryUser(dataset, theme, objection) {
  return [
    'A validation auditor rejected one of your themes. Regenerate that theme alone.',
    '',
    'Your previous version of the theme:',
    JSON.stringify(theme, null, 1),
    '',
    "The auditor's objection:",
    objection,
    '',
    'Re-derive the theme from the dataset. Correct what the objection gets right.',
    'If the objection is wrong, keep your position and say so in the description — do not concede a point the evidence does not support.',
    `Keep the id "${theme.id}" so the theme can be tracked. Return a themes array containing exactly this one theme.`,
    '',
    `Dataset (${dataset.items.length} items):`,
    datasetForPrompt(dataset),
  ].join('\n');
}

export async function runRetry({ dataset, theme, objection, signal }) {
  const { parsed, trace } = await callStage({
    stage: 'segmentation',
    system: SYNTHESIS_SYSTEM,
    user: retryUser(dataset, theme, objection),
    schema: SEGMENTATION_SCHEMA,
    signal,
  });
  const revised = (parsed.themes ?? [])[0];
  if (!revised) throw new Error(`The retry for "${theme.name}" returned no theme.`);
  return {
    theme: { ...revised, id: theme.id, revision: (theme.revision ?? 0) + 1 },
    trace,
  };
}

/* ------------------------------------------------------------------ *
 * Stage 3 — routing
 * ------------------------------------------------------------------ */

function routingUser({ dataset, themes, resultsByThemeId, destinations }) {
  const payload = themes.map((theme) => {
    const result = resultsByThemeId[theme.id];
    return {
      theme_id: theme.id,
      name: theme.name,
      description: theme.description,
      severity: theme.severity,
      confidence: theme.confidence,
      prevalence: result?.corrected_prevalence ?? theme.prevalence,
      supporting_ids: theme.supporting_ids,
      validation: {
        verdict: result?.verdict ?? 'VALIDATED',
        auditor_note: result?.reason ?? null,
        validated_by: result?.validated_by ?? 'auditor',
      },
      supporting_items: (theme.supporting_ids ?? [])
        .map((id) => dataset.itemsById[id])
        .filter(Boolean)
        .map(({ id, source, author, week, text }) => ({ id, source, author, week, text })),
    };
  });

  return [
    'Write the handoff documents for this run.',
    '',
    'Destinations available for this run — you may not route to anything outside this list:',
    destinations
      .map((t) => `- ${t.id} ("${t.name}", write it as a ${t.doc_type}): ${t.charter}`)
      .join('\n'),
    '',
    'Write one document per destination that has at least one validated theme below.',
    'Where several themes share a destination, they belong in that one document — do not write two documents for the same destination.',
    '',
    'Every theme below passed validation. Nothing else from the run is eligible.',
    JSON.stringify({ validated_themes: payload }, null, 1),
    '',
    'Quotes must be verbatim from the supporting_items text and attributed to the item id they came from.',
    "Prevalence figures come from the prevalence field, which is the auditor's recount.",
    '',
    'Target quality — an example of the depth, structure and hedging expected in one document:',
    ROUTING_WORKED_EXAMPLE,
  ].join('\n');
}

export async function runRouting({ dataset, themes, resultsByThemeId, signal }) {
  if (!themes.length) {
    throw new Error(
      'No themes survived validation, so there is nothing to route. Every theme was held, escalated, or is waiting on a human call.',
    );
  }

  const { parsed, trace } = await callStage({
    stage: 'routing',
    system: ROUTING_SYSTEM,
    user: routingUser({ dataset, themes, resultsByThemeId, destinations: TEAM_ROSTER }),
    schema: ROUTING_SCHEMA,
    signal,
  });

  const documents = (parsed.documents ?? []).map((doc, index) => ({
    ...doc,
    key: `${doc.destination}_${index}`,
    destination_name: rosterById[doc.destination]?.name ?? doc.destination,
  }));
  if (!documents.length) throw new Error('Routing returned no documents.');
  return { documents, trace };
}

/* ------------------------------------------------------------------ *
 * Reporting helpers
 * ------------------------------------------------------------------ */

export function wordCount(doc) {
  return [doc.title, doc.body, doc.recommended_action, doc.metric, doc.caveat]
    .filter(Boolean)
    .join(' ')
    .split(/\s+/)
    .filter(Boolean).length;
}

/** Quotes are checked against the dataset in code — the model is not trusted to have copied them faithfully. */
export function checkQuotes(doc, itemsById) {
  return (doc.evidence ?? []).map((ev) => {
    const item = itemsById[ev.item_id];
    if (!item) return { ...ev, status: 'unknown_id' };
    const haystack = String(item.text ?? '').toLowerCase();
    const needle = String(ev.quote ?? '')
      .toLowerCase()
      .replace(/^["'“‘]+|["'”’.]+$/g, '')
      .trim();
    return { ...ev, status: needle && haystack.includes(needle) ? 'verbatim' : 'not_verbatim' };
  });
}
