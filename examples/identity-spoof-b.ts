/**
 * OPTIONAL identity-boundary strengthening experiment (NOT part of the
 * submitted v1.1.0 proof): Account B — which HAS ChallengeSponsor quota —
 * sends a sponsored tx claiming Account A in `payerData`.
 *
 * Expected outcome: ChallengeSponsor keys quota to the *recovered sender*
 * (B), ignoring the payerData claim, so the tx is sponsor-approved, spends
 * B's quota (one reserve, ~0.00033 PROS at the standard sizing), and leaves
 * A's quota untouched. That is strictly stronger evidence than the C-spoof
 * case (C has no quota either way).
 *
 * This SPENDS real (testnet) B quota and requires B's private key, so it is
 * gated: it refuses to run unless CONFIRM_SPEND_B_QUOTA=1 is set and the
 * loaded key derives the known Account B address.
 *
 * Usage (with B's key only in your local .env, never committed):
 *   CONFIRM_SPEND_B_QUOTA=1 ACCOUNT_B_PRIVATE_KEY=0x... npx tsx examples/identity-spoof-b.ts
 *
 * Evidence is written to reports/identity-spoof-b.json (budgets before/after
 * for A and B, tx hash, attribution). Run the key-less prediction first:
 *   npm run preflight -- --sender 0x795F…ceb2b --payer-data 0x000…06b176…a8Bf \
 *     --to 0x8C8b…0983 --data 0xa444f5e9…01 --payer 0xfa21…431B --gas-limit 150000
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { formatEther, getAddress, padHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { guardedSend } from "../src/guard/guardedSend.js";
import { CHALLENGE_SPONSOR_ABI } from "../src/protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  CHALLENGE_PUBLIC_ACCOUNTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
} from "../src/protocol/constants.js";
import { createPharosClient } from "../src/rpc/client.js";

async function readBudget(client: ReturnType<typeof createPharosClient>, addr: Address) {
  return client.readContract({
    address: ATLANTIC_CONTRACTS.challengeSponsor,
    abi: CHALLENGE_SPONSOR_ABI,
    functionName: "remainingBudgetWei",
    args: [addr],
  });
}

async function main() {
  if (process.env.CONFIRM_SPEND_B_QUOTA !== "1") {
    console.error(
      "Refusing to run: this spends Account B quota. Re-run with CONFIRM_SPEND_B_QUOTA=1 and ACCOUNT_B_PRIVATE_KEY set (local .env only).",
    );
    process.exit(2);
  }
  const keyRaw = process.env.ACCOUNT_B_PRIVATE_KEY || process.env.PRIVATE_KEY_B;
  if (!keyRaw) {
    console.error("ACCOUNT_B_PRIVATE_KEY (or PRIVATE_KEY_B) is not set.");
    process.exit(2);
  }
  const key = (keyRaw.startsWith("0x") ? keyRaw : `0x${keyRaw}`) as Hex;
  const accountB = privateKeyToAccount(key);
  if (accountB.address.toLowerCase() !== CHALLENGE_PUBLIC_ACCOUNTS.accountB.toLowerCase()) {
    console.error(
      `Loaded key derives ${accountB.address}, not the known Account B ${CHALLENGE_PUBLIC_ACCOUNTS.accountB}. Aborting.`,
    );
    process.exit(2);
  }

  const client = createPharosClient(process.env.PHAROS_RPC_URL);
  const addrA = CHALLENGE_PUBLIC_ACCOUNTS.accountA;
  const addrB = accountB.address;

  const [aBefore, bBefore, block] = await Promise.all([
    readBudget(client, addrA),
    readBudget(client, addrB),
    client.getBlock({ blockTag: "latest" }),
  ]);
  const baseFee = block.baseFeePerGas ?? 1_000_000_000n;
  let maxFee = (baseFee * 12n) / 10n + 1_000_000_000n;
  if (maxFee > 20_000_000_000n) maxFee = 20_000_000_000n;

  const res = await guardedSend({
    client,
    senderPrivateKey: key,
    tx: {
      chainId: PHAROS_ATLANTIC.chainId,
      nonce: BigInt(await client.getTransactionCount({ address: addrB, blockTag: "pending" })),
      maxPriorityFeePerGas: 0n,
      maxFeePerGas: maxFee,
      gasLimit: 150_000n,
      to: ATLANTIC_CONTRACTS.referenceApp,
      value: 0n,
      data: REFERENCE_APP_CALLDATA.runSuccess,
      accessList: [],
      payer: ATLANTIC_CONTRACTS.challengeSponsor,
      payerData: padHex(getAddress(addrA), { size: 32 }),
    },
  });

  const [aAfter, bAfter] = await Promise.all([readBudget(client, addrA), readBudget(client, addrB)]);
  const evidence = {
    case: "B_SPOOFS_A_IDENTITY (sender=B, payerData=A)",
    txHash: res.txHash ?? null,
    status: res.status,
    classification: res.attribution?.classification ?? null,
    feeBearer: res.attribution?.feeBearer ?? null,
    quotaReservedWei: res.attribution?.quotaReservedWei?.toString() ?? null,
    accountA: { address: addrA, beforeWei: aBefore.toString(), afterWei: aAfter.toString() },
    accountB: { address: addrB, beforeWei: bBefore.toString(), afterWei: bAfter.toString() },
    expected: "A unchanged; B decreased by one reserve (quota keys to recovered sender, not payerData)",
    explorerUrl: res.txHash ? `https://atlantic.pharosscan.xyz/tx/${res.txHash}` : null,
  };
  const out = "reports/identity-spoof-b.json";
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
  console.log(`A quota: ${formatEther(aBefore)} -> ${formatEther(aAfter)} PROS | B quota: ${formatEther(bBefore)} -> ${formatEther(bAfter)} PROS`);
  console.log(`Evidence written to ${out}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
