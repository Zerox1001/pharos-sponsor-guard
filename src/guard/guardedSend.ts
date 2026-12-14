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
  InProcessNonceCoordinator,
  NonceReservationError,
  getRawTransactionByHash,
  sendRawSponsoredTx,
  waitForRawReceipt,
  type NonceCoordinator,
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
  /**
   * Optional nonce coordinator (e.g. a shared `PendingNonceManager`,
   * `InProcessNonceCoordinator`, or external distributed coordinator for
   * multi-process relayers).
   *
   * When omitted, `guardedSend` uses a default per-client in-process coordinator
   * plus a process-wide in-flight `(chainId, sender, nonce)` lock so concurrent
   * calls for the same sender and nonce cannot race. `tx.nonce` is NEVER mutated.
   */
  nonceCoordinator?: NonceCoordinator;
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
   * @deprecated Legacy compatibility field — prefer the authoritative lifecycle
   * fields `submission`, `inclusion`, and `execution` below.
   *
   * Preserved for pre-v1.1.9 caller compatibility:
   * - `ACCEPTED`: node accepted the transaction (`submission === "ACCEPTED"`).
   * - `REJECTED`: preflight blocked before signing (`submission === "NOT_SUBMITTED"`).
   * - `UNKNOWN`: `eth_sendRawTransaction` threw after signing — includes BOTH
   *   transport failures (`submission === "UNKNOWN"`) AND explicit post-sign node
   *   rejections (`submission === "REJECTED"`). Callers checking whether a retry
   *   is safe MUST inspect `submission` (authoritative), not `broadcastState`.
   */
  broadcastState: BroadcastAcceptanceState;
  /**
   * **Authoritative** submission lifecycle (supersedes legacy `broadcastState`):
   * - `NOT_SUBMITTED`: blocked by preflight before signing/broadcast.
   * - `ACCEPTED`: node accepted the transaction (or reported `already known`).
   * - `REJECTED`: node returned an explicit non-nonce-collision JSON-RPC error.
   * - `UNKNOWN`: transport error or nonce-occupied error; acceptance is unknown.
   */
  submission: SubmissionState;
  /** **Authoritative** inclusion lifecycle; `NOT_FOUND` is an observation about the queried node, not proof of rejection. */
  inclusion: InclusionState;
  /** **Authoritative** execution lifecycle of the included transaction. */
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

const defaultClientCoordinators = new WeakMap<
  PublicClient,
  InProcessNonceCoordinator
>();
const inProcessInflightSlots = new Set<string>();

/**
 * Returns the default in-process {@link InProcessNonceCoordinator} associated
 * with `client` (creating one if none exists yet).
 *
 * Callers using `guardedSend` without an explicit `nonceCoordinator` can use
 * this handle to inspect or recover an `UNKNOWN` slot after confirming on-chain
 * that `result.txHash` was not included:
 *
 * ```ts
 * const coord = getDefaultNonceCoordinator(client);
 * // After verifying result.txHash is not on-chain:
 * coord.release(sender, tx.nonce);
 * ```
 */
export function getDefaultNonceCoordinator(
  client: PublicClient,
): InProcessNonceCoordinator {
  let coord = defaultClientCoordinators.get(client);
  if (!coord) {
    coord = new InProcessNonceCoordinator();
    defaultClientCoordinators.set(client, coord);
  }
  return coord;
}

/**
 * Convenience helper to release a nonce slot on `client`'s default in-process
 * coordinator (for example after confirming an `UNKNOWN` send was not included).
 */
export function releaseDefaultNonceReservation(
  client: PublicClient,
  sender: Address,
  nonce: bigint,
): void {
  getDefaultNonceCoordinator(client).release(sender, nonce);
}

/**
 * Runs the 6-stage preflight guard and broadcasts the signed 0x53 transaction ONLY when
 * preflight passes (and SponsorRegistry vault_eligibility is PASS). Never broadcasts on BLOCK.
 *
 * Nonce safety (in-process): reserves `(sender, tx.nonce)` before preflight/broadcast
 * without ever mutating `tx.nonce`. Releases the slot on blocked preflight or explicit
 * node rejection (`submission === "REJECTED"`). Keeps the slot reserved on `ACCEPTED`
 * and `UNKNOWN` outcomes to prevent unsafe automatic rebroadcast on the same nonce.
 * Use {@link getDefaultNonceCoordinator} or {@link releaseDefaultNonceReservation} to
 * recover an `UNKNOWN` slot on the default coordinator after verifying non-inclusion.
 * Multi-process relayers must supply an external `nonceCoordinator`.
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
    nonceCoordinator,
  } = options;

  const sender = privateKeyToAccount(senderPrivateKey).address;
  const coordinator =
    nonceCoordinator ?? getDefaultNonceCoordinator(client);
  const reservation = coordinator.tryReserve(sender, tx.nonce);
  if (!reservation.reserved) {
    throw new NonceReservationError(
      sender,
      tx.nonce,
      reservation.state ?? "IN_FLIGHT",
      reservation.txHash,
      reservation.reason,
    );
  }

  const inflightKey = `${tx.chainId.toString()}:${sender.toLowerCase()}:${tx.nonce.toString()}`;
  if (inProcessInflightSlots.has(inflightKey)) {
    coordinator.release(sender, tx.nonce);
    throw new NonceReservationError(
      sender,
      tx.nonce,
      "IN_FLIGHT",
      undefined,
      "another guardedSend call is currently in-flight for this (chainId, sender, nonce) in this process",
    );
  }
  inProcessInflightSlots.add(inflightKey);

  // Only set true once the transaction is ACCEPTED or left in UNKNOWN state.
  // Preflight blocks, preflight throws, and explicit node REJECTED outcomes
  // leave keepSlot=false so `finally` releases the reservation cleanly.
  let keepSlot = false;
  try {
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
    // Advisory sender_decline_gas WARN alone must not block an otherwise valid
    // sponsor-approved transaction (gasless senders may hold 0 ordinary gas).
    const blockingWarnExists = preflight.checks.some(
      (c) => c.severity === "WARN" && c.id !== "sender_decline_gas",
    );
    const verdictBlocked =
      preflight.verdict === "BLOCK" ||
      (!allowWarn && preflight.verdict === "WARN" && blockingWarnExists);

    if (verdictBlocked || vaultNotPass) {
      const blockedReasons = preflight.checks
        .filter(
          (c) =>
            c.severity === "FAIL" ||
            (!allowWarn &&
              c.severity === "WARN" &&
              c.id !== "sender_decline_gas") ||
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
        // Legacy broadcastState=UNKNOWN is kept for compatibility; authoritative
        // `submission` distinguishes explicit node REJECTED from UNKNOWN.
        const rejected =
          isNodeErrorResponse(err) && !NONCE_OCCUPIED_ERROR.test(msg);
        if (!rejected) {
          // Do NOT release the nonce reservation on UNKNOWN outcome — caller
          // must verify localTxHash on-chain before releasing or rebroadcasting.
          coordinator.mark(sender, tx.nonce, "UNKNOWN", localTxHash);
          keepSlot = true;
        }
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

    // Accepted by node (or already known): lock slot as COMMITTED so a second
    // guardedSend cannot reuse the same nonce.
    coordinator.mark(sender, tx.nonce, "COMMITTED", txHash);
    keepSlot = true;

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
        (found) => found !== null,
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
  } finally {
    inProcessInflightSlots.delete(inflightKey);
    if (!keepSlot) {
      coordinator.release(sender, tx.nonce);
    }
  }
}
