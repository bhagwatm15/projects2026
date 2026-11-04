// Thin wrapper over the existing /api/analyze proxy, which forwards a Messages
// API body to api.anthropic.com with the server-side key attached.
//
// Model assignment per stage: segmentation and routing run on Sonnet 5,
// validation on Opus 5. The validator is the stage where a weaker model does the
// most damage -- an auditor that agrees is worth nothing -- so the reasoning
// budget goes there.

export const STAGE_MODELS = {
  segmentation: { model: 'claude-sonnet-5', effort: 'high' },
  validation: { model: 'claude-opus-5', effort: 'high' },
  routing: { model: 'claude-sonnet-5', effort: 'medium' },
};

const MAX_TOKENS = 16000;

/**
 * Pull the first balanced JSON object out of a string, tolerating code fences
 * and any preamble. Only used when structured output is unavailable -- with
 * output_config.format the text block is already schema-valid JSON.
 */
export function extractJson(text) {
  const trimmed = String(text ?? '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    /* fall through to brace scanning */
  }

  const start = trimmed.indexOf('{');
  if (start === -1) throw new Error('No JSON object found in model response.');

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else if (ch === '"') {
      inString = !inString;
    } else if (!inString && ch === '{') {
      depth += 1;
    } else if (!inString && ch === '}') {
      depth -= 1;
      if (depth === 0) return JSON.parse(trimmed.slice(start, i + 1));
    }
  }
  throw new Error('Model response contained an unterminated JSON object.');
}

function joinText(content) {
  return (content ?? [])
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('')
    .trim();
}

/**
 * One structured-output call. Returns the parsed object plus a trace record.
 * Throws with a message worth showing the user -- never a bare "failed".
 */
export async function callStage({ stage, system, user, schema, signal }) {
  const config = STAGE_MODELS[stage];
  if (!config) throw new Error(`Unknown stage "${stage}".`);

  const body = {
    model: config.model,
    max_tokens: MAX_TOKENS,
    system,
    messages: [{ role: 'user', content: user }],
    thinking: { type: 'adaptive' },
    output_config: {
      effort: config.effort,
      format: { type: 'json_schema', schema },
    },
  };

  const startedAt = Date.now();
  let response;
  try {
    response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new Error(
      `Could not reach /api/analyze (${err.message}). In local dev this needs "node server.js" running alongside "npm run dev".`,
    );
  }

  const elapsedMs = Date.now() - startedAt;
  const raw = await response.text();

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(
      `The proxy returned a non-JSON response (HTTP ${response.status}). First 200 characters: ${raw.slice(0, 200)}`,
    );
  }

  if (!response.ok || payload.type === 'error' || payload.error) {
    const detail =
      payload?.error?.message ?? payload?.error ?? payload?.message ?? `HTTP ${response.status}`;
    throw new Error(`${config.model} request failed: ${detail}`);
  }

  if (payload.stop_reason === 'refusal') {
    throw new Error(
      `${config.model} declined this request (${payload.stop_details?.category ?? 'no category given'}).`,
    );
  }

  if (payload.stop_reason === 'max_tokens') {
    throw new Error(
      `${config.model} hit the ${MAX_TOKENS}-token output cap, so the response is truncated. Reduce the dataset or raise MAX_TOKENS in client.js.`,
    );
  }

  const text = joinText(payload.content);
  if (!text) throw new Error(`${config.model} returned no text content.`);

  let parsed;
  try {
    parsed = payload.parsed_output ?? extractJson(text);
  } catch (err) {
    throw new Error(`Could not parse ${stage} output as JSON: ${err.message}`);
  }

  return {
    parsed,
    trace: {
      stage,
      model: config.model,
      effort: config.effort,
      elapsedMs,
      usage: payload.usage ?? null,
      system,
      user,
      rawText: text,
    },
  };
}
