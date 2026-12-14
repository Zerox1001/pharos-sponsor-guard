# Original Contributions Beyond the Official Starter Kit

The official Pharos Sponsored Transaction Challenge starter kit demonstrates native `0x53` sponsorship boundaries through interactive exercises. **Pharos Sponsor Guard** converts those protocol behaviors into reusable developer infrastructure for preflight evaluation, fee attribution, financial reconciliation, and independent verification.

## Comparison

| Capability | Official Starter Kit | Pharos Sponsor Guard (`v1.1.11`) |
| :--- | :--- | :--- |
| **Sponsored transaction exercises** | Protocol demonstration scripts (`./lab`) | Reusable TypeScript SDK (`pharos-sponsor-guard`) and CLI |
| **Preflight decisions** | Reference workflow | Structured `runPreflightGuard()` returning `ALLOW` / `WARN` / `BLOCK` with machine-readable reason codes, plus `guardedSend()` |
| **Fee interpretation** | Exercise observations | Evidence-based `attributeTransactionFee()` with explicit confidence tiers (`CONFIRMED`, `CORROBORATED`, `INFERRED`, `UNRESOLVED`) |
| **Historical evidence** | One-time transaction records | Automated keyless `verifyHistoricalProof()` supporting both offline fixture replay and read-only live RPC re-verification with exit codes `0`/`1`/`2`/`3` |
| **Financial accounting** | Challenge measurements | Exact `bigint` reconciliation enforcing `sponsorPaid + senderPaid + unresolved === totalGas`, separating expected vs observed policy quota reservations |
| **Call-level verification** | Manual inspection | Automatic calldata decoding (`ReferenceApp.run(uint256)`, `ChallengeSponsor.willPay`) and `payerData` identity verification |
| **Pool observations** | Reference registry reads | Reusable `snapshotSponsorPools()` comparing `SponsorRegistry` balances against protocol water-level floors |
| **Developer integration** | Starter repo examples | Installable npm package with TypeScript declarations, consumer smoke-test CI across Node 22/24/26, and secret scanning |

*Note: This project does not claim to have discovered the underlying Pharos `0x53` protocol behavior; it packages those documented sponsorship mechanics into tested, reusable tooling.*
