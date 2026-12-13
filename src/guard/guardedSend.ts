import { hexToBigInt, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  attributeTransactionFee,
  type FeeAttributionResult,
} from "../diagnostics/feeAttribution.js";
import { ATLANTIC_CONTRACTS } from "../protocol/constants.js";
import {
  signSponsoredTxAsSender,
  type SponsoredTxUnsigned,
} from "../protocol/tx0x53.js";
import {
  getRawTransactionByHash,
  sendRawSponsoredTx,
  waitForRawReceipt,
  type RawRpcReceipt,
} from "../rpc/client.js";
import { runPreflightGuard, type PreflightReport } from "./preflight.js";

export interface GuardedSendOptions {
  client: PublicClient;
  tx: SponsoredTxUnsigned;
  senderPrivateKey: Hex;
  sponsorRegistry?: Address;
  gasBufferPercent?: number;
  targetAbi?: Abi;
  /** Allow broadcasting when verdict is WARN (still requires vault_eligibility === PASS). Default: false. */
  allowWarn?: boolean;
  /** Wait for on-chain receipt and run fee attribution after broadcast. Default: true. */
  waitForReceipt?: boolean;
  receiptTimeoutMs?: number;
}

export type BroadcastAcceptanceState = "ACCEPTED" | "REJECTED" | "UNKNOWN";

/**
 * Submission — what became of handing the signed transaction to a node:
 * - NOT_SUBMITTED: the guard blocked it; no node ever saw it.
 * - ACCEPTED:      a node returned a hash (or reported it as already known).
 * - REJECTED:      a node answered with an explicit error other than a pool-state conflict.
 * - UNKNOWN:       the send failed without an answer; the node may hold the transaction.
 */
export type SubmissionState = "NOT_SUBMITTED" | "ACCEPTED" | "REJECTED" | "UNKNOWN";

/**
 * Inclusion — whether the transaction is known to have reached a block:
 * - PENDING:      accepted, no receipt yet (known to the node at last check).
 * - INCLUDED:     a receipt exists.
 * - NOT_FOUND:    after a receipt timeout, the node does not know the transaction.
 * - UNKNOWN:      not determined (not waited for, lookup failed, or never accepted).
 * - NOT_APPLICABLE: nothing was submitted for inclusion.
 */
export type InclusionState = "PENDING" | "INCLUDED" | "NOT_FOUND" | "UNKNOWN" | "NOT_APPLICABLE";

/** Execution — what the included transaction did. UNKNOWN until a receipt is observed. */
export type ExecutionState = "SUCCESS" | "REVERTED" | "UNKNOWN" | "NOT_APPLICABLE";

export interface GuardedSendResult {
  broadcasted: boolean;
  status: "blocked" | "broadcasted" | "confirmed" | "unconfirmed";
  /**
   * Node-acceptance state, distinct from receipt confirmation:
   * - ACCEPTED: node returned a hash (or "already known" for our locally computed hash)
   * - REJECTED: never broadcast (preflight BLOCK / vault not PASS / vault unknown)
   * - UNKNOWN: send call errored after signing; the node may have accepted the tx
   */
  broadcastState: BroadcastAcceptanceState;
  /**
   * Submission lifecycle. Refines the legacy `broadcastState`, whose `REJECTED`
   * always meant "never submitted" (`NOT_SUBMITTED` here) and whose `UNKNOWN`
   * covers both `REJECTED` and `UNKNOWN` here.
   */
  submission: SubmissionState;
  /** Inclusion lifecycle; `NOT_FOUND` is an observation about the queried node, not proof of rejection. */
  inclusion: InclusionState;
  /** Execution lifecycle of the included transaction. */
  execution: ExecutionState;
  preflight: PreflightReport;
  blockedReasons: string[];
  txHash?: Hex;
  receipt?: RawRpcReceipt | null;
  attribution?: FeeAttributionResult;
  receiptError?: string;
  attributionError?: string;
}

/**
 * A JSON-RPC error code anywhere on the error chain means a node answered with
 * an error; transport failures (timeouts, HTTP 5xx, dropped connections) carry none.
 */
function isNodeErrorResponse(err: unknown): boolean {
  for (
    let e = err;
    e && typeof e === "object";
    e = (e as { cause?: unknown }).cause
  ) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "number" && code < 0) return true;
  }
  return false;
}

/**
 * Errors that mean another transaction occupies this nonce: the present one
 * may already be mined or may have been replaced, so its acceptance stays UNKNOWN.
 */
const NONCE_OCCUPIED_ERROR = /nonce too low|replacement transaction underpriced|underpriced/i;

/**
 * Runs the 6-stage preflight guard and broadcasts the signed 0x53 transaction ONLY when
 * preflight passes (and SponsorRegistry vault_eligibility is PASS). Never broadcasts on BLOCK.
 */
export async function guardedSend(
  options: GuardedSendOptions,
): Promise<GuardedSendResult> {
  const {
    client,
    tx,
    senderPrivateKey,
    sponsorRegistry = ATLANTIC_CONTRACTS.sponsorRegistry,
    gasBufferPercent,
    targetAbi,
    allowWarn = false,
    waitForReceipt: shouldWait = true,
    receiptTimeoutMs = 45_000,
  } = options;

  const sender = privateKeyToAccount(senderPrivateKey).address;
  const preflight = await runPreflightGuard({
    client,
    tx,
    sender,
    sponsorRegistry,
    gasBufferPercent,
    targetAbi,
  });

  const vaultCheck = preflight.checks.find((c) => c.id === "vault_eligibility");
  // Default-deny also when vault eligibility is *unknown* (check missing):
  // covered by vaultNotPass since undefined severity !== "PASS" is handled
  // explicitly below rather than relying on that comparison alone.
  const vaultUnknown = !vaultCheck;
  const vaultNotPass = vaultUnknown || vaultCheck.severity !== "PASS";
  const verdictBlocked =
    preflight.verdict === "BLOCK" ||
    (!allowWarn && preflight.verdict !== "ALLOW");

  if (verdictBlocked || vaultNotPass) {
    const blockedReasons = preflight.checks
      .filter(
        (c) =>
          c.severity === "FAIL" ||
          (!allowWarn && c.severity === "WARN") ||
          (c.id === "vault_eligibility" && c.severity !== "PASS"),
      )
      .map((c) => `${c.id}: ${c.summary}`);
    if (vaultUnknown) {
      blockedReasons.push(
        "vault_eligibility: check missing (unknown) — default-deny, not broadcasting",
      );
    }
    return {
      broadcasted: false,
      broadcastState: "REJECTED",
      status: "blocked",
      submission: "NOT_SUBMITTED",
      inclusion: "NOT_APPLICABLE",
      execution: "NOT_APPLICABLE",
      preflight,
      blockedReasons,
    };
  }

  const { raw, txHash: localTxHash } = await signSponsoredTxAsSender(
    tx,
    senderPrivateKey,
  );
  let txHash: Hex;
  try {
    txHash = await sendRawSponsoredTx(client, raw);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/already known/i.test(msg)) {
      // Node already has this exact tx (e.g. a prior attempt whose response
      // was lost). The deterministic local hash is the known hash; proceed
      // to receipt polling instead of treating it as a fresh failure.
      txHash = localTxHash;
    } else {
      // The node may have accepted the tx before the connection failed, so
      // the locally computed hash (deterministic for a typed tx) is preserved.
      // broadcastState=UNKNOWN because acceptance is unconfirmed — callers
      // must check this hash on-chain before any rebroadcast same nonce.
      // A node that answered with an error rejected the transaction — unless
      // the error says the nonce is occupied, which leaves acceptance unknown.
      const rejected =
        isNodeErrorResponse(err) && !NONCE_OCCUPIED_ERROR.test(msg);
      return {
        broadcasted: false,
        broadcastState: "UNKNOWN",
        status: "unconfirmed",
        submission: rejected ? "REJECTED" : "UNKNOWN",
        inclusion: rejected ? "NOT_APPLICABLE" : "UNKNOWN",
        execution: rejected ? "NOT_APPLICABLE" : "UNKNOWN",
        preflight,
        blockedReasons: [],
        txHash: localTxHash,
        receipt: null,
        receiptError: rejected
          ? `sendRawTransaction was rejected by the node: ${msg}. Locally computed txHash ${localTxHash} is preserved — check it on-chain before rebroadcasting with the same nonce.`
          : `sendRawTransaction failed after signing; tx may already be accepted by the node — check txHash ${localTxHash} on-chain before rebroadcasting with the same nonce: ${msg}`,
      };
    }
  }

  if (!shouldWait) {
    return {
      broadcasted: true,
      broadcastState: "ACCEPTED",
      status: "broadcasted",
      submission: "ACCEPTED",
      inclusion: "PENDING",
      execution: "UNKNOWN",
      preflight,
      blockedReasons: [],
      txHash,
    };
  }

  let receipt: RawRpcReceipt | null;
  try {
    receipt = await waitForRawReceipt(client, txHash, receiptTimeoutMs);
  } catch (err) {
    return {
      broadcasted: true,
      broadcastState: "ACCEPTED",
      status: "unconfirmed",
      submission: "ACCEPTED",
      inclusion: "UNKNOWN",
      execution: "UNKNOWN",
      preflight,
      blockedReasons: [],
      txHash,
      receipt: null,
      receiptError: err instanceof Error ? err.message : String(err),
    };
  }
  if (!receipt) {
    // "Still pending" and "this node does not know the transaction" are
    // different observations; a failed lookup leaves the state unknown.
    const known = await getRawTransactionByHash(client, txHash).then(
      (tx) => tx !== null,
      () => undefined,
    );
    return {
      broadcasted: true,
      broadcastState: "ACCEPTED",
      status: "unconfirmed",
      submission: "ACCEPTED",
      inclusion: known === undefined ? "UNKNOWN" : known ? "PENDING" : "NOT_FOUND",
      execution: "UNKNOWN",
      preflight,
      blockedReasons: [],
      txHash,
      receipt: null,
      receiptError: `Timed out waiting for receipt after ${receiptTimeoutMs}ms`,
    };
  }

  // Receipt is confirmed on-chain; an attribution failure afterwards must
  // not downgrade the result or lose the receipt (item 3).
  let attribution: FeeAttributionResult | undefined;
  let attributionError: string | undefined;
  try {
    attribution = await attributeTransactionFee(
      client,
      txHash,
      sponsorRegistry,
    );
  } catch (err) {
    attributionError = `Attribution failed after receipt confirmation (tx is mined; fee attribution unavailable): ${err instanceof Error ? err.message : String(err)}`;
  }
  return {
    broadcasted: true,
    broadcastState: "ACCEPTED",
    status: "confirmed",
    submission: "ACCEPTED",
    inclusion: "INCLUDED",
    execution: hexToBigInt(receipt.status) === 1n ? "SUCCESS" : "REVERTED",
    preflight,
    blockedReasons: [],
    txHash,
    receipt,
    attribution,
    ...(attributionError ? { receiptError: attributionError, attributionError } : {}),
  };
}
