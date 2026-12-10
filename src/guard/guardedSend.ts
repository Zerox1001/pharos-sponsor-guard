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

  const { raw } = await signSponsoredTxAsSender(tx, senderPrivateKey);
  const txHash = await sendRawSponsoredTx(client, raw);

  if (!shouldWait) {
    return {
      broadcasted: true,
      status: "broadcasted",
      preflight,
      blockedReasons: [],
      txHash,
    };
  }

  try {
    const receipt = await waitForRawReceipt(client, txHash, receiptTimeoutMs);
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
    const attribution = await attributeTransactionFee(
      client,
      txHash,
      sponsorRegistry,
    );
    return {
      broadcasted: true,
      status: "confirmed",
      preflight,
      blockedReasons: [],
      txHash,
      receipt,
      attribution,
    };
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
}
