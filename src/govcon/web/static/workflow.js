(() => {
  'use strict';
  const root = document.getElementById('workflow-app');
  if (!root) return;
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const icons = {
    source: '<path d="M4 5h16v14H4z M4 9h16 M8 13h2 M8 16h6"/>',
    document: '<path d="M6 3h8l4 4v14H6z M14 3v5h4 M9 12h6 M9 16h6"/>',
    match: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6 M7 10l2 2 4-4"/>',
    compliance: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 11l3 3 5-6"/>',
    research: '<path d="M3 20h18 M6 16v-5 M11 16V5 M16 16V8 M21 16v-3"/>',
    decision: '<path d="M12 3v6 M5 14v-3h14v3 M3 15h4v5H3z M17 15h4v5h-4z"/>',
    human: '<circle cx="10" cy="7" r="4"/><path d="M3 21v-4a7 7 0 0 1 11-5 M16 17l2 2 4-5"/>',
    package: '<path d="m3 7 9-4 9 4v11l-9 4-9-4z M3 7l9 4 9-4 M12 11v11 M8 5l9 4"/>'
  };
  const svg = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`;
  const stages = [
    {id:'notice', title:'Discover & store', short:'Federal data sources', icon:'source', kind:'DATA INGESTION',
      description:'SAM.gov and DIBBS supply opportunity notices. Ingest stores the original record, snapshots and source changes; USAspending supplies historical awards.',
      input:'Public notices and source indexes', owner:'Scheduled ingest / discovery bot', output:'Stored opportunity, immutable snapshot, change events'},
    {id:'document', title:'Read documents', short:'Text, OCR & citations', icon:'document', kind:'DOCUMENT PROCESSING',
      description:'Download source documents, extract text and flag unreadable pages. The document bot records cited requirements; deeper AI analysis is a separate, gated operation.',
      input:'Notice description, PDFs and attachments', owner:'Document bot + extraction / OCR', output:'Page text, citations and missing-document flags'},
    {id:'matching', title:'Match & rank', short:'Explain the fit', icon:'match', kind:'LOCAL MATCHING',
      description:'Compare the opportunity with enabled watchlists and record which criteria passed. Ranking helps prioritize the inbox; it is separate from a bid recommendation.',
      input:'Watchlist codes, keywords and notice fields', owner:'Matching engine / matching bot', output:'Matches, fit explanation and recorded rank'},
    {id:'compliance', title:'Check compliance', short:'Eligibility & unknowns', icon:'compliance', kind:'COMPLIANCE GATE',
      description:'Check requirements, eligibility, deadlines and company facts. The deeper compliance pipeline can use independent model passes. Missing evidence remains unknown.',
      input:'Cited requirements and approved company facts', owner:'Compliance bot / compliance pipeline', output:'Requirements matrix, gaps and review blockers'},
    {id:'market_prices', title:'Research & price', short:'Historical + commercial', icon:'research', kind:'CONDITIONAL RESEARCH',
      description:'Stored award history provides context. For pursued products, Claude can search commercial sites for prices. Estimated market prices remain distinct from supplier quotes.',
      input:'Stored awards, product details and supplier quotes', owner:'Awards intelligence + Claude web research', output:'Historical comparisons and sourced cost estimates'},
    {id:'bid_decision', title:'Recommend', short:'JEV + hard rules', icon:'decision', kind:'DECISION ENGINE',
      description:'Combine source-backed signals into a bid / no-bid package. JEV is used when available and permitted; local rules provide the fallback. Hard checks and missing evidence constrain the result.',
      input:'Eligibility, capability, pricing, risk and coverage', owner:'Decision engine; configured route below', output:'Recommendation, scores and reasons for review'},
    {id:'human', title:'Human approval', short:'You make the call', icon:'human', kind:'HUMAN DECISION',
      description:'A reviewer or approver evaluates the evidence and recommendation. The application records that person’s decision separately. A model recommendation does not approve a bid.',
      input:'Decision package, open questions and reviewer input', owner:'Authorized reviewer / approver', output:'Recorded human decision and audit history'},
    {id:'package', title:'Prepare package', short:'Draft, review & export', icon:'package', kind:'AFTER APPROVAL',
      description:'An approved bid queues durable proposal and package generation. Workers checkpoint progress, retry eligible failures and expose blockers. Later proposal and submission gates remain explicit.',
      input:'Approved bid, evidence and commercial facts', owner:'Background worker + human review gates', output:'Proposal versions, package artifacts and review status'}
  ];
  let data = null, index = 0, playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timer = null, controller = null, requestId = 0;
  $('wf-nodes').innerHTML = stages.map((s, i) => `<button class="wf-node" type="button" data-stage="${i}" data-human="${s.id === 'human'}" aria-pressed="false">${svg(s.icon)}<span class="wf-node-title">${s.title}</span><span class="wf-node-caption">${s.short}</span><span class="wf-node-status" id="wf-node-${s.id}">Loading records</span></button>`).join('');
  function actual(stage) {
    if (!data) return {status:'Loading records', detail:'', tag:'info'};
    if (stage.id === 'package') return data.package;
    return (data.guide.stages || []).find(item => item.id === stage.id) || {status:'Not recorded', detail:'No stage result is stored for this opportunity.', tag:'info'};
  }
  function inspect() {
    const stage = stages[index], recorded = actual(stage);
    root.querySelectorAll('.wf-node').forEach((node, i) => node.setAttribute('aria-pressed', String(i === index)));
    $('wf-step-kind').textContent = stage.kind;
    $('wf-step-index').textContent = `${String(index + 1).padStart(2, '0')} / 08`;
    $('wf-detail-icon').innerHTML = svg(stage.icon);
    $('wf-detail-title').textContent = stage.title;
    $('wf-detail-description').textContent = stage.description;
    $('wf-detail-facts').innerHTML = `<dt>Input</dt><dd>${escape(stage.input)}</dd><dt>Owner</dt><dd>${escape(stage.owner)}</dd><dt>Output</dt><dd>${escape(stage.output)}</dd>`;
    $('wf-detail-status').textContent = recorded.status;
    $('wf-detail-evidence').textContent = recorded.detail;
    $('wf-progress').style.width = `${(index + 1) / stages.length * 100}%`;
  }
  function schedule() {
    clearInterval(timer);
    root.classList.toggle('wf-paused', !playing);
    $('wf-play').textContent = playing ? 'Pause animation' : 'Play animation';
    $('wf-play').setAttribute('aria-pressed', String(playing));
    if (playing && !document.hidden) timer = setInterval(() => { index = (index + 1) % stages.length; inspect(); }, Number($('wf-speed').value));
  }
  function render(snapshot) {
    data = snapshot;
    renderStory(snapshot);
    ['total','running','queued','pending'].forEach((id, i) => { $('wf-' + id).textContent = snapshot.counts[['opportunities','running','queued','pending'][i]].toLocaleString(); });
    $('wf-health').innerHTML = snapshot.health.map(h => `<div class="wf-health-item" data-status="${escape(h.status)}" title="${escape(h.detail)}"><i aria-hidden="true"></i><span>${escape(h.name)} · ${h.status === 'ok' ? 'online' : 'no fresh heartbeat'}</span></div>`).join('');
    $('wf-sources').innerHTML = snapshot.sources.map(s => `<div class="wf-source"><strong>${escape(s.name)}</strong><span>${escape(s.status)}</span></div>`).join('');
    for (const stage of stages) {
      const result = actual(stage), label = $('wf-node-' + stage.id);
      label.textContent = result.status;
      label.dataset.tag = result.tag;
    }
    const choice = snapshot.guide.opportunity;
    const choices = [...snapshot.guide.choices];
    if (choice && !choices.some(item => item.id === choice.id)) choices.unshift(choice);
    $('wf-opportunity').innerHTML = choices.length ? choices.map(o => `<option value="${o.id}">${escape(o.title)}</option>`).join('') : '<option value="">No opportunities stored yet</option>';
    $('wf-opportunity').disabled = !choices.length;
    if (choice) $('wf-opportunity').value = String(choice.id);
    $('wf-workspace').href = choice ? `/workspace/${choice.id}` : '/search';
    if (snapshot.guide.missing) { $('wf-error').hidden = false; $('wf-error').textContent = 'That opportunity was not found. Showing another stored opportunity.'; }
    $('wf-models').innerHTML = snapshot.models.map(m => `<article class="wf-model"><span class="wf-model-type">${escape(m.name)}</span><strong>${escape(m.provider)}</strong><code>${escape(m.model)}</code><p>${escape(m.role)}</p><span class="wf-status-tag" data-status="${escape(m.status)}">${escape(m.status)}</span></article>`).join('');
    $('wf-fallback').textContent = snapshot.routing.fallback_reason || `Analysis route from ${snapshot.routing.source}; decision fallback: ${snapshot.routing.decision_fallback}. Configuration is separate from recorded execution.`;
    $('wf-policy').innerHTML = Object.entries(snapshot.policy).map(([name, allowed]) => `<span>${escape(name.toUpperCase())} sharing ${allowed ? 'enabled' : 'off'}</span>`).join('');
    $('wf-decision').textContent = snapshot.decision ? `Recorded recommendation: ${snapshot.decision.recommendation.replaceAll('_',' ')}${snapshot.decision.score !== null ? ' · score ' + snapshot.decision.score : ''} · ${snapshot.decision.when}` : 'No bid recommendation stored for this opportunity.';
    $('wf-human').textContent = snapshot.decision?.human ? `Recorded human decision: ${snapshot.decision.human.replaceAll('_',' ')}` : 'No human bid decision stored for this opportunity.';
    $('wf-calls').innerHTML = snapshot.calls.length ? `<div class="wf-table-scroll"><table class="wf-table"><thead><tr><th>Provider / model</th><th>Purpose</th><th>Result</th><th>Tokens in / out</th><th>Latency</th><th>Cost</th><th>Recorded at</th></tr></thead><tbody>${snapshot.calls.map(c => `<tr><td>${escape(c.provider)}<small>${escape(c.model)}</small></td><td>${escape(c.purpose)}</td><td><span class="wf-status-tag" data-status="${escape(c.status)}">${escape(c.status)}</span></td><td>${c.input_tokens ?? '—'} / ${c.output_tokens ?? '—'}</td><td>${c.latency !== null ? escape(c.latency) + ' ms' : 'Not reported'}</td><td>${c.cost !== null ? '$' + escape(c.cost) : 'Unknown'}</td><td>${escape(c.when)}</td></tr>`).join('')}</tbody></table></div>` : `<div class="wf-empty"><span aria-hidden="true">◌</span><div><strong>No model calls recorded for this opportunity.</strong><p>The animation above is a walkthrough. When real calls run, their provider, model, result, tokens and latency appear here. Missing usage or cost is shown as unknown.</p></div></div>`;
    $('wf-decision-runs').innerHTML = snapshot.decision_runs.length ? `<div class="wf-decision-runs"><strong>Recorded decision bundles</strong>${snapshot.decision_runs.map(r => `<p>${escape(r.bundle)} · ${escape(r.provider)}${r.model ? ' / ' + escape(r.model) : ''} · confidence ${escape(r.confidence ?? 'not reported')} · ${escape(r.when)}</p>`).join('')}</div>` : '';
    $('wf-sync').textContent = 'Updated ' + new Date(snapshot.updated).toLocaleTimeString('en-US', {timeZone:'America/Los_Angeles', hour:'numeric', minute:'2-digit', second:'2-digit'}) + ' PT';
    inspect();
  }
  function renderStory(snapshot) {
    const openDocuments = Array.from($('wf-story').querySelectorAll('details')).map(item => item.open);
    const facts = snapshot.facts, totals = facts.call_totals, selected = snapshot.guide.opportunity;
    const credential = name => facts.credentials.find(c => c.name === name);
    const source = facts.source === 'dibbs' ? 'DIBBS' : facts.source === 'sam' ? 'SAM.gov' : (facts.source || 'No source');
    const external = Object.entries(totals).filter(([status]) => status !== 'local' && status !== 'blocked').reduce((sum, [,count]) => sum + count, 0);
    const local = totals.local || 0;
    $('wf-story-opportunity').textContent = selected ? `${selected.title}${facts.solicitation ? ' · ' + facts.solicitation : ''}` : 'Select a stored opportunity below.';
    const link = (url, title) => url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(title)}</a>` : escape(title);
    const credentials = facts.credentials.map(c => `<div class="wf-key-row"><code>${escape(c.name)}</code><span>${c.configured ? 'Configured' : 'Missing'}</span><small>${escape(c.location)}</small></div>`).join('');
    const documents = facts.files.length ? facts.files.map(f => `<div class="wf-document-proof"><strong>${link(f.url, f.name)}</strong><p>${escape(f.pages ?? 'Unknown')} pages · ${f.characters.toLocaleString()} extracted characters · ${escape(f.status)}</p><p>${Object.entries(f.methods).map(([method,count]) => `${count} page(s): ${method === 'native' ? 'PDF text layer (no LLM)' : method === 'ocr' ? 'OCR image reading' : 'no readable text'}`).map(escape).join(' · ') || 'No page methods recorded'}</p>${f.excerpt ? `<details><summary>See the text the PDF reader extracted</summary><pre>${escape(f.excerpt)}</pre><small>First 650 characters of the saved public document.</small></details>` : ''}</div>`).join('') : '<p>No saved document text is available for this opportunity.</p>';
    const sourceExplanation = facts.source === 'dibbs' ? 'This run used the public DIBBS feed. It did not use SAM.gov and did not need a SAM API key.' : facts.source === 'sam' ? 'This record is stored under SAM.gov. A saved source label alone does not prove a live SAM request; use the source record and ingestion history to verify.' : 'The selected record’s source is shown here.';
    const missing = facts.missing.length ? `<ul>${facts.missing.map(reason => `<li>${escape(reason)}</li>`).join('')}</ul>` : '<p>No missing-input reasons are stored on a bid decision.</p>';
    const items = [
      ['Data came from ' + source, `<p>${sourceExplanation}</p><p class="wf-proof-location">${link(facts.source_url, facts.source_url || 'No public source URL stored')}</p><small>Source code: ingest/dibbs.py or ingest/sam_opportunities.py</small>`],
      ['Where the API keys come from', `<p>GovCon reads keys from the <strong>process environment</strong> or <strong>.local/.env</strong>. Environment values take priority. It does not fetch or generate your SAM key.</p>${credentials}<small>SAM_API_KEY is supplied by the owner from their SAM.gov account. Key values are never shown here. Settings are read by config.py and cached in each running process.</small>`],
      ['How the document was read', `${documents}<small>PDF text extraction and OCR are local document-reading steps. They do not mean an LLM analyzed the document. Source code: enrich/extract.py</small>`],
      [external ? `${external} external provider attempt(s) recorded` : 'No external LLM ran for this opportunity', `<p>${external ? 'The actual attempt results are listed under What really ran. A recorded attempt is separate from a valid analysis result.' : 'The last run did not send the document to DeepSeek, Claude or another external LLM.'}</p><p><strong>${local} local rules checks recorded.</strong> ${totals.blocked ? `${totals.blocked} blocked attempt(s); nothing was sent for those attempts.` : ''}</p><p>Selected analysis route: <strong>${escape(snapshot.routing.analysis_provider)} / ${escape(snapshot.routing.analysis_model)}</strong>. A configured route describes what could run; the call records show what actually ran.</p><p>${credential('JEV_API_KEY')?.configured ? 'JEV has a credential configured; consult the recorded decision bundles for which provider ran.' : 'JEV_API_KEY is missing, so the decision run used the local rules fallback.'}</p><small>Source code: ai/routing.py → ai/providers; decision/engine.py</small>`],
      ['Why this decision was made', `<p><strong>${snapshot.decision ? escape(snapshot.decision.recommendation.replaceAll('_',' ')) : 'No recommendation recorded'}</strong>${facts.coverage !== null ? ` · ${Math.round(facts.coverage * 100)}% input coverage recorded` : ''}</p><p>The recorded missing-input reasons are:</p>${missing}<p>A human has ${snapshot.decision?.human ? 'recorded: ' + escape(snapshot.decision.human) : 'not approved this bid'}. Package status: <strong>${escape(snapshot.package.status)}</strong>.</p><small>Source code: decision/rules.py → decision/scorecard.py → decision/engine.py</small>`]
    ];
    $('wf-story').innerHTML = items.map(([title, body], i) => `<article class="wf-story-step"><span class="wf-story-number">${i+1}</span><div><h3>${escape(title)}</h3>${body}</div></article>`).join('');
    $('wf-story').querySelectorAll('details').forEach((item, i) => { item.open = !!openDocuments[i]; });
    $('wf-story-verdict').textContent = `${source} data ${selected ? 'stored' : 'unavailable'} → ${facts.files.length ? 'document text extracted' : 'document text unavailable'} → ${external ? 'external attempt recorded' : 'no external LLM'} → ${snapshot.decision ? snapshot.decision.recommendation.replaceAll('_',' ') : 'no decision yet'} → human review.`;
  }
  async function refresh() {
    controller?.abort();
    controller = new AbortController();
    const thisRequest = ++requestId;
    $('wf-refresh').disabled = true;
    const selected = $('wf-opportunity').value;
    try {
      const response = await fetch('/operate/flow/data' + (selected ? '?opp=' + encodeURIComponent(selected) : ''), {signal:controller.signal, cache:'no-store', credentials:'same-origin'});
      if (thisRequest !== requestId) return;
      if (!response.ok) throw new Error(response.status === 401 ? 'Your session expired. Sign in again to resume live updates.' : 'Could not read the workspace snapshot. Please try Refresh now.');
      const snapshot = await response.json();
      if (thisRequest !== requestId) return;
      $('wf-error').hidden = true;
      render(snapshot);
    } catch (error) {
      if (error.name === 'AbortError' || thisRequest !== requestId) return;
      $('wf-error').hidden = false;
      $('wf-error').textContent = error.message;
      $('wf-sync').textContent = data ? 'Updates unavailable · showing last snapshot' : 'Snapshot unavailable';
      if (!data) {
        for (const stage of stages) $('wf-node-' + stage.id).textContent = 'Snapshot unavailable';
        $('wf-opportunity').innerHTML = '<option value="">Snapshot unavailable</option>';
      }
    } finally { if (thisRequest === requestId) $('wf-refresh').disabled = false; }
  }
  $('wf-nodes').addEventListener('click', event => {
    const button = event.target.closest('[data-stage]');
    if (!button) return;
    index = Number(button.dataset.stage); playing = false; inspect(); schedule();
  });
  $('wf-play').addEventListener('click', () => { playing = !playing; schedule(); });
  $('wf-next').addEventListener('click', () => { playing = false; index = (index + 1) % stages.length; inspect(); schedule(); });
  $('wf-speed').addEventListener('change', schedule);
  $('wf-opportunity').addEventListener('change', refresh);
  $('wf-refresh').addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => { schedule(); if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  inspect(); schedule(); refresh();
})();
