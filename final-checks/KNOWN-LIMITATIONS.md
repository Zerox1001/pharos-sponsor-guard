> Author's own validation, not an independent audit.

# Known Limitations (`v1.1.11`)

1. **Public RPC trace restriction:** The public Pharos Atlantic RPC refuses `debug_traceTransaction` (HTTP 403). `trace_availability` is reported explicitly as `NOT_EXECUTED`; `parseSponsorTrace` (`sponsorWillPay` + nested `callTracer`) is validated against synthetic unit-test fixtures rather than a live tracing node.
2. **In-process nonce coordination only:** Built-in `InProcessNonceCoordinator` and `PendingNonceManager` are memory-backed and do not coordinate across processes or survive restarts; multi-process relayers must supply an external distributed `NonceCoordinator`.
3. **Shared-vault block activity:** Whole-window `SponsorRegistry` vault movement (`205497000000000` wei) exceeds the six historical transactions' sponsor-paid gas (`102765000000000` wei) by `102732000000000` wei; this residual is explicitly labeled `UNEXPLAINED`. In multi-tx blocks without transaction-specific evidence (or when full block transactions cannot be inspected), attribution conservatively returns `SPONSORED_UNRESOLVED`.
4. **Offline vs. online verification:** `--offline` replays `evidence/chain-evidence.json` + companion `evidence/block-activity.json` without querying the chain; independent chain confirmation requires running `npm run verify-historical` (read-only) against an Atlantic RPC.
5. **Preflight simulation scope:** Preflight evaluates current state and cannot guarantee future block inclusion state if concurrent transactions mutate sponsor quota or vault reserves.
6. **Branch coverage:** Overall branch coverage is `79.23%` (`src/**` meets the `vitest.config.ts` thresholds).
