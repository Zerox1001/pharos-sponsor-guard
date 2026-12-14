# Fee Attribution

`attributeTransactionFee` answers one question: **who paid this tx's gas,
and was sponsor quota consumed?** It never answers from receipt `status`
alone — on Atlantic, `status=0x0` covers both sponsor-billed reverts and
sender-paid declines.

## Classifications

| Classification | Meaning | Fee bearer |
|---------------|---------|------------|
| `SPONSORED_SUCCESS` | 0x53 tx, status 0x1 (approval is implied by success) | Sponsor vault |
| `SPONSORED_APP_REVERT` | 0x53 tx, status 0x0, `willPay` approved, target reverted | Sponsor vault (quota burned) |
| `SPONSOR_DECLINED_SENDER_PAID` | 0x53 tx, status 0x0, `willPay` declined at execution | Sender ordinary balance |
| `SELF_PAID_DIRECT` | Non-0x53 tx (any status) | Sender |
| `PENDING_NOT_INCLUDED` | Known to node, no receipt yet | Unknown (none charged yet) |
| `REJECTED_NOT_INCLUDED` | Not known to the queried node. That alone does not establish why (never propagated, dropped, or not yet seen) | None |
| `SPONSORED_UNRESOLVED` | 0x53 reverted, evidence missing or contradictory | Unresolved — we refuse to guess |

## Evidence priority (transaction-level first, aggregates last)

1. **`debug_traceTransaction` `sponsorWillPay` frame** (exact execution-time
   frame for the payer; canonical-bool output check). Only when the RPC
   exposes tracing.
2. **`QuotaReserved` log** from the payer for this sender — persists even
   when the target body reverts; decisive when present. Decoded through the
   active `SponsorAdapter`.
3. **Quota delta** (`remainingBudgetWei` before/after, supplied snapshot or
   adapter archive reads when an adapter is explicitly provided).
4. **Sender ordinary-balance delta** (snapshot, else block N−1/N): exactly
   `−fee` ⇒ sender paid; exactly `0` (with vault movement) ⇒ sponsor paid.
5. **Vault unchanged** with unknown sender delta ⇒ declined. This is the
   weakest rung and is only reached when sender-delta evidence is unavailable.

An unchanged quota says "declined" only when the sender was not observed to
have paid nothing: a declined call is paid by its sender, so a sender delta of
exactly `0` contradicts a decline.

Every result also carries its **confidence** — `CONFIRMED` (a
transaction-specific record decided it), `CORROBORATED` (at least two
independent block-level observations agree), `INFERRED` (one observation),
`UNRESOLVED` — plus the reasons and evidence items behind it. A refused or
unusable trace is `UNAVAILABLE`, never read as a decline. Vocabulary and
rules: [EVIDENCE-MODEL.md](./EVIDENCE-MODEL.md).

Contradictions degrade to `SPONSORED_UNRESOLVED` with an explanatory note —
e.g. quota decreased *and* sender paid the full fee in the same snapshot
window (a concurrent tx is likely being spanned), or sender paid zero while
the vault is unchanged. No classification is ever produced from the
block-level vault delta alone when unrelated transactions could explain it:
same-block tests cover two-sponsored-txs, two-declines, and mixed blocks.

## SponsorAdapter

Payer-specific evidence lives behind `SponsorAdapter`
(`supportsPayer`, `decodeSponsorEvents`, `identifyApproval`,
`identifyFeePayer`, optional `getQuotaSnapshot`). The default
`ChallengeSponsorAdapter` implements the table above for
ChallengeSponsor-shaped payers (any `QuotaReserved`-emitting payer decodes
identically). Custom sponsors supply their own adapter as the optional fifth
argument — existing call sites are unchanged:

```ts
await attributeTransactionFee(client, txHash, registry, snapshot, { adapter });
```

Without an explicitly supplied adapter, archive quota reads are *not*
attempted (backward compatibility with the v1.1.0 proof paths); with one,
`getQuotaSnapshot` fills missing quota fields at blocks N−1/N.

The work is split in two, so offline replay runs the same interpretation
code as a live call: `collectAttributionEvidence(client, txHash, { adapter })`
gathers the observations over RPC, and
`interpretAttributionEvidence(evidence, adapter)` is a pure function.
`attributeTransactionFee` is the two in sequence, with its signature
unchanged. A minimal adapter for a payer with another event scheme is in
[`examples/custom-adapter.ts`](../examples/custom-adapter.ts).

## Known limitations & conservative rules (v1.1.11)

- **Same-block sibling contamination (fail closed):** `collectAttributionEvidence`
  inspects sibling transactions in the containing block for same-sender
  (`from`/`to`), same-payer (`payer`/`to`/`from`), and `SponsorRegistry`
  (`to`/`from`) activity. When transaction-specific evidence (`QuotaReserved`
  log or a valid execution trace) is absent, the engine conservatively returns
  `SPONSORED_UNRESOLVED` (`feeBearer: "UNRESOLVED"`) both when conflicting
  same-block activity is detected (`SAME_BLOCK_ACTIVITY_AMBIGUOUS`) and when
  full block transaction inspection is unavailable (`BLOCK_ACTIVITY_UNAVAILABLE`).
  Offline historical verification loads a separate `evidence/block-activity.json`
  capture so the protected `v1.1.0` `evidence/chain-evidence.json` file remains
  byte-for-byte unchanged.
- **Trace shape support & limits:** `parseSponsorTrace` supports both custom
  top-level `sponsorWillPay` frames and standard nested Geth `callTracer` trees
  matching `(payer, willPay selector 0x1e0cf379)`. Only canonical 32-byte ABI
  boolean outputs are accepted; multiple matching frames are treated as
  `INCOMPLETE` (ambiguous). Because the public Pharos Atlantic RPC refuses
  `debug_traceTransaction` with HTTP 403, trace parsing is validated against
  synthetic fixtures rather than a live tracing node.
- Public RPCs prune archive state and often disable tracing; standalone
  attribution of old hashes may legitimately end at `SPONSORED_UNRESOLVED`.
  Passing a pre/post snapshot (as the verification runner does) restores
  decidability without archive access.
- `feeBearer` for unresolved cases is reported as `UNRESOLVED` with the
  decision source, never coerced to a guess.
