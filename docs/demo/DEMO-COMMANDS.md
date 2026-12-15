# Demo Commands (Keyless, Zero Quota)

Run these commands in order during the 75-second demonstration:

```bash
# 1. Guided offline walkthrough ([SIMULATED] preflight + [HISTORICAL] A2 vs B2 + [SIMULATED] pool monitor)
npm run judge-demo

# 2. Offline historical verification of all 6 v1.1.0 Atlantic transactions (exit code 0)
npm run verify-historical -- --offline

# 3. Optional read-only live RPC re-verification (queries Atlantic RPC, broadcasts nothing)
npm run verify-historical

# 4. Deterministic test suite (180/180 passing)
npm test
```
