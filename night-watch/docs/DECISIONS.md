# Decisions

- Use CommonJS, Express and one Node process with isolated in-memory sessions.
- ASSUMPTION D2. With multiple matches, the last match supplies the decision. Reasons follow match order, with duplicates and redundant NONE removed. Statement §10.2 independently uses any matched freeze-enabled DECLINE when the final decision is DECLINE. Organizer confirmation is outstanding.
- Statement §10.4 marks the payee after a FRAUD verdict on any earlier processed transfer, including approved or declined transfers. Only open holds have a money effect. This resolves the narrower wording in the master prompt.
- Language §1.8 applies the supplied default after a failed start. An update failure keeps the active rules. The start or update remains a processed history record and caches its 422.
- Statement §7.6 makes first_seen a required key with a nullable value. Canonical idempotency includes the complete original JSON.
- ASSUMPTION for feature input. The statement omits MFS_CASHOUT.device_id and LOGIN.amount from their event shapes. The Language §2 recipes for f.dev_big_60m and f.cust_amt_60m explicitly reference these values. A correctly typed optional value participates in the corresponding historical feature. Public event facts still follow their documented availability.
- ASSUMPTION for gaps. A single timer covers the contiguous missing range before the earliest buffered event. Rules compile ahead without activation. If a compile cannot finish within the available request budget, that control event receives 422 in sequence. The public schema defines no general timeout error.
- Use epoch seconds and fixed UTC+06:00. Hold capacity uses a date-and-hour bucket. Opening amounts and event amounts use safe JS integers. The ledger, aggregate facts and spoken numeric thresholds retain exact integers when they exceed the safe range. The HTTP response writes the exact decimal digits as JSON integers.
- Parse conventional spoken English first. Send only rule text and language reference to an optional model. Validate its output and cache successful translations by text hash.
- Replay follows the explicit wave order 4 then 3 in the fixture. The deliveries array lists that wave in sequence order.
- Keep the app in night-watch/ within the existing checkout, following the requested project tree.
