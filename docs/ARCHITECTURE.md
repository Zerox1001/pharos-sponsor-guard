# Architecture

`pharos-sponsor-guard` is a TypeScript CLI + SDK organized in strict layers.
Data flows in one direction: protocol primitives → RPC transport → guard /
diagnostics / monitor → verification runner → CLI.

```text
examples/            composition-relayer.ts · judge-demo.ts · demo-offline.ts · guard-relayer.ts
   │
src/cli.ts           commander commands: preflight · attribute · monitor · budget
                     decode · verify (--dry-run | --confirm-live) · secret-scan
   │
src/verify/          runner.ts (boundary suite, report writing)
                     report.ts (SUBMISSION_PROOF / markdown rendering)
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

- **protocol/** — Pure, offline code. No I/O. Owns the 0x53 wire format,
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
  unknown. Broadcast acceptance is reported separately from receipt
  confirmation (`ACCEPTED` / `REJECTED` / `UNKNOWN`).
- **diagnostics/** — Post-inclusion reconciliation. Payer-specific evidence
  (approval logs, quota reads, approval heuristics, fee-bearer mapping) sits
  behind the `SponsorAdapter` interface; the shipped
  `ChallengeSponsorAdapter` preserves historical behavior exactly, and custom
  adapters can be supplied via `attributeTransactionFee(..., { adapter })`
  without changing call sites. See [FEE-ATTRIBUTION.md](./FEE-ATTRIBUTION.md).
- **monitor/** — Read-only SponsorRegistry health: locked balance vs the
  `20B × maxGasPriceOf` water-level floor, pending withdrawals, pause state,
  runway estimate. Per-sponsor read failures degrade to a CRITICAL snapshot
  instead of aborting the run.
- **verify/** — The boundary-proof runner used for the challenge evidence:
  snapshots, cases A1/A2/B1/B2/B3/B4 (+ optional Bonus C), attribution, and
  report/proof rendering. Dry-run writes only to separate `reports/dry-run-*`
  paths so it can never overwrite the live proof.
- **examples/** — `composition-relayer.ts` (minimal SDK composition),
  `judge-demo.ts` (offline simulated + historical demo), `demo-offline.ts`,
  `guard-relayer.ts`, `identity-spoof-b.ts` (opt-in, quota-spending, gated).

## Design invariants

1. **Never guess fees.** Missing/contradictory evidence → `SPONSORED_UNRESOLVED`.
2. **Never broadcast on uncertainty.** Preflight BLOCK, vault WARN/FAIL/unknown,
   or nonce mismatch all stop `guardedSend` before signing.
3. **Simulation is advisory.** A passing `eth_call` is evidence about current
   state, not a guarantee of inclusion-time execution.
4. **Historical evidence is immutable.** The v1.1.0 proof is labeled and never
   regenerated silently; later releases verify *against* it.
5. **No secrets in process memory beyond the call.** Keys arrive via env/call
   parameters, are never logged, and the repo ships a secret scanner to prove it.
