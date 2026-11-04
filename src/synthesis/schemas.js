// Stage contracts.
//
// Each is sent as output_config.format = {type: 'json_schema', schema} so the
// Messages API constrains the response to the shape rather than us hoping the
// model honoured "return strict JSON only". Fields mirror what each system
// prompt asks for; `id` fields are handles so a theme can be tracked across the
// three stages and through a retry.

const str = { type: 'string' };
const strArray = { type: 'array', items: { type: 'string' } };

export const SEGMENTATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['themes'],
  properties: {
    themes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'name',
          'description',
          'severity',
          'supporting_ids',
          'prevalence',
          'confidence',
        ],
        properties: {
          id: {
            type: 'string',
            description:
              'Stable lowercase slug identifying this theme, e.g. "tablet_connectivity". Reused verbatim if the theme is regenerated.',
          },
          name: str,
          description: { type: 'string', description: 'One sentence.' },
          severity: { type: 'string', enum: ['low', 'medium', 'high', 'critical'] },
          supporting_ids: {
            ...strArray,
            description: 'Exact item IDs from the dataset that genuinely support this theme.',
          },
          prevalence: { type: 'integer' },
          confidence: { type: 'string', enum: ['low', 'medium', 'high'] },
        },
      },
    },
  },
};

export const VALIDATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['results', 'unassigned_escalations'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'theme_id',
          'theme_name',
          'verdict',
          'disagreement_type',
          'reason',
          'corrected_prevalence',
          'escalations',
        ],
        properties: {
          theme_id: {
            type: 'string',
            description: 'The id of the theme under audit, copied verbatim.',
          },
          theme_name: str,
          verdict: { type: 'string', enum: ['VALIDATED', 'FLAGGED', 'ESCALATED'] },
          disagreement_type: {
            type: ['string', 'null'],
            enum: ['verifiable', 'judgment', null],
          },
          reason: {
            type: 'string',
            description:
              'What you checked and what you found. On FLAGGED, state the objection concretely enough that the synthesis agent could act on it.',
          },
          corrected_prevalence: {
            type: 'integer',
            description: 'Your own recount, not the count the synthesis agent claimed.',
          },
          escalations: {
            ...strArray,
            description:
              'Item IDs within this theme requiring clinical review (dizziness, oxygen desaturation, chest symptoms, worsening condition).',
          },
        },
      },
    },
    unassigned_escalations: {
      type: 'array',
      description:
        'Items requiring clinical review that no theme cited, or that the synthesis categorized as something else. Escalation is independent of how the synthesis grouped the item.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['item_id', 'reason'],
        properties: { item_id: str, reason: str },
      },
    },
  },
};

export const ROUTING_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['documents'],
  properties: {
    documents: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: [
          'destination',
          'doc_type',
          'title',
          'body',
          'evidence',
          'evidence_counts',
          'recommended_action',
          'metric',
          'caveat',
          'source_theme_ids',
        ],
        properties: {
          destination: {
            type: 'string',
            enum: ['growth_enrollment', 'care_ops', 'engineering', 'product_roadmap'],
          },
          doc_type: { type: 'string', enum: ['memo', 'brief', 'ticket'] },
          title: str,
          body: {
            type: 'string',
            description:
              'The document prose. Title, action, metric and caveat are separate fields — do not repeat them here. Whole document under 200 words.',
          },
          evidence: {
            type: 'array',
            description: '1-2 short verbatim quotes, each attributed to its item ID.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['item_id', 'quote'],
              properties: { item_id: str, quote: str },
            },
          },
          evidence_counts: {
            type: 'string',
            description:
              'How many feedback items stand behind this, e.g. "9 items across 4 enrollment calls".',
          },
          recommended_action: str,
          metric: {
            type: 'string',
            description: 'The measurement that would show whether the action worked.',
          },
          caveat: {
            type: 'string',
            description:
              'What this evidence cannot establish. Required where the recommendation touches insurance, billing or reimbursement.',
          },
          source_theme_ids: strArray,
        },
      },
    },
  },
};
