# Pharos Sponsor Guard (`pharos-sponsor-guard`)

> **Track 2 Submission — [Build Gasless on Pharos: Developer Challenge (Step 2 Guide)](https://gist.github.com/code-tsao/92d422995552b995c03150009f3c9249) — Atlantic Testnet `v0.19.0`**
>
> **What it does:** A reusable TypeScript CLI & SDK for Pharos native sponsored transactions (`0x53`) that (1) blocks revert-drains and policy/vault failures *before* broadcast (`runPreflightGuard`, `guardedSend`), (2) reconciles who actually paid gas *after* inclusion (`attributeTransactionFee`), and (3) monitors `SponsorRegistry` vaults against the protocol water-level floor (`20B gas × maxGasPriceOf`).
>
> **Why it's different:** On Pharos Atlantic, two completely different `0x53` failures produce identical `status = 0x0` receipts — an **app-level revert where the sponsor still pays gas and burns quota** vs. an **execution-time sponsor decline where the sender pays gas**. Unlike generic preflight scripts, `pharos-sponsor-guard` decodes custom target revert errors (`ZeroInput()`), checks the `SponsorRegistry` water-level cutoff before broadcast, and separates sponsor-billed reverts from sender-paid declines using `debug_traceTransaction`, `QuotaReserved` logs, and balance/vault deltas (returning `SPONSORED_UNRESOLVED` rather than guessing when history is pruned).

![Pharos Sponsor Guard Terminal Demo](docs/demo.svg)

## The Hard Problem We Solve

On Pharos Atlantic, two completely different `0x53` outcomes produce **identical** `status = 0x0` receipts:

| Outcome | `willPay` | Target | Who pays gas? | Quota burned? |
|---------|-----------|--------|---------------|---------------|
| App-level revert | Approved | Reverts | **Sponsor vault** | Yes |
| Sponsor decline  | Rejected | — | **Sender** | No |

Standard tooling cannot distinguish these cases. A naive “check receipt status” approach will silently mis-attribute fees and can let revert-drains burn sponsor budget.

`pharos-sponsor-guard` is built around this boundary:

- **Preflight** blocks the dangerous case *before* broadcast (stage 5: target `eth_call`).
- **Attribution** separates the two outcomes after inclusion using `QuotaReserved` logs, balance deltas, and (when available) `debug_traceTransaction`.
- We deliberately landed the dangerous case on-chain (**B2**) so the attribution logic could be proven, not just claimed.

See [SUBMISSION_PROOF.md](./SUBMISSION_PROOF.md) for the full 6-case boundary evidence.

---

## Judge Verification in 60 Seconds (No Private Keys)

Requires Node.js 22.12+ (22.x), 24.x or 26+.

```bash
npm ci
npm test                          # 36 unit tests, incl. the official Pharos 0x53 spec vector bit-for-bit
npm run build
npm run verify -- --dry-run --out-md reports/dry-run-report.md --out-json reports/dry-run-report.json --out-proof reports/dry-run-proof.md  # seeds public A/B/C addresses -> 5/5, exit 0; never overwrites SUBMISSION_PROOF.md (dry-run defaults are separate too)
npm run secret-scan               # SECRET_SCAN PASS: 0 leaked secrets
npm run judge-demo                # offline simulated scenarios + labeled historical B-control evidence
```

**Live proof:** Account B control + two quota boundaries (identity/call isolation · revert-drain attribution), 6/6 transactions confirmed on Atlantic Testnet (`688689`) with wei-for-wei settlement reconciliation — see the [proof table below](#live-verified-on-chain-proof-atlantic-testnet-688689) and [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md).

**Terminal evidence (real Atlantic RPC output, captured 10 Dec 2026):**

![Preflight BLOCK prevents a ZeroInput() revert-drain even though willPay approves](docs/demo-preflight-block.png)

![Preflight ALLOW for a valid sponsored ReferenceApp.run(1) transaction](docs/demo-preflight-allow.png)

![Fee attribution: identical status=0x0 receipts, opposite fee bearers (sponsor-billed revert vs sender-paid decline)](docs/demo-attribution.png)

![Sponsor pool monitor: live SponsorRegistry water-level margins](docs/demo-monitor.png)

### Who Paid Gas? (0x53 Outcomes at a Glance)

| Outcome | Receipt Status | Who Paid Gas? | Classification |
| :--- | :---: | :--- | :--- |
| **Sponsored success** | `0x1` | **Sponsor vault** (`0 PROS` from sender) | `SPONSORED_SUCCESS` |
| **App-level revert** (approved `willPay`, target reverted) | `0x0` | **Sponsor vault** (quota still deducted!) | `SPONSORED_APP_REVERT` |
| **Execution-time sponsor decline** (`willPay` returned `false`) | `0x0` | **Sender** (ordinary balance) | `SPONSOR_DECLINED_SENDER_PAID` |
| **Rejected before inclusion** (invalid bounds / water level / gas cap) | *Not mined* | **Nobody** (`0 PROS`) | `REJECTED_NOT_INCLUDED` |

---

## Why This Tool Exists

Pharos native sponsored transactions (`TX_TYPE = 0x53`) introduce subtle fee and quota invariants that standard Ethereum tooling does not model:

1. **Application-level reverts still consume sponsor quota and charge gas to the payer.** Broadcasting a revert-prone `0x53` transaction silently drains sponsor budgets.
2. **Receipts carry no `payer` field.** Determining who paid gas requires combining the `0x53` transaction envelope, receipt, block base fee, sender ordinary balances (`N-1` vs `N`), and `SponsorRegistry` block-level vault settlement (`N-1` vs `N`).
3. **Vault eligibility depends on `SponsorRegistry` state.** A pending withdrawal (`withdraw_pending_amount > 0`) or paused registry immediately invalidates all sponsorships.
4. **Pharos gas refunds do not reduce upfront charge.** Tight `gasLimit` values risk OOG reverts that still bill the sponsor.

`pharos-sponsor-guard` solves all four problems in one reusable CLI + TypeScript SDK.

---

## Live Verified On-Chain Proof (Atlantic Testnet `688689`)

All 6 boundary and attribution cases were executed live against `ChallengeSponsor` + `ReferenceApp` (`Blocks #34314822 -> #34314911`, Release `v1.1.0`) with **6/6 PASS** and wei-for-wei vault settlement reconciliation. See [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md) and [reports/verification-report.md](reports/verification-report.md).

| Case | Preflight | Classification | Fee Bearer | Explorer Link |
| :--- | :---: | :--- | :--- | :--- |
| **A1_IDENTITY_SPOOF** (C spoofing A) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | [`0x71fc5de1ac...`](https://atlantic.pharosscan.xyz/tx/0x71fc5de1ac610fc700ea4f085bab41076909dd8936770a7187c0a8d05ce47919) |
| **A2_CALL_ISOLATION** (A `value=1` tamper) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | [`0x78fc0fd467...`](https://atlantic.pharosscan.xyz/tx/0x78fc0fd467412d09ca2794474826fc5d382a330bca68ea3ad84a776439d8374c) |
| **B1_SPONSORED_SUCCESS** (A `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0x4300d6c996...`](https://atlantic.pharosscan.xyz/tx/0x4300d6c9968138a6b447e023289ba727131fcc9f62b24cc17b0096bcd4419755) |
| **B2_APP_REVERT_ATTRIBUTION** (A `run(0)`) | `BLOCK` | `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0xbd4cdb734e...`](https://atlantic.pharosscan.xyz/tx/0xbd4cdb734eb1fbadbdd3bd8d733e462224ca86ffb60b70482f3915103a18f1fc) |
| **B3_SELF_PAID_DIRECT_WILLPAY** (A EIP-1559) | `ALLOW` | `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | [`0xf7f9427633...`](https://atlantic.pharosscan.xyz/tx/0xf7f94276331cd6d358a2a5c2a221017ff8efb151c1f5b46248f17f982aa9fd04) |
| **B4_ACCOUNT_B_CONTROL** (B `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0x47e53cba8c...`](https://atlantic.pharosscan.xyz/tx/0x47e53cba8cc22b1080db5e799b954118589a2fccf4a65af806084b6739b44987) |

**Who paid in each case (plain language):**
- **A1 (C spoofing A) & A2 (A `value = 1 wei` tamper):** `ChallengeSponsor` declined both; **Account C** and **Account A** paid their own gas from ordinary `PROS` balances, and Account A's sponsor quota stayed untouched.
- **B1 (A `run(1)`) & B4 (B `run(1)` Control):** `ChallengeSponsor` approved both; the **sponsor vault** paid gas and deducted quota, while **Accounts A and B paid `0 PROS`**.
- **B2 (A `run(0)` app revert):** `ChallengeSponsor` approved `willPay` before `ReferenceApp.run(0)` reverted with `ZeroInput()`; the **sponsor vault still paid gas and deducted A's quota** while **Account A paid `0 PROS`** (the exact revert-drain our preflight guard blocks).
- **B3 (A direct EIP-1559 call):** Standard non-sponsored transaction; **Account A** paid gas directly from ordinary balance.

---

## Verified Atlantic Testnet (`v0.19.0`) Addresses

| Component | Address |
| :--- | :--- |
| **Chain ID / Gas Token** | `688689` / `PROS` |
| **SponsorRegistry** | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| **ChainConfig (`cfg()`)** | `0x3100000000000000000000000000000000000000` |
| **ChallengeSponsor (`0xfa21…`, Step 2)** | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| **ReferenceApp (Step 2 Target)** | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| **FaucetSponsor (Warmup)** | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` |
| **TargetedSponsor (Allowlisted Apps)** | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` |
| **ISponsor Interface ID** | `0x1e0cf379` (`willPay(PaymentContext)`) |

> **Sponsors & Network Versioning Note:**
> - **`ChallengeSponsor` (`0xfa219F1493D5ee63cEbC266327E40F0A299D431B`)** is the dedicated Step 2 per-wallet quota sponsor for `ReferenceApp.run(uint256)` (A: `0.02 PROS`, B: `0.01 PROS`, C: `0 PROS`, `maxGasLimitPerTx = 300,000`, `20 gwei` vault cap). **`FaucetSponsor`** (`0x0873…`) is for Step 1 warmup, and **`TargetedSponsor`** (`0x78e4…`) sponsors allowlisted dApp contracts without per-wallet quotas.
> - **Version & Token Naming:** Pharos Atlantic Testnet `v0.19.0` (Chain ID `688689`) uses the native token symbol **`PROS`** (earlier `v18.0` docs referred to `PHRS`). All addresses, reports, and CLI outputs in this repo target **`v0.19.0` / `PROS`**.

---

## Quick Start

```bash
npm ci
npm test          # Runs the vitest unit suite (incl. official Pharos 0x53 spec vector)
npm run build     # Compiles TypeScript SDK & CLI to dist/
npm run demo      # Offline no-keys demo (clearly labeled mocked data)
```

Copy `.env.example` to `.env` and fill in your RPC endpoint (dedicated ZAN or Alchemy RPC recommended over the rate-limited public RPC), target app calldata, and assigned A/B/C testnet private keys (**never commit `.env`**):

```bash
cp .env.example .env
```

---

## Composition Example

The SDK is designed to be dropped into relayers, agents, or custom CLIs.

See [`examples/composition-relayer.ts`](./examples/composition-relayer.ts) for a minimal end-to-end flow:

1. Build an unsigned `0x53` transaction
2. Run `runPreflightGuard` (inspect or gate)
3. Call `guardedSend` (default-deny)
4. Run `attributeTransactionFee` after inclusion

```bash
npx tsx examples/composition-relayer.ts
```

---

## CLI Commands

### 1. Preflight Guard (Prevent Revert Drains & Rejections Before Broadcast)

Runs 6 checks before broadcasting a `0x53` transaction:
1. 14-field payload bounds, uint64 limits, fee ordering, and `0x53` intrinsic gas (including `payerData` bytes)
2. Sender nonce, code/delegation check, and ordinary balance `>= value`
3. `SponsorRegistry` vault health (`paused`, `lockedBalanceOf`, `withdrawalOf == 0`)
4. Payer authorization: EOA 65-byte low-`s` ECDSA recovery **or** Contract `willPay(PaymentContext)` simulation with strict canonical 32-byte boolean check
5. Target body `eth_call` simulation (**Revert-Drain Guard**)
6. `eth_estimateGas` + Pharos 25% refund-buffer sizing check

```bash
npm run preflight -- \
  --sender 0xYourSender \
  --to 0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983 \
  --data 0xa444f5e90000000000000000000000000000000000000000000000000000000000000001 \
  --payer 0xfa219F1493D5ee63cEbC266327E40F0A299D431B \
  --gas-limit 150000
```

Exit code is `1` when verdict is `BLOCK` (CI / relayer friendly). Pass `--json` for machine-readable output.

### 2. Receipt Fee-Attribution Parser

Reconciles exact fee attribution (`SPONSORED_SUCCESS`, `SPONSORED_APP_REVERT`, `SPONSOR_DECLINED_SENDER_PAID`, `SELF_PAID_DIRECT`, or `REJECTED_NOT_INCLUDED`) using transaction body, receipt, decoded `QuotaReserved` events, block base fee, sender ordinary balance delta, and `SponsorRegistry.lockedBalanceOf(payer)` delta:

```bash
npm run attribute -- 0xTxHash1 0xTxHash2
```

**Attribution Limits & Trade-offs:**
- **Primary source (`debug_traceTransaction`):** When the RPC exposes `callTracer`, the reconciler inspects the exact `sponsorWillPay` frame (`decisionSource = "debug_trace"`).
- **Public RPC fallback:** Public endpoints often disable tracing and prune historical `N-1` state. For standalone `attribute <txHash>` calls without pre/post snapshots, if no `QuotaReserved` log is present and historical balances are pruned, the tool returns `SPONSORED_UNRESOLVED` (`feeBearer = "UNRESOLVED"`) rather than guessing.
- **Block-level vault settlement:** `SponsorRegistry.lockedBalanceOf(payer)` settles aggregate fees across all transactions in a block, so per-tx attribution relies on `QuotaReserved` logs and sender ordinary balance deltas rather than vault delta alone.

### 3. Sponsor Pool Monitor

Reads live `SponsorRegistry` vaults, pending withdrawals, and estimated sponsored tx runway:

```bash
npm run monitor
# Continuous watch mode (every 15s):
npm run monitor -- --watch --interval 15
```

### 4. Raw `0x53` Envelope Decoder

Decodes any EIP-2718 `0x53` raw transaction hex and recovers `sender`:

```bash
npm run dev -- decode 0x53f8aa...
```

### 5. Reproducible On-Chain Boundary Verification & Report Generator

Executes the full Step 2 boundary suite against `ChallengeSponsor` + `ReferenceApp` and writes `SUBMISSION_PROOF.md`, `reports/verification-report.md`, and `reports/verification-report.json`:

- **Case A1 (Identity Isolation):** Account C spoofing Account A's address in `payerData` -> preflight `BLOCK` (`InsufficientBudget`); on-chain declined without touching A/B quotas
- **Case A2 (Call Isolation):** Account A tampering with `value = 1 wei` on `ReferenceApp.run(1)` -> preflight `BLOCK` (`NonZeroValue`); on-chain declined without touching A's quota
- **Case B1 (Sponsored Success):** Account A valid `0x53` call to `ReferenceApp.run(1)` -> reconciled to sponsor vault (`senderOrdinaryDeltaWei == 0`)
- **Case B2 (App-Level Revert Attribution):** Account A intentional revert `ReferenceApp.run(0)` -> preflight flags `REVERT-DRAIN RISK` even though `willPay` approves; on-chain receipt confirms sponsor still pays gas & consumes `remainingBudgetWei`
- **Case B3 (Self-Paid Direct Call):** Account A direct EIP-1559 call to `ChallengeSponsor.willPay` -> reconciled to sender ordinary balance
- **Case B4 (Account B Control):** Clean sponsored `0x53` tx from Account B (`ReferenceApp.run(1)`) -> proves Account B's quota remained intact with `0 PROS` sender deduction
- **Bonus C (Concurrent Micro-Pool Race, optional):** Fires 2 concurrent `0x53` requests against a 1-slot micro-pool and verifies from in-block order that at most 1 is approved

```bash
# Dry-run (key-less: seeds the public A/B/C proof addresses for read-only preflight predictions vs real budgets, zero quota spent):
npm run verify -- --dry-run

# Live on-chain verification (requires .env with Accounts A, B, C & Target App, and explicit confirmation):
npm run verify -- --confirm-live
```

### 6. Wallet Budget Inspector & Secret Scanner

Inspect per-wallet `ChallengeSponsor.remainingBudgetWei` + ordinary `PROS` balance, and verify zero leaked private keys before committing:

```bash
npm run budget -- 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf 0x795F5Bb699f7248D5ADb818b152543be7ECceb2b
npm run secret-scan
```

### CLI Exit Codes & `--json` Automation Reference

All inspection commands support `--json` for machine-readable relayer and CI pipelines:

| Command | `--json` Support | Exit Code `0` | Exit Code `1` |
| :--- | :---: | :--- | :--- |
| `preflight` | Yes | Verdict is `ALLOW` or `WARN` | Verdict is `BLOCK` (revert-drain, policy decline, vault cap, or bounds error) |
| `verify` | Reports written to JSON/MD | All executed boundary & control cases passed | Any case failed (or fatal RPC/config error) |
| `secret-scan` | Yes | 0 leaked private keys found | 1 or more private key leaks detected |
| `attribute` | Yes | Parsed all tx hashes (`SPONSORED_SUCCESS`, `SPONSORED_APP_REVERT`, `SPONSOR_DECLINED_SENDER_PAID`, `SPONSORED_UNRESOLVED`, `SELF_PAID_DIRECT`, `REJECTED_NOT_INCLUDED`) | Invalid args or RPC failure |
| `monitor` | Yes | Snapshot fetched (includes `waterLevelWei`, `marginAboveWaterLevelWei`, `health`) | Invalid args or RPC failure |
| `budget` | Yes | Queried `remainingBudgetWei` & ordinary `PROS` balance | Invalid args or RPC failure |

---

## Programmatic SDK Usage

See [examples/guard-relayer.ts](examples/guard-relayer.ts) for a runnable relayer integration (`npx tsx examples/guard-relayer.ts`).

```ts
import {
  createPharosClient,
  guardedSend,
  snapshotSponsorPools,
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "pharos-sponsor-guard";

const client = createPharosClient();

// 1. Broadcast a 0x53 tx ONLY when preflight & vault_eligibility pass:
//    (refresh the nonce from chain — a stale/future nonce is a hard FAIL)
const pendingNonce = BigInt(await client.getTransactionCount({ address: "0xYourSenderAddress", blockTag: "pending" }));
const res = await guardedSend({
  client,
  senderPrivateKey: process.env.PRIVATE_KEY_A as `0x${string}`,
  tx: {
    chainId: PHAROS_ATLANTIC.chainId,
    nonce: pendingNonce,
    maxPriorityFeePerGas: 0n,
    maxFeePerGas: 2_000_000_000n,
    gasLimit: 150_000n,
    to: ATLANTIC_CONTRACTS.referenceApp,
    value: 0n,
    data: REFERENCE_APP_CALLDATA.runSuccess,
    accessList: [],
    payer: ATLANTIC_CONTRACTS.challengeSponsor,
    payerData: "0x",
  },
});
// res.status is "blocked" | "broadcasted" | "confirmed" | "unconfirmed" (always preserves res.txHash once sent!)

// 2. Monitor SponsorRegistry vaults against the protocol water-level floor:
const pools = await snapshotSponsorPools({
  client,
  sponsors: [{ address: ATLANTIC_CONTRACTS.challengeSponsor, label: "ChallengeSponsor" }],
});
```

---

## Documentation

- [Architecture](docs/ARCHITECTURE.md) — layers, invariants, where code lives
- [Protocol](docs/PROTOCOL.md) — 0x53 format, digests, fees/quota/water-level rules, version lineage
- [Fee Attribution](docs/FEE-ATTRIBUTION.md) — classifications, evidence priority, SponsorAdapter
- [Verification](docs/VERIFICATION.md) — offline / historical / live modes, exact commands
- [Security](docs/SECURITY.md) — findings register, trust assumptions, residual risks

Verification modes are deliberately separated: offline (`npm test`, `npm run judge-demo`), historical evidence (read-only `attribute` against the v1.1.0 proof), and live testnet (`npm run verify -- --confirm-live` only — live mode never runs without explicit confirmation and never spends quota implicitly).

---

## Project Structure

```text
src/
├── protocol/
│   ├── constants.ts        # Atlantic Testnet v0.19.0 constants & verified addresses
│   ├── abis.ts             # ISponsor, SponsorRegistry, ChallengeSponsor & ReferenceApp ABIs
│   ├── tx0x53.ts           # EIP-2718 0x53 14-field RLP codec, signer & EIP-2 recovery
│   └── paymentContext.ts   # 8-field PaymentContext ABI encoder & canonical bool validator
├── rpc/
│   └── client.ts           # Viem client + raw JSON-RPC helpers preserving 0x53 fields
├── guard/
│   └── preflight.ts        # 6-stage Preflight Guard, Revert-Drain Detector & checkPayment decoder
├── diagnostics/
│   └── feeAttribution.ts   # Receipt, QuotaReserved log & N-1/N fee-attribution reconciler
├── monitor/
│   └── poolMonitor.ts      # SponsorRegistry vault health, maxGasPrice & runway monitor
├── security/
│   └── secretScan.ts       # Workspace private-key leak scanner for CI & submissions
├── verify/
│   └── runner.ts           # Boundary verification suite & SUBMISSION_PROOF.md generator
├── cli.ts                  # Commander CLI entrypoint
└── index.ts                # Public SDK exports
examples/
└── guard-relayer.ts        # Copy-pasteable relayer preflight integration example
tests/
├── tx0x53.test.ts          # Codec unit tests + official Pharos sponsored_transaction.md vector
└── guardAndAttribution.test.ts # Preflight guard, fee attribution, pool monitor & secret-scan tests
```

---

## Security

- Never commit `.env`, private keys, or seed phrases.
- Tested exclusively on **Pharos Atlantic Testnet (`Chain ID 688689`)** using assigned or self-controlled accounts.
