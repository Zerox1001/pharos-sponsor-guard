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

export interface GuardedSendResult {
  broadcasted: boolean;
  status: "blocked" | "broadcasted" | "confirmed" | "unconfirmed";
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
  const vaultNotPass = Boolean(vaultCheck && vaultCheck.severity !== "PASS");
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
    return {
      broadcasted: false,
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
    // The node may have accepted the tx before the connection failed, so the
    // locally computed hash (deterministic for a typed tx) is preserved.
    // broadcasted=false because acceptance is unconfirmed — callers must
    // check this hash on-chain before any rebroadcast with the same nonce.
    return {
      broadcasted: false,
      status: "unconfirmed",
      preflight,
      blockedReasons: [],
      txHash: localTxHash,
      receipt: null,
      receiptError: `sendRawTransaction failed after signing; tx may already be accepted by the node — check txHash ${localTxHash} on-chain before rebroadcasting with the same nonce: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!shouldWait) {
    return {
      broadcasted: true,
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
    status: "confirmed",
    preflight,
    blockedReasons: [],
    txHash,
    receipt,
    attribution,
    ...(attributionError ? { receiptError: attributionError } : {}),
  };
}
