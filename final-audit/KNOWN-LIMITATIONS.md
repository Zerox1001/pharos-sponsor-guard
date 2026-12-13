# Known Limitations (`v1.1.10`)

1. **Public RPC trace restriction:** The public Pharos Atlantic RPC refuses `debug_traceTransaction` (HTTP 403). `trace_availability` is reported explicitly as `NOT_EXECUTED`; attribution relies on payer logs (`QuotaReserved`), block-pinned balance deltas, and quota reads.
2. **Shared-vault block activity:** Whole-window `SponsorRegistry` vault movement (`205497000000000` wei) exceeds this run's sponsor-paid gas (`102765000000000` wei) by `102732000000000` wei; this residual is explicitly labeled `UNEXPLAINED` rather than attributed to unrelated users.
3. **Offline vs. online verification:** `--offline` replays the version-controlled `evidence/chain-evidence.json` fixture without querying the chain; independent chain confirmation requires running `npm run verify-historical` (read-only) against an Atlantic RPC.
4. **Preflight simulation scope:** Preflight evaluates current state and cannot guarantee future block inclusion state if concurrent transactions mutate sponsor quota or vault reserves.
5. **Branch coverage:** Overall branch coverage is `78.35%` (target ≥80% preferred, not a release blocker).
6. **Local release candidate:** `v1.1.10` has not yet been pushed or tagged on GitHub; remote `main` remains at `v1.1.9` until approved.
