'use strict';

const { send, synthetic } = require('./http');

async function load() {
  const samples = [];
  let failures = 0;
  async function measure(event, expectedDecision) {
    try {
      const { status, body, ms } = await send(event);
      samples.push(ms);
      if (status !== 200 || body.decision !== expectedDecision || ms >= 8000) failures += 1;
    } catch {
      failures += 1;
    }
  }

  const nights = Array.from({ length: 10 }, () => synthetic());
  await Promise.all(nights.map(night => measure(night.start, 'ACK')));
  await Promise.all(nights.map(night => Promise.all(Array.from({ length: 30 }, (_, index) =>
    measure(night.payment(index + 2, { amount: 1 }), 'APPROVE')))));
  samples.sort((a, b) => a - b);
  const percentile = p => samples.length ? Math.round(samples[Math.ceil(p * samples.length) - 1]) : null;
  console.log(JSON.stringify({ requests: 310, failures, p50_ms: percentile(0.5), p95_ms: percentile(0.95), max_ms: percentile(1) }));
  if (failures) process.exitCode = 1;
}

if (require.main === module) load().catch(error => { console.error(error); process.exitCode = 1; });
