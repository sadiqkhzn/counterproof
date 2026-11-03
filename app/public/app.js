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

// Stagger order for entrance motion; the stylesheet turns it off under prefers-reduced-motion.
const order = (nodes) => nodes.filter(Boolean).map((node, i) => (node.style.setProperty('--i', String(i)), node));
const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const date = (iso) => (iso ? String(iso).slice(0, 10) : 'unknown');
const stamp = (iso) => (iso ? `${String(iso).slice(0, 16).replace('T', ' ')} UTC` : 'unknown');
const shortHex = (value, n = 10) => (value && value.length > n + 4 ? `${value.slice(0, n)}…${value.slice(-4)}` : value ?? '');
const sentence = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const tag = (label) => el('span', { class: `tag ${label ?? 'NONE'}`, text: label ?? 'NOT CHECKED' });

const REGIME_NAMES = { US: 'United States (OFAC)', UN: 'United Nations', EU: 'European Union', UK: 'United Kingdom' };
const REGIME_BODY = { US: 'OFAC', UN: 'Security Council', EU: 'FSF', UK: 'FCDO' };
const REGIME_STATE = { match: 'Listed', possible: 'Possible match', clear: 'Not listed', unavailable: 'Not checked' };
const TYPE_NAMES = { individual: 'person', entity: 'company', vessel: 'vessel', aircraft: 'aircraft' };
const MATCHED_ON = { primary_name: 'primary name', alias: 'alias', weak_alias: 'weak alias' };

async function readJson(response) {
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error?.message ?? `the server answered HTTP ${response.status}`);
  return data;
}

// --- status ----------------------------------------------------------------------------------------------------

async function loadStatus() {
  const target = $('#status');
  try {
    const status = await readJson(await fetch('/api/status'));
    const lists = status.lists?.lists ?? [];
    target.textContent = lists.length ? `Lists  ${lists.map((l) => `${l.regime} ${date(l.published_at)}`).join(' · ')}` : 'Lists unavailable';
    if (status.telegraph?.wallet) target.textContent += ` · Telegraph wallet ${shortHex(status.telegraph.wallet, 6)}`;
    target.classList.add(lists.length ? 'live' : 'down');
  } catch {
    target.textContent = 'Status unavailable';
    target.classList.add('down');
  }
}

// --- form ------------------------------------------------------------------------------------------------------

let lastRequest = null;
const form = $('#check-form');
const syncType = () => form.classList.toggle('person', form.elements.type.value === 'individual');
form.addEventListener('change', syncType);

for (const button of document.querySelectorAll('.case')) {
  button.addEventListener('click', () => {
    form.elements.input.value = button.dataset.input;
    // Setting the RadioNodeList's value to "" does not tick the Auto radio in Chromium, so tick the match directly.
    for (const radio of form.elements.type) radio.checked = radio.value === (button.dataset.type ?? '');
    form.elements.dob.value = button.dataset.dob ?? '';
    form.elements.nationality.value = button.dataset.nationality ?? '';
    syncType();
    form.requestSubmit();
  });
}

// "/" jumps to the search box from anywhere that is not itself a text field.
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  form.elements.input.focus();
  form.elements.input.select();
});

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
    const data = await readJson(await fetch('/api/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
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
  // A section's summary that is already the verdict's deciding reason is not repeated under it.
  const decided = splitReason(pack.verdict.reasons[0] ?? '').text;
  const summary = (text) => (text === decided ? null : el('p', { class: 'summary', text: sentence(text) }));
  const parts = [
    ['Sanctions lists', renderMatches(pack.screening, summary)],
    pack.ownership ? ['Ownership', renderOwnership(pack.ownership, company, summary)] : null,
    pack.exposure ? ['Wallet exposure', renderExposure(pack.exposure, summary)] : null,
    pack.purchases.length ? ['Second opinion', renderPurchases(pack.purchases)] : null,
    ['Evidence', renderEvidence(pack, coverage)],
  ].filter(Boolean);
  const sections = parts.map(([title, body], i) =>
    el('section', { class: 'section', 'aria-label': title },
      el('div', { class: 'section-head' }, el('span', { class: 'section-n', text: String(i + 1).padStart(2, '0') }), el('h3', { text: title })),
      el('div', { class: 'section-body' }, body)));

  result.className = `report ${pack.verdict.label}`;
  result.replaceChildren(
    el('header', { class: 'report-meta' },
      el('span', { text: `Audit pack v${pack.version}` }),
      el('span', { text: `Sealed ${stamp(pack.created_at)} · ${shortHex(pack.digest, 15)}` })),
    el('div', { class: 'report-inner' }, order([...renderVerdict(pack), ...sections])));
  result.hidden = false;
  result.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
}

const VERDICT_NEXT = {
  BLOCK: 'A strong match on an official sanctions list decided this result. Do not proceed without legal advice.',
  REVIEW: 'Something needs a human look before you proceed.',
  CLEAR: 'Nothing found on the lists, owners or counterparties checked.',
};

// The engine writes each reason as "Part: finding", deciding finding first, then "Not checked (part): note" for gaps.
function splitReason(reason) {
  const m = /^([A-Z][A-Za-z ]{1,30}): ([\s\S]+)$/.exec(reason);
  return m ? { part: m[1], text: m[2] } : { part: null, text: reason };
}

function renderVerdict(pack) {
  const { label, reasons } = pack.verdict;
  const gaps = reasons.filter((r) => r.startsWith('Not checked'));
  const [deciding, ...others] = reasons.filter((r) => !r.startsWith('Not checked')).map(splitReason);
  // detected_as is the screener's label for an identifier ("LEI", "EVM address", "IMO number") or "name"
  const detected = pack.screening.input?.detected_as;
  const checkedBy = detected === 'name' ? [TYPE_NAMES[pack.subject.type], 'name'].filter(Boolean).join(' ') : detected;
  const regimes = pack.screening.regimes;
  const word = `${label.charAt(0)}${label.slice(1).toLowerCase()}.`;

  return [
    el('div', { class: 'verdict' },
      el('h2', { class: 'verdict-word', 'aria-label': `Verdict: ${label}`, text: word }),
      el('div', { class: 'verdict-side' },
        el('p', { class: 'verdict-subject', text: pack.subject.input }),
        el('span', { class: 'verdict-kind', text: [checkedBy && `Checked by ${checkedBy}`, `screened ${stamp(pack.screening.screened_at || pack.created_at)}`].filter(Boolean).join(' · ') }))),
    deciding ? el('div', { class: 'verdict-decided' },
      el('p', { class: 'label', text: deciding.part ? (label === 'CLEAR' ? deciding.part : `Decided by ${deciding.part.toLowerCase()}`) : 'Finding' }),
      el('p', { class: 'verdict-reason', text: sentence(deciding.text) }),
      el('p', { class: 'verdict-next' }, `${VERDICT_NEXT[label]} `, el('span', { class: 'muted', text: 'Information, not legal clearance.' }))) : null,
    el('div', { class: 'regimes-block' },
      el('p', { class: 'label regimes-title', id: 'regimes-title', text: 'This subject itself, on each list' }),
      el('dl', { class: 'regimes', 'aria-labelledby': 'regimes-title' },
        Object.keys(REGIME_NAMES).map((key) =>
          el('div', { class: `regime is-${regimes[key] ?? 'unavailable'}` },
            el('dt', { title: REGIME_NAMES[key] }, el('span', { 'aria-hidden': 'true' }, key, el('span', { class: 'regime-body', text: ` · ${REGIME_BODY[key]}` })), el('span', { class: 'sr-only', text: REGIME_NAMES[key] })),
            el('dd', {}, el('span', { class: 'mark', 'aria-hidden': 'true' }), el('span', { text: REGIME_STATE[regimes[key]] ?? regimes[key] })))))),
    gaps.length ? el('div', { class: 'gaps', role: 'note' },
      el('strong', { text: 'Not everything could be checked.' }),
      el('ul', {}, gaps.map((g) => el('li', { text: g.replace(/^Not checked \(([^)]+)\): (?:\1 not checked: )?/, (_, part) => `${sentence(part)}: `) })))) : null,
    others.length ? el('details', { class: 'others' },
      el('summary', { text: `Other findings (${others.length})` }),
      el('ul', { class: 'hit-reasons' }, others.map((r) => el('li', {}, r.part ? el('b', { text: `${r.part}: ` }) : null, sentence(r.text))))) : null,
  ];
}

function renderHit(candidate) {
  const score = Math.round((candidate.score ?? 0) * 100);
  return el('li', { class: 'hit' },
    el('div', { class: 'hit-score', title: `Score ${candidate.score}` }, `${score}%`, el('small', { 'aria-hidden': 'true' }, el('i', { style: `width:${score}%` }))),
    el('div', {},
      el('div', { class: 'hit-head' },
        el('span', { class: 'hit-name', text: candidate.matched_name ?? candidate.source_id ?? 'Listed entry' }),
        el('span', { class: `hit-verdict ${candidate.verdict}`, text: candidate.verdict })),
      el('div', { class: 'hit-meta', text: [
        `${candidate.regime} list`,
        MATCHED_ON[candidate.matched_on] ?? (candidate.matched_on ? `${candidate.matched_on} match` : null),
        candidate.programmes?.length ? candidate.programmes.join(', ') : null,
        candidate.listed_on ? `listed ${date(candidate.listed_on)}` : null,
      ].filter(Boolean).join(' · ') }),
      el('ul', {}, candidate.reasons.map((reason) => el('li', { text: reason }))),
      candidate.notice ? el('a', { href: candidate.notice, target: '_blank', rel: 'noopener noreferrer', text: 'Official listing ↗' }) : null));
}

function renderMatches(screening, summary) {
  const hasHits = screening.candidates.length || screening.near_misses.length;
  const body = [hasHits ? summary(screening.summary) : el('p', { class: 'summary', text: sentence(screening.summary) })];
  if (screening.candidates.length) body.push(el('ol', { class: 'hits' }, screening.candidates.map(renderHit)));
  if (screening.near_misses.length) {
    const n = screening.near_misses.length;
    body.push(el('details', {},
      el('summary', { text: `Why ${n} similar name${n > 1 ? 's are' : ' is'} not a match` }),
      el('ol', { class: 'hits' }, screening.near_misses.map(renderHit))));
  }
  return body;
}

// Why GLEIF's chain stops, in the register's own reporting-exception terms.
const END_REASONS = {
  NO_KNOWN_PERSON: 'GLEIF records that no entity consolidates it',
  NATURAL_PERSONS: 'owned by natural persons, whom GLEIF does not record',
  NON_CONSOLIDATING: 'its owners do not consolidate it in accounts',
  NON_PUBLIC: 'the parent is withheld as non-public',
  NO_LEI: 'the parent has no LEI',
  BINDING_LEGAL_COMMITMENTS: 'disclosure of the parent is barred by legal commitments',
  LEGAL_OBSTACLES: 'disclosure of the parent is barred by legal obstacles',
  DISCLOSURE_DETRIMENTAL: 'disclosure of the parent would be detrimental',
  DETRIMENT_NOT_EXCLUDED: 'disclosure of the parent may be detrimental',
  CONSENT_NOT_OBTAINED: 'the parent did not consent to disclosure',
};
function describeEnd(end) {
  if (!end) return null;
  if (end.kind === 'exception') return END_REASONS[end.reason] ?? `GLEIF reporting exception ${end.reason}`;
  if (end.kind === 'unreported') return 'no parent and no reason reported to GLEIF';
  if (end.kind === 'cycle') return 'the reported parents loop back on themselves';
  return 'the chain is longer than the lookup limit';
}

function renderLink(node, classes, edge) {
  const hits = node.checks.filter((c) => c.label !== 'CLEAR');
  const regimes = [...new Set(hits.flatMap((h) => h.matches.map((m) => m.regime)))];
  const kind = node.label === 'BLOCK' ? 'hit-node' : node.label === 'REVIEW' ? 'possible-node' : '';
  return el('li', { class: ['link', kind, ...classes].filter(Boolean).join(' ') },
    el('span', { class: 'node-mark', 'aria-hidden': 'true' }),
    el('div', {},
      el('div', { class: 'node-role', text: node.role }),
      el('div', { class: 'node-name', text: node.record.legalName }),
      el('div', { class: 'node-meta', text: [`LEI ${node.record.lei}`, node.record.jurisdiction, ...node.record.otherNames.slice(0, 2).map((n) => n.name)].filter(Boolean).join(' · ') }),
      hits.length ? el('div', { class: 'node-flag', text: [
        node.label === 'BLOCK' ? 'On a sanctions list' : 'Possible sanctions match',
        `matched by ${hits.map((h) => (h.via === 'LEI' ? 'LEI' : `name “${h.query}”`)).join(', ')}`,
        regimes.length ? regimes.join(', ') : null,
      ].filter(Boolean).join(' · ') }) : null,
      edge ? el('div', { class: 'edge', text: edge }) : null));
}

function renderOwnership(ownership, company, summary) {
  // The engine appends GLEIF's separate ultimate-parent answer as a node with role "ultimate parent" when the direct
  // chain does not reach it. GLEIF reports no link between it and the chain, so it is drawn on its own, after the
  // chain's end.
  const chain = ownership.nodes.filter((n) => n.role !== 'ultimate parent');
  const outside = ownership.nodes.filter((n) => n.role === 'ultimate parent');
  // The line from the subject up to the first flagged owner is drawn in the verdict's colour: that is the path the
  // finding travels down.
  const firstFlag = chain.findIndex((n, i) => i > 0 && n.label !== 'CLEAR');
  const links = chain.map((node, i) =>
    renderLink(node, [i === 0 ? 'subject' : '', firstFlag > 0 && i < firstFlag ? 'path' : ''], i < chain.length - 1 ? '↓ consolidated by' : null));
  const end = describeEnd(ownership.chainEnd);
  if (end) {
    links.push(el('li', { class: 'link chain-end' },
      el('span', { class: 'node-mark', 'aria-hidden': 'true' }),
      el('div', {}, el('div', { class: 'node-role', text: 'end of chain' }), el('div', { class: 'node-name', text: sentence(end) }))));
  }
  return [
    summary(ownership.summary),
    company?.ambiguous ? el('p', { class: 'muted', text: `Matched in GLEIF as ${company.legalName} (${company.lei}). Other companies have similar names: enter the LEI to be exact.` }) : null,
    el('ol', { class: 'chain', 'aria-label': 'Ownership chain, from the company up to its owners' }, order(links)),
    outside.length ? el('p', { class: 'label chain-note', id: 'chain-outside-title', text: 'GLEIF also reports an ultimate parent, outside the reported chain' }) : null,
    outside.length ? el('ol', { class: 'chain chain-outside', 'aria-labelledby': 'chain-outside-title' }, order(outside.map((node) => renderLink(node, [], null)))) : null,
  ];
}

function renderExposure(exposure, summary) {
  const rows = exposure.flagged.map((c) => el('tr', {},
    el('td', { class: 'mono', title: c.address, text: shortHex(c.address, 12) }),
    el('td', { text: c.matches[0]?.matched_name ?? '' }),
    el('td', { text: [c.sentTo ? `sent ${c.sentTo}×` : '', c.receivedFrom ? `received ${c.receivedFrom}×` : ''].filter(Boolean).join(', ') }),
    el('td', { class: 'mono', text: date(c.lastSeen) })));
  const cov = exposure.coverage;
  return [
    summary(exposure.summary),
    cov ? el('p', { class: 'digest', text: `${plural(cov.screened, 'counterparty', 'counterparties')} screened from ${plural(cov.transfers, 'transfer')}${cov.since ? ` since ${date(cov.since)}` : ''}` }) : null,
    rows.length ? el('div', { class: 'table-scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Counterparty', 'Listed as', 'Direction', 'Last seen'].map((h) => el('th', { scope: 'col', text: h })))),
      el('tbody', {}, rows))) : null,
  ];
}

function renderPurchases(purchases) {
  return [
    el('p', { class: 'summary', text: purchases.some((p) => /not independent/.test(p.purpose ?? ''))
      ? 'Telegraph routed this to our own miner, which uses the same lists, so it is not an independent opinion. It is sealed into the pack with its signal hash, so anyone can check it was really served.'
      : 'Bought from another sanctions miner on the Telegraph network and sealed into the pack with its signal hash, so anyone can check it was really served.' }),
    ...purchases.map((p) => el('div', { class: 'opinion' },
      el('span', { class: 'opinion-name', text: p.miner_name || `miner ${p.miner_id}` }),
      el('span', { class: 'hit-meta', text: [p.intent, `$${Number(p.cost_usd).toFixed(2)} test USDC`].filter(Boolean).join(' · ') }),
      el('span', { class: 'digest', text: `signal ${p.signal_hash ?? 'none'}${p.receipt_hash ? ` · receipt ${p.receipt_hash}` : ''}` }),
      el('details', {}, el('summary', { text: 'Their answer' }), el('pre', { class: 'digest', text: JSON.stringify(p.result, null, 2).slice(0, 4000) })))),
  ];
}

function renderEvidence(pack, coverage) {
  const listRows = pack.lists.map((l) => el('tr', {},
    el('td', { text: REGIME_NAMES[l.regime] ?? l.regime }),
    el('td', { class: 'mono', text: date(l.published_at) }),
    el('td', { class: 'num', text: Number(l.entries).toLocaleString('en') }),
    el('td', { class: 'mono', title: l.sha256, text: shortHex(l.sha256, 16) })));
  const hex = String(pack.digest).replace(/^sha256:/, '');
  const groups = hex.match(/.{1,8}/g) ?? [hex];
  const seal = el('div', { class: 'seal' },
    el('div', { class: 'seal-head' },
      el('span', { class: 'label', text: 'Seal · SHA-256 of the canonical pack' }),
      el('span', { class: 'label', text: stamp(pack.created_at) })),
    el('code', { class: 'seal-digest', 'aria-label': `Seal ${pack.digest}` }, groups.map((g, i) => el('span', { style: `--i:${i}`, text: g }))),
    el('div', { class: 'seal-status', 'aria-live': 'polite' }, el('span', { class: 'muted', text: 'Not yet checked in this browser.' })));
  const out = el('div');
  seal.append(el('div', { class: 'actions' },
    el('button', { class: 'btn primary', type: 'button', text: 'Verify seal here', onclick: () => checkSealInto(pack, seal) }),
    el('button', { class: 'btn', type: 'button', text: 'Check with the server', title: 'Also checks the list versions and each Telegraph purchase', onclick: () => verifyWithServer(pack, out) }),
    el('button', { class: 'btn', type: 'button', text: 'Download pack', onclick: () => download(pack) }),
    el('button', { class: 'btn', type: 'button', text: 'Print', onclick: printReport }),
    el('button', { class: 'btn', type: 'button', text: 'Watch', title: 'Screen again whenever a sanctions list changes', onclick: (e) => watch(e.currentTarget) })),
    out);
  return [
    el('p', { class: 'summary', text: 'The exact list versions used, what was and was not checked, and the seal of this audit pack.' }),
    el('div', { class: 'table-scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, [['List'], ['Published'], ['Entries', 'num'], ['SHA-256']].map(([h, c]) => el('th', { scope: 'col', class: c, text: h })))),
      el('tbody', {}, listRows))),
    el('dl', { class: 'coverage' }, coverage.flatMap((c) => [
      el('dt', { text: c.part }),
      el('dd', { class: c.status === 'failed' ? 'failed' : '' }, el('b', { text: c.status }), el('span', { text: c.note }))])),
    seal,
  ];
}

function download(pack) {
  const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const slug = pack.subject.input.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'subject';
  el('a', { href: url, download: `counterproof-${slug}-${pack.created_at.slice(0, 10)}.json` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Print the report alone, with every folded section open so the paper copy is complete.
function printReport() {
  const closed = [...document.querySelectorAll('#result details:not([open])')];
  for (const d of closed) d.open = true;
  addEventListener('afterprint', () => { for (const d of closed) d.open = false; }, { once: true });
  print();
}

// --- seal ------------------------------------------------------------------------------------------------------

// Keys sorted at every level, no whitespace: identical to the server's sealing (packages/engine/src/pack.ts), so the
// digest can be recomputed here without trusting the server that issued the pack.
function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

async function localSeal(pack) {
  if (!globalThis.crypto?.subtle) return { ok: null, reason: 'this browser only computes SHA-256 on https or localhost pages' };
  const { digest, ...content } = pack;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalJson(content))));
  const actual = `sha256:${[...hash].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  return { ok: actual === digest, actual };
}

async function checkSealInto(pack, seal) {
  const status = seal.querySelector('.seal-status');
  seal.classList.remove('ok', 'bad');
  status.replaceChildren(el('span', { class: 'muted', text: 'Recomputing…' }));
  const result = await localSeal(pack);
  if (result.ok === null) {
    status.replaceChildren(el('span', { class: 'muted', text: `Could not check here: ${result.reason}.` }));
    return;
  }
  seal.classList.add(result.ok ? 'ok' : 'bad');
  status.replaceChildren(result.ok
    ? el('span', {}, el('b', { text: 'Matches. ' }), 'Recomputed in this browser from the pack’s own contents. Nothing was sent anywhere.')
    : el('span', {}, el('b', { text: 'Does not match. ' }), `This pack was changed after it was sealed. Recomputed ${shortHex(result.actual, 18)}.`));
}

// --- verify ----------------------------------------------------------------------------------------------------

const CHECK_TAG = (ok) => (ok === true ? ['pass', 'PASS'] : ok === false ? ['fail', 'FAIL'] : ['na', 'N/A']);
const checkRow = (name, ok, detail) => {
  const [cls, text] = CHECK_TAG(ok);
  return el('li', {}, el('span', { class: `check-tag ${cls}`, text }), el('span', {}, el('b', { text: `${name}: ` }), detail));
};

async function verifyWithServer(pack, target, local = null) {
  const localRow = local ? checkRow('seal, recomputed in this browser', local.ok, local.ok === null ? local.reason : local.ok ? 'matches the pack’s digest' : 'does not match the pack’s digest') : null;
  target.replaceChildren(el('p', { class: 'muted', text: 'Verifying with the server…' }));
  try {
    const data = await readJson(await fetch('/api/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pack }) }));
    const ok = data.ok && local?.ok !== false;
    target.replaceChildren(
      el('p', { class: 'verify-head', text: ok ? 'This pack verifies.' : 'This pack does NOT verify.' }),
      el('ul', { class: 'checks' }, localRow, data.checks.map((c) => checkRow(c.name, c.ok, c.detail))));
  } catch (error) {
    target.replaceChildren(
      localRow ? el('ul', { class: 'checks' }, localRow) : null,
      el('p', { class: 'error', text: `Could not verify with the server: ${error.message}` }));
  }
}

const drop = $('#drop');
async function verifyFile(file) {
  if (!file) return;
  const out = $('#verify-out');
  let pack;
  try {
    pack = JSON.parse(await file.text());
  } catch {
    out.replaceChildren(el('p', { class: 'error', text: 'That file is not valid JSON.' }));
    return;
  }
  if (!pack || typeof pack !== 'object' || typeof pack.digest !== 'string') {
    out.replaceChildren(el('p', { class: 'error', text: 'That file is not a Counterproof audit pack: it has no seal.' }));
    return;
  }
  await verifyWithServer(pack, out, await localSeal(pack));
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
  return readJson(await fetch(path, { ...init, headers: { ...(init.headers ?? {}), 'X-Watchlist-Key': key } }));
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
  return [TYPE_NAMES[q.type] ?? q.type, q.dob && `born ${q.dob}`, q.nationality].filter(Boolean).join(' · ');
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
        tag(entry.label),
        el('div', {},
          el('div', { class: 'watch-name', text: entry.query.q }),
          el('div', { class: 'hit-meta', text: [describeQuery(entry.query), `last screened ${date(entry.checked_at)}`].filter(Boolean).join(' · ') }),
          last ? el('div', { class: 'watch-change', text: `Changed ${last.from ?? 'new'} → ${last.to} on ${date(last.at)}` }) : null),
        el('button', {
          class: 'link-btn', type: 'button', text: 'Remove', 'aria-label': `Stop watching ${entry.query.q}`,
          onclick: async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            try {
              await watchApi(`/api/watchlist/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
              await loadWatchlist();
            } catch (error) {
              button.disabled = false;
              out.prepend(el('p', { class: 'error', text: `Could not remove: ${error.message}` }));
            }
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
