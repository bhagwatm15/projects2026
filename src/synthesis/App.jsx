import { useCallback, useMemo, useRef, useState } from 'react';
import './styles.css';
import { TEAM_ROSTER, rosterById, DISPOSITIONS } from './prompts.js';
import { STAGE_MODELS } from './client.js';
import {
  normalizeDataset,
  datasetSummary,
  checkAllCitations,
  runSegmentation,
  runValidation,
  runRetry,
  runRouting,
  dispositionFor,
  checkQuotes,
  wordCount,
  DISPOSITION,
  MAX_RETRIES,
} from './pipeline.js';

/* ================================================================== *
 * Small presentational pieces
 * ================================================================== */

function Rail({ states }) {
  const steps = [
    ['Dataset', 'dataset'],
    ['Synthesis', 'segmentation'],
    ['Validation', 'validation'],
    ['Routing', 'routing'],
  ];
  return (
    <div className="rail">
      {steps.map(([label, key], i) => (
        <div key={key} className="rail-step" data-state={states[key]}>
          <span className="rail-num">{states[key] === 'done' ? '✓' : i + 1}</span>
          <b>{label}</b>
        </div>
      ))}
    </div>
  );
}

function Working({ message }) {
  return (
    <div className="working">
      <span className="spinner" aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}

function ErrorBox({ title, message }) {
  return (
    <div className="err" role="alert">
      <b>{title}</b>
      {message}
    </div>
  );
}

function Trace({ traces }) {
  if (!traces.length) return null;
  return (
    <details className="trace">
      <summary>
        Run trace — {traces.length} call{traces.length === 1 ? '' : 's'}
      </summary>
      {traces.map((t, i) => (
        <div key={i}>
          <div className="trace-meta">
            <b>{t.stage}</b> · {t.model} · effort {t.effort} · {(t.elapsedMs / 1000).toFixed(1)}s
            {t.usage
              ? ` · ${t.usage.input_tokens ?? '?'} in / ${t.usage.output_tokens ?? '?'} out`
              : ''}
          </div>
          <pre>{t.rawText}</pre>
        </div>
      ))}
    </details>
  );
}

/** Item IDs as chips; clicking one reveals the underlying feedback item. */
function IdChips({ ids, itemsById, onPeek }) {
  return (
    <div className="ids">
      {(ids ?? []).map((id, i) => {
        const known = id in itemsById;
        return (
          <button
            key={`${id}-${i}`}
            type="button"
            className={`id-chip${known ? '' : ' bad'}`}
            title={known ? itemsById[id].text : 'This ID does not exist in the dataset'}
            onClick={() => known && onPeek(id)}
          >
            {id}
          </button>
        );
      })}
    </div>
  );
}

function ItemPeek({ item, onClose }) {
  if (!item) return null;
  return (
    <div className="item-peek">
      <div className="meta">
        {item.id} · {item.source} · {item.author}
        {typeof item.week === 'number' ? ` · week ${item.week}` : ''}
        {typeof item.rating === 'number' ? ` · rated ${item.rating}/5` : ''}
        {'  '}
        <button type="button" className="small" style={{ marginLeft: 6 }} onClick={onClose}>
          close
        </button>
      </div>
      {item.text}
    </div>
  );
}

/** Deterministic checks, reported separately from any model's opinion. */
function MechChecks({ check, theme }) {
  const problems = [];
  if (check.unknown.length)
    problems.push(`${check.unknown.length} cited ID(s) are not in the dataset: ${check.unknown.join(', ')}`);
  if (check.duplicated.length)
    problems.push(`Duplicate citations: ${[...new Set(check.duplicated)].join(', ')}`);
  if (!check.countMatchesCitations)
    problems.push(`Claims prevalence ${theme.prevalence} but cites ${check.distinct} distinct items`);
  if (!check.lowConfidenceRuleHolds)
    problems.push(`Only ${check.distinct} supporting items but confidence is "${theme.confidence}" — the prompt requires low`);

  return (
    <div className="mech">
      {problems.length === 0 ? (
        <div className="mech-line ok">
          <span className="mark">✓</span>
          <span>Citations, count and the confidence rule all check out.</span>
        </div>
      ) : (
        problems.map((p, i) => (
          <div key={i} className="mech-line">
            <span className="mark">!</span>
            <span>{p}</span>
          </div>
        ))
      )}
    </div>
  );
}

/* ================================================================== *
 * Stage 1 — dataset
 * ================================================================== */

function DatasetPanel({ dataset, error, onLoad }) {
  const [over, setOver] = useState(false);
  const inputRef = useRef(null);

  const read = useCallback(
    (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => onLoad(file.name, String(reader.result));
      reader.onerror = () => onLoad(file.name, null, 'The file could not be read.');
      reader.readAsText(file);
    },
    [onLoad],
  );

  const summary = dataset ? datasetSummary(dataset) : null;

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>1 · Feedback dataset</h2>
        <span className="sub">{dataset ? dataset.name : 'JSON with an "items" array'}</span>
      </div>
      <div className="panel-body">
        {error && <ErrorBox title="That file could not be used" message={error} />}

        {!dataset ? (
          <div
            className={`dropzone${over ? ' over' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              read(e.dataTransfer.files?.[0]);
            }}
          >
            <input
              ref={inputRef}
              id="file-input"
              type="file"
              accept=".json,application/json"
              onChange={(e) => read(e.target.files?.[0])}
            />
            Drop the feedback JSON here, or <label htmlFor="file-input">choose a file</label>
            <div style={{ marginTop: 8, fontSize: 13, color: 'var(--faint)' }}>
              Every item needs a stable <code>id</code> — that is what the validator audits against.
            </div>
          </div>
        ) : (
          <>
            <div className="stats">
              <div className="stat">
                <div className="k">Items</div>
                <div className="v">{summary.total}</div>
              </div>
              <div className="stat">
                <div className="k">Sources</div>
                <div className="v">{Object.keys(summary.bySource).length}</div>
              </div>
              {summary.weekRange && (
                <div className="stat">
                  <div className="k">Weeks</div>
                  <div className="v">
                    {summary.weekRange[0]}–{summary.weekRange[1]}
                  </div>
                </div>
              )}
              <div className="stat">
                <div className="k">Rated</div>
                <div className="v">{summary.rated}</div>
              </div>
              {summary.meanRating && (
                <div className="stat">
                  <div className="k">Mean rating</div>
                  <div className="v">{summary.meanRating}</div>
                </div>
              )}
            </div>

            <div className="breakdown">
              {Object.entries(summary.bySource)
                .sort((a, b) => b[1] - a[1])
                .map(([k, v]) => (
                  <span key={k}>
                    <code>{k}</code> {v}
                    {'   '}
                  </span>
                ))}
            </div>
            {dataset.note && (
              <div className="breakdown" style={{ marginTop: 8, fontStyle: 'italic' }}>
                {dataset.note}
              </div>
            )}
            <div className="actions">
              <button type="button" className="small" onClick={() => inputRef.current?.click()}>
                Replace file
              </button>
              <span className="note">Loading a different file clears the whole run.</span>
              <input
                ref={inputRef}
                type="file"
                accept=".json,application/json"
                style={{ display: 'none' }}
                onChange={(e) => read(e.target.files?.[0])}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/* ================================================================== *
 * Stage 4 — one editable handoff document
 * ================================================================== */

function DocCard({ doc, itemsById, onChange }) {
  const words = wordCount(doc);
  const quotes = checkQuotes(doc, itemsById);
  const set = (field) => (e) => onChange({ ...doc, [field]: e.target.value });

  return (
    <div className="doc">
      <div className="doc-head">
        <span className="doc-dest">{doc.destination_name}</span>
        <span className="tag plain">{doc.doc_type}</span>
        <span className="spacer" style={{ flex: '1 1 auto' }} />
        <span className={`wc${words > 200 ? ' over' : ''}`}>
          {words} words{words > 200 ? ' — over the 200-word limit' : ''}
        </span>
      </div>
      <div className="doc-body">
        <div className="field">
          <label>Title</label>
          <input className="title-input" value={doc.title ?? ''} onChange={set('title')} />
        </div>
        <div className="field">
          <label>Body</label>
          <textarea value={doc.body ?? ''} onChange={set('body')} style={{ minHeight: 120 }} />
        </div>
        <div className="field">
          <label>Evidence — {doc.evidence_counts}</label>
          <div className="quotes" style={{ borderTop: 'none', paddingTop: 0 }}>
            {quotes.length === 0 && <span className="empty">No quotes cited.</span>}
            {quotes.map((q, i) => (
              <div className="quote" key={i}>
                <span className="qid">{q.item_id}</span>
                <span className="qt">
                  “{q.quote}”
                  {q.status === 'verbatim' && (
                    <span className="tag sev-low" style={{ marginLeft: 7 }}>
                      verbatim
                    </span>
                  )}
                  {q.status === 'not_verbatim' && (
                    <span className="tag sev-high" style={{ marginLeft: 7 }}>
                      not found in {q.item_id}
                    </span>
                  )}
                  {q.status === 'unknown_id' && (
                    <span className="tag sev-critical" style={{ marginLeft: 7 }}>
                      no such item
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="field">
          <label>Recommended next action</label>
          <textarea
            value={doc.recommended_action ?? ''}
            onChange={set('recommended_action')}
            style={{ minHeight: 56 }}
          />
        </div>
        <div className="field">
          <label>Metric</label>
          <textarea value={doc.metric ?? ''} onChange={set('metric')} style={{ minHeight: 48 }} />
        </div>
        <div className="field">
          <label>Caveat</label>
          <textarea value={doc.caveat ?? ''} onChange={set('caveat')} style={{ minHeight: 56 }} />
        </div>
        <div className="breakdown" style={{ marginTop: 4 }}>
          From {(doc.source_theme_ids ?? []).length} theme(s):{' '}
          <code>{(doc.source_theme_ids ?? []).join(', ')}</code>
        </div>
      </div>
    </div>
  );
}

/* ================================================================== *
 * App
 * ================================================================== */

export default function App() {
  const [dataset, setDataset] = useState(null);
  const [datasetError, setDatasetError] = useState(null);
  const [themes, setThemes] = useState(null);
  const [originals, setOriginals] = useState({});
  const [validation, setValidation] = useState(null);
  const [decisions, setDecisions] = useState({});
  const [documents, setDocuments] = useState(null);
  const [traces, setTraces] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [peek, setPeek] = useState(null);

  const addTrace = (...t) => setTraces((prev) => [...prev, ...t]);
  const onPeek = (id) => setPeek((cur) => (cur === id ? null : id));

  /* -------------------- dataset -------------------- */

  const loadDataset = useCallback((name, text, readError) => {
    setDatasetError(null);
    if (readError) {
      setDatasetError(readError);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      setDatasetError(`${name} is not valid JSON — ${e.message}`);
      return;
    }
    try {
      const normalized = normalizeDataset(parsed);
      setDataset(normalized);
      setThemes(null);
      setOriginals({});
      setValidation(null);
      setDecisions({});
      setDocuments(null);
      setTraces([]);
      setError(null);
    } catch (e) {
      setDatasetError(e.message);
    }
  }, []);

  /* -------------------- derived -------------------- */

  const checks = useMemo(
    () => (themes && dataset ? checkAllCitations(themes, dataset.itemsById) : {}),
    [themes, dataset],
  );

  const resultsById = useMemo(() => {
    if (!validation) return {};
    return Object.fromEntries(validation.results.map((r) => [r.theme_id, r]));
  }, [validation]);

  const groups = useMemo(() => {
    const out = { routable: [], retryable: [], human: [], clinical: [], held: [] };
    if (!themes || !validation) return out;
    for (const theme of themes) {
      out[dispositionFor(resultsById[theme.id], theme)].push(theme);
    }
    return out;
  }, [themes, validation, resultsById]);

  /** Themes eligible for routing: auditor-validated, plus any the human promoted. */
  const eligible = useMemo(
    () => [...groups.routable, ...groups.human.filter((t) => decisions[t.id] === 'route')],
    [groups, decisions],
  );

  const states = {
    dataset: dataset ? 'done' : 'active',
    segmentation: themes ? 'done' : dataset ? 'active' : 'idle',
    validation: validation ? 'done' : themes ? 'active' : 'idle',
    routing: documents ? 'done' : validation ? 'active' : 'idle',
  };

  /* -------------------- stage runners -------------------- */

  const guard = async (stage, message, fn) => {
    setBusy({ stage, message });
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const doSegmentation = () =>
    guard('segmentation', `Segmenting ${dataset.items.length} items with ${STAGE_MODELS.segmentation.model}…`, async () => {
      const { themes: next, trace } = await runSegmentation({ dataset });
      setThemes(next);
      setOriginals({});
      setValidation(null);
      setDecisions({});
      setDocuments(null);
      addTrace(trace);
    });

  const doValidation = () =>
    guard('validation', `Auditing ${themes.length} themes with ${STAGE_MODELS.validation.model}…`, async () => {
      const { results, unassignedEscalations, trace } = await runValidation({ dataset, themes });
      setValidation({ results, unassignedEscalations });
      setDecisions({});
      setDocuments(null);
      addTrace(trace);
    });

  /**
   * Bounded retry: each verifiably-flagged theme goes back to synthesis once
   * with the auditor's objection attached, then the regenerated set is
   * re-audited in a single pass. A theme that is still flagged afterwards has
   * spent its retry and is held.
   */
  const doRetry = () =>
    guard('retry', 'Regenerating flagged themes…', async () => {
      const targets = groups.retryable;
      const revised = [];
      const newTraces = [];

      for (let i = 0; i < targets.length; i += 1) {
        const theme = targets[i];
        setBusy({
          stage: 'retry',
          message: `Regenerating ${i + 1} of ${targets.length} — ${theme.name}`,
        });
        const { theme: next, trace } = await runRetry({
          dataset,
          theme,
          objection: resultsById[theme.id]?.reason ?? 'The auditor rejected this theme.',
        });
        revised.push(next);
        newTraces.push(trace);
      }

      setBusy({ stage: 'retry', message: `Re-auditing ${revised.length} regenerated theme(s)…` });
      const reaudit = await runValidation({ dataset, themes: revised });
      newTraces.push(reaudit.trace);

      const revisedById = Object.fromEntries(revised.map((t) => [t.id, t]));
      setOriginals((prev) => {
        const next = { ...prev };
        for (const theme of targets) if (!next[theme.id]) next[theme.id] = theme;
        return next;
      });
      setThemes((prev) => prev.map((t) => revisedById[t.id] ?? t));
      setValidation((prev) => {
        const merged = new Map(prev.results.map((r) => [r.theme_id, r]));
        for (const r of reaudit.results) merged.set(r.theme_id, r);
        const escalations = new Map(
          prev.unassignedEscalations.map((e) => [e.item_id, e]),
        );
        for (const e of reaudit.unassignedEscalations) escalations.set(e.item_id, e);
        return {
          results: [...merged.values()],
          unassignedEscalations: [...escalations.values()],
        };
      });
      addTrace(...newTraces);
    });

  const doRouting = () =>
    guard('routing', `Writing handoff documents with ${STAGE_MODELS.routing.model}…`, async () => {
      // Human-promoted themes are passed as VALIDATED with the override recorded,
      // so the routing agent's "only VALIDATED" rule stays structurally true.
      const routingResults = Object.fromEntries(
        eligible.map((t) => {
          const r = resultsById[t.id] ?? {};
          const promoted = decisions[t.id] === 'route' && r.verdict !== 'VALIDATED';
          return [
            t.id,
            promoted
              ? { ...r, verdict: 'VALIDATED', validated_by: 'human_override' }
              : { ...r, validated_by: 'auditor' },
          ];
        }),
      );
      const { documents: docs, trace } = await runRouting({
        dataset,
        themes: eligible,
        resultsByThemeId: routingResults,
      });
      setDocuments(docs);
      addTrace(trace);
    });

  /* -------------------- render -------------------- */

  const itemsById = dataset?.itemsById ?? {};
  const peekItem = peek ? itemsById[peek] : null;

  const clinicalItems = validation
    ? [
        ...new Set([
          ...validation.results.flatMap((r) => r.escalations ?? []),
          ...validation.unassignedEscalations.map((e) => e.item_id),
        ]),
      ]
    : [];

  return (
    <div className="wrap">
      <header className="masthead">
        <h1>Patient Feedback Synthesis</h1>
        <p>
          Three agents in sequence: one segments raw feedback into themes, one audits those themes
          against the raw data and gains nothing by agreeing, and one writes handoff documents for
          the teams that own the work. Nothing reaches a receiving team without passing the audit.
        </p>
        <Rail states={states} />
      </header>

      {error && <ErrorBox title="The run stopped here" message={error} />}

      <DatasetPanel
        dataset={dataset}
        error={datasetError}
        onLoad={loadDataset}
      />

      {/* ---------------- stage 2 ---------------- */}
      <section className={`panel${dataset ? '' : ' dim'}`}>
        <div className="panel-head">
          <h2>2 · Synthesis</h2>
          <span className="sub">
            {STAGE_MODELS.segmentation.model} · segments feedback into themes
          </span>
          <span className="spacer" />
          {dataset && !busy && (
            <button type="button" className="primary" onClick={doSegmentation}>
              {themes ? 'Re-run synthesis' : 'Run synthesis'}
            </button>
          )}
        </div>
        <div className="panel-body">
          {busy?.stage === 'segmentation' ? (
            <Working message={busy.message} />
          ) : !dataset ? (
            <span className="empty">Load a dataset first.</span>
          ) : !themes ? (
            <span className="empty">Not run yet.</span>
          ) : (
            <>
              <div className="breakdown" style={{ marginTop: 0, marginBottom: 14 }}>
                {themes.length} themes covering{' '}
                {new Set(themes.flatMap((t) => t.supporting_ids ?? [])).size} of{' '}
                {dataset.items.length} items.
              </div>
              {themes.map((theme) => (
                <div className="card" key={theme.id}>
                  <div className="card-top">
                    <h3>{theme.name}</h3>
                    <span className={`tag sev-${theme.severity}`}>{theme.severity}</span>
                    <span className={`tag conf-${theme.confidence}`}>
                      {theme.confidence} confidence
                    </span>
                    <span className="spacer" />
                    <span className="count">
                      prevalence <b>{theme.prevalence}</b>
                    </span>
                  </div>
                  <p className="desc">{theme.description}</p>
                  <IdChips ids={theme.supporting_ids} itemsById={itemsById} onPeek={onPeek} />
                  {peekItem && (theme.supporting_ids ?? []).includes(peek) && (
                    <ItemPeek item={peekItem} onClose={() => setPeek(null)} />
                  )}
                  <MechChecks check={checks[theme.id]} theme={theme} />
                </div>
              ))}
            </>
          )}
        </div>
      </section>

      {/* ---------------- stage 3 ---------------- */}
      <section className={`panel${themes ? '' : ' dim'}`}>
        <div className="panel-head">
          <h2>3 · Validation</h2>
          <span className="sub">
            {STAGE_MODELS.validation.model} · distrusts the themes, recomputes every count
          </span>
          <span className="spacer" />
          {themes && !busy && (
            <button type="button" className="primary" onClick={doValidation}>
              {validation ? 'Re-run validation' : 'Run validation'}
            </button>
          )}
        </div>
        <div className="panel-body">
          {busy && (busy.stage === 'validation' || busy.stage === 'retry') ? (
            <Working message={busy.message} />
          ) : !themes ? (
            <span className="empty">Run synthesis first.</span>
          ) : !validation ? (
            <span className="empty">Not run yet.</span>
          ) : (
            <>
              <div className="breakdown" style={{ marginTop: 0, marginBottom: 6 }}>
                {groups.routable.length} validated · {groups.retryable.length} awaiting retry ·{' '}
                {groups.human.length} need your call · {groups.clinical.length} escalated ·{' '}
                {groups.held.length} held
              </div>

              {groups.retryable.length > 0 && (
                <div className="actions" style={{ marginBottom: 14 }}>
                  <button type="button" className="primary" onClick={doRetry}>
                    Send {groups.retryable.length} flagged theme
                    {groups.retryable.length === 1 ? '' : 's'} back to synthesis
                  </button>
                  <span className="note">
                    One retry each ({MAX_RETRIES} permitted), then re-audited automatically.
                  </span>
                </div>
              )}

              {themes.map((theme) => {
                const r = resultsById[theme.id];
                const disp = dispositionFor(r, theme);
                const original = originals[theme.id];
                const claimed = theme.prevalence;
                const corrected = r?.corrected_prevalence;
                return (
                  <div className="card" key={theme.id}>
                    <div className="card-top">
                      <h3>{theme.name}</h3>
                      <span className={`tag v-${r?.verdict ?? 'FLAGGED'}`}>
                        {r?.verdict ?? 'no result returned'}
                      </span>
                      {r?.disagreement_type && (
                        <span className="tag plain">{r.disagreement_type} disagreement</span>
                      )}
                      {theme.revision > 0 && <span className="tag plain">revision {theme.revision}</span>}
                      <span className="spacer" />
                      <span className="count">
                        {typeof corrected === 'number' && corrected !== claimed ? (
                          <>
                            prevalence <span className="was">{claimed}</span> <b>{corrected}</b>
                          </>
                        ) : (
                          <>
                            prevalence <b>{claimed}</b>
                          </>
                        )}
                      </span>
                    </div>

                    {original && (
                      <div className="breakdown" style={{ marginTop: 8 }}>
                        Regenerated after objection. Previously: “{original.description}” with{' '}
                        {original.prevalence} items at {original.confidence} confidence.
                      </div>
                    )}

                    {r?.reason && (
                      <div
                        className={`reason${
                          r.verdict === 'ESCALATED' ? ' esc' : r.verdict === 'FLAGGED' ? ' flag' : ''
                        }`}
                      >
                        <b>Auditor:</b> {r.reason}
                      </div>
                    )}

                    {(r?.escalations ?? []).length > 0 && (
                      <div className="mech">
                        <div className="mech-line">
                          <span className="mark">!</span>
                          <span>
                            Clinical escalation — {r.escalations.join(', ')}. These bypass routing.
                          </span>
                        </div>
                      </div>
                    )}

                    {disp === DISPOSITION.HUMAN && (
                      <div className="actions">
                        <span className="note">
                          The data cannot settle this one. A retry would only pressure the analyst
                          into agreeing, so it is yours to call:
                        </span>
                        <button
                          type="button"
                          className={`small${decisions[theme.id] === 'route' ? ' primary' : ''}`}
                          onClick={() => setDecisions((d) => ({ ...d, [theme.id]: 'route' }))}
                        >
                          Keep the theme — route it
                        </button>
                        <button
                          type="button"
                          className={`small${decisions[theme.id] === 'hold' ? ' primary' : ''}`}
                          onClick={() => setDecisions((d) => ({ ...d, [theme.id]: 'hold' }))}
                        >
                          Side with the auditor — hold it
                        </button>
                      </div>
                    )}

                    {disp === DISPOSITION.HELD && (
                      <div className="breakdown" style={{ marginTop: 8 }}>
                        Retry spent and still flagged — held, and not written into any handoff
                        document.
                      </div>
                    )}
                  </div>
                );
              })}

              {clinicalItems.length > 0 && (
                <>
                  <div className="group-label">Clinical review — bypasses routing</div>
                  <div className="card" style={{ borderColor: 'var(--bad)' }}>
                    <div className="card-top">
                      <h3>{clinicalItems.length} item(s) for a human clinician</h3>
                      <span className="tag sev-critical">immediate</span>
                    </div>
                    <p className="desc">
                      Escalated regardless of how the synthesis categorized them. These do not go to
                      any internal team through this tool.
                    </p>
                    {validation.unassignedEscalations.map((e) => (
                      <div className="reason esc" key={e.item_id}>
                        <b>{e.item_id}:</b> {e.reason}
                        <div style={{ marginTop: 6, color: 'var(--faint)', fontSize: 13 }}>
                          {itemsById[e.item_id]?.text ?? 'This item ID is not in the dataset.'}
                        </div>
                      </div>
                    ))}
                    <IdChips ids={clinicalItems} itemsById={itemsById} onPeek={onPeek} />
                    {peekItem && clinicalItems.includes(peek) && (
                      <ItemPeek item={peekItem} onClose={() => setPeek(null)} />
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </section>

      {/* ---------------- stage 4 ---------------- */}
      <section className={`panel${validation ? '' : ' dim'}`}>
        <div className="panel-head">
          <h2>4 · Routing</h2>
          <span className="sub">
            {STAGE_MODELS.routing.model} · writes one document per receiving team
          </span>
          <span className="spacer" />
          {validation && !busy && (
            <button
              type="button"
              className="primary"
              onClick={doRouting}
              disabled={eligible.length === 0}
            >
              {documents ? 'Re-run routing' : `Route ${eligible.length} validated theme(s)`}
            </button>
          )}
        </div>
        <div className="panel-body">
          {busy?.stage === 'routing' ? (
            <Working message={busy.message} />
          ) : !validation ? (
            <span className="empty">Run validation first.</span>
          ) : (
            <>
              {groups.human.some((t) => !decisions[t.id]) && (
                <div className="breakdown" style={{ marginTop: 0, marginBottom: 12 }}>
                  {groups.human.filter((t) => !decisions[t.id]).length} theme(s) still await your
                  call in stage 3. Undecided themes are held out of routing.
                </div>
              )}

              {!documents ? (
                <span className="empty">
                  {eligible.length === 0
                    ? 'Nothing passed validation, so there is nothing to route.'
                    : 'Not run yet.'}
                </span>
              ) : (
                documents.map((doc, i) => (
                  <DocCard
                    key={doc.key}
                    doc={doc}
                    itemsById={itemsById}
                    onChange={(next) =>
                      setDocuments((prev) => prev.map((d, j) => (j === i ? next : d)))
                    }
                  />
                ))
              )}

              {/* Nothing disappears silently — everything withheld is named. */}
              {(groups.held.length > 0 ||
                groups.clinical.length > 0 ||
                groups.retryable.length > 0 ||
                groups.human.some((t) => decisions[t.id] !== 'route')) && (
                <>
                  <div className="group-label">Not routed</div>
                  {[
                    ...groups.held.map((t) => [t, 'Held — retry spent, auditor objection stands']),
                    ...groups.retryable.map((t) => [t, 'Flagged — retry not yet run']),
                    ...groups.clinical.map((t) => [
                      t,
                      `${DISPOSITIONS.CLINICAL.name} — ${DISPOSITIONS.CLINICAL.note}`,
                    ]),
                    ...groups.human
                      .filter((t) => decisions[t.id] !== 'route')
                      .map((t) => [
                        t,
                        decisions[t.id] === 'hold'
                          ? 'Held — you sided with the auditor'
                          : 'Awaiting your call on a judgment disagreement',
                      ]),
                  ].map(([theme, why]) => (
                    <div className="card" key={`held-${theme.id}`}>
                      <div className="card-top">
                        <h3>{theme.name}</h3>
                        <span className="tag plain">{why}</span>
                        <span className="spacer" />
                        <span className="count">
                          {typeof resultsById[theme.id]?.corrected_prevalence === 'number' &&
                          resultsById[theme.id].corrected_prevalence !== theme.prevalence ? (
                            <>
                              <span className="was">{theme.prevalence}</span>{' '}
                              <b>{resultsById[theme.id].corrected_prevalence}</b> items
                            </>
                          ) : (
                            <>
                              <b>{theme.prevalence}</b> items
                            </>
                          )}
                        </span>
                      </div>
                      {resultsById[theme.id]?.reason && (
                        <div className="reason flag">
                          <b>Standing objection:</b> {resultsById[theme.id].reason}
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}
            </>
          )}
        </div>
      </section>

      <Trace traces={traces} />
    </div>
  );
}
