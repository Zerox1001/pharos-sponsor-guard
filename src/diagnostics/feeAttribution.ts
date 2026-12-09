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
  SPONSORED_TX_TYPE_HEX,
  explorerTxUrl,
} from "../protocol/constants.js";
import {
  getRawTransactionByHash,
  getRawTransactionReceipt,
} from "../rpc/client.js";

export type FeeClassification =
  | "SPONSORED_SUCCESS"
  | "SPONSORED_APP_REVERT"
  | "SPONSOR_DECLINED_SENDER_PAID"
  | "SPONSORED_UNRESOLVED"
  | "SELF_PAID_DIRECT"
  | "REJECTED_NOT_INCLUDED";

export interface PrePostBalanceSnapshot {
  senderBalanceBeforeWei?: bigint;
  senderBalanceAfterWei?: bigint;
  quotaBeforeWei?: bigint;
  quotaAfterWei?: bigint;
  blockBefore?: bigint;
  blockAfter?: bigint;
}

export interface FeeAttributionResult {
  txHash: Hex;
  explorerUrl: string;
  classification: FeeClassification;
  txType: Hex | null;
  status: "success" | "reverted" | "not_included";
  blockNumber: bigint | null;
  transactionIndex: number | null;
  sender: Address | null;
  to: Address | null;
  payer: Address | null;
  sponsorApproved: boolean | null;
  feeBearer: "SPONSOR_VAULT" | "SENDER_ORDINARY_BALANCE" | "UNRESOLVED" | "NONE";
  valueWei: bigint;
  gasUsed: bigint;
  effectiveGasPriceWei: bigint;
  blockBaseFeeWei: bigint;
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

/**
 * Inspects a transaction hash on Pharos Atlantic Testnet and reconciles exact fee attribution
 * using the transaction body, receipt, block base fee, sender ordinary balances (N-1 vs N),
 * and SponsorRegistry vault balances (N-1 vs N).
 */
export async function attributeTransactionFee(
  client: PublicClient,
  txHash: Hex,
  sponsorRegistry: Address = ATLANTIC_CONTRACTS.sponsorRegistry,
  prePostSnapshot?: PrePostBalanceSnapshot,
): Promise<FeeAttributionResult> {
  const [rawTx, receipt] = await Promise.all([
    getRawTransactionByHash(client, txHash),
    getRawTransactionReceipt(client, txHash),
  ]);

  if (!rawTx || !receipt) {
    return {
      txHash,
      explorerUrl: explorerTxUrl(txHash),
      classification: "REJECTED_NOT_INCLUDED",
      txType: rawTx?.type ?? null,
      status: "not_included",
      blockNumber: null,
      transactionIndex: null,
      sender: rawTx?.from ? getAddress(rawTx.from) : null,
      to: rawTx?.to ? getAddress(rawTx.to) : null,
      payer: rawTx?.payer ? getAddress(rawTx.payer) : null,
      sponsorApproved: false,
      feeBearer: "NONE",
      valueWei: rawTx?.value ? hexToBigInt(rawTx.value) : 0n,
      gasUsed: 0n,
      effectiveGasPriceWei: 0n,
      blockBaseFeeWei: 0n,
      totalFeeWei: 0n,
      baseFeeComponentWei: 0n,
      priorityFeeComponentWei: 0n,
      senderOrdinaryDeltaWei: null,
      payerVaultDeltaWei: null,
      quotaReservedWei: null,
      quotaBeforeWei: prePostSnapshot?.quotaBeforeWei ?? null,
      quotaAfterWei: prePostSnapshot?.quotaAfterWei ?? null,
      reconciliationNotes: [
        "Transaction was not included on-chain (rejected at admission/validation); zero fee charged and zero nonce increment.",
      ],
    };
  }

  const blockNumber = hexToBigInt(receipt.blockNumber);
  const prevBlock = blockNumber > 0n ? blockNumber - 1n : 0n;
  const txIndex = Number(hexToBigInt(receipt.transactionIndex));
  const statusOk = hexToBigInt(receipt.status) === 1n;
  const isSponsored =
    rawTx.type.toLowerCase() === SPONSORED_TX_TYPE_HEX.toLowerCase();

  const sender = getAddress(rawTx.from);
  const to = rawTx.to ? getAddress(rawTx.to) : null;
  const payer = rawTx.payer ? getAddress(rawTx.payer) : null;
  const valueWei = hexToBigInt(rawTx.value);
  const gasUsed = hexToBigInt(receipt.gasUsed);
  const effectiveGasPriceWei = hexToBigInt(receipt.effectiveGasPrice);
  const totalFeeWei = gasUsed * effectiveGasPriceWei;

  const block = await client.getBlock({ blockNumber });
  const blockBaseFeeWei = block.baseFeePerGas ?? 0n;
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

  // Query N-1 vs N balances (falling back to pre/post snapshot when historical state is pruned)
  const [senderPrev, senderCurr] = await Promise.all([
    client.getBalance({ address: sender, blockNumber: prevBlock }).catch(() => null),
    client.getBalance({ address: sender, blockNumber }).catch(() => null),
  ]);
  let senderOrdinaryDeltaWei: bigint | null =
    senderPrev !== null && senderCurr !== null ? senderCurr - senderPrev : null;
  if (
    senderOrdinaryDeltaWei === null &&
    prePostSnapshot?.senderBalanceBeforeWei !== undefined &&
    prePostSnapshot?.senderBalanceAfterWei !== undefined
  ) {
    senderOrdinaryDeltaWei =
      prePostSnapshot.senderBalanceAfterWei -
      prePostSnapshot.senderBalanceBeforeWei;
  }

  // Decode QuotaReserved log emitted by payer (persists on-chain even when target body reverts!)
  let quotaReservedWei: bigint | null = null;
  let hasPayerApprovalLog = false;
  if (isSponsored && payer && receipt.logs.length > 0) {
    for (const log of receipt.logs) {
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
          hasPayerApprovalLog = true;
          quotaReservedWei = decoded.args.reservedWei;
        }
      } catch {
        // Ignore non-QuotaReserved logs
      }
    }
  }

  let payerVaultDeltaWei: bigint | null = null;
  if (isSponsored && payer) {
    const [vaultPrev, vaultCurr] = await Promise.all([
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "lockedBalanceOf",
          args: [payer],
          blockNumber: prevBlock,
        })
        .catch(() => null),
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "lockedBalanceOf",
          args: [payer],
          blockNumber,
        })
        .catch(() => null),
    ]);
    if (vaultPrev !== null && vaultCurr !== null) {
      payerVaultDeltaWei = vaultCurr - vaultPrev;
    }
  }

  const quotaBeforeWei = prePostSnapshot?.quotaBeforeWei ?? null;
  const quotaAfterWei = prePostSnapshot?.quotaAfterWei ?? null;
  const quotaDecreased =
    quotaBeforeWei !== null &&
    quotaAfterWei !== null &&
    quotaAfterWei < quotaBeforeWei;
  const quotaUnchanged =
    quotaBeforeWei !== null &&
    quotaAfterWei !== null &&
    quotaAfterWei === quotaBeforeWei;

  // Distinguish SPONSORED_APP_REVERT (willPay returned true; sponsor paid gas)
  // from SPONSOR_DECLINED_SENDER_PAID (willPay returned false; included with status=0, sender paid gas!)
  // When historical state is pruned and no logs/snapshots exist, report SPONSORED_UNRESOLVED rather than guessing.
  let sponsorApproved: boolean | null = null;
  if (isSponsored) {
    if (statusOk) {
      sponsorApproved = true;
    } else if (hasPayerApprovalLog || quotaDecreased) {
      sponsorApproved = true;
    } else if (
      (senderOrdinaryDeltaWei !== null &&
        totalFeeWei > 0n &&
        senderOrdinaryDeltaWei === -totalFeeWei) ||
      (quotaUnchanged && !hasPayerApprovalLog) ||
      (payerVaultDeltaWei === 0n && totalFeeWei > 0n && !hasPayerApprovalLog)
    ) {
      sponsorApproved = false;
    } else if (
      senderOrdinaryDeltaWei !== null &&
      senderOrdinaryDeltaWei === 0n &&
      totalFeeWei > 0n
    ) {
      sponsorApproved = true;
    }
  }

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
    classification === "SPONSORED_SUCCESS" ||
    classification === "SPONSORED_APP_REVERT"
      ? "SPONSOR_VAULT"
      : classification === "SPONSORED_UNRESOLVED"
        ? "UNRESOLVED"
        : "SENDER_ORDINARY_BALANCE";

  const notes: string[] = [];
  if (isSponsored) {
    if (classification === "SPONSORED_UNRESOLVED") {
      notes.push(
        `Type 0x53 tx reverted (status=0, fee=${formatEther(totalFeeWei)} PROS = ${gasUsed} gas @ ${formatGwei(effectiveGasPriceWei)} gwei), but fee bearer is UNRESOLVED: no payer approval log was emitted and historical N-1/N balances were unavailable (pass prePostSnapshot or use an archive RPC to distinguish sponsor-billed revert from execution-time decline).`,
      );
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
      `Non-sponsored tx (type=${rawTx.type}): sender ${sender} paid ${formatEther(totalFeeWei)} PROS gas directly from ordinary balance.`,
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
    txType: rawTx.type,
    status: statusOk ? "success" : "reverted",
    blockNumber,
    transactionIndex: txIndex,
    sender,
    to,
    payer,
    sponsorApproved,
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
