# Pharos Sponsor Guard — 75-Second Demonstration Script

**Target length:** 60–75 seconds
**Release:** `v1.1.10`
**Mode:** Keyless offline & read-only demonstration (0 private keys, 0 transactions broadcast, 0 PROS spent)

---

## Timeline & Narration

| Time | Visual on Screen | Narration |
| :--- | :--- | :--- |
| **0:00–0:07** | Show `docs/assets/fee-attribution-comparison.svg` (A2 vs B2 side-by-side) | "Two failed sponsored transactions can return the exact same `0x0` receipt status while charging completely different accounts." |
| **0:07–0:17** | Terminal: `npm run judge-demo` — Step 2 `[SIMULATED]` (`ALLOW`) | "Pharos Sponsor Guard is a reusable TypeScript SDK and CLI for native `0x53` sponsored transactions. Here, a valid sponsored call passes preflight with an `ALLOW` decision." |
| **0:17–0:27** | Terminal: `npm run judge-demo` — Step 3b `[SIMULATED]` (`BLOCK`) | "When a sponsor would approve a call that is going to revert on-chain, preflight blocks it before broadcast to prevent revert-drain." |
| **0:27–0:42** | Terminal: `npm run verify-historical -- --offline` (all 6 cases `PASS`, exit `0`) | "The historical verifier independently reproduces six confirmed Atlantic Testnet transactions—two quota boundaries and a separate successful Account B control—with no private keys." |
| **0:42–0:55** | Highlight A2 vs B2 in the verifier output `[HISTORICAL]` | "In this historical comparison, the sponsor-declined transaction A2 charged Account A. The approved application revert B2 charged the sponsor vault and consumed policy quota." |
| **0:55–1:04** | Highlight Financial Reconciliation table (`0.000330000 PROS` reserved vs `0.000034233 PROS` gas fee) | "Notice that B2's policy quota reservation was approximately 9.64 times the actual gas expenditure—and every wei reconciles across sponsor-paid, sender-paid, and unresolved totals." |
| **1:04–1:11** | Highlight B4 Account B Control (`PASS`) | "Account B's independent control transaction succeeds cleanly under its own quota." |
| **1:11–1:15** | Show README SDK snippet + `151/151 tests` passing | "Installable as an SDK or CLI, with 151 deterministic tests and keyless verification out of the box." |
