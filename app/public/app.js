// Counterproof UI. Every value from the server is inserted as text (never as HTML): names come from sanctions lists,
// company registers and other miners, and none of them is trusted markup.

const $ = (selector) => document.querySelector(selector);

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}

const badge = (label) => el('span', { class: `badge ${label ?? 'NONE'}`, text: label ?? 'NOT CHECKED' });
const date = (iso) => (iso ? String(iso).slice(0, 10) : 'unknown');
const shortHex = (value, n = 10) => (value && value.length > n + 4 ? `${value.slice(0, n)}…${value.slice(-4)}` : value ?? '');
const REGIME_NAMES = { US: 'United States (OFAC)', UN: 'United Nations', EU: 'European Union', UK: 'United Kingdom' };
const REGIME_STATE = { match: 'Listed', possible: 'Possible match', clear: 'Not listed', unavailable: 'Not checked' };

// --- status ----------------------------------------------------------------------------------------------------

async function loadStatus() {
  try {
    const status = await (await fetch('/api/status')).json();
    const lists = status.lists?.lists ?? [];
    const text = lists.length ? `Lists: ${lists.map((l) => `${l.regime} ${date(l.published_at)}`).join(' · ')}` : 'Lists unavailable';
    const wallet = status.telegraph?.wallet ? ` · Telegraph wallet ${shortHex(status.telegraph.wallet, 6)}` : '';
    $('#status').textContent = text + wallet;
  } catch {
    $('#status').textContent = 'Status unavailable';
  }
}

// --- form ------------------------------------------------------------------------------------------------------

let lastRequest = null;
const form = $('#check-form');
const syncType = () => form.classList.toggle('person', form.elements.type.value === 'individual');
form.addEventListener('change', syncType);

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => {
    form.elements.input.value = chip.dataset.input;
    form.elements.type.value = chip.dataset.type ?? '';
    form.elements.dob.value = chip.dataset.dob ?? '';
    form.elements.nationality.value = chip.dataset.nationality ?? '';
    syncType();
    form.requestSubmit();
  });
}

function progressSteps(input, type) {
  const steps = ['Screening the US, UN, EU and UK lists…'];
  if (/^0x[0-9a-fA-F]{40}$/.test(input.trim())) steps.push('Reading the wallet’s recent transfers on Ethereum…', 'Screening every counterparty…');
  else if (type === 'entity' || /^[A-Za-z0-9]{18}\d{2}$/.test(input.trim())) steps.push('Finding the company in the GLEIF register…', 'Following its owners and screening each one…');
  steps.push('Sealing the audit pack…');
  return steps;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(form));
  if (body.type !== 'individual') {
    delete body.dob;
    delete body.nationality;
  }
  const steps = progressSteps(body.input, body.type);
  let step = 0;
  $('#progress-text').textContent = steps[0];
  $('#progress').hidden = false;
  $('#error').hidden = true;
  $('#result').hidden = true;
  $('#go').disabled = true;
  const ticker = setInterval(() => {
    step = Math.min(step + 1, steps.length - 1);
    $('#progress-text').textContent = steps[step];
  }, 1200);
  try {
    const response = await fetch('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
    lastRequest = body;
    renderResult(data);
  } catch (error) {
    $('#error').textContent = `Could not complete the check: ${error.message}`;
    $('#error').hidden = false;
  } finally {
    clearInterval(ticker);
    $('#progress').hidden = true;
    $('#go').disabled = false;
  }
});

// --- result ----------------------------------------------------------------------------------------------------

function renderResult({ pack, coverage, company }) {
  const result = $('#result');
  const sections = [
    renderVerdict(pack),
    renderRegimes(pack.screening.regimes),
    renderMatches(pack.screening),
    pack.ownership ? renderOwnership(pack.ownership, company) : null,
    pack.exposure ? renderExposure(pack.exposure) : null,
    pack.purchases.length ? renderPurchases(pack.purchases) : null,
    renderEvidence(pack, coverage),
  ];
  // replaceChildren would print a null as the text "null"
  result.replaceChildren(...sections.filter(Boolean));
  result.hidden = false;
  result.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderVerdict(pack) {
  const help = {
    BLOCK: 'Confirmed on a sanctions list. Do not proceed without legal advice.',
    REVIEW: 'Something needs a human look before you proceed.',
    CLEAR: 'Nothing found on the lists, owners or counterparties checked.',
  };
  return el('div', { class: `verdict ${pack.verdict.label}` },
    el('div', { class: 'verdict-head' },
      el('span', { class: 'verdict-label', text: pack.verdict.label }),
      el('span', { class: 'verdict-subject', text: pack.subject.input })),
    el('div', { text: help[pack.verdict.label] }),
    el('ul', {}, pack.verdict.reasons.map((reason) => el('li', { text: reason }))));
}

function renderRegimes(regimes) {
  return el('div', { class: 'regimes' },
    Object.entries(REGIME_NAMES).map(([key, name]) =>
      el('div', { class: `regime ${regimes[key]}` }, el('b', { text: name }), el('span', { text: REGIME_STATE[regimes[key]] ?? regimes[key] }))));
}

function renderMatch(candidate) {
  return el('div', { class: 'match' },
    el('div', { class: 'match-head' },
      badge(candidate.verdict),
      el('span', { class: 'match-name', text: candidate.matched_name ?? candidate.source_id }),
      el('span', { class: 'muted', text: `${candidate.regime} list` }),
      el('span', { class: 'score', title: `score ${candidate.score}` }, el('i', { style: `width:${Math.round(candidate.score * 100)}%` }))),
    candidate.programmes?.length ? el('div', { class: 'muted', text: `Programmes: ${candidate.programmes.join(', ')}${candidate.listed_on ? ` · listed ${date(candidate.listed_on)}` : ''}` }) : null,
    el('ul', {}, candidate.reasons.map((reason) => el('li', { text: reason }))),
    candidate.notice ? el('a', { href: candidate.notice, target: '_blank', rel: 'noopener noreferrer', text: 'Official listing →' }) : null);
}

function renderMatches(screening) {
  const card = el('section', { class: 'card' },
    el('h2', { text: 'Sanctions lists' }),
    el('p', { class: 'muted', text: screening.summary }));
  if (screening.candidates.length) card.append(...screening.candidates.map(renderMatch));
  if (screening.near_misses.length) {
    card.append(el('details', {},
      el('summary', { text: `Why ${screening.near_misses.length} similar name${screening.near_misses.length > 1 ? 's are' : ' is'} not a match` }),
      ...screening.near_misses.map(renderMatch)));
  }
  return card;
}

function renderOwnership(ownership, company) {
  const chain = el('ol', { class: 'chain' });
  for (const node of ownership.nodes) {
    const hits = node.checks.filter((c) => c.label !== 'CLEAR');
    chain.append(el('li', { class: 'node' },
      badge(node.label),
      el('div', {},
        el('div', { class: 'node-name', text: node.record.legalName }),
        el('div', { class: 'node-meta muted', text: [node.role, node.record.lei, node.record.jurisdiction, ...node.record.otherNames.slice(0, 2).map((n) => n.name)].filter(Boolean).join(' · ') }),
        hits.length ? el('div', { class: 'node-meta', text: `Matched via ${hits.map((h) => `${h.via} “${h.query}”`).join(', ')}` }) : null)));
  }
  return el('section', { class: 'card' },
    el('h2', { text: 'Ownership' }),
    el('p', { class: 'muted', text: ownership.summary }),
    company?.ambiguous ? el('p', { class: 'muted', text: `Matched in GLEIF as ${company.legalName} (${company.lei}). Other companies have similar names: enter the LEI to be exact.` }) : null,
    chain);
}

function renderExposure(exposure) {
  const rows = exposure.flagged.map((c) => el('tr', {},
    el('td', { class: 'mono', text: shortHex(c.address, 12) }),
    el('td', { text: c.matches[0]?.matched_name ?? '' }),
    el('td', { text: [c.sentTo ? `sent ${c.sentTo}×` : '', c.receivedFrom ? `received ${c.receivedFrom}×` : ''].filter(Boolean).join(', ') }),
    el('td', { text: date(c.lastSeen) })));
  return el('section', { class: 'card' },
    el('h2', { text: 'Wallet exposure' }),
    el('p', { class: 'muted', text: exposure.summary }),
    rows.length ? el('div', { class: 'table-scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Counterparty', 'Listed as', 'Direction', 'Last seen'].map((h) => el('th', { text: h })))),
      el('tbody', {}, rows))) : null);
}

function renderPurchases(purchases) {
  return el('section', { class: 'card' },
    el('h2', { text: 'Second opinion from the Telegraph network' }),
    el('p', { class: 'muted', text: 'Bought automatically from another sanctions miner and sealed into the pack with its signal hash, so anyone can check it was really served.' }),
    ...purchases.map((p) => el('div', { class: 'match' },
      el('div', { class: 'match-head' },
        el('span', { class: 'match-name', text: p.miner_name || `miner ${p.miner_id}` }),
        el('span', { class: 'muted', text: `${p.intent ?? ''} · $${Number(p.cost_usd).toFixed(2)} test USDC` })),
      el('div', { class: 'digest', text: `signal ${p.signal_hash ?? 'none'}${p.receipt_hash ? ` · receipt ${p.receipt_hash}` : ''}` }),
      el('details', {}, el('summary', { text: 'Their answer' }), el('pre', { class: 'digest', text: JSON.stringify(p.result, null, 2).slice(0, 4000) })))));
}

function renderEvidence(pack, coverage) {
  const listRows = pack.lists.map((l) => el('tr', {},
    el('td', { text: REGIME_NAMES[l.regime] ?? l.regime }),
    el('td', { text: date(l.published_at) }),
    el('td', { text: String(l.entries) }),
    el('td', { class: 'mono', text: shortHex(l.sha256, 16) })));
  const out = el('div');
  return el('section', { class: 'card' },
    el('h2', { text: 'Evidence' }),
    el('p', { class: 'muted', text: 'The exact list versions used, what was and was not checked, and the seal of this audit pack.' }),
    el('div', { class: 'table-scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['List', 'Published', 'Entries', 'SHA-256'].map((h) => el('th', { text: h })))),
      el('tbody', {}, listRows))),
    el('ul', { class: 'coverage' }, coverage.map((c) => el('li', {}, el('b', { text: c.part }), `${c.status} — ${c.note}`))),
    el('p', { class: 'digest', text: `Sealed ${pack.created_at} · ${pack.digest}` }),
    el('div', { class: 'evidence-actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Download audit pack', onclick: () => download(pack) }),
      el('button', { class: 'btn', type: 'button', text: 'Watch', title: 'Screen again whenever a sanctions list changes', onclick: (e) => watch(e.currentTarget) }),
      el('button', { class: 'btn', type: 'button', text: 'Verify this pack', onclick: () => verify(pack, out) })),
    out);
}

function download(pack) {
  const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const slug = pack.subject.input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'subject';
  el('a', { href: url, download: `counterproof-${slug}-${pack.created_at.slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// --- verify ----------------------------------------------------------------------------------------------------

async function verify(pack, target) {
  target.replaceChildren(el('p', { class: 'muted', text: 'Verifying…' }));
  try {
    const response = await fetch('/api/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
    const icon = (ok) => (ok === true ? 'CLEAR' : ok === false ? 'BLOCK' : null);
    target.replaceChildren(
      el('p', {}, el('strong', { text: data.ok ? 'This pack verifies.' : 'This pack does NOT verify.' })),
      el('ul', { class: 'checks' }, data.checks.map((c) => el('li', {},
        el('span', { class: `badge ${icon(c.ok) ?? 'NONE'}`, text: c.ok === true ? 'PASS' : c.ok === false ? 'FAIL' : 'N/A' }),
        el('span', {}, el('b', { text: `${c.name}: ` }), c.detail)))));
  } catch (error) {
    target.replaceChildren(el('p', { class: 'error', text: `Could not verify: ${error.message}` }));
  }
}

const drop = $('#drop');
async function verifyFile(file) {
  if (!file) return;
  try {
    await verify(JSON.parse(await file.text()), $('#verify-out'));
  } catch {
    $('#verify-out').replaceChildren(el('p', { class: 'error', text: 'That file is not valid JSON.' }));
  }
}
$('#pack-file').addEventListener('change', (e) => verifyFile(e.target.files[0]));
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); verifyFile(e.dataTransfer.files[0]); });

// --- watchlist -------------------------------------------------------------------------------------------------

// A random key, made and kept by this browser; the server stores only its hash. Storage can be blocked (private
// windows, strict settings), in which case the watchlist is unavailable rather than broken.
function watchKey() {
  try {
    let key = localStorage.getItem('cp-watch-key');
    if (!key) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      localStorage.setItem('cp-watch-key', key);
    }
    return key;
  } catch {
    return null;
  }
}

async function watchApi(path, init = {}) {
  const key = watchKey();
  if (!key) throw new Error('this browser blocks storage, so a private watchlist cannot be kept here');
  const response = await fetch(path, { ...init, headers: { ...(init.headers ?? {}), 'X-Watchlist-Key': key } });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message ?? `HTTP ${response.status}`);
  return data;
}

async function watch(button) {
  if (!lastRequest) return;
  button.disabled = true;
  try {
    await watchApi('/api/watchlist', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(lastRequest) });
    button.textContent = 'Watching';
    await loadWatchlist();
  } catch (error) {
    button.disabled = false;
    button.textContent = 'Watch';
    $('#watch-out').prepend(el('p', { class: 'error', text: `Could not watch: ${error.message}` }));
  }
}

function describeQuery(q) {
  return [q.type === 'individual' ? 'person' : q.type === 'entity' ? 'company' : q.type, q.dob && `born ${q.dob}`, q.nationality].filter(Boolean).join(' · ');
}

async function loadWatchlist() {
  const out = $('#watch-out');
  try {
    const { entries } = await watchApi('/api/watchlist');
    if (!entries.length) {
      out.replaceChildren(el('p', { class: 'muted', text: 'Nothing watched yet. Check someone, then press Watch.' }));
      return;
    }
    out.replaceChildren(...entries.map((entry) => {
      const last = entry.history.at(-1);
      return el('div', { class: 'watch-row' },
        badge(entry.label),
        el('div', {},
          el('div', { class: 'watch-name', text: entry.query.q }),
          el('div', { class: 'muted', text: [describeQuery(entry.query), `last screened ${date(entry.checked_at)}`].filter(Boolean).join(' · ') }),
          last ? el('div', { class: 'watch-change', text: `Changed ${last.from ?? 'new'} → ${last.to} on ${date(last.at)}` }) : null),
        el('button', {
          class: 'link-btn', type: 'button', text: 'Remove', 'aria-label': `Stop watching ${entry.query.q}`,
          onclick: async () => {
            await watchApi(`/api/watchlist/${entry.id}`, { method: 'DELETE' }).catch(() => undefined);
            loadWatchlist();
          },
        }));
    }));
  } catch (error) {
    out.replaceChildren(el('p', { class: 'muted', text: `Watchlist unavailable: ${error.message}` }));
  }
}

syncType();
loadStatus();
loadWatchlist();
