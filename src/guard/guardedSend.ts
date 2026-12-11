import type { Abi, Address, Hex, PublicClient } from "viem";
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
  preflight: PreflightReport;
  blockedReasons: string[];
  txHash?: Hex;
  receipt?: RawRpcReceipt | null;
  attribution?: FeeAttributionResult;
  receiptError?: string;
}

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
      return {
        broadcasted: false,
        broadcastState: "UNKNOWN",
        status: "unconfirmed",
        preflight,
        blockedReasons: [],
        txHash: localTxHash,
        receipt: null,
        receiptError: `sendRawTransaction failed after signing; tx may already be accepted by the node — check txHash ${localTxHash} on-chain before rebroadcasting with the same nonce: ${msg}`,
      };
    }
  }

  if (!shouldWait) {
    return {
      broadcasted: true,
      broadcastState: "ACCEPTED",
      status: "broadcasted",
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
      preflight,
      blockedReasons: [],
      txHash,
      receipt: null,
      receiptError: err instanceof Error ? err.message : String(err),
    };
  }
  if (!receipt) {
    return {
      broadcasted: true,
      broadcastState: "ACCEPTED",
      status: "unconfirmed",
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
    preflight,
    blockedReasons: [],
    txHash,
    receipt,
    attribution,
    ...(attributionError ? { receiptError: attributionError } : {}),
  };
}
