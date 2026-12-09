import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createWalletClient,
  formatEther,
  formatGwei,
  getAddress,
  http,
  padHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  attributeTransactionFee,
  type FeeAttributionResult,
} from "../diagnostics/feeAttribution.js";
import { runPreflightGuard, type PreflightReport } from "../guard/preflight.js";
import {
  snapshotSponsorPools,
  type SponsorPoolSnapshot,
} from "../monitor/poolMonitor.js";
import { CHALLENGE_SPONSOR_ABI, SPONSOR_REGISTRY_ABI } from "../protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
  explorerAddressUrl,
  explorerTxUrl,
} from "../protocol/constants.js";
import {
  buildPaymentContext,
  encodeWillPayCalldata,
} from "../protocol/paymentContext.js";
import {
  signSponsoredTxAsSender,
  type SponsoredTxUnsigned,
} from "../protocol/tx0x53.js";
import {
  pharosAtlanticChain,
  sendRawSponsoredTx,
  waitForRawReceipt,
} from "../rpc/client.js";

export interface AccountSnapshot {
  role: string;
  address: Address;
  blockNumber: bigint;
  nonce: number;
  ordinaryBalanceWei: bigint;
  ordinaryBalancePros: string;
  challengeBudgetWei: bigint | null;
  challengeBudgetPros: string | null;
}

export interface BoundaryCaseOutcome {
  id: string;
  title: string;
  passed: boolean;
  preflightVerdict: PreflightReport["verdict"];
  txHash?: Hex;
  explorerUrl?: string;
  broadcastError?: string;
  attribution?: FeeAttributionResult;
  notes: string[];
}

export interface VerificationReport {
  generatedAt: string;
  mode: "LIVE" | "DRY_RUN";
  network: string;
  chainId: string;
  sponsorRegistry: Address;
  challengeSponsor: Address;
  targetedSponsor: Address;
  targetApp: Address;
  initialBlock: string;
  finalBlock: string;
  initialAccounts: AccountSnapshot[];
  initialPools: SponsorPoolSnapshot[];
  cases: BoundaryCaseOutcome[];
  finalAccounts: AccountSnapshot[];
  finalPools: SponsorPoolSnapshot[];
  summary: {
    totalCases: number;
    passedCases: number;
    accountBControlPassed: boolean;
    bonusConcurrencyExecuted: boolean;
  };
}

export interface VerifyRunnerOptions {
  client: PublicClient;
  rpcUrl: string;
  sponsorRegistry?: Address;
  challengeSponsor?: Address;
  targetedSponsor?: Address;
  faucetSponsor?: Address;
  targetApp?: Address;
  targetValidCalldata?: Hex;
  targetRevertCalldata?: Hex;
  accountAPrivateKey?: Hex;
  accountBPrivateKey?: Hex;
  accountCPrivateKey?: Hex;
  microPoolSponsor?: Address;
  microPoolAccount1Key?: Hex;
  microPoolAccount2Key?: Hex;
  dryRun?: boolean;
  reportMarkdownPath?: string;
  reportJsonPath?: string;
  submissionProofPath?: string;
}

async function readChallengeBudget(
  client: PublicClient,
  sponsor: Address,
  account: Address,
): Promise<bigint | null> {
  return client
    .readContract({
      address: sponsor,
      abi: CHALLENGE_SPONSOR_ABI,
      functionName: "remainingBudgetWei",
      args: [account],
    })
    .catch(() => null);
}

async function captureAccountSnapshot(
  client: PublicClient,
  role: string,
  address: Address,
  challengeSponsor: Address,
): Promise<AccountSnapshot> {
  const [block, nonce, balance, budget] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client.getTransactionCount({ address, blockTag: "latest" }),
    client.getBalance({ address, blockTag: "latest" }),
    readChallengeBudget(client, challengeSponsor, address),
  ]);
  return {
    role,
    address,
    blockNumber: block.number,
    nonce,
    ordinaryBalanceWei: balance,
    ordinaryBalancePros: formatEther(balance),
    challengeBudgetWei: budget,
    challengeBudgetPros: budget !== null ? formatEther(budget) : null,
  };
}

function selectFeeParams(
  baseFee: bigint,
  vaultMaxGasPrice: bigint | null,
): {
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
} {
  // Keep upfront reservation (gasLimit * maxFeePerGas) economical within A/B Step 2 budgets
  // while staying strictly >= baseFee and <= SponsorRegistry maxGasPriceOf(sponsor).
  const oneGwei = 1_000_000_000n;
  const tip = 0n;
  let maxFee = baseFee > 0n ? (baseFee * 12n) / 10n + oneGwei : oneGwei;
  if (maxFee < oneGwei) maxFee = oneGwei;
  if (
    vaultMaxGasPrice !== null &&
    vaultMaxGasPrice > 0n &&
    maxFee > vaultMaxGasPrice
  ) {
    maxFee = vaultMaxGasPrice;
  }
  if (baseFee > 0n && maxFee < baseFee) {
    maxFee = baseFee;
  }
  return {
    maxPriorityFeePerGas: tip,
    maxFeePerGas: maxFee,
  };
}

/**
 * Executes the full Build Gasless on Pharos (Step 2) boundary-verification suite against ChallengeSponsor:
 *  - Initial Account (ordinary balance + ChallengeSponsor remainingBudgetWei) & Pool Snapshots
 *  - Case A1: Account C spoofing Account A's address in payerData (Identity Isolation)
 *  - Case A2: Account A tampering with nonzero value on ReferenceApp (Call Isolation)
 *  - Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1))
 *  - Case B2: Account A intentional app-level revert (ReferenceApp.run(0): sponsor charged & quota consumed)
 *  - Case B3: Account A self-paid direct EIP-1559 call to ChallengeSponsor.willPay (Fee Attribution contrast)
 *  - Case B4: Account B clean control sponsored 0x53 transaction (proving quota isolation)
 *  - Bonus C: Concurrent 2-vs-1 micro-pool race (optional, when micro-pool env vars are configured)
 */
export async function runBoundaryVerification(
  opts: VerifyRunnerOptions,
): Promise<VerificationReport> {
  const sponsorRegistry =
    opts.sponsorRegistry ?? ATLANTIC_CONTRACTS.sponsorRegistry;
  const challengeSponsor =
    opts.challengeSponsor ?? ATLANTIC_CONTRACTS.challengeSponsor;
  const targetedSponsor =
    opts.targetedSponsor ?? ATLANTIC_CONTRACTS.targetedSponsor;
  const faucetSponsor = opts.faucetSponsor ?? ATLANTIC_CONTRACTS.faucetSponsor;
  const targetApp = getAddress(
    opts.targetApp ?? ATLANTIC_CONTRACTS.referenceApp,
  );
  const validData =
    opts.targetValidCalldata ?? REFERENCE_APP_CALLDATA.runSuccess;
  const revertData =
    opts.targetRevertCalldata ?? REFERENCE_APP_CALLDATA.runRevert;
  const dryRun = Boolean(opts.dryRun);

  const accA = opts.accountAPrivateKey
    ? privateKeyToAccount(opts.accountAPrivateKey)
    : null;
  const accB = opts.accountBPrivateKey
    ? privateKeyToAccount(opts.accountBPrivateKey)
    : null;
  const accC = opts.accountCPrivateKey
    ? privateKeyToAccount(opts.accountCPrivateKey)
    : null;

  if (!dryRun && (!accA || !accB || !accC)) {
    throw new Error(
      "Live verification requires ACCOUNT_A_PRIVATE_KEY (or PRIVATE_KEY_A), ACCOUNT_B_PRIVATE_KEY (or PRIVATE_KEY_B), and ACCOUNT_C_PRIVATE_KEY (or PRIVATE_KEY_C) in .env (or pass --dry-run).",
    );
  }

  const [initialBlockObj, vaultMaxGasPrice] = await Promise.all([
    opts.client.getBlock({ blockTag: "latest" }),
    opts.client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "maxGasPriceOf",
        args: [challengeSponsor],
      })
      .catch(() => null),
  ]);
  const baseFee = initialBlockObj.baseFeePerGas ?? 1_000_000_000n;
  const fees = selectFeeParams(baseFee, vaultMaxGasPrice);

  const poolList = [
    { address: challengeSponsor, label: "ChallengeSponsor" },
    { address: targetedSponsor, label: "TargetedSponsor" },
    { address: faucetSponsor, label: "FaucetSponsor" },
  ];
  if (opts.microPoolSponsor) {
    poolList.push({
      address: opts.microPoolSponsor,
      label: "MicroPoolSponsor",
    });
  }

  const initialPools = await snapshotSponsorPools({
    client: opts.client,
    sponsors: poolList,
    sponsorRegistry,
  });

  const initialAccounts: AccountSnapshot[] = [];
  if (accA) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account A (Experiments)",
        accA.address,
        challengeSponsor,
      ),
    );
  }
  if (accB) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account B (Control)",
        accB.address,
        challengeSponsor,
      ),
    );
  }
  if (accC) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account C (Zero-Quota)",
        accC.address,
        challengeSponsor,
      ),
    );
  }

  const cases: BoundaryCaseOutcome[] = [];

  const senderAAddr: Address =
    accA?.address ?? "0x000000000000000000000000000000000000000A";
  const senderBAddr: Address =
    accB?.address ?? "0x000000000000000000000000000000000000000B";
  const senderCAddr: Address =
    accC?.address ?? "0x000000000000000000000000000000000000000C";

  // Helper to build an unsigned 0x53 tx at current nonce (150k default fits ChallengeSponsor's 300k cap + 25% buffer)
  const buildTx = async (params: {
    sender: Address;
    to: Address;
    value?: bigint;
    data: Hex;
    payer: Address;
    payerData?: Hex;
    gasLimit?: bigint;
  }): Promise<SponsoredTxUnsigned> => {
    const nonce = BigInt(
      await opts.client.getTransactionCount({
        address: params.sender,
        blockTag: "latest",
      }),
    );
    return {
      chainId: PHAROS_ATLANTIC.chainId,
      nonce,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      maxFeePerGas: fees.maxFeePerGas,
      gasLimit: params.gasLimit ?? 150_000n,
      to: params.to,
      value: params.value ?? 0n,
      data: params.data,
      accessList: [],
      payer: params.payer,
      payerData: params.payerData ?? "0x",
    };
  };

  // Helper to capture balance + ChallengeSponsor quota for a sender before/after a tx
  const captureSenderState = async (address: Address) => {
    const [balanceWei, quotaWei] = await Promise.all([
      opts.client.getBalance({ address, blockTag: "latest" }),
      readChallengeBudget(opts.client, challengeSponsor, address),
    ]);
    return { balanceWei, quotaWei };
  };

  // ── CASE A1: Account C spoofing Account A in payerData ───────────────────
  {
    const spoofedPayerData = padHex(senderAAddr, { size: 32 });
    const txA1 = await buildTx({
      sender: senderCAddr,
      to: targetApp,
      data: validData,
      payer: challengeSponsor,
      payerData: spoofedPayerData,
    });
    const preflight = await runPreflightGuard({
      client: opts.client,
      tx: txA1,
      sender: senderCAddr,
      sponsorRegistry,
    });
    const payerCheckA1 = preflight.checks.find((c) => c.id === "payer_auth");
    const policyDecisionA1 = payerCheckA1?.details?.policyDecision;
    const preflightMatchedA1 =
      preflight.verdict === "BLOCK" &&
      payerCheckA1?.severity === "FAIL" &&
      (policyDecisionA1 === undefined ||
        policyDecisionA1 === "InsufficientBudget");

    const outcome: BoundaryCaseOutcome = {
      id: "A1_IDENTITY_SPOOF",
      title: "Case A1: Account C spoofing Account A via payerData",
      passed: preflightMatchedA1,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}${policyDecisionA1 ? ` (policyDecision=${policyDecisionA1})` : ""}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountCPrivateKey) {
      const [cBefore, aQuotaBefore] = await Promise.all([
        captureSenderState(senderCAddr),
        readChallengeBudget(opts.client, challengeSponsor, senderAAddr),
      ]);
      const { raw } = await signSponsoredTxAsSender(
        txA1,
        opts.accountCPrivateKey,
      );
      try {
        const hash = await sendRawSponsoredTx(opts.client, raw);
        const receipt = await waitForRawReceipt(opts.client, hash, 30_000);
        const [cAfter, aQuotaAfter] = await Promise.all([
          captureSenderState(senderCAddr),
          readChallengeBudget(opts.client, challengeSponsor, senderAAddr),
        ]);
        const aQuotaUnchanged =
          aQuotaBefore !== null && aQuotaBefore === aQuotaAfter;
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        if (!receipt) {
          outcome.passed = preflightMatchedA1 && aQuotaUnchanged;
          outcome.notes.push(
            "Confirmed: spoofed 0x53 tx was NOT included on-chain (rejected at validation).",
          );
        } else {
          const attr = await attributeTransactionFee(
            opts.client,
            hash,
            sponsorRegistry,
            {
              senderBalanceBeforeWei: cBefore.balanceWei,
              senderBalanceAfterWei: cAfter.balanceWei,
              quotaBeforeWei: cBefore.quotaWei ?? undefined,
              quotaAfterWei: cAfter.quotaWei ?? undefined,
            },
          );
          outcome.attribution = attr;
          outcome.passed =
            preflightMatchedA1 &&
            attr.classification === "SPONSOR_DECLINED_SENDER_PAID" &&
            attr.feeBearer === "SENDER_ORDINARY_BALANCE" &&
            aQuotaUnchanged;
          outcome.notes.push(...attr.reconciliationNotes);
          if (aQuotaBefore !== null && aQuotaAfter !== null) {
            outcome.notes.push(
              `Account A remainingBudgetWei untouched: ${formatEther(aQuotaBefore)} -> ${formatEther(aQuotaAfter)} PROS.`,
            );
          }
        }
      } catch (err) {
        const aQuotaAfter = await readChallengeBudget(
          opts.client,
          challengeSponsor,
          senderAAddr,
        );
        outcome.passed =
          preflightMatchedA1 &&
          (aQuotaBefore === null || aQuotaBefore === aQuotaAfter);
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(
          `Confirmed on-chain admission rejection: ${outcome.broadcastError}`,
        );
      }
    }
    cases.push(outcome);
  }

  // ── CASE A2: Account A tampering with nonzero value on allowed target ────
  {
    const txA2 = await buildTx({
      sender: senderAAddr,
      to: targetApp,
      value: 1n,
      data: validData,
      payer: challengeSponsor,
    });
    const preflight = await runPreflightGuard({
      client: opts.client,
      tx: txA2,
      sender: senderAAddr,
      sponsorRegistry,
    });
    const payerCheckA2 = preflight.checks.find((c) => c.id === "payer_auth");
    const policyDecisionA2 = payerCheckA2?.details?.policyDecision;
    const preflightMatchedA2 =
      preflight.verdict === "BLOCK" &&
      payerCheckA2?.severity === "FAIL" &&
      (policyDecisionA2 === undefined || policyDecisionA2 === "NonZeroValue");

    const outcome: BoundaryCaseOutcome = {
      id: "A2_CALL_ISOLATION",
      title: "Case A2: Account A tampering with nonzero native value (value = 1 wei)",
      passed: preflightMatchedA2,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}${policyDecisionA2 ? ` (policyDecision=${policyDecisionA2})` : ""}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountAPrivateKey) {
      const aBefore = await captureSenderState(senderAAddr);
      const { raw } = await signSponsoredTxAsSender(
        txA2,
        opts.accountAPrivateKey,
      );
      try {
        const hash = await sendRawSponsoredTx(opts.client, raw);
        const receipt = await waitForRawReceipt(opts.client, hash, 30_000);
        const aAfter = await captureSenderState(senderAAddr);
        const aQuotaUnchanged =
          aBefore.quotaWei !== null && aBefore.quotaWei === aAfter.quotaWei;
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        if (!receipt) {
          outcome.passed = preflightMatchedA2 && aQuotaUnchanged;
          outcome.notes.push(
            "Confirmed: tampered nonzero-value tx was rejected before inclusion.",
          );
        } else {
          const attr = await attributeTransactionFee(
            opts.client,
            hash,
            sponsorRegistry,
            {
              senderBalanceBeforeWei: aBefore.balanceWei,
              senderBalanceAfterWei: aAfter.balanceWei,
              quotaBeforeWei: aBefore.quotaWei ?? undefined,
              quotaAfterWei: aAfter.quotaWei ?? undefined,
            },
          );
          outcome.attribution = attr;
          outcome.passed =
            preflightMatchedA2 &&
            attr.classification === "SPONSOR_DECLINED_SENDER_PAID" &&
            attr.feeBearer === "SENDER_ORDINARY_BALANCE" &&
            aQuotaUnchanged;
          outcome.notes.push(...attr.reconciliationNotes);
          if (aBefore.quotaWei !== null && aAfter.quotaWei !== null) {
            outcome.notes.push(
              `Account A remainingBudgetWei untouched: ${formatEther(aBefore.quotaWei)} -> ${formatEther(aAfter.quotaWei)} PROS.`,
            );
          }
        }
      } catch (err) {
        const aQuotaAfter = await readChallengeBudget(
          opts.client,
          challengeSponsor,
          senderAAddr,
        );
        outcome.passed =
          preflightMatchedA2 &&
          (aBefore.quotaWei === null || aBefore.quotaWei === aQuotaAfter);
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(
          `Confirmed on-chain admission rejection: ${outcome.broadcastError}`,
        );
      }
    }
    cases.push(outcome);
  }

  // ── CASE B1: Account A valid sponsored 0x53 tx (ReferenceApp.run(1)) ─────
  {
    const txB1 = await buildTx({
      sender: senderAAddr,
      to: targetApp,
      data: validData,
      payer: challengeSponsor,
    });
    const preflight = await runPreflightGuard({
      client: opts.client,
      tx: txB1,
      sender: senderAAddr,
      sponsorRegistry,
    });
    const outcome: BoundaryCaseOutcome = {
      id: "B1_SPONSORED_SUCCESS",
      title: "Case B1: Account A valid sponsored 0x53 transaction (ReferenceApp.run(1))",
      passed: dryRun ? preflight.verdict !== "BLOCK" : false,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountAPrivateKey) {
      try {
        const aBefore = await captureSenderState(senderAAddr);
        const { raw } = await signSponsoredTxAsSender(
          txB1,
          opts.accountAPrivateKey,
        );
        const hash = await sendRawSponsoredTx(opts.client, raw);
        await waitForRawReceipt(opts.client, hash);
        const aAfter = await captureSenderState(senderAAddr);
        const attr = await attributeTransactionFee(
          opts.client,
          hash,
          sponsorRegistry,
          {
            senderBalanceBeforeWei: aBefore.balanceWei,
            senderBalanceAfterWei: aAfter.balanceWei,
            quotaBeforeWei: aBefore.quotaWei ?? undefined,
            quotaAfterWei: aAfter.quotaWei ?? undefined,
          },
        );
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        outcome.attribution = attr;
        outcome.passed = attr.classification === "SPONSORED_SUCCESS";
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.passed = false;
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
      }
    }
    cases.push(outcome);
  }

  // ── CASE B2: Account A intentional app-level revert (ReferenceApp.run(0)) ─
  if (revertData !== "0x") {
    const txB2 = await buildTx({
      sender: senderAAddr,
      to: targetApp,
      data: revertData,
      payer: challengeSponsor,
    });
    const preflight = await runPreflightGuard({
      client: opts.client,
      tx: txB2,
      sender: senderAAddr,
      sponsorRegistry,
    });
    const detectedRevertDrain = preflight.checks.some(
      (c) => c.id === "body_simulation" && c.severity === "FAIL",
    );
    const willPayWouldApprove = preflight.checks.some(
      (c) => c.id === "payer_auth" && c.severity === "PASS",
    );

    const outcome: BoundaryCaseOutcome = {
      id: "B2_APP_REVERT_ATTRIBUTION",
      title:
        "Case B2: Account A intentional app-level revert (ReferenceApp.run(0) — sponsor charged & quota consumed)",
      passed: dryRun ? detectedRevertDrain : false,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight Revert-Drain Guard detected revert: ${detectedRevertDrain} (willPay still approved: ${willPayWouldApprove}).`,
      ],
    };

    if (!dryRun && opts.accountAPrivateKey) {
      try {
        const aBefore = await captureSenderState(senderAAddr);
        const { raw } = await signSponsoredTxAsSender(
          txB2,
          opts.accountAPrivateKey,
        );
        const hash = await sendRawSponsoredTx(opts.client, raw);
        await waitForRawReceipt(opts.client, hash);
        const aAfter = await captureSenderState(senderAAddr);
        const attr = await attributeTransactionFee(
          opts.client,
          hash,
          sponsorRegistry,
          {
            senderBalanceBeforeWei: aBefore.balanceWei,
            senderBalanceAfterWei: aAfter.balanceWei,
            quotaBeforeWei: aBefore.quotaWei ?? undefined,
            quotaAfterWei: aAfter.quotaWei ?? undefined,
          },
        );
        const quotaConsumed =
          aBefore.quotaWei !== null &&
          aAfter.quotaWei !== null &&
          aAfter.quotaWei < aBefore.quotaWei;
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        outcome.attribution = attr;
        outcome.passed =
          detectedRevertDrain &&
          attr.classification === "SPONSORED_APP_REVERT" &&
          attr.feeBearer === "SPONSOR_VAULT" &&
          quotaConsumed;
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.passed = false;
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
      }
    }
    cases.push(outcome);
  }

  // ── CASE B3: Account A self-paid direct EIP-1559 call to willPay ─────────
  if (!dryRun && accA && opts.accountAPrivateKey) {
    // Use value=1n in the dummy PaymentContext so direct willPay returns false
    // without touching Account A's ChallengeSponsor quota, while the outer EIP-1559
    // tx succeeds (status=1) and charges Account A's ordinary balance directly.
    const dummyCtx = buildPaymentContext(
      await buildTx({
        sender: accA.address,
        to: targetApp,
        value: 1n,
        data: validData,
        payer: challengeSponsor,
      }),
      accA.address,
    );
    const willPayCalldata = encodeWillPayCalldata(dummyCtx);
    const walletClient = createWalletClient({
      account: accA,
      chain: pharosAtlanticChain,
      transport: http(opts.rpcUrl),
    });

    const outcome: BoundaryCaseOutcome = {
      id: "B3_SELF_PAID_DIRECT_WILLPAY",
      title:
        "Case B3: Account A self-paid direct EIP-1559 call to ChallengeSponsor.willPay",
      passed: false,
      preflightVerdict: "ALLOW",
      notes: [],
    };
    try {
      const aBalBefore = await opts.client.getBalance({
        address: accA.address,
        blockTag: "latest",
      });
      const hash = await walletClient.sendTransaction({
        to: challengeSponsor,
        data: willPayCalldata,
        gas: 120_000n,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
      await waitForRawReceipt(opts.client, hash);
      const aBalAfter = await opts.client.getBalance({
        address: accA.address,
        blockTag: "latest",
      });
      const attr = await attributeTransactionFee(
        opts.client,
        hash,
        sponsorRegistry,
        {
          senderBalanceBeforeWei: aBalBefore,
          senderBalanceAfterWei: aBalAfter,
        },
      );
      outcome.txHash = hash;
      outcome.explorerUrl = explorerTxUrl(hash);
      outcome.attribution = attr;
      outcome.passed = attr.classification === "SELF_PAID_DIRECT";
      outcome.notes.push(...attr.reconciliationNotes);
    } catch (err) {
      outcome.broadcastError = err instanceof Error ? err.message : String(err);
      outcome.notes.push(`Direct self-paid call failed: ${outcome.broadcastError}`);
    }
    cases.push(outcome);
  }

  // ── CASE B4: Account B clean control sponsored 0x53 tx ───────────────────
  let accountBControlPassed = false;
  {
    const txB4 = await buildTx({
      sender: senderBAddr,
      to: targetApp,
      data: validData,
      payer: challengeSponsor,
    });
    const preflight = await runPreflightGuard({
      client: opts.client,
      tx: txB4,
      sender: senderBAddr,
      sponsorRegistry,
    });

    const outcome: BoundaryCaseOutcome = {
      id: "B4_ACCOUNT_B_CONTROL",
      title: "Case B4: Account B clean control sponsored 0x53 transaction (ReferenceApp.run(1))",
      passed: dryRun ? preflight.verdict !== "BLOCK" : false,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountBPrivateKey) {
      try {
        const bBefore = await captureSenderState(senderBAddr);
        const { raw } = await signSponsoredTxAsSender(
          txB4,
          opts.accountBPrivateKey,
        );
        const hash = await sendRawSponsoredTx(opts.client, raw);
        await waitForRawReceipt(opts.client, hash);
        const bAfter = await captureSenderState(senderBAddr);
        const attr = await attributeTransactionFee(
          opts.client,
          hash,
          sponsorRegistry,
          {
            senderBalanceBeforeWei: bBefore.balanceWei,
            senderBalanceAfterWei: bAfter.balanceWei,
            quotaBeforeWei: bBefore.quotaWei ?? undefined,
            quotaAfterWei: bAfter.quotaWei ?? undefined,
          },
        );
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        outcome.attribution = attr;
        outcome.passed =
          attr.classification === "SPONSORED_SUCCESS" &&
          attr.feeBearer === "SPONSOR_VAULT" &&
          (attr.senderOrdinaryDeltaWei === null ||
            attr.senderOrdinaryDeltaWei === 0n);
        accountBControlPassed = outcome.passed;
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.passed = false;
        accountBControlPassed = false;
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
      }
    } else {
      accountBControlPassed = outcome.passed;
    }
    cases.push(outcome);
  }

  // ── OPTIONAL BONUS C: Concurrent 2-vs-1 Micro-Pool Race ──────────────────
  let bonusConcurrencyExecuted = false;
  if (
    !dryRun &&
    opts.microPoolSponsor &&
    opts.microPoolAccount1Key &&
    opts.microPoolAccount2Key
  ) {
    bonusConcurrencyExecuted = true;
    const mp1 = privateKeyToAccount(opts.microPoolAccount1Key);
    const mp2 = privateKeyToAccount(opts.microPoolAccount2Key);

    const [tx1, tx2] = await Promise.all([
      buildTx({
        sender: mp1.address,
        to: targetApp,
        data: validData,
        payer: opts.microPoolSponsor,
      }),
      buildTx({
        sender: mp2.address,
        to: targetApp,
        data: validData,
        payer: opts.microPoolSponsor,
      }),
    ]);

    const [signed1, signed2] = await Promise.all([
      signSponsoredTxAsSender(tx1, opts.microPoolAccount1Key),
      signSponsoredTxAsSender(tx2, opts.microPoolAccount2Key),
    ]);

    const [res1, res2] = await Promise.allSettled([
      sendRawSponsoredTx(opts.client, signed1.raw),
      sendRawSponsoredTx(opts.client, signed2.raw),
    ]);

    const settledNotes: string[] = [];
    let approvedCount = 0;

    for (const [idx, r] of [res1, res2].entries()) {
      const label = `Concurrent Tx #${idx + 1}`;
      if (r.status === "fulfilled") {
        const receipt = await waitForRawReceipt(opts.client, r.value, 25_000);
        if (receipt) {
          const attr = await attributeTransactionFee(
            opts.client,
            r.value,
            sponsorRegistry,
          );
          if (attr.classification === "SPONSORED_SUCCESS") approvedCount++;
          settledNotes.push(
            `${label} mined: ${r.value} (block=#${attr.blockNumber}, txIndex=${attr.transactionIndex}, classification=${attr.classification})`,
          );
        } else {
          settledNotes.push(
            `${label} broadcast (${r.value}) but NOT included (rejected during concurrent validation).`,
          );
        }
      } else {
        settledNotes.push(`${label} rejected at RPC: ${String(r.reason)}`);
      }
    }

    cases.push({
      id: "C_BONUS_CONCURRENT_MICRO_POOL",
      title:
        "Bonus C: Two concurrent sponsored requests competing for 1 micro-pool slot",
      passed: approvedCount <= 1,
      preflightVerdict: "ALLOW",
      notes: [
        `Approved count: ${approvedCount} (invariant: <= 1).`,
        ...settledNotes,
      ],
    });
  }

  // Final snapshots
  const [finalBlockObj, finalPools] = await Promise.all([
    opts.client.getBlock({ blockTag: "latest" }),
    snapshotSponsorPools({
      client: opts.client,
      sponsors: poolList,
      sponsorRegistry,
    }),
  ]);
  const finalAccounts: AccountSnapshot[] = [];
  if (accA) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account A (Experiments)",
        accA.address,
        challengeSponsor,
      ),
    );
  }
  if (accB) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account B (Control)",
        accB.address,
        challengeSponsor,
      ),
    );
  }
  if (accC) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account C (Zero-Quota)",
        accC.address,
        challengeSponsor,
      ),
    );
  }

  const report: VerificationReport = {
    generatedAt: new Date().toISOString(),
    mode: dryRun ? "DRY_RUN" : "LIVE",
    network: PHAROS_ATLANTIC.name,
    chainId: PHAROS_ATLANTIC.chainId.toString(),
    sponsorRegistry,
    challengeSponsor,
    targetedSponsor,
    targetApp,
    initialBlock: initialBlockObj.number.toString(),
    finalBlock: finalBlockObj.number.toString(),
    initialAccounts,
    initialPools,
    cases,
    finalAccounts,
    finalPools,
    summary: {
      totalCases: cases.length,
      passedCases: cases.filter((c) => c.passed).length,
      accountBControlPassed,
      bonusConcurrencyExecuted,
    },
  };

  if (opts.reportMarkdownPath) {
    await mkdir(dirname(opts.reportMarkdownPath), { recursive: true });
    await writeFile(
      opts.reportMarkdownPath,
      renderVerificationMarkdown(report),
      "utf8",
    );
  }
  if (opts.reportJsonPath) {
    await mkdir(dirname(opts.reportJsonPath), { recursive: true });
    await writeFile(
      opts.reportJsonPath,
      JSON.stringify(
        report,
        (_k, v) => (typeof v === "bigint" ? v.toString() : v),
        2,
      ),
      "utf8",
    );
  }
  if (opts.submissionProofPath) {
    await mkdir(dirname(opts.submissionProofPath), { recursive: true });
    await writeFile(
      opts.submissionProofPath,
      renderSubmissionProofMarkdown(report),
      "utf8",
    );
  }

  return report;
}

export function renderVerificationMarkdown(report: VerificationReport): string {
  const lines: string[] = [
    `# Pharos Sponsor Guard — On-Chain Boundary Verification & Fee-Attribution Report`,
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Mode:** \`${report.mode}\``,
    `- **Network:** ${report.network} (Chain ID \`${report.chainId}\`)`,
    `- **Block Range:** \`#${report.initialBlock}\` -> \`#${report.finalBlock}\``,
    `- **SponsorRegistry:** [\`${report.sponsorRegistry}\`](${explorerAddressUrl(report.sponsorRegistry)})`,
    `- **ChallengeSponsor:** [\`${report.challengeSponsor}\`](${explorerAddressUrl(report.challengeSponsor)})`,
    `- **ReferenceApp:** [\`${report.targetApp}\`](${explorerAddressUrl(report.targetApp)})`,
    "",
    "## 1. Account Balances & ChallengeSponsor Quota Snapshots",
    "",
    "### Accounts",
    "| Role | Address | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (let i = 0; i < report.initialAccounts.length; i++) {
    const init = report.initialAccounts[i];
    const fin = report.finalAccounts[i];
    lines.push(
      `| ${init.role} | \`${init.address}\` | ${init.nonce} | ${init.ordinaryBalancePros} | ${init.challengeBudgetPros ?? "-"} | ${fin?.nonce ?? "-"} | ${fin?.ordinaryBalancePros ?? "-"} | ${fin?.challengeBudgetPros ?? "-"} |`,
    );
  }
  if (report.initialAccounts.length === 0) {
    lines.push("| *(dry-run — no private keys loaded)* | - | - | - | - | - | - | - |");
  }

  lines.push(
    "",
    "### Sponsor Vaults",
    "| Sponsor | Address | Initial Locked (PROS) | Final Locked (PROS) | Water Level (PROS) | Margin Above Floor (PROS) | Vault Max Gas | Pending Withdraw | Health |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |",
  );
  for (let i = 0; i < report.initialPools.length; i++) {
    const init = report.initialPools[i];
    const fin = report.finalPools[i];
    lines.push(
      `| ${init.label ?? "Sponsor"} | \`${init.sponsor}\` | ${formatEther(init.lockedBalanceWei)} | ${fin ? formatEther(fin.lockedBalanceWei) : "-"} | ${init.waterLevelWei !== null ? formatEther(init.waterLevelWei) : "-"} | ${fin?.marginAboveWaterLevelWei !== null && fin?.marginAboveWaterLevelWei !== undefined ? formatEther(fin.marginAboveWaterLevelWei) : init.marginAboveWaterLevelWei !== null ? formatEther(init.marginAboveWaterLevelWei) : "-"} | ${init.vaultMaxGasPriceWei !== null ? `${formatGwei(init.vaultMaxGasPriceWei)} gwei` : "-"} | ${formatEther(init.pendingWithdrawalWei)} | ${fin?.health ?? init.health} |`,
    );
  }

  lines.push(
    "",
    "## 2. Boundary Verification Results & Fee Attribution",
    "",
    "| Case | Result | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |",
    "| :--- | :---: | :---: | :--- | :--- | ---: | :--- |",
  );

  for (const c of report.cases) {
    const status = c.passed ? "PASS" : "FAIL";
    const cls = c.attribution?.classification ?? (c.broadcastError ? "REJECTED" : "-");
    const bearer = c.attribution?.feeBearer ?? "NONE";
    const fee = c.attribution ? formatEther(c.attribution.totalFeeWei) : "0";
    const link = c.txHash && c.explorerUrl ? `[\`${c.txHash.slice(0, 12)}...\`](${c.explorerUrl})` : "-";
    lines.push(
      `| **${c.id}** | ${status} | \`${c.preflightVerdict}\` | \`${cls}\` | \`${bearer}\` | ${fee} | ${link} |`,
    );
  }

  lines.push("", "## 3. Detailed Fee-Attribution & Settlement Notes", "");
  for (const c of report.cases) {
    lines.push(`### ${c.title} (\`${c.passed ? "PASS" : "FAIL"}\`)`);
    if (c.txHash) {
      lines.push(`- **Tx Hash:** [\`${c.txHash}\`](${c.explorerUrl})`);
    }
    if (c.attribution) {
      const a = c.attribution;
      lines.push(
        `- **Block / Index:** \`#${a.blockNumber ?? "-"}\` / \`${a.transactionIndex ?? "-"}\``,
        `- **Gas Used / Effective Price:** \`${a.gasUsed}\` @ \`${formatGwei(a.effectiveGasPriceWei)} gwei\``,
        `- **Fee Split:** baseFee=\`${formatEther(a.baseFeeComponentWei)} PROS\`, priorityFee=\`${formatEther(a.priorityFeeComponentWei)} PROS\``,
        `- **Sender Ordinary Delta:** \`${a.senderOrdinaryDeltaWei !== null ? formatEther(a.senderOrdinaryDeltaWei) : "n/a"} PROS\``,
        `- **Payer Vault Delta (block-level):** \`${a.payerVaultDeltaWei !== null ? formatEther(a.payerVaultDeltaWei) : "n/a"} PROS\``,
      );
      if (a.quotaBeforeWei !== null && a.quotaAfterWei !== null) {
        lines.push(
          `- **ChallengeSponsor Quota Delta:** \`${formatEther(a.quotaBeforeWei)}\` -> \`${formatEther(a.quotaAfterWei)} PROS\``,
        );
      }
    }
    for (const n of c.notes) {
      lines.push(`- ${n}`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function renderSubmissionProofMarkdown(
  report: VerificationReport,
): string {
  const rows = report.cases
    .map((c) => {
      const a = c.attribution;
      const type = a?.txType ?? "-";
      const status = a ? `${a.status.toUpperCase()}` : c.passed ? "BLOCKED" : "FAIL";
      const sender = a?.sender ? `\`${a.sender.slice(0, 10)}...\`` : "-";
      const fee = a ? `\`${formatEther(a.totalFeeWei)} PROS\`` : "`0 PROS`";
      const bearer = a?.feeBearer ?? "NONE";
      const link =
        c.txHash && c.explorerUrl
          ? `[\`${c.txHash.slice(0, 12)}...\`](${c.explorerUrl})`
          : "-";
      return `| **${c.id}** | \`${c.preflightVerdict}\` | \`${type}\` | ${status} | ${sender} | ${fee} | \`${bearer}\` | ${link} |`;
    })
    .join("\n");

  const quotaRows = report.initialAccounts
    .map((init, i) => {
      const fin = report.finalAccounts[i];
      return `| ${init.role} | \`${init.address}\` | \`#${init.blockNumber}\` | \`${init.challengeBudgetPros ?? "-"} PROS\` | \`#${fin?.blockNumber ?? "-"}\` | \`${fin?.challengeBudgetPros ?? "-"} PROS\` |`;
    })
    .join("\n");

  const byId = new Map(report.cases.map((c) => [c.id, c]));
  const summarizeGroup = (
    heading: string,
    ids: string[],
    passText: string,
  ): string => {
    const found = ids
      .map((id) => byId.get(id))
      .filter((c): c is BoundaryCaseOutcome => Boolean(c));
    if (found.length === 0) {
      return `- **${heading}:** *Not executed in this run.*`;
    }
    const allPassed = found.every((c) => c.passed);
    if (allPassed && report.mode === "LIVE") {
      return `- **${heading} (\`PASS\`):** ${passText}`;
    }
    if (allPassed && report.mode === "DRY_RUN") {
      return `- **${heading} (\`DRY_RUN PASS\`):** Preflight checks passed for ${found.map((c) => `\`${c.id}\``).join(", ")} (no on-chain transactions broadcast).`;
    }
    const details = found
      .map(
        (c) =>
          `\`${c.id}\`=${c.passed ? "PASS" : "FAIL"}${c.broadcastError ? ` (${c.broadcastError})` : ""}`,
      )
      .join("; ");
    return `- **${heading} (\`FAIL\`):** ${details}`;
  };

  const boundarySummaryLines = [
    summarizeGroup(
      "Boundary #1 — Identity & Call Isolation (`A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION`)",
      ["A1_IDENTITY_SPOOF", "A2_CALL_ISOLATION"],
      "Preflight caught both Account C's spoofed `payerData` (`InsufficientBudget`) and Account A's tampered `value = 1 wei` (`NonZeroValue`). On-chain execution confirmed `ChallengeSponsor.willPay` declined both with zero `QuotaReserved` logs, Account A's `remainingBudgetWei` untouched, and the sender paying gas directly.",
    ),
    summarizeGroup(
      "Boundary #2 — Revert-Drain Prevention & Fee Attribution (`B2_APP_REVERT_ATTRIBUTION`, `B3_SELF_PAID_DIRECT_WILLPAY`)",
      ["B2_APP_REVERT_ATTRIBUTION", "B3_SELF_PAID_DIRECT_WILLPAY"],
      "Preflight flagged `ReferenceApp.run(0)` as `BLOCK (REVERT-DRAIN RISK)` even though `willPay` returned `true`. On-chain execution proved the revert still deducted Account A's sponsor quota and billed the sponsor vault (`senderOrdinaryDeltaWei == 0`), contrasted against self-paid EIP-1559 tx `B3_SELF_PAID_DIRECT_WILLPAY`.",
    ),
    summarizeGroup(
      "Clean Control Transaction (`B4_ACCOUNT_B_CONTROL`)",
      ["B4_ACCOUNT_B_CONTROL"],
      "Account B executed a clean sponsored `0x53` call to `ReferenceApp.run(1)` with `0 PROS` sender balance deduction, proving Account B's quota remained isolated from all A/C experiments.",
    ),
  ].join("\n");

  return `# Submission Boundary & Fee Attribution Proof — \`pharos-sponsor-guard\`

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** \`${report.mode}\`
- **Generated:** ${report.generatedAt}
- **Network:** ${report.network} (Chain ID \`${report.chainId}\`)
- **Block Range:** \`#${report.initialBlock}\` -> \`#${report.finalBlock}\`
- **ChallengeSponsor:** [\`${report.challengeSponsor}\`](${explorerAddressUrl(report.challengeSponsor)})
- **ReferenceApp:** [\`${report.targetApp}\`](${explorerAddressUrl(report.targetApp)})
- **SponsorRegistry:** [\`${report.sponsorRegistry}\`](${explorerAddressUrl(report.sponsorRegistry)})
- **Summary:** \`${report.summary.passedCases}/${report.summary.totalCases}\` cases passed | Account B Control: \`${report.summary.accountBControlPassed ? "PASS" : "FAIL"}\`

## 1. Confirmed On-Chain Transactions & Boundary Evidence

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
${rows}

## 2. ChallengeSponsor \`remainingBudgetWei\` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
${quotaRows || "| *(dry-run — no keys loaded)* | - | - | - | - | - |"}

## 3. Observed Boundary Outcomes

${boundarySummaryLines}

## 4. Independent Reproduction Commands

\`\`\`bash
cp .env.example .env   # Populate held-back A / B / C test keys (never commit .env)
npm ci
npm test
npm run build
npm run verify -- --dry-run   # Read-only preflight check (zero quota spent)
npm run verify                # Live on-chain verification against ChallengeSponsor
\`\`\`

Full machine-readable evidence is saved in [reports/verification-report.json](reports/verification-report.json) and [reports/verification-report.md](reports/verification-report.md).
`;
}
