# Architecture

`pharos-sponsor-guard` is a TypeScript CLI + SDK organized in strict layers.
Data flows in one direction: protocol primitives → RPC transport → guard /
diagnostics / monitor → verification runner → CLI.

```text
examples/            composition-relayer.ts · judge-demo.ts · demo-offline.ts · guard-relayer.ts
                     custom-adapter.ts · replay-proof.ts · identity-spoof-b.ts
   │
src/cli.ts           commander commands: preflight · attribute · monitor · budget
                     decode · verify (--dry-run | --confirm-live) · verify-historical
                     secret-scan
   │
src/verify/          assertions.ts (PASS/FAIL/INCONCLUSIVE/NOT_EXECUTED model)
                     runner.ts (boundary suite, dry-run predictions)
                     historical.ts (verify-historical: collection, assertions, finance)
                     evidence.ts (recording + fixture clients, exact JSON, checksums)
                     outputs.ts (refuses the protected v1.1.0 paths)
                     report.ts (proof / markdown rendering from structured results)
   │
src/guard/           preflight.ts (6-stage guard) · guardedSend.ts (default-deny send)
src/diagnostics/     feeAttribution.ts (SponsorAdapter + reconciler)
src/monitor/         poolMonitor.ts (SponsorRegistry water-level monitoring)
src/security/        secretScan.ts (repo secret scanner)
   │
src/rpc/             client.ts (viem client, raw 0x53 RPC, receipt polling,
                     resolvePendingNonce, PendingNonceManager)
   │
src/protocol/        tx0x53.ts (RLP codec, digests, signing, recovery)
                     paymentContext.ts (PaymentContext ABI, willPay codec)
                     constants.ts · abis.ts
```

## Layer responsibilities

- **protocol/** — Pure local code (no network I/O). Owns the 0x53 wire format,
  digests, EIP-2 signature rules, `PaymentContext` encoding, canonical-bool
  validation, Atlantic addresses/ABIs. See [PROTOCOL.md](./PROTOCOL.md).
- **rpc/** — All network access. Preserves `payer`/`payerData` fields that
  standard decoders drop, polls receipts through transient errors, resolves
  the pending nonce (with explicit `latest` fallback reporting) and offers an
  in-process `PendingNonceManager` so concurrent senders in one process never
  assume the same nonce twice.
- **guard/** — Decision layer. `runPreflightGuard` is read-only and
  default-deny; `guardedSend` is the *only* broadcast path and refuses to
  send on BLOCK, on non-PASS vault eligibility, or when vault eligibility is
  unknown. Three things are reported separately: submission
  (`NOT_SUBMITTED` / `ACCEPTED` / `REJECTED` / `UNKNOWN`), inclusion
  (`PENDING` / `INCLUDED` / `NOT_FOUND` / `UNKNOWN`) and execution
  (`SUCCESS` / `REVERTED` / `UNKNOWN`). A simulation that could not run is
  reported as unavailable, never as a sponsor decision, and still blocks.
- **diagnostics/** — Post-inclusion reconciliation, in two steps:
  `collectAttributionEvidence` gathers observations over RPC;
  `interpretAttributionEvidence` is pure and turns them into a
  classification with an evidence confidence, the reasons behind it and any
  conflicts. Payer-specific evidence (approval logs, quota reads, approval
  heuristics, fee-bearer mapping) sits behind the `SponsorAdapter`
  interface; the shipped `ChallengeSponsorAdapter` keeps the historical
  behavior, and custom adapters can be supplied via
  `attributeTransactionFee(..., { adapter })` without changing call sites.
  See [FEE-ATTRIBUTION.md](./FEE-ATTRIBUTION.md) and
  [EVIDENCE-MODEL.md](./EVIDENCE-MODEL.md).
- **monitor/** — Read-only SponsorRegistry health: locked balance vs the
  `20B × maxGasPriceOf` water-level floor, pending withdrawals, pause state,
  runway estimate. Registry reads are pinned to one block; a value that
  could not be read is flagged (`lockedBalanceUnknown`,
  `payerKindUnverified`) and printed as `UNKNOWN`, not as `0`.
- **verify/** — Two verifiers on one status model. `runner.ts` runs the
  A1/A2/B1/B2/B3/B4 cases (+ optional Bonus C) and derives each case's
  status from its own assertions; a dry run reports predictions only, with
  the on-chain step `NOT_EXECUTED`. `historical.ts` re-verifies the six
  v1.1.0 transactions against `evidence/historical-manifest.json`, online or
  by replaying `evidence/chain-evidence.json`. `outputs.ts` refuses the
  protected v1.1.0 paths as outputs in every mode.
- **examples/** — `composition-relayer.ts` (minimal SDK composition),
  `judge-demo.ts` (offline simulated + historical demo), `demo-offline.ts`
  (offline mocked demo), `custom-adapter.ts` (mocked adapter example, no RPC),
  `replay-proof.ts` (read-only RPC replay of the six historical txs; not
  offline), `guard-relayer.ts`, `identity-spoof-b.ts` (opt-in, quota-spending,
  gated).

## Design invariants

1. **Never guess fees.** Missing/contradictory evidence → `SPONSORED_UNRESOLVED`.
   A value that could not be observed is `null` or `UNKNOWN`, never `0`.
2. **Never broadcast on uncertainty.** Preflight BLOCK, vault WARN/FAIL/unknown,
   nonce mismatch, or an already-reserved `(sender, nonce)` slot all stop
   `guardedSend` before signing. Only the advisory `sender_decline_gas` WARN
   permits an otherwise valid sponsor-approved gasless send to proceed.
   `guardedSend` never mutates `tx.nonce`; callers should use the authoritative
   `submission`, `inclusion`, and `execution` fields (legacy `broadcastState`
   is deprecated and retained only for backward compatibility).
   Multi-process relayers must supply an external `NonceCoordinator`.
3. **Strict 0x53 decode by default.** `decodeSponsoredTx` validates secp256k1
   bounds and EIP-2 low-s by default (matching `encodeSponsoredTx`); callers
   needing raw structural decoding must pass `{ validateSignature: false }` and
   explicitly call `validateSponsoredTxSignature` or `recoverSender`.
4. **Simulation is advisory.** A passing `eth_call` is evidence about current
   state, not a guarantee of inclusion-time execution.
5. **Historical evidence is immutable.** The v1.1.0 proof is labeled and never
   regenerated; later releases verify *against* it, refuse its paths as
   outputs, and hash it on every run.
6. **No secrets in process memory beyond the call.** Keys arrive via env/call
   parameters and are never logged by the library; the repo ships a
   pattern-based secret scanner as a seatbelt (its limits are in
   [SECURITY.md](./SECURITY.md)).
7. **One status vocabulary.** A check is `PASS`, `FAIL`, `INCONCLUSIVE` or
   `NOT_EXECUTED`; a check that could not be run is never reported as passed.
