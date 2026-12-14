import {
  decodeEventLog,
  formatEther,
  formatGwei,
  getAddress,
  hexToBigInt,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  CHALLENGE_SPONSOR_ABI,
  SPONSOR_REGISTRY_ABI,
} from "../protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  INTERFACE_IDS,
  SPONSORED_TX_TYPE_HEX,
  explorerTxUrl,
} from "../protocol/constants.js";
import {
  getRawTransactionByHash,
  getRawTransactionReceipt,
  type RawRpcReceipt,
  type RawRpcTransaction,
} from "../rpc/client.js";

export type FeeClassification =
  | "SPONSORED_SUCCESS"
  | "SPONSORED_APP_REVERT"
  | "SPONSOR_DECLINED_SENDER_PAID"
  | "SPONSORED_UNRESOLVED"
  | "SELF_PAID_DIRECT"
  | "REJECTED_NOT_INCLUDED"
  | "PENDING_NOT_INCLUDED";

export interface PrePostBalanceSnapshot {
  senderBalanceBeforeWei?: bigint;
  senderBalanceAfterWei?: bigint;
  quotaBeforeWei?: bigint;
  quotaAfterWei?: bigint;
  blockBefore?: bigint;
  blockAfter?: bigint;
}

export type SponsorDecisionSource =
  | "successful_0x53_receipt"
  | "debug_trace"
  | "payer_approval_log"
  | "challenge_quota_delta"
  | "sender_balance_delta"
  | "vault_balance_unchanged"
  | "unresolved"
  | null;

// ── Evidence model (v1.1.9) ──────────────────────────────────────────────────

/**
 * How strongly the collected evidence establishes the fee bearer. Independent
 * of `classification`: a decided classification can rest on weak evidence.
 * - CONFIRMED:    transaction-specific evidence alone settles it — the tx type,
 *                 a successful 0x53 receipt, a payer approval log in this
 *                 receipt, or an interpretable sponsorWillPay trace frame.
 * - CORROBORATED: decided from block-level/snapshot observations, with at least
 *                 two independent observations agreeing.
 * - INFERRED:     decided from a single block-level/snapshot observation.
 * - UNRESOLVED:   evidence is missing or contradictory.
 */
export type EvidenceConfidence =
  | "CONFIRMED"
  | "CORROBORATED"
  | "INFERRED"
  | "UNRESOLVED";

export type EvidenceAvailability = "AVAILABLE" | "UNAVAILABLE" | "NOT_APPLICABLE";

/**
 * Availability of an execution-time sponsor trace (`debug_traceTransaction`).
 * A trace state is never a sponsor decision.
 * - AVAILABLE:       an interpretable sponsorWillPay frame for the payer was returned.
 * - UNAVAILABLE:     the trace service did not answer (HTTP 403 on a public
 *                    endpoint, timeouts, 5xx).
 * - UNSUPPORTED:     the node does not implement the method (JSON-RPC -32601).
 * - INCOMPLETE:      a trace came back without a sponsorWillPay frame for the payer.
 * - UNINTERPRETABLE: a frame came back but its output is not a canonical bool.
 * - NOT_APPLICABLE:  no trace was needed (successful or non-0x53 transaction).
 */
export type TraceAvailability =
  | "AVAILABLE"
  | "UNAVAILABLE"
  | "UNSUPPORTED"
  | "INCOMPLETE"
  | "UNINTERPRETABLE"
  | "NOT_APPLICABLE";

export type EvidenceSource =
  | "transaction_type"
  | "receipt_status"
  | "payer_approval_log"
  | "debug_trace"
  | "policy_quota"
  | "sender_balance"
  | "sponsor_vault"
  | "block_activity";

/**
 * Where an observation comes from: this transaction alone, block N−1/N
 * aggregates (which include other same-block activity), or a pre/post snapshot
 * supplied by the caller around its own broadcast.
 */
export type EvidenceScope = "transaction" | "block" | "snapshot";

export interface EvidenceItem {
  source: EvidenceSource;
  scope: EvidenceScope;
  availability: EvidenceAvailability;
  /** Block the observation is pinned to; null when not block-pinned (snapshot or not included). */
  blockNumber: bigint | null;
  blockHash: Hex | null;
  interpretation: string;
  limitation?: string;
}

export interface EvidenceConflict {
  detail: string;
  sources?: [EvidenceSource, EvidenceSource];
}

/** Machine-readable explanation codes: what decided the outcome and what was unavailable. */
export type EvidenceReason =
  | "TYPE_NOT_SPONSORED"
  | "RECEIPT_SUCCESS"
  | "PAYER_APPROVAL_LOG"
  | "TRACE_SPONSOR_WILL_PAY"
  | "SENDER_PAID_FULL_FEE"
  | "SENDER_PAID_ZERO"
  | "VAULT_DEBITED"
  | "VAULT_UNCHANGED"
  | "QUOTA_DECREASED"
  | "QUOTA_UNCHANGED"
  | "EVIDENCE_MISSING"
  | "EVIDENCE_CONTRADICTORY"
  | "SAME_BLOCK_ACTIVITY_AMBIGUOUS"
  | "BLOCK_ACTIVITY_UNAVAILABLE"
  | "TRACE_UNAVAILABLE"
  | "TRACE_UNSUPPORTED"
  | "TRACE_INCOMPLETE"
  | "TRACE_UNINTERPRETABLE"
  | "SENDER_BALANCE_UNAVAILABLE"
  | "VAULT_BALANCE_UNAVAILABLE"
  | "POLICY_QUOTA_UNAVAILABLE"
  | "TX_PENDING"
  | "TX_NOT_FOUND";

export interface FeeAttributionResult {
  txHash: Hex;
  explorerUrl: string;
  classification: FeeClassification;
  txType: Hex | null;
  status: "success" | "reverted" | "not_included" | "pending";
  blockNumber: bigint | null;
  transactionIndex: number | null;
  sender: Address | null;
  to: Address | null;
  payer: Address | null;
  /**
   * Sponsor decision when established. `null` when unknown — including a
   * transaction the queried node does not know (absence of a record is not a
   * sponsor decision) and pending transactions.
   */
  sponsorApproved: boolean | null;
  sponsorDecisionSource: SponsorDecisionSource;
  /** Evidence quality behind the classification: confirmed / missing / contradictory / not-applicable (pending or not-included). */
  evidenceState: "confirmed" | "missing" | "contradictory" | "not-applicable";
  /** Strength of the evidence behind the fee bearer; separate from `classification`. */
  evidenceConfidence: EvidenceConfidence;
  /** Whether an execution-time sponsor trace could be used. Never a sponsor decision. */
  traceAvailability: TraceAvailability;
  /** Evidence actually consulted, each with scope, availability and block identity. */
  evidence: EvidenceItem[];
  /** Inconsistent observations that prevented a conclusion. */
  conflicts: EvidenceConflict[];
  /** Machine-readable explanation of the outcome and its limits. */
  reasons: EvidenceReason[];
  feeBearer: "SPONSOR_VAULT" | "SENDER_ORDINARY_BALANCE" | "UNRESOLVED" | "NONE";
  valueWei: bigint;
  gasUsed: bigint;
  effectiveGasPriceWei: bigint;
  blockBaseFeeWei: bigint;
  /** Actual gas expenditure = gasUsed × effectiveGasPrice (0 when no receipt was observed — not a confirmed zero). */
  totalFeeWei: bigint;
  baseFeeComponentWei: bigint;
  priorityFeeComponentWei: bigint;
  /** Ordinary balance delta of `sender` between block N-1 and block N (or pre/post snapshot). */
  senderOrdinaryDeltaWei: bigint | null;
  /** SponsorRegistry.lockedBalanceOf(payer) delta between block N-1 and block N (block-level aggregate settlement!). */
  payerVaultDeltaWei: bigint | null;
  /** Decoded QuotaReserved.reservedWei emitted by a ChallengeSponsor-compatible payer, if present. */
  quotaReservedWei: bigint | null;
  /** Optional ChallengeSponsor remainingBudgetWei before tx. */
  quotaBeforeWei: bigint | null;
  /** Optional ChallengeSponsor remainingBudgetWei after tx. */
  quotaAfterWei: bigint | null;
  reconciliationNotes: string[];
}

// ── Sponsor adapter architecture ────────────────────────────────────────────
// Attribution evidence that is payer-specific (approval logs, quota reads,
// decision heuristics) is isolated behind `SponsorAdapter` so custom sponsors
// can plug in their own event shapes and policies without forking the core
// reconciler. The default `ChallengeSponsorAdapter` preserves the exact
// pre-1.1.8 behavior; `attributeTransactionFee` stays backward compatible
// (the adapter is an optional trailing argument).

export interface SponsorLogLike {
  address: Address;
  topics: Hex[];
  data: Hex;
}

export interface DecodedSponsorEvents {
  hasApprovalLog: boolean;
  quotaReservedWei: bigint | null;
}

export interface ApprovalEvidence {
  hasApprovalLog: boolean;
  quotaDecreased: boolean;
  quotaUnchanged: boolean;
  senderOrdinaryDeltaWei: bigint | null;
  totalFeeWei: bigint;
  payerVaultDeltaWei: bigint | null;
}

export interface SponsorAdapter {
  readonly id: string;
  supportsPayer(payer: Address): boolean;
  decodeSponsorEvents(
    logs: readonly SponsorLogLike[],
    payer: Address,
    sender: Address,
  ): DecodedSponsorEvents;
  identifyApproval(evidence: ApprovalEvidence): {
    approved: boolean | null;
    source: SponsorDecisionSource;
    contradictory: boolean;
  };
  identifyFeePayer(
    classification: FeeClassification,
  ): FeeAttributionResult["feeBearer"];
  /** Optional archive quota reads (N−1/N). Only invoked when an adapter is explicitly supplied and no snapshot was provided. */
  getQuotaSnapshot?(
    client: PublicClient,
    payer: Address,
    sender: Address,
    blockNumber: bigint,
    prevBlock: bigint,
  ): Promise<{ quotaBeforeWei: bigint | null; quotaAfterWei: bigint | null }>;
}

export interface AttributeOptions {
  adapter?: SponsorAdapter;
}

/**
 * Default adapter for the Atlantic `ChallengeSponsor`: decodes its
 * `QuotaReserved(sender, nonce, reservedWei, remainingWei)` logs and applies
 * the conservative evidence table (contradictions → unresolved, never guess).
 */
export class ChallengeSponsorAdapter implements SponsorAdapter {
  readonly id: string = "challenge-sponsor";

  supportsPayer(payer: Address): boolean {
    return (
      payer.toLowerCase() ===
      ATLANTIC_CONTRACTS.challengeSponsor.toLowerCase()
    );
  }

  decodeSponsorEvents(
    logs: readonly SponsorLogLike[],
    payer: Address,
    sender: Address,
  ): DecodedSponsorEvents {
    for (const log of logs) {
      if (log.address.toLowerCase() !== payer.toLowerCase()) continue;
      if (!log.topics.length) continue;
      try {
        const decoded = decodeEventLog({
          abi: CHALLENGE_SPONSOR_ABI,
          data: log.data,
          topics: log.topics as [Hex, ...Hex[]],
        });
        if (
          decoded.eventName === "QuotaReserved" &&
          decoded.args.sender.toLowerCase() === sender.toLowerCase()
        ) {
          return { hasApprovalLog: true, quotaReservedWei: decoded.args.reservedWei };
        }
      } catch {
        // Ignore non-QuotaReserved logs
      }
    }
    return { hasApprovalLog: false, quotaReservedWei: null };
  }

  identifyApproval(evidence: ApprovalEvidence): {
    approved: boolean | null;
    source: SponsorDecisionSource;
    contradictory: boolean;
  } {
    const {
      hasApprovalLog,
      quotaDecreased,
      quotaUnchanged,
      senderOrdinaryDeltaWei,
      totalFeeWei,
      payerVaultDeltaWei,
    } = evidence;
    const senderPaidFullFee =
      senderOrdinaryDeltaWei !== null &&
      totalFeeWei > 0n &&
      senderOrdinaryDeltaWei === -totalFeeWei;
    const senderPaidZero =
      senderOrdinaryDeltaWei !== null &&
      totalFeeWei > 0n &&
      senderOrdinaryDeltaWei === 0n;
    if (hasApprovalLog) {
      return { approved: true, source: "payer_approval_log", contradictory: false };
    }
    if (quotaDecreased && senderPaidFullFee) {
      return { approved: null, source: "unresolved", contradictory: true };
    }
    if (quotaDecreased) {
      return { approved: true, source: "challenge_quota_delta", contradictory: false };
    }
    if (senderPaidFullFee) {
      return { approved: false, source: "sender_balance_delta", contradictory: false };
    }
    // A declined call is paid by its sender, so an unchanged quota says
    // nothing when the sender is seen to have paid nothing.
    if (quotaUnchanged && !hasApprovalLog && !senderPaidZero) {
      return { approved: false, source: "challenge_quota_delta", contradictory: false };
    }
    if (
      payerVaultDeltaWei === 0n &&
      totalFeeWei > 0n &&
      !hasApprovalLog &&
      senderOrdinaryDeltaWei === null
    ) {
      return { approved: false, source: "vault_balance_unchanged", contradictory: false };
    }
    if (senderPaidZero && payerVaultDeltaWei !== null && payerVaultDeltaWei < 0n) {
      return { approved: true, source: "sender_balance_delta", contradictory: false };
    }
    return {
      approved: null,
      source: "unresolved",
      // Sender paid nothing while the vault did not move: inconsistent, not merely missing.
      contradictory: senderPaidZero && payerVaultDeltaWei === 0n,
    };
  }

  identifyFeePayer(
    classification: FeeClassification,
  ): FeeAttributionResult["feeBearer"] {
    return classification === "SPONSORED_SUCCESS" ||
      classification === "SPONSORED_APP_REVERT"
      ? "SPONSOR_VAULT"
      : classification === "SPONSORED_UNRESOLVED"
        ? "UNRESOLVED"
        : "SENDER_ORDINARY_BALANCE";
  }

  async getQuotaSnapshot(
    client: PublicClient,
    payer: Address,
    sender: Address,
    blockNumber: bigint,
    prevBlock: bigint,
  ): Promise<{ quotaBeforeWei: bigint | null; quotaAfterWei: bigint | null }> {
    if (!this.supportsPayer(payer)) {
      return { quotaBeforeWei: null, quotaAfterWei: null };
    }
    const read = (block: bigint) =>
      client
        .readContract({
          address: payer,
          abi: CHALLENGE_SPONSOR_ABI,
          functionName: "remainingBudgetWei",
          args: [sender],
          blockNumber: block,
        })
        .catch(() => null);
    const [quotaBeforeWei, quotaAfterWei] = await Promise.all([
      read(prevBlock),
      read(blockNumber),
    ]);
    return { quotaBeforeWei, quotaAfterWei };
  }
}

export const challengeSponsorAdapter = new ChallengeSponsorAdapter();

// ── Evidence collection (RPC) ───────────────────────────────────────────────

export interface BlockIdentity {
  number: bigint;
  hash: Hex | null;
  timestamp: bigint | null;
}

/**
 * A before/after pair. A value is `null` when it could not be observed — it is
 * never replaced by zero.
 */
export interface PairedObservation {
  before: bigint | null;
  after: bigint | null;
  scope: EvidenceScope;
  /** Error text when a read failed; absent when both values were observed. */
  error?: string;
}

export interface SameBlockActivity {
  /** True when the containing block's full transaction list was inspected. */
  inspected: boolean;
  /** Number of transactions in the containing block, when inspected. */
  totalTxCount: number | null;
  /** Other tx hashes in the same block touching `sender` (`from` or `to`). */
  sameSenderTxHashes: Hex[];
  /** Other tx hashes in the same block touching `payer` (`payer`, `to`, or `from`). */
  samePayerTxHashes: Hex[];
  /** Other tx hashes in the same block touching `SponsorRegistry` (`to` or `from`). */
  sponsorRegistryTxHashes: Hex[];
  /** Reason/limitation note when block transactions could not be inspected. */
  detail?: string;
}

export interface AttributionEvidence {
  txHash: Hex;
  /** Raw transaction, or null when the queried node does not know it. */
  tx: RawRpcTransaction | null;
  receipt: RawRpcReceipt | null;
  /** Containing block (the block the N-side observations are pinned to). */
  block: (BlockIdentity & { baseFeePerGas: bigint }) | null;
  approvalLog: DecodedSponsorEvents;
  trace: {
    availability: TraceAvailability;
    /** Decision read from an interpretable sponsorWillPay/willPay frame; null otherwise. */
    sponsorApproved: boolean | null;
    /** Which trace format was matched when available/interpreted. */
    traceShape?: "sponsorWillPay" | "callTracer";
    detail?: string;
  };
  senderBalance: PairedObservation | null;
  payerVault: PairedObservation | null;
  policyQuota: PairedObservation | null;
  /** Optional same-block sibling transaction inspection used to guard aggregate deltas. */
  sameBlockActivity?: SameBlockActivity;
}

export interface CollectEvidenceOptions extends AttributeOptions {
  sponsorRegistry?: Address;
  prePostSnapshot?: PrePostBalanceSnapshot;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** JSON-RPC -32601 anywhere in the cause chain means the node does not implement the method. */
function isUnsupportedMethod(err: unknown): boolean {
  for (
    let e = err;
    e && typeof e === "object";
    e = (e as { cause?: unknown }).cause
  ) {
    if ((e as { code?: unknown }).code === -32601) return true;
  }
  return false;
}

/** Human-readable transport/RPC summary, e.g. `HTTP 403 · code -32012 · …`. */
function describeRpcError(err: unknown): string {
  let status: number | undefined;
  let code: number | undefined;
  for (
    let e = err;
    e && typeof e === "object";
    e = (e as { cause?: unknown }).cause
  ) {
    const record = e as { status?: unknown; code?: unknown };
    status ??= typeof record.status === "number" ? record.status : undefined;
    code ??= typeof record.code === "number" ? record.code : undefined;
  }
  const head = err as {
    details?: string;
    shortMessage?: string;
    message?: string;
  } | null;
  const text = (head?.details || head?.shortMessage || head?.message || String(err)).replace(/[.。]\s*$/, "");
  return [
    status !== undefined ? `HTTP ${status}` : null,
    code !== undefined ? `code ${code}` : null,
    text,
  ]
    .filter(Boolean)
    .join(" · ");
}

export interface CallTraceFrame {
  type?: string;
  from?: string;
  to?: string;
  input?: string;
  output?: string;
  error?: string;
  revertReason?: string;
  calls?: CallTraceFrame[];
}

export interface TraceResponse extends CallTraceFrame {
  sponsorWillPay?: CallTraceFrame;
}

const CANONICAL_TRUE = /^0x0{63}1$/i;
const CANONICAL_FALSE = /^0x0{64}$/i;
const MAX_TRACE_DEPTH = 64;

function isMatchingWillPayFrame(
  frame: CallTraceFrame | undefined,
  payerLower: string,
): frame is CallTraceFrame {
  return Boolean(
    frame &&
      typeof frame === "object" &&
      frame.to?.toLowerCase() === payerLower &&
      frame.input?.toLowerCase().startsWith(INTERFACE_IDS.ISPONSOR),
  );
}

function interpretWillPayFrame(
  frame: CallTraceFrame,
  traceShape: "sponsorWillPay" | "callTracer",
): AttributionEvidence["trace"] {
  if (frame.error || frame.revertReason) {
    const reason = [frame.error, frame.revertReason].filter(Boolean).join(": ");
    return {
      availability: "AVAILABLE",
      sponsorApproved: false,
      traceShape,
      detail: `${traceShape} willPay frame reverted: ${reason}`,
    };
  }
  if (CANONICAL_TRUE.test(frame.output ?? "")) {
    return { availability: "AVAILABLE", sponsorApproved: true, traceShape };
  }
  if (CANONICAL_FALSE.test(frame.output ?? "")) {
    return { availability: "AVAILABLE", sponsorApproved: false, traceShape };
  }
  return {
    availability: "UNINTERPRETABLE",
    sponsorApproved: null,
    traceShape,
    detail: `${traceShape} willPay frame output is not a canonical 32-byte bool`,
  };
}

function collectMatchingCallTracerFrames(
  node: CallTraceFrame | undefined,
  payerLower: string,
  matches: CallTraceFrame[],
  depth = 0,
): void {
  if (!node || typeof node !== "object" || depth > MAX_TRACE_DEPTH) return;
  if (isMatchingWillPayFrame(node, payerLower)) {
    matches.push(node);
  }
  if (Array.isArray(node.calls)) {
    for (const child of node.calls) {
      collectMatchingCallTracerFrames(child, payerLower, matches, depth + 1);
    }
  }
}

/**
 * Parses `debug_traceTransaction` output for a sponsor `willPay(PaymentContext)`
 * authorization decision.
 *
 * Supports:
 * 1. Custom top-level `sponsorWillPay` frame shape.
 * 2. Standard Geth `callTracer` nested `calls[]` tree.
 *
 * Conservative rules:
 * - Multiple matching `willPay` frames in a `callTracer` tree are treated as
 *   `INCOMPLETE` (ambiguous) rather than picking one arbitrarily.
 * - Only canonical 32-byte ABI boolean outputs (`0x00..01` / `0x00..00`) are
 *   accepted; short or dirty outputs return `UNINTERPRETABLE`.
 * - Frame errors/reverts map to declined (`sponsorApproved: false`) with reason.
 *
 * Note: The public Pharos Atlantic RPC returns HTTP 403 for `debug_traceTransaction`;
 * trace parsing is validated against synthetic fixtures, not a live tracing node.
 */
export function parseSponsorTrace(
  raw: TraceResponse | null,
  payer: Address,
): AttributionEvidence["trace"] {
  if (!raw || typeof raw !== "object") {
    return {
      availability: "INCOMPLETE",
      sponsorApproved: null,
      detail: "trace returned empty/null payload",
    };
  }
  const payerLower = payer.toLowerCase();

  // 1. Custom top-level `sponsorWillPay` frame
  if (raw.sponsorWillPay !== undefined) {
    if (!isMatchingWillPayFrame(raw.sponsorWillPay, payerLower)) {
      return {
        availability: "INCOMPLETE",
        sponsorApproved: null,
        traceShape: "sponsorWillPay",
        detail: "trace returned without a matching sponsorWillPay frame for the payer",
      };
    }
    return interpretWillPayFrame(raw.sponsorWillPay, "sponsorWillPay");
  }

  // 2. Standard Geth `callTracer` nested call tree
  const matches: CallTraceFrame[] = [];
  collectMatchingCallTracerFrames(raw, payerLower, matches);
  if (matches.length === 0) {
    return {
      availability: "INCOMPLETE",
      sponsorApproved: null,
      traceShape: "callTracer",
      detail: "trace returned without a sponsorWillPay or nested willPay(PaymentContext) frame for the payer",
    };
  }
  if (matches.length > 1) {
    return {
      availability: "INCOMPLETE",
      sponsorApproved: null,
      traceShape: "callTracer",
      detail: `trace contained ${matches.length} matching willPay frames for the payer (ambiguous); refusing to guess which frame is the protocol authorization call`,
    };
  }
  return interpretWillPayFrame(matches[0]!, "callTracer");
}

function readTraceFrame(
  raw: TraceResponse | null,
  payer: Address,
): AttributionEvidence["trace"] {
  return parseSponsorTrace(raw, payer);
}

interface RawBlockTxLike {
  hash?: string;
  txHash?: string;
  from?: string;
  to?: string | null;
  payer?: string | null;
}

function inspectSiblingTxs(
  txs: readonly RawBlockTxLike[],
  txHash: Hex,
  sender: Address,
  payer: Address,
  sponsorRegistry: Address,
): SameBlockActivity {
  const selfLower = txHash.toLowerCase();
  const senderLower = sender.toLowerCase();
  const payerLower = payer.toLowerCase();
  const registryLower = sponsorRegistry.toLowerCase();

  const sameSenderTxHashes: Hex[] = [];
  const samePayerTxHashes: Hex[] = [];
  const sponsorRegistryTxHashes: Hex[] = [];

  for (const item of txs) {
    if (!item || typeof item !== "object") continue;
    const rawHash = item.hash ?? item.txHash;
    if (typeof rawHash !== "string") continue;
    if (rawHash.toLowerCase() === selfLower) continue;
    const h = rawHash as Hex;
    const fromL = item.from?.toLowerCase();
    const toL = item.to?.toLowerCase();
    const payerL = item.payer?.toLowerCase();

    if (fromL === senderLower || toL === senderLower) {
      sameSenderTxHashes.push(h);
    }
    if (payerL === payerLower || toL === payerLower || fromL === payerLower) {
      samePayerTxHashes.push(h);
    }
    if (toL === registryLower || fromL === registryLower) {
      sponsorRegistryTxHashes.push(h);
    }
  }

  return {
    inspected: true,
    totalTxCount: txs.length,
    sameSenderTxHashes,
    samePayerTxHashes,
    sponsorRegistryTxHashes,
  };
}

/**
 * Reads everything needed to attribute one transaction: the transaction and
 * receipt, the containing block, sender/vault balances at N−1 and N, the
 * payer's approval log, policy quota (snapshot or adapter archive reads) and —
 * only for a reverted 0x53 transaction — an execution-time sponsor trace.
 * Interpretation happens in {@link interpretAttributionEvidence}.
 */
export async function collectAttributionEvidence(
  client: PublicClient,
  txHash: Hex,
  options: CollectEvidenceOptions = {},
): Promise<AttributionEvidence> {
  const adapter = options.adapter ?? challengeSponsorAdapter;
  const sponsorRegistry =
    options.sponsorRegistry ?? ATLANTIC_CONTRACTS.sponsorRegistry;
  const snapshot = options.prePostSnapshot;

  const [tx, receipt] = await Promise.all([
    getRawTransactionByHash(client, txHash),
    getRawTransactionReceipt(client, txHash),
  ]);
  if (!tx || !receipt) {
    return {
      txHash,
      tx,
      receipt,
      block: null,
      approvalLog: { hasApprovalLog: false, quotaReservedWei: null },
      trace: { availability: "NOT_APPLICABLE", sponsorApproved: null },
      senderBalance: null,
      payerVault: null,
      // A caller-supplied quota snapshot is echoed back unchanged (pre-1.1.9 behavior).
      policyQuota: snapshot
        ? {
            before: snapshot.quotaBeforeWei ?? null,
            after: snapshot.quotaAfterWei ?? null,
            scope: "snapshot",
          }
        : null,
    };
  }

  const blockNumber = hexToBigInt(receipt.blockNumber);
  const prevBlock = blockNumber > 0n ? blockNumber - 1n : 0n;
  const isSponsored =
    tx.type.toLowerCase() === SPONSORED_TX_TYPE_HEX.toLowerCase();
  const sender = getAddress(tx.from);
  const payer = tx.payer ? getAddress(tx.payer) : null;

  const block = await client.getBlock({ blockNumber });
  const readPair = async (
    read: (blockNumber: bigint) => Promise<bigint>,
  ): Promise<PairedObservation> => {
    const settled = await Promise.allSettled([
      read(prevBlock),
      read(blockNumber),
    ]);
    const value = (r: PromiseSettledResult<bigint>) =>
      r.status === "fulfilled" ? r.value : null;
    const failed = settled.find((r) => r.status === "rejected") as
      | PromiseRejectedResult
      | undefined;
    return {
      before: value(settled[0]!),
      after: value(settled[1]!),
      scope: "block",
      ...(failed ? { error: errorText(failed.reason) } : {}),
    };
  };

  let senderBalance = await readPair((n) =>
    client.getBalance({ address: sender, blockNumber: n }),
  );
  if (
    (senderBalance.before === null || senderBalance.after === null) &&
    snapshot?.senderBalanceBeforeWei !== undefined &&
    snapshot?.senderBalanceAfterWei !== undefined
  ) {
    senderBalance = {
      before: snapshot.senderBalanceBeforeWei,
      after: snapshot.senderBalanceAfterWei,
      scope: "snapshot",
    };
  }

  const approvalLog: DecodedSponsorEvents =
    isSponsored && payer
      ? adapter.decodeSponsorEvents(receipt.logs, payer, sender)
      : { hasApprovalLog: false, quotaReservedWei: null };

  const payerVault =
    isSponsored && payer
      ? await readPair((n) =>
          client.readContract({
            address: sponsorRegistry,
            abi: SPONSOR_REGISTRY_ABI,
            functionName: "lockedBalanceOf",
            args: [payer],
            blockNumber: n,
          }),
        )
      : null;

  let policyQuota: PairedObservation | null = null;
  let quotaBeforeWei = snapshot?.quotaBeforeWei ?? null;
  let quotaAfterWei = snapshot?.quotaAfterWei ?? null;
  let quotaScope: EvidenceScope = "snapshot";
  if (
    (quotaBeforeWei === null || quotaAfterWei === null) &&
    options.adapter?.getQuotaSnapshot &&
    isSponsored &&
    payer
  ) {
    // Archive reads are best-effort; missing quota evidence degrades to
    // log/delta heuristics or SPONSORED_UNRESOLVED in the interpreter.
    try {
      const read = await options.adapter.getQuotaSnapshot(
        client,
        payer,
        sender,
        blockNumber,
        prevBlock,
      );
      quotaBeforeWei ??= read.quotaBeforeWei;
      quotaAfterWei ??= read.quotaAfterWei;
      quotaScope = "block";
    } catch {
      // reported as unavailable below
    }
  }
  if (isSponsored) {
    policyQuota = { before: quotaBeforeWei, after: quotaAfterWei, scope: quotaScope };
  }

  let trace: AttributionEvidence["trace"] = {
    availability: "NOT_APPLICABLE",
    sponsorApproved: null,
  };
  if (isSponsored && payer && hexToBigInt(receipt.status) !== 1n) {
    try {
      const raw = (await client.request({
        method: "debug_traceTransaction",
        params: [txHash, { tracer: "callTracer" }],
      } as never)) as TraceResponse | null;
      trace = readTraceFrame(raw, payer);
    } catch (err) {
      // A refused trace service (e.g. HTTP 403 on public endpoints) says
      // nothing about the sponsor's decision: fall back to logs/deltas.
      trace = {
        availability: isUnsupportedMethod(err) ? "UNSUPPORTED" : "UNAVAILABLE",
        sponsorApproved: null,
        detail: describeRpcError(err),
      };
    }
  }

  let sameBlockActivity: SameBlockActivity | undefined;
  if (isSponsored && payer && hexToBigInt(receipt.status) !== 1n) {
    const inlineTxs = (block as { transactions?: unknown[] }).transactions;
    if (
      Array.isArray(inlineTxs) &&
      inlineTxs.length > 0 &&
      typeof inlineTxs[0] === "object" &&
      inlineTxs[0] !== null
    ) {
      sameBlockActivity = inspectSiblingTxs(
        inlineTxs as RawBlockTxLike[],
        txHash,
        sender,
        payer,
        sponsorRegistry,
      );
    } else {
      try {
        const rawBlock = (await client.request({
          method: "eth_getBlockByNumber",
          params: [receipt.blockNumber, true],
        } as never)) as { transactions?: unknown[] } | null;
        if (
          rawBlock &&
          Array.isArray(rawBlock.transactions) &&
          rawBlock.transactions.length > 0 &&
          typeof rawBlock.transactions[0] === "object" &&
          rawBlock.transactions[0] !== null
        ) {
          sameBlockActivity = inspectSiblingTxs(
            rawBlock.transactions as RawBlockTxLike[],
            txHash,
            sender,
            payer,
            sponsorRegistry,
          );
        } else {
          sameBlockActivity = {
            inspected: false,
            totalTxCount: null,
            sameSenderTxHashes: [],
            samePayerTxHashes: [],
            sponsorRegistryTxHashes: [],
            detail: "eth_getBlockByNumber did not return full transaction objects",
          };
        }
      } catch (err) {
        sameBlockActivity = {
          inspected: false,
          totalTxCount: null,
          sameSenderTxHashes: [],
          samePayerTxHashes: [],
          sponsorRegistryTxHashes: [],
          detail: `block transaction list unavailable (${errorText(err)})`,
        };
      }
    }
  }

  return {
    txHash,
    tx,
    receipt,
    block: {
      number: block.number,
      hash: block.hash ?? null,
      timestamp: block.timestamp ?? null,
      baseFeePerGas: block.baseFeePerGas ?? 0n,
    },
    approvalLog,
    trace,
    senderBalance,
    payerVault,
    policyQuota,
    ...(sameBlockActivity ? { sameBlockActivity } : {}),
  };
}

// ── Evidence interpretation (pure) ──────────────────────────────────────────

const pairDelta = (pair: PairedObservation | null): bigint | null =>
  pair && pair.before !== null && pair.after !== null
    ? pair.after - pair.before
    : null;

const weiText = (value: bigint | null): string =>
  value === null ? "unavailable" : `${value} wei`;

const deltaText = (value: bigint | null): string =>
  value === null
    ? "unavailable"
    : `${value >= 0n ? "" : "−"}${(value < 0n ? -value : value).toString()} wei (${formatEther(value)} PROS)`;

const TRACE_REASON: Record<Exclude<TraceAvailability, "AVAILABLE" | "NOT_APPLICABLE">, EvidenceReason> = {
  UNAVAILABLE: "TRACE_UNAVAILABLE",
  UNSUPPORTED: "TRACE_UNSUPPORTED",
  INCOMPLETE: "TRACE_INCOMPLETE",
  UNINTERPRETABLE: "TRACE_UNINTERPRETABLE",
};

/**
 * Interprets collected evidence into a fee attribution. Pure: the same
 * function runs on live RPC reads and on version-controlled fixtures, so an
 * offline replay exercises exactly the logic used online.
 */
export function interpretAttributionEvidence(
  evidence: AttributionEvidence,
  adapter: SponsorAdapter = challengeSponsorAdapter,
): FeeAttributionResult {
  const { txHash, tx, receipt } = evidence;
  if (!tx || !receipt) {
    // Known to the node but not yet mined is PENDING. A transaction the node
    // does not know is reported as not found — that is an observation about
    // this node, not proof of why the transaction is absent.
    const pending = Boolean(tx);
    return {
      txHash,
      explorerUrl: explorerTxUrl(txHash),
      classification: pending ? "PENDING_NOT_INCLUDED" : "REJECTED_NOT_INCLUDED",
      txType: tx?.type ?? null,
      status: pending ? "pending" : "not_included",
      blockNumber: null,
      transactionIndex: null,
      sender: tx?.from ? getAddress(tx.from) : null,
      to: tx?.to ? getAddress(tx.to) : null,
      payer: tx?.payer ? getAddress(tx.payer) : null,
      sponsorApproved: null,
      sponsorDecisionSource: null,
      evidenceState: "not-applicable",
      evidenceConfidence: "UNRESOLVED",
      traceAvailability: "NOT_APPLICABLE",
      evidence: [
        {
          source: "receipt_status",
          scope: "transaction",
          availability: "UNAVAILABLE",
          blockNumber: null,
          blockHash: null,
          interpretation: pending
            ? "Transaction is known to the node but has no receipt yet."
            : "Transaction and receipt are unknown to the queried node.",
          limitation: pending
            ? "Outcome unknown — proves neither approval nor decline."
            : "Absence of a record on this node does not establish why (never propagated, dropped, or not yet seen); re-check by hash before concluding rejection.",
        },
      ],
      conflicts: [],
      reasons: [pending ? "TX_PENDING" : "TX_NOT_FOUND"],
      feeBearer: "NONE",
      valueWei: tx?.value ? hexToBigInt(tx.value) : 0n,
      gasUsed: 0n,
      effectiveGasPriceWei: 0n,
      blockBaseFeeWei: 0n,
      totalFeeWei: 0n,
      baseFeeComponentWei: 0n,
      priorityFeeComponentWei: 0n,
      senderOrdinaryDeltaWei: null,
      payerVaultDeltaWei: null,
      quotaReservedWei: null,
      quotaBeforeWei: evidence.policyQuota?.before ?? null,
      quotaAfterWei: evidence.policyQuota?.after ?? null,
      reconciliationNotes: [
        pending
          ? "Transaction is known to the node but has no receipt yet (pending); outcome unknown — this proves neither approval nor decline."
          : "Transaction was not found on-chain by the queried node; no fee and no nonce increment are recorded. That alone does not prove a rejection — re-check the hash before treating it as failed.",
      ],
    };
  }

  const blockNumber = hexToBigInt(receipt.blockNumber);
  const txIndex = Number(hexToBigInt(receipt.transactionIndex));
  const statusOk = hexToBigInt(receipt.status) === 1n;
  const isSponsored =
    tx.type.toLowerCase() === SPONSORED_TX_TYPE_HEX.toLowerCase();

  const sender = getAddress(tx.from);
  const to = tx.to ? getAddress(tx.to) : null;
  const payer = tx.payer ? getAddress(tx.payer) : null;
  const valueWei = hexToBigInt(tx.value);
  const gasUsed = hexToBigInt(receipt.gasUsed);
  const effectiveGasPriceWei = hexToBigInt(receipt.effectiveGasPrice);
  const totalFeeWei = gasUsed * effectiveGasPriceWei;

  const blockBaseFeeWei = evidence.block?.baseFeePerGas ?? 0n;
  const priorityPerGas =
    effectiveGasPriceWei > blockBaseFeeWei
      ? effectiveGasPriceWei - blockBaseFeeWei
      : 0n;
  const baseFeeComponentWei =
    gasUsed *
    (effectiveGasPriceWei < blockBaseFeeWei
      ? effectiveGasPriceWei
      : blockBaseFeeWei);
  const priorityFeeComponentWei = gasUsed * priorityPerGas;

  const { hasApprovalLog, quotaReservedWei } = evidence.approvalLog;
  const senderOrdinaryDeltaWei = pairDelta(evidence.senderBalance);
  const payerVaultDeltaWei = pairDelta(evidence.payerVault);
  const quotaBeforeWei = evidence.policyQuota?.before ?? null;
  const quotaAfterWei = evidence.policyQuota?.after ?? null;
  const quotaDecreased =
    quotaBeforeWei !== null &&
    quotaAfterWei !== null &&
    quotaAfterWei < quotaBeforeWei;
  const quotaUnchanged =
    quotaBeforeWei !== null &&
    quotaAfterWei !== null &&
    quotaAfterWei === quotaBeforeWei;

  const senderPaidFullFee =
    senderOrdinaryDeltaWei !== null &&
    totalFeeWei > 0n &&
    senderOrdinaryDeltaWei === -totalFeeWei;
  const senderPaidZero =
    senderOrdinaryDeltaWei !== null &&
    totalFeeWei > 0n &&
    senderOrdinaryDeltaWei === 0n;
  const vaultUnchanged = payerVaultDeltaWei === 0n;
  const vaultDebited =
    payerVaultDeltaWei !== null &&
    totalFeeWei > 0n &&
    -payerVaultDeltaWei >= totalFeeWei;

  // Distinguish SPONSORED_APP_REVERT (willPay returned true; sponsor paid gas)
  // from SPONSOR_DECLINED_SENDER_PAID (willPay returned false; included with status=0, sender paid gas!)
  // Priority: 1) debug_traceTransaction sponsorWillPay frame, 2) QuotaReserved log,
  // 3) ChallengeSponsor quota delta, 4) sender balance delta, 5) unchanged vault delta,
  // 6) SPONSORED_UNRESOLVED (never guess when evidence is missing).
  // Transaction-specific evidence (trace, log) wins outright. Snapshot/block
  // deltas are aggregates that can include OTHER same-block transactions, so
  // contradictory deltas degrade to SPONSORED_UNRESOLVED instead of guessing.
  let sponsorApproved: boolean | null = null;
  let sponsorDecisionSource: SponsorDecisionSource = null;
  let adapterContradictory = false;

  const sameBlock = evidence.sameBlockActivity;
  const sameBlockSenderConflict = Boolean(
    sameBlock?.inspected && sameBlock.sameSenderTxHashes.length > 0,
  );
  const sameBlockPayerConflict = Boolean(
    sameBlock?.inspected && sameBlock.samePayerTxHashes.length > 0,
  );
  const sameBlockRegistryConflict = Boolean(
    sameBlock?.inspected && sameBlock.sponsorRegistryTxHashes.length > 0,
  );
  const sameBlockAmbiguous =
    sameBlockSenderConflict || sameBlockPayerConflict || sameBlockRegistryConflict;
  const sameBlockUnavailable = !sameBlock?.inspected;
  let blockedBySameBlockActivity = false;
  let blockedByUnavailableBlockActivity = false;

  if (isSponsored) {
    if (statusOk) {
      sponsorApproved = true;
      sponsorDecisionSource = "successful_0x53_receipt";
    } else {
      if (evidence.trace.availability === "AVAILABLE") {
        sponsorApproved = evidence.trace.sponsorApproved;
        sponsorDecisionSource = "debug_trace";
      }
      if (sponsorApproved === null) {
        // Transaction-specific evidence (e.g. payer approval log) may still
        // decide even when the block contains sibling transactions or block
        // transaction lists are unavailable.
        // Without transaction-specific evidence, fail closed to UNRESOLVED
        // both when conflicting same-block activity is observed AND when full
        // block transaction inspection is unavailable.
        if (!hasApprovalLog && sameBlockAmbiguous) {
          blockedBySameBlockActivity = true;
          sponsorApproved = null;
          sponsorDecisionSource = "unresolved";
        } else if (!hasApprovalLog && sameBlockUnavailable) {
          blockedByUnavailableBlockActivity = true;
          sponsorApproved = null;
          sponsorDecisionSource = "unresolved";
        } else {
          const decision = adapter.identifyApproval({
            hasApprovalLog,
            quotaDecreased,
            quotaUnchanged,
            senderOrdinaryDeltaWei,
            totalFeeWei,
            payerVaultDeltaWei,
          });
          sponsorApproved = decision.approved;
          sponsorDecisionSource = decision.source;
          adapterContradictory = decision.contradictory;
        }
      }
    }
  }

  // Contradictions are detected from the observations themselves so that a
  // custom adapter cannot hide one; they only matter when nothing decided.
  const contradictions: Array<{ conflict: EvidenceConflict; note: string }> = [];
  if (sponsorApproved === null && quotaDecreased && senderPaidFullFee) {
    contradictions.push({
      conflict: {
        sources: ["policy_quota", "sender_balance"],
        detail:
          "Policy quota decreased across the observation window while the sender's ordinary balance also fell by exactly this tx's fee.",
      },
      note: "Contradictory evidence: quota decreased but sender also paid the full fee (snapshot likely spans a concurrent transaction); refusing to guess.",
    });
  }
  if (sponsorApproved === null && senderPaidZero && vaultUnchanged && !hasApprovalLog) {
    contradictions.push({
      conflict: {
        sources: ["sender_balance", "sponsor_vault"],
        detail:
          "Sender paid zero gas while the sponsor vault balance is unchanged across the block.",
      },
      note: "Contradictory evidence: sender paid zero gas but the sponsor vault balance is unchanged (settlement may be deferred, capped, or offset by a top-up); refusing to guess.",
    });
  }
  if (adapterContradictory && contradictions.length === 0) {
    contradictions.push({
      conflict: { detail: "The active sponsor adapter reported contradictory evidence." },
      note: "Contradictory evidence reported by the sponsor adapter; refusing to guess.",
    });
  }
  const conflicts = contradictions.map((c) => c.conflict);
  const contradictoryEvidence = contradictions.length > 0;

  const classification: FeeClassification = !isSponsored
    ? "SELF_PAID_DIRECT"
    : statusOk
      ? "SPONSORED_SUCCESS"
      : sponsorApproved === false
        ? "SPONSOR_DECLINED_SENDER_PAID"
        : sponsorApproved === true
          ? "SPONSORED_APP_REVERT"
          : "SPONSORED_UNRESOLVED";

  const feeBearer: FeeAttributionResult["feeBearer"] =
    adapter.identifyFeePayer(classification);

  // Confidence reflects the evidence actually collected: transaction-specific
  // sources confirm; otherwise count independent block/snapshot observations
  // that agree with the decision.
  const agreeing = sponsorApproved
    ? [quotaDecreased, senderPaidZero, vaultDebited].filter(Boolean).length
    : [quotaUnchanged, senderPaidFullFee, vaultUnchanged].filter(Boolean).length;
  const evidenceConfidence: EvidenceConfidence =
    !isSponsored || statusOk
      ? "CONFIRMED"
      : sponsorApproved === null || contradictoryEvidence
        ? "UNRESOLVED"
        : sponsorDecisionSource === "payer_approval_log" ||
            sponsorDecisionSource === "debug_trace"
          ? "CONFIRMED"
          : agreeing >= 2
            ? "CORROBORATED"
            : "INFERRED";

  const reasons = new Set<EvidenceReason>();
  if (!isSponsored) reasons.add("TYPE_NOT_SPONSORED");
  if (isSponsored && statusOk) reasons.add("RECEIPT_SUCCESS");
  if (hasApprovalLog) reasons.add("PAYER_APPROVAL_LOG");
  if (sponsorDecisionSource === "debug_trace") reasons.add("TRACE_SPONSOR_WILL_PAY");
  if (senderPaidFullFee) reasons.add("SENDER_PAID_FULL_FEE");
  if (senderPaidZero) reasons.add("SENDER_PAID_ZERO");
  if (vaultDebited) reasons.add("VAULT_DEBITED");
  if (vaultUnchanged) reasons.add("VAULT_UNCHANGED");
  if (quotaDecreased) reasons.add("QUOTA_DECREASED");
  if (quotaUnchanged) reasons.add("QUOTA_UNCHANGED");
  if (isSponsored && senderOrdinaryDeltaWei === null) {
    reasons.add("SENDER_BALANCE_UNAVAILABLE");
  }
  if (isSponsored && payerVaultDeltaWei === null) reasons.add("VAULT_BALANCE_UNAVAILABLE");
  if (isSponsored && (quotaBeforeWei === null || quotaAfterWei === null)) {
    reasons.add("POLICY_QUOTA_UNAVAILABLE");
  }
  if (evidence.trace.availability !== "AVAILABLE" && evidence.trace.availability !== "NOT_APPLICABLE") {
    reasons.add(TRACE_REASON[evidence.trace.availability]);
  }
  if (blockedBySameBlockActivity) reasons.add("SAME_BLOCK_ACTIVITY_AMBIGUOUS");
  if (blockedByUnavailableBlockActivity) reasons.add("BLOCK_ACTIVITY_UNAVAILABLE");
  if (contradictoryEvidence) reasons.add("EVIDENCE_CONTRADICTORY");
  else if (isSponsored && !statusOk && sponsorApproved === null) reasons.add("EVIDENCE_MISSING");

  const blockId = {
    blockNumber: evidence.block?.number ?? blockNumber,
    blockHash: evidence.block?.hash ?? null,
  };
  const blockAggregate =
    "Block-level aggregate: other activity of the same account in blocks N−1/N is included.";
  const snapshotNote =
    "Caller-supplied pre/post snapshot; a concurrent transaction may fall inside the window.";
  const windowLimitation = (pair: PairedObservation | null): string | undefined =>
    pair?.scope === "snapshot" ? snapshotNote : blockAggregate;
  const evidenceItems: EvidenceItem[] = [
    {
      source: "transaction_type",
      scope: "transaction",
      availability: "AVAILABLE",
      ...blockId,
      interpretation: isSponsored
        ? `Type ${tx.type} sponsored transaction; payer ${payer ?? "unknown"}.`
        : `Non-sponsored transaction (type ${tx.type}); the sender pays gas from its ordinary balance.`,
    },
    {
      source: "receipt_status",
      scope: "transaction",
      availability: "AVAILABLE",
      ...blockId,
      interpretation: statusOk
        ? "Receipt status 0x1: execution succeeded."
        : "Receipt status 0x0: execution reverted. Status alone cannot separate a sponsor decline from an application revert.",
    },
  ];
  if (isSponsored && payer) {
    evidenceItems.push({
      source: "payer_approval_log",
      scope: "transaction",
      availability: "AVAILABLE",
      ...blockId,
      interpretation: hasApprovalLog
        ? `QuotaReserved event from the payer for this sender in this receipt: reserved ${weiText(quotaReservedWei)}.`
        : "No QuotaReserved event from the payer for this sender in this receipt.",
      limitation: hasApprovalLog
        ? undefined
        : "Absence is only informative for payers that emit QuotaReserved on approval (decoded by the active sponsor adapter).",
    });
    if (evidence.trace.availability !== "NOT_APPLICABLE") {
      evidenceItems.push({
        source: "debug_trace",
        scope: "transaction",
        availability: evidence.trace.availability === "AVAILABLE" ? "AVAILABLE" : "UNAVAILABLE",
        ...blockId,
        interpretation:
          evidence.trace.availability === "AVAILABLE"
            ? `sponsorWillPay frame for the payer: ${sponsorApproved ? "approved" : "declined"}.`
            : `Execution-time trace not usable (${evidence.trace.availability.toLowerCase()}).`,
        limitation:
          evidence.trace.availability === "AVAILABLE"
            ? undefined
            : `${evidence.trace.detail ?? "trace service did not answer"}. Not a sponsor decision; other evidence is used instead.`,
      });
    }
    if (evidence.policyQuota) {
      evidenceItems.push({
        source: "policy_quota",
        scope: evidence.policyQuota.scope,
        availability:
          quotaBeforeWei !== null && quotaAfterWei !== null ? "AVAILABLE" : "UNAVAILABLE",
        ...blockId,
        interpretation:
          quotaBeforeWei !== null && quotaAfterWei !== null
            ? `Policy quota remainingBudgetWei before → after: ${quotaBeforeWei} → ${quotaAfterWei} wei (delta ${(quotaAfterWei - quotaBeforeWei).toString()} wei).`
            : "Policy quota before/after not observed.",
        limitation:
          quotaBeforeWei !== null && quotaAfterWei !== null
            ? windowLimitation(evidence.policyQuota)
            : "No pre/post quota snapshot was supplied and no adapter archive read was available.",
      });
    }
  }
  if (evidence.senderBalance) {
    evidenceItems.push({
      source: "sender_balance",
      scope: evidence.senderBalance.scope,
      availability: senderOrdinaryDeltaWei === null ? "UNAVAILABLE" : "AVAILABLE",
      ...blockId,
      interpretation:
        senderOrdinaryDeltaWei === null
          ? `Sender ordinary balance before → after not observed (${evidence.senderBalance.error ?? "no snapshot"}).`
          : `Sender ordinary balance before → after: ${weiText(evidence.senderBalance.before)} → ${weiText(evidence.senderBalance.after)}; delta ${deltaText(senderOrdinaryDeltaWei)}.`,
      limitation:
        senderOrdinaryDeltaWei === null
          ? undefined
          : windowLimitation(evidence.senderBalance),
    });
  }
  if (evidence.payerVault) {
    evidenceItems.push({
      source: "sponsor_vault",
      scope: "block",
      availability: payerVaultDeltaWei === null ? "UNAVAILABLE" : "AVAILABLE",
      ...blockId,
      interpretation:
        payerVaultDeltaWei === null
          ? `Sponsor vault locked balance before → after not observed (${evidence.payerVault.error ?? "unavailable"}).`
          : `Sponsor vault locked balance N−1 → N: ${weiText(evidence.payerVault.before)} → ${weiText(evidence.payerVault.after)}; delta ${deltaText(payerVaultDeltaWei)}.`,
      limitation:
        payerVaultDeltaWei === null ? undefined : blockAggregate,
    });
  }
  if (sameBlock) {
    const conflictingHashes = Array.from(
      new Set([
        ...sameBlock.sameSenderTxHashes,
        ...sameBlock.samePayerTxHashes,
        ...sameBlock.sponsorRegistryTxHashes,
      ]),
    );
    evidenceItems.push({
      source: "block_activity",
      scope: "block",
      availability: sameBlock.inspected ? "AVAILABLE" : "UNAVAILABLE",
      ...blockId,
      interpretation: !sameBlock.inspected
        ? "Containing block sibling transactions were not inspected (full block transaction list unavailable)."
        : conflictingHashes.length === 0
          ? `Containing block #${blockId.blockNumber} (${sameBlock.totalTxCount ?? 0} tx(s)) has no sibling transactions touching the same sender, payer, or SponsorRegistry.`
          : `Containing block #${blockId.blockNumber} has ${conflictingHashes.length} sibling tx(s) touching same sender (${sameBlock.sameSenderTxHashes.length}), same payer (${sameBlock.samePayerTxHashes.length}), or SponsorRegistry (${sameBlock.sponsorRegistryTxHashes.length}): ${conflictingHashes.join(", ")}.`,
      limitation:
        sameBlock.inspected && conflictingHashes.length > 0
          ? "Block-level N−1/N balance, quota, and vault deltas include same-block sibling activity and cannot safely settle fee liability without transaction-specific evidence (QuotaReserved log or valid trace)."
          : undefined,
    });
  }

  const notes: string[] = contradictions.map((c) => c.note);
  if (blockedBySameBlockActivity && sameBlock) {
    notes.push(
      `Same-block sibling activity detected in block ${blockNumber} (sameSender=${sameBlock.sameSenderTxHashes.length}, samePayer=${sameBlock.samePayerTxHashes.length}, sponsorRegistry=${sameBlock.sponsorRegistryTxHashes.length}) without transaction-specific evidence (no payer approval log and no usable execution trace); conservatively returning SPONSORED_UNRESOLVED instead of attributing from block-level aggregate deltas.`,
    );
  } else if (blockedByUnavailableBlockActivity) {
    notes.push(
      `Containing block ${blockNumber} sibling transactions could not be inspected and no transaction-specific evidence (payer approval log or valid execution trace) is available; conservatively returning SPONSORED_UNRESOLVED instead of attributing from unverified block-level aggregate deltas.`,
    );
  }
  if (isSponsored) {
    if (classification === "SPONSORED_UNRESOLVED") {
      if (!blockedBySameBlockActivity && !blockedByUnavailableBlockActivity) {
        notes.push(
          `Type 0x53 tx reverted (status=0, fee=${formatEther(totalFeeWei)} PROS = ${gasUsed} gas @ ${formatGwei(effectiveGasPriceWei)} gwei), but fee bearer is UNRESOLVED: no payer approval log was emitted and historical N-1/N balances were unavailable (pass prePostSnapshot or use an archive RPC to distinguish sponsor-billed revert from execution-time decline).`,
        );
      }
    } else if (classification === "SPONSOR_DECLINED_SENDER_PAID") {
      notes.push(
        `Type 0x53 tx declined by sponsor ${payer ?? "unknown"} at execution (status=0): per Atlantic v0.19.0 rules, tx is still included and SENDER ${sender} paid ${formatEther(totalFeeWei)} PROS (${gasUsed} gas @ ${formatGwei(effectiveGasPriceWei)} gwei).`,
      );
      if (quotaUnchanged && quotaBeforeWei !== null) {
        notes.push(
          `ChallengeSponsor remainingBudgetWei remained unchanged at ${formatEther(quotaBeforeWei)} PROS (no QuotaReserved log emitted).`,
        );
      }
      if (senderOrdinaryDeltaWei !== null) {
        notes.push(
          `Sender ordinary balance delta (${formatEther(senderOrdinaryDeltaWei)} PROS) confirms sender bore the declined tx fee.`,
        );
      }
    } else {
      notes.push(
        `Type 0x53 sponsored tx: gas (${formatEther(totalFeeWei)} PROS = ${gasUsed} gas @ ${formatGwei(effectiveGasPriceWei)} gwei) attributed to payer ${payer ?? "unknown"} SponsorRegistry vault.`,
      );
      if (quotaReservedWei !== null) {
        notes.push(
          `Decoded QuotaReserved event from payer: reserved ${formatEther(quotaReservedWei)} PROS upfront from sender's policy budget.`,
        );
      }
      if (!statusOk) {
        notes.push(
          "Application-level revert (status=0): per Pharos 0x53 rules, sponsor STILL pays gas and quota is STILL consumed; body value transfer is reverted.",
        );
      }
      if (quotaBeforeWei !== null && quotaAfterWei !== null) {
        notes.push(
          `ChallengeSponsor remainingBudgetWei: ${formatEther(quotaBeforeWei)} -> ${formatEther(quotaAfterWei)} PROS (delta=${formatEther(quotaAfterWei - quotaBeforeWei)} PROS).`,
        );
      }
      if (senderOrdinaryDeltaWei !== null) {
        const expectedSenderDelta = statusOk ? -valueWei : 0n;
        if (senderOrdinaryDeltaWei === expectedSenderDelta) {
          notes.push(
            `Sender ordinary balance delta (${formatEther(senderOrdinaryDeltaWei)} PROS) matches expected ${formatEther(expectedSenderDelta)} PROS — confirms sender paid 0 gas.`,
          );
        } else {
          notes.push(
            `Sender ordinary balance delta in block ${blockNumber} was ${formatEther(senderOrdinaryDeltaWei)} PROS (other txs in the same block may also affect this delta).`,
          );
        }
      }
      if (payerVaultDeltaWei !== null) {
        const debited = -payerVaultDeltaWei;
        if (debited === totalFeeWei) {
          notes.push(
            `SponsorRegistry vault debit (${formatEther(debited)} PROS) matches tx fee wei-for-wei.`,
          );
        } else if (debited > totalFeeWei) {
          notes.push(
            `SponsorRegistry vault debit in block ${blockNumber} (${formatEther(debited)} PROS) >= this tx fee (${formatEther(totalFeeWei)} PROS), consistent with block-level aggregate settlement across multiple txs.`,
          );
        } else {
          notes.push(
            `SponsorRegistry vault delta in block ${blockNumber} was ${formatEther(payerVaultDeltaWei)} PROS (may include top-ups or partial settlement cap charged = min(owed, L_prev, L_final)).`,
          );
        }
      }
    }
  } else {
    notes.push(
      `Non-sponsored tx (type=${tx.type}): sender ${sender} paid ${formatEther(totalFeeWei)} PROS gas directly from ordinary balance.`,
    );
    if (senderOrdinaryDeltaWei !== null) {
      const expected = -(totalFeeWei + (statusOk ? valueWei : 0n));
      if (senderOrdinaryDeltaWei === expected) {
        notes.push(
          `Sender ordinary balance delta (${formatEther(senderOrdinaryDeltaWei)} PROS) matches -(fee + value) wei-for-wei.`,
        );
      }
    }
  }

  return {
    txHash,
    explorerUrl: explorerTxUrl(txHash),
    classification,
    txType: tx.type,
    status: statusOk ? "success" : "reverted",
    blockNumber,
    transactionIndex: txIndex,
    sender,
    to,
    payer,
    sponsorApproved,
    sponsorDecisionSource,
    evidenceState: !isSponsored
      ? "confirmed"
      : statusOk
        ? "confirmed"
        : contradictoryEvidence
          ? "contradictory"
          : sponsorApproved === null
            ? "missing"
            : "confirmed",
    evidenceConfidence,
    traceAvailability: evidence.trace.availability,
    evidence: evidenceItems,
    conflicts,
    reasons: [...reasons],
    feeBearer,
    valueWei,
    gasUsed,
    effectiveGasPriceWei,
    blockBaseFeeWei,
    totalFeeWei,
    baseFeeComponentWei,
    priorityFeeComponentWei,
    senderOrdinaryDeltaWei,
    payerVaultDeltaWei,
    quotaReservedWei,
    quotaBeforeWei,
    quotaAfterWei,
    reconciliationNotes: notes,
  };
}

/**
 * Inspects a transaction hash on Pharos Atlantic Testnet and reconciles exact fee attribution
 * using the transaction body, receipt, block base fee, sender ordinary balances (N-1 vs N),
 * and SponsorRegistry vault balances (N-1 vs N). Collects evidence with
 * {@link collectAttributionEvidence} and interprets it with
 * {@link interpretAttributionEvidence}.
 */
export async function attributeTransactionFee(
  client: PublicClient,
  txHash: Hex,
  sponsorRegistry: Address = ATLANTIC_CONTRACTS.sponsorRegistry,
  prePostSnapshot?: PrePostBalanceSnapshot,
  options?: AttributeOptions,
): Promise<FeeAttributionResult> {
  const evidence = await collectAttributionEvidence(client, txHash, {
    ...options,
    sponsorRegistry,
    prePostSnapshot,
  });
  return interpretAttributionEvidence(evidence, options?.adapter);
}
