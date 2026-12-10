'use strict';

const byId = id => document.getElementById(id);
const runButton = byId('run');
const progress = byId('progress');
const events = byId('events');
const fields = byId('detail-fields');
const decisions = new Set(['ACK', 'APPROVE', 'HOLD', 'DECLINE']);
const taka = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 0 });

async function request(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9500);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal, cache: 'no-store' });
    const body = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, body };
  } finally {
    clearTimeout(timer);
  }
}

async function checkHealth() {
  const result = await request('/health').catch(() => null);
  const reachable = result?.status === 200 && result.body?.status === 'ok';
  const indicator = byId('health');
  indicator.dataset.state = reachable ? 'reachable' : 'unavailable';
  indicator.textContent = reachable ? 'API reachable' : 'API unavailable';
}

function cell(row, value) {
  const column = row.insertCell();
  column.textContent = value;
  return column;
}

function list(value) {
  return Array.isArray(value) && value.length ? value.join(', ') : '—';
}

function amount(value) {
  return taka.format(value) + ' Tk';
}

function showMoney(event, body) {
  fields.replaceChildren();
  const items = [
    ['Decision', body.decision],
    ['Reason codes', list(body.reason_codes)],
    ['Matched rules', list(body.matched_rules)],
    ['Available balance', amount(body.balance_after)],
  ];
  if (body.decision === 'HOLD' && typeof event.amount === 'number') items.push(['Amount reserved', amount(event.amount)]);
  if (body.facts && typeof body.facts === 'object') items.push(['Facts', JSON.stringify(body.facts, null, 2)]);
  if (typeof body.explanation === 'string') items.push(['Explanation', body.explanation]);
  for (const [label, value] of items) {
    const term = document.createElement('dt');
    const description = document.createElement('dd');
    term.textContent = label;
    if (label === 'Facts') {
      const code = document.createElement('pre');
      code.textContent = value;
      description.append(code);
    } else {
      description.textContent = value;
    }
    fields.append(term, description);
  }
  byId('detail').hidden = false;
}

async function submit(event, number, note) {
  const row = events.insertRow();
  const delivery = cell(row, number + ' · ' + note);
  cell(row, event.seq);
  cell(row, event.type);
  const http = cell(row, '—');
  const decision = cell(row, '—');
  const reasons = cell(row, '—');
  const rules = cell(row, '—');
  const balance = cell(row, '—');
  const actions = cell(row, '—');

  let response;
  try {
    response = await request('/decide', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
  } catch (error) {
    delivery.textContent = number + ' · Failed';
    return 'Sequence ' + event.seq + (error.name === 'AbortError' ? ' timed out.' : ' could not reach the API.');
  }
  http.textContent = response.status;
  const { body } = response;
  if (!response.ok || !decisions.has(body?.decision)) {
    delivery.textContent = number + ' · Failed';
    const code = response.status < 500 && /^[A-Z_]+$/.test(body?.error ?? '') ? ' · ' + body.error : '';
    reasons.textContent = code ? body.error : 'Unexpected response';
    return 'Sequence ' + event.seq + ' returned HTTP ' + response.status + code + '.';
  }

  delivery.textContent = number + ' · ' + (note.startsWith('Waiting') ? 'Delivered before its predecessor' : 'Processed');
  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.dataset.decision = body.decision;
  badge.textContent = body.decision;
  decision.replaceChildren(badge);
  reasons.textContent = list(body.reason_codes);
  rules.textContent = list(body.matched_rules);
  if (typeof body.balance_after === 'number') {
    balance.textContent = amount(body.balance_after);
    showMoney(event, body);
  }

  const details = events.insertRow(row.sectionRowIndex + 1);
  details.id = 'response-' + number;
  details.hidden = true;
  const content = details.insertCell();
  content.colSpan = 9;
  const raw = document.createElement('pre');
  raw.textContent = JSON.stringify(body, null, 2);
  content.append(raw);

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'response-toggle';
  toggle.textContent = 'JSON';
  toggle.setAttribute('aria-label', 'Show response JSON for sequence ' + event.seq);
  toggle.setAttribute('aria-controls', details.id);
  toggle.setAttribute('aria-expanded', 'false');
  toggle.addEventListener('click', () => {
    details.hidden = !details.hidden;
    toggle.setAttribute('aria-expanded', String(!details.hidden));
    toggle.setAttribute('aria-label', (details.hidden ? 'Show' : 'Hide') + ' response JSON for sequence ' + event.seq);
  });
  actions.replaceChildren(toggle);
  return null;
}

function newSessionId() {
  return 'NW-DEMO-' + Array.from(crypto.getRandomValues(new Uint8Array(12)), byte =>
    byte.toString(16).padStart(2, '0')).join('');
}

function showFailure(message) {
  progress.dataset.state = 'error';
  progress.textContent = 'Demonstration failed. ' + message;
}

async function runDemo() {
  runButton.disabled = true;
  events.replaceChildren();
  byId('detail').hidden = true;
  byId('results-table').hidden = true;
  progress.dataset.state = 'running';
  progress.textContent = 'Loading the Night 0 fixture…';
  byId('demo-title').focus();
  try {
    const sessionId = newSessionId();
    byId('session').textContent = 'Synthetic demo session · ' + sessionId;
    const fixture = await request('/demo/night0').catch(() => null);
    if (!fixture?.ok || !Array.isArray(fixture.body?.deliveries)) {
      const status = fixture ? ' (HTTP ' + fixture.status + ')' : '';
      return showFailure('Could not load the Night 0 fixture' + status + '.');
    }
    const { deliveries, waves } = fixture.body;
    const sentBlocks = new Set();
    let number = 0;
    let failure = null;
    byId('results-table').hidden = false;

    async function send(entry, note = 'Sending') {
      const error = await submit({ ...entry.event, session_id: sessionId }, ++number, note);
      if (error && !failure) failure = error;
    }

    for (const entry of deliveries) {
      if (entry.wave !== 'ooo') {
        progress.textContent = entry.event.seq === 1 ? 'Starting the session…' : 'Processing sequence ' + entry.event.seq + '…';
        await send(entry);
      } else if (!sentBlocks.has(entry.block)) {
        sentBlocks.add(entry.block);
        const wave = waves[entry.block];
        const ordered = wave.order.map(seq => deliveries.find(item => item.block === entry.block && item.event.seq === seq));
        progress.textContent = 'Sequence ' + wave.order[0] + ' sent first · waiting for sequence ' + wave.order[1] + '.';
        const pending = [];
        for (const item of ordered) {
          if (failure) break;
          pending.push(send(item, pending.length ? 'Sending' : 'Waiting for predecessor'));
          if (pending.length < ordered.length) await new Promise(resolve => setTimeout(resolve, 60));
        }
        await Promise.all(pending);
      }
      if (failure) return showFailure(failure);
    }
    const reorder = waves.find(wave => wave.kind === 'ooo');
    const note = reorder ? ' Sequence ' + reorder.order.join(' arrived before ') + '. The server processed the events in sequence order.' : '';
    progress.dataset.state = 'complete';
    progress.textContent = 'Completed · ' + number + ' API responses.' + note;
  } catch {
    showFailure('Run again to start a fresh session.');
  } finally {
    runButton.disabled = false;
    runButton.textContent = 'Run Night 0 again ↗';
  }
}

runButton.addEventListener('click', runDemo);
void checkHealth();
