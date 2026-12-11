/**
 * Minimal composition example — how to use pharos-sponsor-guard
 * as a reusable preflight + send + attribution layer.
 *
 * This is illustrative. Replace the placeholders with real values
 * and never commit private keys.
 */
import { createPublicClient, http, type Hex, type Address } from "viem";
import {
  runPreflightGuard,
  guardedSend,
  attributeTransactionFee,
  type SponsoredTxUnsigned,
} from "../src/index.js";

// ── Config (fill these in) ──────────────────────────────────────────
const RPC_URL = process.env.PHAROS_RPC_URL ?? "https://atlantic.rpc.pharosnetwork.xyz";
const SENDER_PRIVATE_KEY = process.env.SENDER_PK as Hex; // never hard-code
const PAYER = "0xfa219F1493D5ee63cEbC266327E40F0A299D431B" as Address; // ChallengeSponsor
const TARGET = "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983" as Address; // ReferenceApp

async function main() {
  const client = createPublicClient({
    transport: http(RPC_URL),
  });

  // 1. Build an unsigned 0x53 transaction
  const tx: SponsoredTxUnsigned = {
    chainId: 688689n,
    nonce: 0n, // replace with real nonce
    maxPriorityFeePerGas: 1_000_000_000n, // 1 gwei
    maxFeePerGas: 2_200_000_000n,         // 2.2 gwei
    gasLimit: 150_000n,
    to: TARGET,
    value: 0n,
    data: "0xa444f5e90000000000000000000000000000000000000000000000000000000000000001", // run(1)
    accessList: [],
    payer: PAYER,
    payerData: "0x", // or EOA signature / contract-specific data
  };

  // 2. Preflight only (inspect verdict without sending)
  const preflight = await runPreflightGuard({
    client,
    tx,
    sender: "0xYourSenderAddress", // must match the private key below
  });

  console.log("Preflight verdict:", preflight.verdict);
  console.log(
    "Checks:",
    preflight.checks.map((c) => `${c.id}: ${c.severity} — ${c.summary}`),
  );

  if (preflight.verdict === "BLOCK") {
    console.log("Blocked by preflight — not broadcasting");
    return;
  }

  // 3. Guarded send (default-deny: never broadcasts on BLOCK)
  const result = await guardedSend({
    client,
    tx,
    senderPrivateKey: SENDER_PRIVATE_KEY,
    allowWarn: false, // still require clean ALLOW
  });

  if (!result.broadcasted) {
    console.log("Send blocked:", result.blockedReasons);
    return;
  }

  console.log("Broadcasted:", result.txHash);

  // 4. Fee attribution (who actually paid?)
  if (result.txHash) {
    const attribution = await attributeTransactionFee(client, result.txHash);
    console.log("Classification:", attribution.classification);
    console.log("Fee bearer:", attribution.feeBearer);
    console.log("Sender ordinary delta:", attribution.senderOrdinaryDeltaWei?.toString());
    console.log("Quota reserved:", attribution.quotaReservedWei?.toString());
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
