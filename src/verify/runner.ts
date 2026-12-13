import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  createWalletClient,
  formatEther,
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
  CHALLENGE_PUBLIC_ACCOUNTS,
  PHAROS_ATLANTIC,
  REFERENCE_APP_CALLDATA,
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
  resolvePendingNonce,
  sendRawSponsoredTx,
  waitForRawReceipt,
} from "../rpc/client.js";
import {
  checkAssertion,
  countByStatus,
  evaluateVerificationStatus,
  stateAssertion,
  type VerificationAssertion,
  type VerificationStatus,
} from "./assertions.js";
import { resolveBlock, type BlockRef } from "./evidence.js";
import { assertOutputsAreNotProtected } from "./outputs.js";
import {
  renderSubmissionProofMarkdown,
  renderVerificationMarkdown,
} from "./report.js";

export { renderSubmissionProofMarkdown, renderVerificationMarkdown };

export interface AccountSnapshot {
  role: string;
  address: Address;
  blockNumber: bigint;
  /** Hash of `blockNumber`; every field of the snapshot was read at this block. */
  blockHash?: Hex | null;
  nonce: number;
  ordinaryBalanceWei: bigint;
  ordinaryBalancePros: string;
  challengeBudgetWei: bigint | null;
  challengeBudgetPros: string | null;
}

export interface BoundaryCaseOutcome {
  id: string;
  title: string;
  /** True only when `status === "PASS"`; kept for compatibility. */
  passed: boolean;
  /**
   * Assertion-derived status (v1.1.9): PASS all mandatory assertions hold,
   * FAIL one is contradicted, INCONCLUSIVE required evidence is unavailable,
   * NOT_EXECUTED the on-chain step was not performed in this mode.
   */
  status?: VerificationStatus;
  /** Independently evaluated assertions behind `status`. */
  assertions?: VerificationAssertion[];
  preflightVerdict: PreflightReport["verdict"];
  txHash?: Hex;
  explorerUrl?: string;
  broadcastError?: string;
  attribution?: FeeAttributionResult;
  notes: string[];
}

export interface VerificationReport {
  generatedAt: string;
  producedByCommit?: string;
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
    /** v1.1.9: how many cases ended in each verification status. */
    statusCounts?: Record<VerificationStatus, number>;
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
  blockNumber?: bigint,
): Promise<bigint | null> {
  return client
    .readContract({
      address: sponsor,
      abi: CHALLENGE_SPONSOR_ABI,
      functionName: "remainingBudgetWei",
      args: [account],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    })
    .catch(() => null);
}

/**
 * Captures one account snapshot with every field read at the same explicit
 * block (the given one, or the chain tip resolved once). Several independent
 * `latest` reads are not guaranteed to share a chain state.
 */
async function captureAccountSnapshot(
  client: PublicClient,
  role: string,
  address: Address,
  challengeSponsor: Address,
  block?: BlockRef,
): Promise<AccountSnapshot> {
  const ref = block ?? (await resolveBlock(client, "latest"));
  const [nonce, balance, budget] = await Promise.all([
    client.getTransactionCount({ address, blockNumber: ref.number }),
    client.getBalance({ address, blockNumber: ref.number }),
    readChallengeBudget(client, challengeSponsor, address, ref.number),
  ]);
  return {
    role,
    address,
    blockNumber: ref.number,
    blockHash: ref.blockHash,
    nonce,
    ordinaryBalanceWei: balance,
    ordinaryBalancePros: formatEther(balance),
    challengeBudgetWei: budget,
    challengeBudgetPros: budget !== null ? formatEther(budget) : null,
  };
}

/** The on-chain step was intentionally not performed in this mode (optional: it does not decide the status). */
const notExecutedOnChain: VerificationAssertion = stateAssertion(
  "onchain_outcome",
  "On-chain outcome",
  "NOT_EXECUTED",
  "no transaction is broadcast in this mode",
  false,
);

/**
 * Closes a case from independently evaluated assertions: `status` is derived,
 * never assigned by hand, and `passed` is true only for PASS.
 */
function conclude(
  outcome: BoundaryCaseOutcome,
  assertions: VerificationAssertion[],
): void {
  outcome.assertions = assertions;
  outcome.status = evaluateVerificationStatus(assertions);
  outcome.passed = outcome.status === "PASS";
}

/** The on-chain step could not be observed (transport error, timeout): never a PASS and never a claim about the chain. */
const inconclusiveOnChain = (note: string): VerificationAssertion =>
  stateAssertion("onchain_outcome", "On-chain outcome observed", "INCONCLUSIVE", note, true);

/**
 * Reports which code produced a proof: explicit PROOF_COMMIT override wins;
 * otherwise falls back to `v<package.json version>` (layout-agnostic for both
 * src/ via tsx and dist/ builds, which are both two levels below the root).
 */
function detectProducedByCommit(): string | undefined {
  if (process.env.PROOF_COMMIT) return process.env.PROOF_COMMIT;
  try {
    const raw = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as { version?: string };
    return pkg.version ? `v${pkg.version}` : undefined;
  } catch {
    return undefined;
  }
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
  if (vaultMaxGasPrice !== null && vaultMaxGasPrice > 0n) {
    // Cap wins over the baseFee floor: when cap < baseFee sponsorship is
    // impossible this block; signing above the cap would only be rejected
    // pre-inclusion (L4 — previously the floor re-raised maxFee above the cap).
    if (maxFee > vaultMaxGasPrice) {
      maxFee = vaultMaxGasPrice;
    }
  } else if (baseFee > 0n && maxFee < baseFee) {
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

  // The v1.1.0 evidence files are immutable: refuse before any network call or broadcast.
  assertOutputsAreNotProtected([
    opts.reportMarkdownPath,
    opts.reportJsonPath,
    opts.submissionProofPath,
  ]);

  const [initialRef, vaultMaxGasPrice] = await Promise.all([
    resolveBlock(opts.client, "latest"),
    opts.client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "maxGasPriceOf",
        args: [challengeSponsor],
      })
      .catch(() => null),
  ]);
  const baseFee = initialRef.baseFeePerGas ?? 1_000_000_000n;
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
  // M1 fix: in dry-run without keys, seed snapshots with the PUBLIC A/B/C proof
  // addresses so preflight predictions are demonstrated against real on-chain
  // budgets (read-only; nothing is signed or broadcast in dry-run).
  const snapshotAddrA = accA?.address ?? (dryRun ? CHALLENGE_PUBLIC_ACCOUNTS.accountA : null);
  const snapshotAddrB = accB?.address ?? (dryRun ? CHALLENGE_PUBLIC_ACCOUNTS.accountB : null);
  const snapshotAddrC = accC?.address ?? (dryRun ? CHALLENGE_PUBLIC_ACCOUNTS.accountC : null);
  if (snapshotAddrA) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account A (Experiments)",
        snapshotAddrA,
        challengeSponsor,
      ),
    );
  }
  if (snapshotAddrB) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account B (Control)",
        snapshotAddrB,
        challengeSponsor,
      ),
    );
  }
  if (snapshotAddrC) {
    initialAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account C (Zero-Quota)",
        snapshotAddrC,
        challengeSponsor,
      ),
    );
  }

  const cases: BoundaryCaseOutcome[] = [];

  const senderAAddr: Address = snapshotAddrA ?? accA?.address ?? "0x000000000000000000000000000000000000000A";
  const senderBAddr: Address = snapshotAddrB ?? accB?.address ?? "0x000000000000000000000000000000000000000B";
  const senderCAddr: Address = snapshotAddrC ?? accC?.address ?? "0x000000000000000000000000000000000000000C";

  // Helper to build an unsigned 0x53 tx at current pending nonce (avoids nonce collisions if a prior tx is slow to mine)
  const buildTx = async (params: {
    sender: Address;
    to: Address;
    value?: bigint;
    data: Hex;
    payer: Address;
    payerData?: Hex;
    gasLimit?: bigint;
  }): Promise<SponsoredTxUnsigned> => {
    // Same policy as the SDK and CLI: pending nonce first, explicit `latest` fallback.
    const nonce = BigInt(await resolvePendingNonce(opts.client, params.sender).then((r) => r.nonce));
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

  const isChallengeSponsor =
    challengeSponsor.toLowerCase() ===
    ATLANTIC_CONTRACTS.challengeSponsor.toLowerCase();

  // Helper to capture balance + ChallengeSponsor quota for a sender before/after a tx,
  // both read at one explicit block so the pair describes a single chain state.
  const captureSenderState = async (address: Address) => {
    const ref = await resolveBlock(opts.client, "latest");
    const [balanceWei, quotaWei] = await Promise.all([
      opts.client.getBalance({ address, blockNumber: ref.number }),
      readChallengeBudget(opts.client, challengeSponsor, address, ref.number),
    ]);
    return { balanceWei, quotaWei };
  };

  // -- CASE A1: Account C spoofing Account A in payerData -------------------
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
      (isChallengeSponsor
        ? policyDecisionA1 === "InsufficientBudget"
        : policyDecisionA1 === undefined ||
          policyDecisionA1 === "InsufficientBudget");

    const preflightAssertion = stateAssertion(
      "preflight_block",
      `Preflight predicts BLOCK for the spoofed request (policy ${policyDecisionA1 ?? "unknown"})`,
      preflightMatchedA1 ? "PASS" : "FAIL",
      undefined,
      true,
    );
    const outcome: BoundaryCaseOutcome = {
      id: "A1_IDENTITY_SPOOF",
      title: "Case A1: Account C spoofing Account A via payerData",
      passed: false,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}${policyDecisionA1 ? ` (policyDecision=${policyDecisionA1})` : ""}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountCPrivateKey) {
      try {
        const [cBefore, aQuotaBefore] = await Promise.all([
          captureSenderState(senderCAddr),
          readChallengeBudget(opts.client, challengeSponsor, senderAAddr),
        ]);
        const { raw } = await signSponsoredTxAsSender(
          txA1,
          opts.accountCPrivateKey,
        );
        const hash = await sendRawSponsoredTx(opts.client, raw);
        const receipt = await waitForRawReceipt(opts.client, hash, 30_000);
        const [cAfter, aQuotaAfter] = await Promise.all([
          captureSenderState(senderCAddr),
          readChallengeBudget(opts.client, challengeSponsor, senderAAddr),
        ]);
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        if (!receipt) {
          outcome.notes.push(
            "Receipt timed out — cannot confirm on-chain policy decline (timeout never counts as PASS).",
          );
          conclude(outcome, [preflightAssertion, inconclusiveOnChain("receipt timed out")]);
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
          conclude(outcome, [
            preflightAssertion,
            checkAssertion({ id: "classification", label: "Fee classification", expected: "SPONSOR_DECLINED_SENDER_PAID", observed: attr.classification }),
            checkAssertion({ id: "fee_bearer", label: "Fee bearer", expected: "SENDER_ORDINARY_BALANCE", observed: attr.feeBearer }),
            checkAssertion({
              id: "spoofed_identity_quota_delta_wei",
              label: "Spoofed identity's remainingBudgetWei change across the tx (wei)",
              expected: "0",
              observed: aQuotaBefore !== null && aQuotaAfter !== null ? (aQuotaAfter - aQuotaBefore).toString() : null,
            }),
          ]);
          outcome.notes.push(...attr.reconciliationNotes);
          if (aQuotaBefore !== null && aQuotaAfter !== null) {
            outcome.notes.push(
              `Account A remainingBudgetWei untouched: ${formatEther(aQuotaBefore)} -> ${formatEther(aQuotaAfter)} PROS.`,
            );
          }
        }
      } catch (err) {
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(
          `Broadcast/network error — cannot confirm on-chain policy decline (transport errors never count as PASS): ${outcome.broadcastError}`,
        );
        conclude(outcome, [preflightAssertion, inconclusiveOnChain(`broadcast/transport error: ${outcome.broadcastError}`)]);
      }
    } else {
      conclude(outcome, [preflightAssertion, notExecutedOnChain]);
    }
    cases.push(outcome);
  }

  // -- CASE A2: Account A tampering with nonzero value on allowed target ----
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
      (isChallengeSponsor
        ? policyDecisionA2 === "NonZeroValue"
        : policyDecisionA2 === undefined || policyDecisionA2 === "NonZeroValue");

    const preflightAssertion = stateAssertion(
      "preflight_block",
      `Preflight predicts BLOCK for the tampered request (policy ${policyDecisionA2 ?? "unknown"})`,
      preflightMatchedA2 ? "PASS" : "FAIL",
      undefined,
      true,
    );
    const outcome: BoundaryCaseOutcome = {
      id: "A2_CALL_ISOLATION",
      title: "Case A2: Account A tampering with nonzero native value (value = 1 wei)",
      passed: false,
      preflightVerdict: preflight.verdict,
      notes: [
        `Preflight verdict: ${preflight.verdict}${policyDecisionA2 ? ` (policyDecision=${policyDecisionA2})` : ""}.`,
        ...preflight.checks
          .filter((c) => c.severity !== "PASS")
          .map((c) => `[${c.severity}] ${c.label}: ${c.summary}`),
      ],
    };

    if (!dryRun && opts.accountAPrivateKey) {
      try {
        const aBefore = await captureSenderState(senderAAddr);
        const { raw } = await signSponsoredTxAsSender(
          txA2,
          opts.accountAPrivateKey,
        );
        const hash = await sendRawSponsoredTx(opts.client, raw);
        const receipt = await waitForRawReceipt(opts.client, hash, 30_000);
        const aAfter = await captureSenderState(senderAAddr);
        outcome.txHash = hash;
        outcome.explorerUrl = explorerTxUrl(hash);
        if (!receipt) {
          outcome.notes.push(
            "Receipt timed out — cannot confirm on-chain policy decline (timeout never counts as PASS).",
          );
          conclude(outcome, [preflightAssertion, inconclusiveOnChain("receipt timed out")]);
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
          conclude(outcome, [
            preflightAssertion,
            checkAssertion({ id: "classification", label: "Fee classification", expected: "SPONSOR_DECLINED_SENDER_PAID", observed: attr.classification }),
            checkAssertion({ id: "fee_bearer", label: "Fee bearer", expected: "SENDER_ORDINARY_BALANCE", observed: attr.feeBearer }),
            checkAssertion({
              id: "sender_quota_delta_wei",
              label: "Sender's remainingBudgetWei change across the tx (wei)",
              expected: "0",
              observed: aBefore.quotaWei !== null && aAfter.quotaWei !== null ? (aAfter.quotaWei - aBefore.quotaWei).toString() : null,
            }),
          ]);
          outcome.notes.push(...attr.reconciliationNotes);
          if (aBefore.quotaWei !== null && aAfter.quotaWei !== null) {
            outcome.notes.push(
              `Account A remainingBudgetWei untouched: ${formatEther(aBefore.quotaWei)} -> ${formatEther(aAfter.quotaWei)} PROS.`,
            );
          }
        }
      } catch (err) {
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(
          `Broadcast/network error — cannot confirm on-chain policy decline (transport errors never count as PASS): ${outcome.broadcastError}`,
        );
        conclude(outcome, [preflightAssertion, inconclusiveOnChain(`broadcast/transport error: ${outcome.broadcastError}`)]);
      }
    } else {
      conclude(outcome, [preflightAssertion, notExecutedOnChain]);
    }
    cases.push(outcome);
  }

  // -- CASE B1: Account A valid sponsored 0x53 tx (ReferenceApp.run(1)) -----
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
      passed: false,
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
        const receipt = await waitForRawReceipt(opts.client, hash);
        if (!receipt) {
          throw new Error(`Timed out waiting for receipt of ${hash}`);
        }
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
        conclude(outcome, [
          checkAssertion({ id: "classification", label: "Fee classification", expected: "SPONSORED_SUCCESS", observed: attr.classification }),
        ]);
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
        conclude(outcome, [inconclusiveOnChain(`broadcast or receipt failed: ${outcome.broadcastError}`)]);
      }
    } else {
      conclude(outcome, [
        stateAssertion(
          "preflight_allow",
          "Preflight decision is ALLOW for this transaction",
          preflight.verdict === "ALLOW" ? "PASS" : "FAIL",
          undefined,
          true,
        ),
        notExecutedOnChain,
      ]);
    }
    cases.push(outcome);
  }

  // -- CASE B2: Account A intentional app-level revert (ReferenceApp.run(0)) -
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
    // A willPay simulation that could not run is not a sponsor decision.
    const sponsorSimUnavailable =
      preflight.checks.find((c) => c.id === "payer_auth")?.details
        ?.simulationUnavailable === true;

    const revertAssertion = stateAssertion(
      "preflight_detects_revert_drain",
      "Preflight identifies the predictable application revert",
      detectedRevertDrain ? "PASS" : "FAIL",
      undefined,
      true,
    );
    const sponsorAssertion = stateAssertion(
      "preflight_sponsor_approves",
      "Sponsor policy would approve this request (willPay simulation)",
      willPayWouldApprove ? "PASS" : sponsorSimUnavailable ? "INCONCLUSIVE" : "FAIL",
      undefined,
      true,
    );
    const outcome: BoundaryCaseOutcome = {
      id: "B2_APP_REVERT_ATTRIBUTION",
      title:
        "Case B2: Account A intentional app-level revert (ReferenceApp.run(0) — sponsor charged & quota consumed)",
      passed: false,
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
        const receipt = await waitForRawReceipt(opts.client, hash);
        if (!receipt) {
          throw new Error(`Timed out waiting for receipt of ${hash}`);
        }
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
        conclude(outcome, [
          revertAssertion,
          checkAssertion({ id: "classification", label: "Fee classification", expected: "SPONSORED_APP_REVERT", observed: attr.classification }),
          checkAssertion({ id: "fee_bearer", label: "Fee bearer", expected: "SPONSOR_VAULT", observed: attr.feeBearer }),
          checkAssertion({
            id: "quota_decreased",
            label: "Policy quota decreased across the transaction",
            expected: "yes",
            observed:
              aBefore.quotaWei !== null && aAfter.quotaWei !== null
                ? aAfter.quotaWei < aBefore.quotaWei
                  ? "yes"
                  : "no"
                : null,
          }),
        ]);
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
        conclude(outcome, [revertAssertion, inconclusiveOnChain(`broadcast or receipt failed: ${outcome.broadcastError}`)]);
      }
    } else {
      conclude(outcome, [revertAssertion, sponsorAssertion, notExecutedOnChain]);
    }
    cases.push(outcome);
  }

  // -- CASE B3: Account A self-paid direct EIP-1559 call to willPay ---------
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
      const aBalBefore = (await captureSenderState(accA.address)).balanceWei;
      const hash = await walletClient.sendTransaction({
        to: challengeSponsor,
        data: willPayCalldata,
        gas: 120_000n,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      });
      await waitForRawReceipt(opts.client, hash);
      const aBalAfter = (await captureSenderState(accA.address)).balanceWei;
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
      conclude(outcome, [
        checkAssertion({ id: "classification", label: "Fee classification", expected: "SELF_PAID_DIRECT", observed: attr.classification }),
      ]);
      outcome.notes.push(...attr.reconciliationNotes);
    } catch (err) {
      outcome.broadcastError = err instanceof Error ? err.message : String(err);
      outcome.notes.push(`Direct self-paid call failed: ${outcome.broadcastError}`);
      conclude(outcome, [inconclusiveOnChain(`direct self-paid call failed: ${outcome.broadcastError}`)]);
    }
    cases.push(outcome);
  }

  // -- CASE B4: Account B clean control sponsored 0x53 tx -------------------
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
      passed: false,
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
        const receipt = await waitForRawReceipt(opts.client, hash);
        if (!receipt) {
          throw new Error(`Timed out waiting for receipt of ${hash}`);
        }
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
        // A confirmed zero sender expenditure needs an observed delta of exactly
        // zero; an unavailable balance read leaves the control inconclusive.
        conclude(outcome, [
          checkAssertion({ id: "classification", label: "Fee classification", expected: "SPONSORED_SUCCESS", observed: attr.classification }),
          checkAssertion({ id: "fee_bearer", label: "Fee bearer", expected: "SPONSOR_VAULT", observed: attr.feeBearer }),
          checkAssertion({ id: "sender_balance_delta_wei", label: "Sender ordinary balance change across the tx (wei)", expected: "0", observed: attr.senderOrdinaryDeltaWei?.toString() ?? null }),
        ]);
        accountBControlPassed = outcome.passed;
        outcome.notes.push(...attr.reconciliationNotes);
      } catch (err) {
        outcome.broadcastError =
          err instanceof Error ? err.message : String(err);
        outcome.notes.push(`Broadcast or receipt failed: ${outcome.broadcastError}`);
        conclude(outcome, [inconclusiveOnChain(`broadcast or receipt failed: ${outcome.broadcastError}`)]);
        accountBControlPassed = false;
      }
    } else {
      conclude(outcome, [
        stateAssertion(
          "preflight_allow",
          "Preflight decision is ALLOW for this transaction",
          preflight.verdict === "ALLOW" ? "PASS" : "FAIL",
          undefined,
          true,
        ),
        notExecutedOnChain,
      ]);
      accountBControlPassed = outcome.passed;
    }
    cases.push(outcome);
  }

  // -- OPTIONAL BONUS C: Concurrent 2-vs-1 Micro-Pool Race ------------------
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
    let acceptedCount = 0;
    let resolvedCount = 0;
    let approvedCount = 0;

    for (const [idx, r] of [res1, res2].entries()) {
      const label = `Concurrent Tx #${idx + 1}`;
      if (r.status === "fulfilled") {
        acceptedCount++;
        const receipt = await waitForRawReceipt(opts.client, r.value, 25_000);
        if (receipt) {
          resolvedCount++;
          const attr = await attributeTransactionFee(
            opts.client,
            r.value,
            sponsorRegistry,
          );
          if (
            attr.classification === "SPONSORED_SUCCESS" ||
            attr.classification === "SPONSORED_APP_REVERT"
          ) {
            approvedCount++;
          }
          settledNotes.push(
            `${label} mined: ${r.value} (block=#${attr.blockNumber}, txIndex=${attr.transactionIndex}, classification=${attr.classification})`,
          );
        } else {
          settledNotes.push(
            `${label} broadcast (${r.value}) but timed out waiting for receipt.`,
          );
        }
      } else {
        settledNotes.push(`${label} rejected at RPC: ${String(r.reason)}`);
      }
    }

    const bonus: BoundaryCaseOutcome = {
      id: "C_BONUS_CONCURRENT_MICRO_POOL",
      title:
        "Bonus C: Two concurrent sponsored requests competing for 1 micro-pool slot",
      passed: false,
      preflightVerdict: "ALLOW",
      notes: [
        `Accepted: ${acceptedCount}/2, resolved: ${resolvedCount}/2, sponsor-approved (success or sponsor-billed revert): ${approvedCount} (invariant: both accepted & resolved, exactly 1 approved).`,
        ...settledNotes,
      ],
    };
    conclude(bonus, [
      checkAssertion({ id: "broadcast_accepted", label: "Both transactions accepted by the node", expected: "2", observed: String(acceptedCount) }),
      checkAssertion({ id: "receipts_resolved", label: "Both transactions resolved with a receipt", expected: "2", observed: String(resolvedCount) }),
      checkAssertion({ id: "exactly_one_approved", label: "Exactly one transaction is sponsor-approved (success or sponsor-billed revert)", expected: "1", observed: String(approvedCount) }),
    ]);
    cases.push(bonus);
  }

  // Final snapshots: every account field is read at one explicit block.
  const [finalRef, finalPools] = await Promise.all([
    resolveBlock(opts.client, "latest"),
    snapshotSponsorPools({
      client: opts.client,
      sponsors: poolList,
      sponsorRegistry,
    }),
  ]);
  const finalAccounts: AccountSnapshot[] = [];
  if (snapshotAddrA) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account A (Experiments)",
        snapshotAddrA,
        challengeSponsor,
        finalRef,
      ),
    );
  }
  if (snapshotAddrB) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account B (Control)",
        snapshotAddrB,
        challengeSponsor,
        finalRef,
      ),
    );
  }
  if (snapshotAddrC) {
    finalAccounts.push(
      await captureAccountSnapshot(
        opts.client,
        "Account C (Zero-Quota)",
        snapshotAddrC,
        challengeSponsor,
        finalRef,
      ),
    );
  }

  const report: VerificationReport = {
    generatedAt: new Date().toISOString(),
    producedByCommit: detectProducedByCommit(),
    mode: dryRun ? "DRY_RUN" : "LIVE",
    network: PHAROS_ATLANTIC.name,
    chainId: PHAROS_ATLANTIC.chainId.toString(),
    sponsorRegistry,
    challengeSponsor,
    targetedSponsor,
    targetApp,
    initialBlock: initialRef.number.toString(),
    finalBlock: finalRef.number.toString(),
    initialAccounts,
    initialPools,
    cases,
    finalAccounts,
    finalPools,
    summary: {
      totalCases: cases.length,
      passedCases: cases.filter((c) => c.passed).length,
      statusCounts: countByStatus(cases.map((c) => c.status ?? "NOT_EXECUTED")),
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
      renderSubmissionProofMarkdown(report, {
        reportMarkdownPath: opts.reportMarkdownPath,
        reportJsonPath: opts.reportJsonPath,
      }),
      "utf8",
    );
  }

  return report;
}
