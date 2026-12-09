# Pharos Sponsor Guard (`pharos-sponsor-guard`)

> **Track 2 Submission — Build Gasless on Pharos: Developer Challenge (Atlantic Testnet v0.19.0)**  
> On Pharos Atlantic, two completely different `0x53` failures produce identical `status = 0x0` receipts: an **app-level revert where the sponsor still pays gas and burns quota** vs. an **execution-time sponsor decline where the sender pays gas**. `pharos-sponsor-guard` is a reusable TypeScript CLI & SDK that **prevents revert-drains before broadcast**, **accurately attributes who paid gas after inclusion** (never guessing when historical state is pruned), and **monitors `SponsorRegistry` vaults against the protocol water-level cutoff** (`20B gas × maxGasPriceOf`).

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

All 6 boundary and attribution cases were executed live against `ChallengeSponsor` + `ReferenceApp` (`Blocks #34266139 -> #34266219`) with **6/6 PASS** and wei-for-wei vault settlement reconciliation. See [SUBMISSION_PROOF.md](SUBMISSION_PROOF.md) and [reports/verification-report.md](reports/verification-report.md).

| Case | Preflight | Classification | Fee Bearer | Explorer Link |
| :--- | :---: | :--- | :--- | :--- |
| **A1_IDENTITY_SPOOF** (C spoofing A) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | [`0xc71187b03b...`](https://atlantic.pharosscan.xyz/tx/0xc71187b03b433d22ec43976e0a4e4447ffd06244a336657c56fdff64e0969200) |
| **A2_CALL_ISOLATION** (A `value=1` tamper) | `BLOCK` | `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | [`0x79086b6917...`](https://atlantic.pharosscan.xyz/tx/0x79086b6917efbd86919a3aa0f2e40aa871932fdecb86dc74b6a8b9be036ab1c9) |
| **B1_SPONSORED_SUCCESS** (A `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0xb388f8a308...`](https://atlantic.pharosscan.xyz/tx/0xb388f8a308d7e59724017570588f2a45cf381e053c555be3b18751e08f43464a) |
| **B2_APP_REVERT_ATTRIBUTION** (A `run(0)`) | `BLOCK` | `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0xe40e8409e4...`](https://atlantic.pharosscan.xyz/tx/0xe40e8409e4cbecee879d904a4113deda0054727cb7e7e1c41f04a82ca4ec6a1f) |
| **B3_SELF_PAID_DIRECT_WILLPAY** (A EIP-1559) | `ALLOW` | `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | [`0x2ee7a84c13...`](https://atlantic.pharosscan.xyz/tx/0x2ee7a84c13bdf6f0194e939a82853aab23fde249a03563639caab88eebfe0ffd) |
| **B4_ACCOUNT_B_CONTROL** (B `run(1)`) | `ALLOW` | `SPONSORED_SUCCESS` | `SPONSOR_VAULT` (`0 PROS` sender delta) | [`0xdd52d5e49e...`](https://atlantic.pharosscan.xyz/tx/0xdd52d5e49eb360598f3f8c99d56d4cfee24d66d1920f73f63217d907ef5a8a28) |

---

## Verified Atlantic Testnet (`v0.19.0`) Addresses

| Component | Address |
| :--- | :--- |
| **Chain ID / Gas Token** | `688689` / `PROS` |
| **SponsorRegistry** | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| **ChainConfig (`cfg()`)** | `0x3100000000000000000000000000000000000000` |
| **ChallengeSponsor (Step 2)** | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| **ReferenceApp (Step 2 Target)** | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| **FaucetSponsor (Warmup)** | `0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356` |
| **TargetedSponsor (Allowlisted Apps)** | `0x78e4F60a08118F57b63f063bAC296cC38a4adA66` |
| **ISponsor Interface ID** | `0x1e0cf379` (`willPay(PaymentContext)`) |

---

## Quick Start

```bash
npm install
npm test          # Runs 0x53 codec tests against official Pharos spec vector
npm run build     # Compiles TypeScript SDK & CLI to dist/
```

Copy `.env.example` to `.env` and fill in your RPC endpoint (dedicated ZAN or Alchemy RPC recommended over the rate-limited public RPC), target app calldata, and assigned A/B/C testnet private keys (**never commit `.env`**):

```bash
cp .env.example .env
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
# Dry-run (read-only live RPC snapshots & preflight checks, zero quota spent):
npm run verify -- --dry-run

# Live on-chain verification (requires .env with Accounts A, B, C & Target App):
npm run verify
```

### 6. Wallet Budget Inspector & Secret Scanner

Inspect per-wallet `ChallengeSponsor.remainingBudgetWei` + ordinary `PROS` balance, and verify zero leaked private keys before committing:

```bash
npm run budget -- 0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf 0x795F5Bb699f7248D5ADb818b152543be7ECceb2b
npm run secret-scan
```

---

## Programmatic SDK Usage

See [examples/guard-relayer.ts](examples/guard-relayer.ts) for a runnable relayer integration (`npx tsx examples/guard-relayer.ts`).

```ts
import {
  createPharosClient,
  runPreflightGuard,
  attributeTransactionFee,
  snapshotSponsorPools,
  signSponsoredTxAsSender,
  ATLANTIC_CONTRACTS,
} from "pharos-sponsor-guard";

const client = createPharosClient();
const pools = await snapshotSponsorPools({
  client,
  sponsors: [{ address: ATLANTIC_CONTRACTS.challengeSponsor, label: "ChallengeSponsor" }],
});
```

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
