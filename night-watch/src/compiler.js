'use strict';

const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { performance } = require('node:perf_hooks');
const { keywords, features, eventTypes } = require('./keywords');
const { own, object, decisions, reasons } = require('./validate');
const { compactInteger, isInteger } = require('./exact-json');

const MISSING = 'unknown.feature';
const cache = new Map();
const CACHE_LIMIT = 4096;
const OUTCOME = /\b(approve|hold|decline) it(?: for the analysts)?\b/;
const reasonPhrases = {
  'as account takeover': 'ACCOUNT_TAKEOVER',
  'as mule activity': 'MULE_ACTIVITY',
  'as social engineering scam': 'SOCIAL_ENGINEERING_SCAM',
  'as card testing': 'CARD_TESTING',
  'as dormant reactivation': 'DORMANT_REACTIVATION',
  'with no fraud reason': 'NONE',
};
const enumValues = new Map();
function enumeration(value, ...phrases) {
  for (const phrase of [value.toLowerCase(), ...phrases]) enumValues.set(phrase, value);
}
for (const [type, names] of Object.entries(eventTypes)) enumeration(type, ...names);
for (const code of ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL', 'POS', 'ONLINE', 'STUDENT',
  'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL', 'FRAUD', 'LEGIT',
  '18-25', '26-35', '36-45', '46-59', '60+']) enumeration(code);
enumeration('INTERNAL', 'internal transfer', 'within the bank');
enumeration('POS', 'point of sale', 'at a point of sale', 'at the point of sale');
enumeration('LEGIT', 'legitimate', 'legitimate transaction');
enumeration('FRAUD', 'fraudulent');
enumeration('60+', '60 or more', '60 and older', '60 or older');
enumeration('EXPAT_FAMILY', 'expat family', 'expatriate family');
enumeration('SALARIED', 'salaried customer', 'salaried customers');
enumeration('ELDERLY', 'elderly customer', 'elderly customers');

class CompileError extends Error {
  constructor(message = 'Could not compile ruleset') {
    super(message);
    this.name = 'CompileError';
  }
}

const clean = text => text.trim().replace(/^[,;:. ]+|[,;:. ]+$/g, '');
const hash = text => createHash('sha256').update(text).digest('hex');

function tokenize(text) {
  const literals = [];
  const tokens = text.match(/"(?:[^"\\]|\\.)*"|[^"]+|"/gu) ?? [];
  const source = tokens.map(token => {
    if (!token.startsWith('"')) {
      return token.toLowerCase().replace(/[‘’]/g, "'").replace(/[‐‑–—]/g, '-');
    }
    if (token.length === 1) throw new CompileError('Unclosed quotation');
    let value;
    try { value = JSON.parse(token); } catch { value = token.slice(1, -1); }
    return '§' + (literals.push(value) - 1) + '§';
  });
  return { source: source.join('').replace(/\s+/g, ' ').trim(), literals };
}

function parseValue(text, literals) {
  let value = clean(text).replace(/^(?:the (?:number|string|boolean|value) |(?:a|an|the) )/, '');
  const literal = /^§(\d+)§$/.exec(value);
  if (literal) return literals[Number(literal[1])];
  if (value === 'true' || value === 'false') return value === 'true';
  if (value === 'null') return null;
  if (enumValues.has(value)) return enumValues.get(value);
  value = value.replace(/\s+(?:taka|minutes?|times?|days?|percent|per cent|%)$/, '');
  if (/^-?\d+$/.test(value)) return compactInteger(BigInt(value));
  return undefined;
}

function parseList(text, literals) {
  let value = clean(clean(text).replace(/^(?:these|the following)(?: values)?\b[:,]?\s*/, ''));
  if (/^(?:an )?empty list(?: of (?:values|strings))?(?:,? +which is (?:never|always) true)?$/.test(value) ||
      value === '[]') return [];
  value = value.replace(/^\[|\]$/g, '');
  const parts = value.split(/\s*,\s*(?:and |or )?|\s+and\s+|\s+or\s+(?!more\b|older\b)/).filter(Boolean);
  const parsed = parts.map(part => parseValue(part, literals));
  return parsed.length && parsed.every(item => item !== undefined) ? parsed : undefined;
}

function subjectName(text) {
  return clean(text).replace(/^(?:the |this |its )+/, '').replace(/^customer's (?=(?:segment|age band|id)$)/, 'customer ');
}

function matchSubject(text) {
  const subject = subjectName(text).replace(/\s+(?:is|was|are|equals)$/, '');
  const variants = [subject, subject.replace(/^(?:customer|account|transaction)'s /, '')];
  const exact = Object.entries(keywords).find(([, metadata]) => variants.some(name => metadata.phrases.includes(name)));
  if (exact) return exact[0];
  if (/\b(?:risk score|fraud score|credit score|risk rating|unsupported feature)\b/.test(subject)) return MISSING;
  if (/^minutes (?:elapsed )?since (?:the )?(?:last |latest |customer's )?sim swap$/.test(subject)) return 'f.mins_since_sim_swap';
  if (/^customer (?:age|age group)$/.test(subject)) return 'event.customer.age_band';
  return historicalSubject(subject);
}

const historyScopes = [
  [/\b(?:same|this)[ -](?:source |sender |customer's )?account\b/, 'account_id'],
  [/\b(?:same|this)[ -]card\b/, 'card_id'],
  [/\b(?:same|this)[ -]device\b|\bon the device\b/, 'device_id'],
  [/\b(?:same|this)[ -]customer\b|\bby the customer\b/, 'customer.id'],
  [/\b(?:same|this)[ -](?:payee|counterparty)\b/, 'counterparty.account_id'],
];

function historicalSubject(subject) {
  subject = subject.replace(/,\s*((?:including|excluding|counting|not counting|without) (?:this|the current) (?:one|event|payment|transfer|transaction))\s*(?:,|$)/g, ' $1 ');
  if (/[;,]|\b(?:either|both)\b|\b(?:and|or) (?:the|this|its) .+\b(?:is|equals|was|has)\b/.test(subject)) {
    return undefined;
  }
  const window = /\b(?:in|during|over|of) (?:the |last |previous |past |preceding )*(\d+) minutes\b/.exec(subject);
  if (!window) return undefined;
  if (/\b(?:average|median|minimum|smallest|percentile)\b/.test(subject)) return MISSING;
  const minutes = Number(window[1]);
  const excluding = /\b(?:excluding|without|not counting|does not include) (?:this|the current)\b|\bcurrent (?:event|payment|transfer) does not count\b/.test(subject);
  const current = !excluding &&
    /\b(?:including|counting|with) (?:this|the current)\b|\bcurrent (?:event|payment|transfer) (?:also )?counts\b/.test(subject);
  const priorOnly = /\b(?:earlier|prior|previous)\b/.test(subject.slice(0, window.index)) && !current;
  const total = /\b(?:sum|total)\b/.test(subject);
  const max = /\b(?:largest|maximum|highest|biggest)\b/.test(subject);
  let candidates = [];

  if (/failed (?:log[- ]?ins?|to log in)|unsuccessful logins?|\blogins?\b.*\bwhose success (?:is|equals) false\b/.test(subject)) {
    candidates = /same device|on (?:this|the) device/.test(subject)
      ? ['dev_fail_30m'] : [minutes === 25 ? 'failed_25m' : 'failed_logins_' + minutes + 'm'];
  } else if (/outgoing (?:payments?|amount)|total outgoing/.test(subject)) {
    if (total) candidates = [current && minutes === 30 ? 'out_sum_30m_inc' : 'out_sum_' + minutes + 'm'];
    else candidates = [minutes === 60 ? 'out_cnt_60m' : 'out_count_' + minutes + 'm'];
    if (current && (!total || minutes !== 30)) return MISSING;
  } else if (/(?:distinct|different).*(?:agent|sender|sending account|payer|devices?|customer)/.test(subject)) {
    if (/agent/.test(subject)) candidates = ['agents_90m'];
    else if (/sending account|sender|payer/.test(subject)) {
      candidates = [minutes === 15 ? 'senders_15m' : minutes === 30 ? 'cp_senders_30m' :
        current ? 'senders_to_cp_60m' : 'payers_60m'];
    } else if (/customer/.test(subject) && !/login device/.test(subject)) candidates = ['dev_people_60m'];
    else candidates = ['devices_60m'];
  } else if (/transfers?.*cash[- ]?outs?|cash[- ]?outs?.*transfers?/.test(subject) && /device/.test(subject)) {
    if (!/\bat least 10000\b|\b10000(?: taka)? or more\b/.test(subject)) return MISSING;
    candidates = ['dev_big_60m'];
  } else if (/transfers?.*logins?|logins?.*transfers?/.test(subject) && total) {
    candidates = ['cust_amt_60m'];
  } else if (/bill payments?|bills paid/.test(subject)) {
    candidates = ['bills_20m'];
  } else if (/card payments?|card transactions?/.test(subject)) {
    if (/\b(?:whose|where(?: the)?) merchant (?:country|category|id)\b/.test(subject)) return MISSING;
    if (max) candidates = ['card_max_' + minutes + 'm'];
    else if (/\b(?:small|at most|no more than|less than|or less|below|under)\b/.test(subject)) {
      if (!/\b(?:at most|no more than) 100\b|\b100(?: taka)? or less\b/.test(subject) &&
          /\b(?:at most|no more than|less than|or less|below|under)\b/.test(subject)) return MISSING;
      candidates = ['small_card_10m'];
    }
    else candidates = [{ 5: 'card_cnt_5m', 10: 'card_count_10m', 15: 'card_txn_15m', 30: 'card_30m' }[minutes]];
  } else if (/cash[- ]?outs?/.test(subject)) {
    candidates = [max ? 'cash_max_45m' : minutes === 60 ? 'cash_count_60m' : 'cashouts_10m'];
  } else if (/transfers?/.test(subject)) {
    if (total && /new payees?|never paid/.test(subject)) candidates = ['out_new_sum_90m'];
    else if (max) candidates = ['tr_max_60m'];
  }

  for (const name of candidates) {
    const fact = 'f.' + name;
    const recipe = features[fact];
    if (recipe?.minutes !== minutes) continue;
    if (historyScopes.some(([pattern, key]) => pattern.test(subject) && key !== recipe.key)) continue;
    if ((current && !recipe.includeCurrent) || ((excluding || priorOnly) && recipe.includeCurrent)) continue;
    return fact;
  }
  if (candidates.length) return MISSING;
  return undefined;
}

function leaf(fact, op, value) {
  return fact && value !== undefined ? { fact, op, value } : null;
}

function impliedLeaf(text) {
  const prefix = /^(?:it(?:'s| is)|this is|the event is|the transaction is)\s+(?:a |an )?/.exec(text);
  const value = prefix && parseValue(text.slice(prefix[0].length), []);
  if (value && own(eventTypes, value)) return leaf('event.type', 'eq', value);
  if (/^(?:(?:it(?:'s| is)|this is) a transfer to a payee (?:they|this customer|the customer) (?:have|has) never paid before|(?:the )?payee (?:is new|has never been paid before))$/.test(text)) {
    return leaf('counterparty.is_new', 'eq', true);
  }
  if (/^(?:(?:the|this) )?(?:payee|counterparty) (?:(?:is|was|has been) )?confirmed (?:as )?fraud(?:ulent)?$/.test(text)) {
    return leaf('counterparty.confirmed_fraud', 'eq', true);
  }
  if (/^(?:the )?(?:bank's )?analysts have confirmed (?:the|this) (?:payee|counterparty) as (?:a )?fraudster$/.test(text)) {
    return leaf('counterparty.confirmed_fraud', 'eq', true);
  }
  if (/^(?:it(?:'s| is) |the transfer (?:was |is )?)?sent (?:by|via|over) (npsb|beftn|rtgs|internal)$/.test(text)) {
    return leaf('event.rail', 'eq', text.split(' ').at(-1).toUpperCase());
  }
  const age = /^(?:the customer is )?aged (18-25|26-35|36-45|46-59|60 or more|60 or older)$/.exec(text);
  if (age) return leaf('event.customer.age_band', 'eq', parseValue(age[1], []));
  const segment = /^(?:the customer is |for )?(?:an? )?(student|salaried|business|elderly|expat family|general)(?: customer[s]?)?$/.exec(text);
  if (segment) return leaf('event.customer.segment', 'eq', parseValue(segment[1], []));
  if (/^(?:the )?(?:card (?:payment|transaction) (?:is|was)|card was used) (online|at (?:a|the) point of sale)$/.test(text)) {
    return leaf('event.entry_mode', 'eq', text.endsWith('online') ? 'ONLINE' : 'POS');
  }
  return null;
}

const agoSubjects = [
  [/\bsim (?:was swapped|swap (?:was|happened))\b/, 'f.mins_since_sim_swap'],
  [/\b(?:password was reset|password reset (?:was|happened))\b/, 'f.mins_since_reset'],
  [/\b(?:device was changed|device change (?:was|happened))\b/, 'f.mins_since_device_change'],
  [/\bfailed login\b/, 'f.mins_since_fail'],
  [/\bsuccessful login\b/, 'f.mins_since_login'],
  [/\boutgoing payment\b/, 'f.mins_since_out'],
];

function parseProseMetric(text) {
  if (/[;,]|\b(?:either|both)\b/.test(text)) return null;
  const ago = /(?:^| )(-?\d+) (?:full )?minutes? ago or (less|more)$/.exec(text);
  if (ago) {
    const subject = text.slice(0, ago.index);
    const match = agoSubjects.find(([pattern]) => pattern.test(subject));
    if (match) return leaf(match[1], ago[2] === 'less' ? 'lte' : 'gte', compactInteger(BigInt(ago[1])));
  }
  const history = /^(.*?)\b(?:(at least|no more than|more than|less than) (-?\d+)|(-?\d+) or (more|less)) (.+)$/.exec(text);
  if (!history) return null;
  const [, before, bound, first, second, suffix, after] = history;
  const fact = historicalSubject(before + ' ' + after);
  const ops = { 'at least': 'gte', 'no more than': 'lte', 'more than': 'gt', 'less than': 'lt', more: 'gte', less: 'lte' };
  return leaf(fact, ops[bound || suffix], compactInteger(BigInt(first || second)));
}

function parseLeaf(text, literals) {
  const value = clean(text);
  if (/\b(?:which is (?:always|never) true)\b/.test(value) &&
      /\b(?:all|any)(?: of)? (?:an )?empty list of conditions\b/.test(value)) {
    if (/^(?:all|any)(?: of)? (?:an )?empty list of conditions(?: are met)?,? which is (?:always|never) true$/.test(value)) {
      return value.startsWith('all') ? { all: [] } : { any: [] };
    }
  }

  const missing = /^(.*?) (?:is )?missing or null$/.exec(value);
  if (missing) return leaf(matchSubject(missing[1]), 'is_missing', null);
  const list = /^(.*?) (?:is )?(one of|none of|contains any of)(.*)$/.exec(value);
  if (list) {
    const [, subject, operation, tail] = list;
    const op = { 'one of': 'in', 'none of': 'not_in', 'contains any of': 'contains_any' }[operation];
    const values = parseList(tail.replace(/,?\s*ignoring case[:,]?/g, ':'), literals);
    return leaf(matchSubject(subject), op, values);
  }
  const bounds = Array.from(value.matchAll(/ (at least|no more than|more than|less than) /g)).reverse();
  for (const bound of bounds) {
    const ops = { 'at least': 'gte', 'no more than': 'lte', 'more than': 'gt', 'less than': 'lt' };
    const number = parseValue(value.slice(bound.index + bound[0].length), literals);
    if (isInteger(number)) {
      const comparison = leaf(matchSubject(value.slice(0, bound.index)), ops[bound[1]], number);
      if (comparison) return comparison;
    }
  }
  const boundary = /^(.*?) (?:is |equals |was |are )?(-?\d+(?: (?:taka|minutes?|days?|percent|per cent|times?))?) or (more|less)$/.exec(value);
  if (boundary) {
    const comparison = leaf(matchSubject(boundary[1]), boundary[3] === 'more' ? 'gte' : 'lte', parseValue(boundary[2], literals));
    if (comparison) return comparison;
  }
  const equalities = value.matchAll(/ (is not equal to|is something other than|is equal to|equals|is|was) /g);
  for (const equality of equalities) {
    const op = /not|other/.test(equality[1]) ? 'neq' : 'eq';
    const comparison = leaf(matchSubject(value.slice(0, equality.index)), op,
      parseValue(value.slice(equality.index + equality[0].length), literals));
    if (comparison) return comparison;
  }
  return impliedLeaf(value) || parseProseMetric(value);
}

function splitPoints(text, connectors, literals) {
  const points = [];
  let depth = 0;
  for (const token of text.matchAll(/\(|\)|,\s*(?:and |or )?|;\s*|\s+(?:and|or)\s+/g)) {
    const separator = token[0];
    if (separator === '(') depth += 1;
    else if (separator === ')') depth -= 1;
    else if (depth === 0 && connectors.test(separator.trim())) {
      const before = text.slice(0, token.index);
      const after = text.slice(token.index + separator.length);
      if (/^or$/.test(separator.trim()) &&
          (/^(?:more|less|older|null)\b/.test(after) || /\bago$/.test(before))) continue;
      const list = Array.from(before.matchAll(/\b(?:one of|none of|contains any of)\b/g)).at(-1);
      if (list) {
        const nextValue = after.split(/[(),;]|\s+and\s+|\s+or\s+(?!more\b|older\b)/, 1)[0];
        const prefix = before.slice(list.index + list[0].length).replace(/,?\s*ignoring case[:,]?/g, ':');
        if (parseList(prefix + separator + nextValue, literals)) continue;
      }
      points.push({ start: token.index, end: token.index + separator.length });
    }
  }
  return points;
}

function unwrap(text) {
  if (!text.startsWith('(') || !text.endsWith(')')) return text;
  let depth = 0;
  for (let i = 0; i < text.length - 1; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')') depth -= 1;
    if (!depth) return text;
  }
  return clean(text.slice(1, -1));
}

function parseCondition(input, literals) {
  const memo = new Map();
  let attempts = 0;
  const allPrefix = /^(?:both |all of (?:these|the following)(?: conditions)?(?: are met)?\s*:?\s*|(?:these )?(?:two|three|four|five|\d+) (?:things|conditions)(?: come together| are met)?\s*:\s*)(.+)$/;
  const anyPrefix = /^(?:either |any (?:one )?of (?:these|the following)(?: conditions)?(?: is met)?\s*:?\s*)(.+)$/;

  function explicitlyGrouped(text) {
    return unwrap(text) !== text || allPrefix.test(text) || anyPrefix.test(text);
  }

  function parse(source, depth) {
    const text = unwrap(clean(source));
    if (depth > 5 || !text || ++attempts > 3000) return null;
    const key = depth + ':' + text;
    if (memo.has(key)) return memo.get(key);
    const result = parseNode(text, depth);
    memo.set(key, result);
    return result;
  }

  function group(text, depth, operation, explicit) {
    const connectors = operation === 'all' ? /^(?:and|, *(?:and)?|;)$/ : /^(?:or|, *(?:or)?|;)$/;
    const points = splitPoints(text, connectors, literals);
    const opposite = operation === 'all' ? 'any' : 'all';
    function segment(source) {
      const text = clean(source);
      const node = parse(text, depth + 1);
      return node && { node, ambiguous: !explicit && own(node, opposite) && !explicitlyGrouped(text) };
    }
    function children(start, firstPoint, hasPrevious) {
      for (let i = firstPoint; i < points.length; i += 1) {
        const point = points[i];
        const child = segment(text.slice(start, point.start));
        if (!child) continue;
        const rest = children(point.end, i + 1, true);
        if (rest) return [child, ...rest];
      }
      if (!hasPrevious && !explicit) return null;
      const child = segment(text.slice(start));
      return child ? [child] : null;
    }
    const parts = children(0, 0, false);
    if (!parts || (!explicit && parts.length < 2)) return null;
    if (parts.some(part => part.ambiguous)) return false;
    return { [operation]: parts.map(part => part.node) };
  }

  function parseNode(text, depth) {
    const negative = /^it is not the case that\s*:?\s*(.*)$/.exec(text);
    if (negative) {
      const child = parse(negative[1], depth + 1);
      return child && { not: child };
    }
    const direct = parseLeaf(text, literals);
    if (direct && !direct.fact?.startsWith('f.') && direct.fact !== MISSING) return direct;
    const all = allPrefix.exec(text);
    if (all) return group(all[1], depth, 'all', true);
    const any = anyPrefix.exec(text);
    if (any) return group(any[1], depth, 'any', true);
    // A historical phrase can contain a threshold or a list of event types.
    // Prefer a split only when every segment parses as a full condition.
    const grouped = group(text, depth, 'all', false) ?? group(text, depth, 'any', false);
    return grouped === false ? null : grouped ?? direct;
  }

  return parse(input, 1);
}

function parseRule(text) {
  const { source, literals } = tokenize(text);
  const outcome = OUTCOME.exec(source);
  if (!outcome) return null;
  const then = { decision: outcome[1].toUpperCase(), reason: null, freeze: false };
  const left = clean(source.slice(0, outcome.index));
  const right = clean(source.slice(outcome.index + outcome[0].length)).replace(/^as an? /, 'as ');
  const reason = Object.keys(reasonPhrases).find(phrase => right.startsWith(phrase));
  if (!reason) return null;
  then.reason = reasonPhrases[reason];
  const stop = /\bdon't check any further rules\b/.test(right);
  if (stop === /\bkeep checking the rest\b/.test(right)) return null;
  then.freeze = /\bfreeze the account\b/.test(right);
  let tail = right.slice(reason.length)
    .replace(/[,.]?\s*(?:and )?freeze the account\b/g, '')
    .replace(/[,.]?\s*(?:and )?(?:once (?:that|it) matches,?\s*|if (?:that|it) matches,?\s*)?(?:don't check any further rules|keep checking the rest)\b/g, '');
  let condition = left.replace(/^(?:if|when|whenever)\s+/, '').replace(/[,\s]*(?:then|do this)\s*$/, '');
  if (left) {
    if (clean(tail)) return null;
  } else {
    tail = clean(tail);
    if (!/^(?:if|when|whenever)\b/.test(tail)) return null;
    condition = tail.replace(/^(?:if|when|whenever)\s+/, '');
  }
  condition = condition
    .replace(/\((?:a )?transfers?,\s*(?:an? )?mfs cash[- ]?outs?,\s*(?:a )?card payments?,?\s*or\s*(?:a )?bill payments?\)/g, '')
    .replace(/\bon top of both of those\b/g, '')
    .replace(/\s+/g, ' ');
  const when = parseCondition(condition, literals);
  return when && { when, then, stop };
}

function keysAre(value, names) {
  return object(value) && Object.keys(value).length === names.length && names.every(key => own(value, key));
}

function scalar(value) {
  return value === null || typeof value === 'string' || typeof value === 'boolean' || isInteger(value);
}

function validateCondition(node, depth = 1) {
  if (!object(node) || depth > 5) return false;
  for (const group of ['all', 'any']) {
    if (keysAre(node, [group])) return Array.isArray(node[group]) && node[group].every(child => validateCondition(child, depth + 1));
  }
  if (keysAre(node, ['not'])) return validateCondition(node.not, depth + 1);
  if (!keysAre(node, ['fact', 'op', 'value']) || typeof node.fact !== 'string' ||
      (!own(keywords, node.fact) && node.fact !== MISSING)) return false;
  const { op, value } = node;
  if (['gt', 'gte', 'lt', 'lte'].includes(op)) return isInteger(value);
  if (op === 'eq' || op === 'neq' || op === 'is_missing') return scalar(value);
  if (op === 'in' || op === 'not_in') return Array.isArray(value) && value.every(scalar);
  return op === 'contains_any' && Array.isArray(value) && value.every(item => typeof item === 'string');
}

function validTranslation(value) {
  return keysAre(value, ['when', 'then', 'stop']) && typeof value.stop === 'boolean' &&
    validateCondition(value.when) && keysAre(value.then, ['decision', 'reason', 'freeze']) &&
    decisions.includes(value.then.decision) && reasons.includes(value.then.reason) &&
    typeof value.then.freeze === 'boolean' && (!value.then.freeze || value.then.decision === 'DECLINE');
}

function systemPrompt() {
  const instructions = readFileSync(join(__dirname, '../prompts/compiler-system-prompt.txt'), 'utf8');
  const table = Object.entries(keywords).map(([name, metadata]) => {
    const recipe = features[name];
    return { name, ...metadata, feature: recipe && { ...recipe, filter: recipe.filter?.toString() } };
  });
  return instructions + '\nKeyword table: ' + JSON.stringify(table) + '\nEvent types: ' + JSON.stringify(eventTypes);
}

async function callModel(text, deadline, correction) {
  const timeLeft = Math.min(5000, deadline - performance.now());
  if (!process.env.LLM_API_KEY || !process.env.LLM_MODEL || timeLeft <= 0) throw new CompileError();
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + process.env.LLM_API_KEY },
    signal: AbortSignal.timeout(Math.ceil(timeLeft)),
    body: JSON.stringify({
      model: process.env.LLM_MODEL, temperature: 0, store: false, response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt() },
        { role: 'user', content: JSON.stringify({ rule: text, correction }) },
      ],
    }),
  });
  if (!response.ok) throw new CompileError();
  const result = await response.json();
  try { return JSON.parse(result.choices?.[0]?.message?.content); } catch { return null; }
}

async function translate(text, deadline, fallback) {
  if (!text.trim()) throw new CompileError();
  const key = hash(text);
  if (cache.has(key)) return cache.get(key);
  let parsed;
  try { parsed = parseRule(text); } catch { parsed = null; }
  if (!validTranslation(parsed)) {
    parsed = await fallback(text, deadline, undefined);
    if (!validTranslation(parsed)) {
      parsed = await fallback(text, deadline, 'The previous JSON failed validation. Apply the exact schema.');
    }
  }
  if (!validTranslation(parsed)) throw new CompileError();
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, parsed);
  return parsed;
}

async function compile(ruleset, { fallback = callModel, budgetMs = 6000 } = {}) {
  const deadline = performance.now() + budgetMs;
  let timer;
  try {
    const rules = await Promise.race([
      Promise.all(ruleset.rules.filter(rule => rule.enabled).map(async rule => ({
        id: rule.id, priority: rule.priority, enabled: rule.enabled,
        ...structuredClone(await translate(rule.text, deadline, fallback)),
      }))),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new CompileError()), budgetMs); }),
    ]);
    if (performance.now() > deadline) throw new CompileError();
    return { version: ruleset.version, default: { ...ruleset.default }, rules };
  } catch (error) {
    throw error instanceof CompileError ? error : new CompileError();
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { compile, CompileError, validTranslation };
