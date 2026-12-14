# Evidence model

This document defines what the tool's words mean. The rule behind all of them: **a value that could not be observed is reported as not observed — never as zero, never as a guess.**

## Verification status

Every check produces one assertion with one of four statuses.

| Status | Meaning |
| :--- | :--- |
| `PASS` | Both sides were observed and they are equal |
| `FAIL` | Both sides were observed and they differ |
| `INCONCLUSIVE` | At least one side could not be observed |
| `NOT_EXECUTED` | The check was not run (a prerequisite is missing, or the mode does not perform it) |

Assertions are **mandatory** or **optional**. A case, a group and a whole run derive one status:

1. every mandatory assertion `NOT_EXECUTED` → `NOT_EXECUTED`
2. any mandatory assertion `FAIL` → `FAIL`
3. otherwise, any mandatory assertion that is not `PASS` → `INCONCLUSIVE`
4. otherwise → `PASS`

Optional assertions are reported but never decide the outcome. This is why a dry run can be `PASS` for a case whose on-chain step is explicitly `NOT_EXECUTED`.

## Fee-attribution confidence

Every attribution says how well its classification is established.

| Confidence | Meaning |
| :--- | :--- |
| `CONFIRMED` | A transaction-specific record decides it: the payer's own `QuotaReserved` event, an execution-time trace, a non-sponsored transaction type, or a `0x1` receipt on a sponsored transaction (the Step 2 guide states that a declined call is included with status `0x0`) |
| `CORROBORATED` | No transaction-specific record, but at least two independent block-level observations agree |
| `INFERRED` | No transaction-specific record and a single observation |
| `UNRESOLVED` | The evidence is missing or contradictory; the classification is `SPONSORED_UNRESOLVED` and the fee bearer `UNRESOLVED` |

A result also lists its **reasons** (for example `PAYER_APPROVAL_LOG`, `SENDER_PAID_FULL_FEE`, `QUOTA_UNCHANGED`, `TRACE_UNAVAILABLE`, `SENDER_BALANCE_UNAVAILABLE`), its **evidence** items (each with a source, a scope, an availability and, for block-scoped items, the block hash), and any **conflicts**.

### Classification and fee bearer

| Classification | Fee bearer | When |
| :--- | :--- | :--- |
| `SPONSORED_SUCCESS` | `SPONSOR_VAULT` | Sponsored, receipt `0x1` |
| `SPONSORED_APP_REVERT` | `SPONSOR_VAULT` | Sponsored, approved, receipt `0x0` |
| `SPONSOR_DECLINED_SENDER_PAID` | `SENDER_ORDINARY_BALANCE` | Sponsored, declined at execution; the sender paid gas |
| `SELF_PAID_DIRECT` | `SENDER_ORDINARY_BALANCE` | Not a sponsored transaction |
| `SPONSORED_UNRESOLVED` | `UNRESOLVED` | The evidence does not settle it |
| `PENDING_NOT_INCLUDED` | `NONE` | Known to the node, no receipt yet |
| `REJECTED_NOT_INCLUDED` | `NONE` | Not known to the queried node |

A sender who is observed to have paid nothing is never reported as having paid.

### Trace availability

| Value | Meaning |
| :--- | :--- |
| `AVAILABLE` | A `sponsorWillPay` frame was read |
| `UNAVAILABLE` | The endpoint did not answer the request (for example HTTP 403 on the public RPC, or a transport failure). **Not a sponsor decision** |
| `UNSUPPORTED` | The node does not implement the method (`-32601`) |
| `INCOMPLETE` | A trace came back without a `sponsorWillPay` frame |
| `UNINTERPRETABLE` | A frame came back but its output is not a canonical boolean |
| `NOT_APPLICABLE` | The transaction is not sponsored |

A refused trace never counts as a decline. The other evidence is used instead and the confidence reflects that.

### Scopes

| Scope | What the observation covers |
| :--- | :--- |
| `transaction` | This transaction only (its type, its receipt, its events) |
| `block` | The account's state at `N−1` and `N`. Other activity of the same account in those blocks is included |
| `snapshot` | A caller-supplied before/after pair. A concurrent transaction may fall inside the window |

### Unavailable versus zero

`senderOrdinaryDeltaWei`, `payerVaultDeltaWei` and `quotaReservedWei` are `null` when they were not observed. In reports and CLI output an unobserved value is printed as `UNKNOWN`, and a check that depends on it is `INCONCLUSIVE`.

One exception is fixed by the existing API shape: for `PENDING_NOT_INCLUDED` and `REJECTED_NOT_INCLUDED`, `totalFeeWei`, `gasUsed` and the fee components are `0`. Check `classification` before summing fees.

## Submission lifecycle

`guardedSend` answers three separate questions.

| Field | Values |
| :--- | :--- |
| `submission` | `NOT_SUBMITTED` (blocked by the guard) · `ACCEPTED` (a node returned a hash) · `REJECTED` (a node answered with an error) · `UNKNOWN` (the send failed without an answer; the node may hold the transaction) |
| `inclusion` | `PENDING` (accepted, no receipt yet) · `INCLUDED` (a receipt exists) · `NOT_FOUND` (after a timeout, the node does not know it — an observation about that node) · `UNKNOWN` · `NOT_APPLICABLE` |
| `execution` | `SUCCESS` · `REVERTED` · `UNKNOWN` · `NOT_APPLICABLE` |

`status` and `broadcastState` are unchanged for existing callers. `broadcastState: "REJECTED"` has always meant "never submitted", which is `submission: "NOT_SUBMITTED"`; its `"UNKNOWN"` covers both `REJECTED` and `UNKNOWN` in the new field. An occupied nonce ("nonce too low", "replacement transaction underpriced") is not treated as a rejection.

## Preflight: unavailable is not a decision

The preflight distinguishes three outcomes of the payer check:

- the sponsor's contract **returned `false`** — its decision;
- the **simulation could not run** (RPC or transport failure, or the payer's code could not be read) — flagged `simulationUnavailable`, and the verdict is still `BLOCK`, because the guard fails closed;
- the contract **returned `true`**.

An unreadable sender balance is reported as `unknown`, not `0`.

## Worked examples

| Situation | Result |
| :--- | :--- |
| B2: the payer emitted `QuotaReserved`; the trace was refused | `SPONSORED_APP_REVERT`, `CONFIRMED` (the event decides) |
| A1, A2: no approval event, trace refused; sender paid the full fee, quota and vault unchanged | `SPONSOR_DECLINED_SENDER_PAID`, `CORROBORATED` |
| A receipt is missing from the evidence | that case `INCONCLUSIVE`; the totals it belongs to become unknown; exit `2` |
| An expectation in the manifest is changed | the matching assertion is `FAIL` with expected and observed values; exit `1` |
| The RPC cannot be reached or is on another chain | nothing was verified; exit `3` |
| A broadcast fails with no answer from the node | the case is `INCONCLUSIVE`, never `FAIL` |
| A reverted 0x53 tx shares a block with same-sender, same-payer, or `SponsorRegistry` activity and lacks a log/trace | `SPONSORED_UNRESOLVED`, `feeBearer: "UNRESOLVED"`, reason `SAME_BLOCK_ACTIVITY_AMBIGUOUS` |
| Full block transactions cannot be inspected and a reverted 0x53 tx lacks a log/trace | `SPONSORED_UNRESOLVED`, `feeBearer: "UNRESOLVED"`, reason `BLOCK_ACTIVITY_UNAVAILABLE` |
| A `callTracer` trace contains multiple `willPay` frames for the payer | trace availability `INCOMPLETE` (ambiguous; not used to decide) |
