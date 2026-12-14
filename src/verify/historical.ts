import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  decodeFunctionData,
  formatEther,
  getAddress,
  hexToBigInt,
  padHex,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  CHALLENGE_SPONSOR_ABI,
  REFERENCE_APP_ABI,
  SPONSOR_REGISTRY_ABI,
} from "../protocol/abis.js";
import { PHAROS_ATLANTIC, explorerTxUrl } from "../protocol/constants.js";
import { createPharosClient } from "../rpc/client.js";
import {
  challengeSponsorAdapter,
  collectAttributionEvidence,
  interpretAttributionEvidence,
  type AttributionEvidence,
  type FeeAttributionResult,
  type FeeClassification,
  type TraceAvailability,
} from "../diagnostics/feeAttribution.js";
import {
  createFixtureClient,
  createRecordingClient,
  parseChecksums,
  readAtBlock,
  resolveBlock,
  sha256Normalized,
  type BlockRef,
  type ChainEvidenceFixture,
  type PinnedObservation,
} from "./evidence.js";
import { assertOutputsAreNotProtected, PROJECT_ROOT } from "./outputs.js";
import {
  checkAssertion,
  countByStatus,
  stateAssertion,
  type VerificationAssertion,
  type VerificationStatus,
} from "./assertions.js";

/** Process exit codes: 0 all PASS · 1 a mandatory assertion FAILED · 2 evidence inconclusive · 3 execution error. */
export const HISTORICAL_EXIT = {
  PASS: 0,
  FAIL: 1,
  INCONCLUSIVE: 2,
  ERROR: 3,
} as const;

export type HistoricalMode = "READ_ONLY" | "OFFLINE_REPLAY";

export { PROJECT_ROOT };

export const EVIDENCE_FILES = {
  manifest: "evidence/historical-manifest.json",
  chainEvidence: "evidence/chain-evidence.json",
  blockActivity: "evidence/block-activity.json",
  checksums: "evidence/checksums.sha256",
} as const;

// ── Manifest (what the v1.1.0 report recorded) ──────────────────────────────

export type AccountKey = "A" | "B" | "C";
export type ContractKey = "sponsorRegistry" | "challengeSponsor" | "referenceApp";

export interface HistoricalManifestCase {
  id: string;
  short: string;
  label: string;
  group: string;
  txHash: Hex;
  blockNumber: string;
  transactionIndex: string;
  txType: Hex;
  sender: AccountKey;
  to: ContractKey;
  payer: ContractKey | null;
  /** For an identity-spoof case: the account whose budget must stay untouched. */
  identityQuotaAccount?: AccountKey;
  status: "success" | "reverted";
  preflightVerdict: "ALLOW" | "BLOCK";
  classification: FeeClassification;
  feeBearer: FeeAttributionResult["feeBearer"];
  valueWei: string;
  gasUsed: string;
  effectiveGasPriceWei: string;
  totalFeeWei: string;
  senderOrdinaryDeltaWei: string | null;
  payerVaultDeltaWei: string | null;
  quotaReservedWei: string | null;
  quotaBeforeWei: string | null;
  quotaAfterWei: string | null;
}

export interface HistoricalManifest {
  schema: "pharos-sponsor-guard/historical-manifest/v1";
  title: string;
  note: string;
  network: string;
  chainId: number;
  evidenceProducer: { release: string; commit: string; generatedAt: string };
  sources: string[];
  contracts: Record<ContractKey, Address>;
  accounts: Record<AccountKey, { role: string; address: Address }>;
  groups: Array<{
    id: string;
    kind: "boundary" | "control";
    label: string;
    caseIds: string[];
  }>;
  cases: HistoricalManifestCase[];
  totals: {
    note: string;
    recordedGasExpenditureWei: string;
    sponsorPaidWei: string;
    senderPaidWei: string;
    quotaConsumedWei: string;
  };
  window: {
    note: string;
    reportInitialBlock: string;
    reportFinalBlock: string;
    accounts: Array<{
      key: AccountKey;
      initialBlock: string;
      finalBlock: string;
      initial: { nonce: string; balanceWei: string; budgetWei: string };
      final: { nonce: string; balanceWei: string; budgetWei: string };
    }>;
    sponsorVault: {
      sponsor: ContractKey;
      initialBlock: string;
      finalBlock: string;
      initialLockedWei: string;
      finalLockedWei: string;
    };
  };
}

const DIGITS = /^\d+$/;

function assertManifest(value: unknown): asserts value is HistoricalManifest {
  const m = value as Partial<HistoricalManifest> | null;
  const wellFormed =
    m !== null &&
    m.schema === "pharos-sponsor-guard/historical-manifest/v1" &&
    typeof m.chainId === "number" &&
    Array.isArray(m.cases) &&
    m.cases.length > 0 &&
    m.cases.every(
      (c) =>
        /^0x[0-9a-fA-F]{64}$/.test(c.txHash) && DIGITS.test(c.blockNumber),
    ) &&
    Array.isArray(m.groups) &&
    m.groups.length > 0 &&
    Boolean(m.accounts && m.contracts && m.totals && m.window?.accounts);
  if (!wellFormed) {
    throw new Error(
      "evidence/historical-manifest.json is missing or malformed — the historical verification cannot run.",
    );
  }
}

export async function loadHistoricalManifest(
  path: string = join(PROJECT_ROOT, EVIDENCE_FILES.manifest),
): Promise<HistoricalManifest> {
  const manifest: unknown = JSON.parse(await readFile(path, "utf8"));
  assertManifest(manifest);
  return manifest;
}

export async function loadChainEvidenceFixture(
  path: string = join(PROJECT_ROOT, EVIDENCE_FILES.chainEvidence),
): Promise<ChainEvidenceFixture> {
  const fixture = JSON.parse(
    await readFile(path, "utf8"),
  ) as ChainEvidenceFixture;
  if (
    fixture?.schema !== "pharos-sponsor-guard/chain-evidence/v1" ||
    !Array.isArray(fixture.calls)
  ) {
    throw new Error(
      "evidence/chain-evidence.json is missing or malformed — offline replay cannot run.",
    );
  }
  // Merge companion block-activity capture (kept separate so protected
  // evidence/chain-evidence.json remains byte-for-byte unchanged).
  try {
    const companionPath = join(dirname(path), "block-activity.json");
    const companion = JSON.parse(
      await readFile(companionPath, "utf8"),
    ) as { schema?: string; calls?: ChainEvidenceFixture["calls"] };
    if (
      companion?.schema === "pharos-sponsor-guard/block-activity/v1" &&
      Array.isArray(companion.calls)
    ) {
      return {
        ...fixture,
        calls: [...fixture.calls, ...companion.calls],
      };
    }
  } catch {
    // Companion file is optional for synthetic temp fixtures
  }
  return fixture;
}

// ── Evidence collection (read-only) ─────────────────────────────────────────

export interface HistoricalCaseEvidence {
  id: string;
  evidence: AttributionEvidence | null;
  /** Identity of block N−1, the "before" side of the block-pinned observations. */
  blockBefore: BlockRef | null;
  /** Identity-isolation check: budget of `identityQuotaAccount` at N−1 and N. */
  identityQuota: {
    before: PinnedObservation<bigint>;
    after: PinnedObservation<bigint>;
  } | null;
  error?: string;
}

export interface AccountStateObservation {
  block: BlockRef | null;
  nonce: PinnedObservation<number> | null;
  balance: PinnedObservation<bigint> | null;
  budget: PinnedObservation<bigint> | null;
}

export interface HistoricalEvidence {
  chainId: number | null;
  cases: HistoricalCaseEvidence[];
  window: {
    reportInitialBlock: BlockRef | null;
    reportFinalBlock: BlockRef | null;
    accounts: Array<{
      key: AccountKey;
      role: string;
      address: Address;
      initial: AccountStateObservation;
      final: AccountStateObservation;
    }>;
    sponsorVault: {
      sponsor: Address;
      initial: PinnedObservation<bigint> | null;
      final: PinnedObservation<bigint> | null;
    };
  };
}

/**
 * Re-reads the historical evidence from the chain using read-only calls only:
 * every observation is pinned to an explicit block (the transaction's block N,
 * N−1, or the block heights stated in the v1.1.0 report). No signing, no
 * broadcast, no keys.
 */
export async function collectHistoricalEvidence(
  client: PublicClient,
  manifest: HistoricalManifest,
): Promise<HistoricalEvidence> {
  const registry = getAddress(manifest.contracts.sponsorRegistry);
  const sponsor = getAddress(manifest.contracts.challengeSponsor);
  const budgetOf =
    (account: Address) =>
    (blockNumber: bigint) =>
      client.readContract({
        address: sponsor,
        abi: CHALLENGE_SPONSOR_ABI,
        functionName: "remainingBudgetWei",
        args: [account],
        blockNumber,
      });

  let chainId: number | null = null;
  try {
    chainId = await client.getChainId();
  } catch {
    // reported as unobserved by the verifier
  }

  const cases: HistoricalCaseEvidence[] = [];
  for (const c of manifest.cases) {
    const blockNumber = BigInt(c.blockNumber);
    try {
      const evidence = await collectAttributionEvidence(client, c.txHash, {
        adapter: challengeSponsorAdapter,
        sponsorRegistry: registry,
      });
      // The N−1 block identity is supplementary: losing it must not discard the case.
      const blockBefore = await resolveBlock(client, blockNumber - 1n).catch(
        () => null,
      );
      let identityQuota: HistoricalCaseEvidence["identityQuota"] = null;
      if (c.identityQuotaAccount) {
        const account = getAddress(manifest.accounts[c.identityQuotaAccount].address);
        const read = budgetOf(account);
        identityQuota = {
          before: await readAtBlock(
            client,
            {
              number: blockNumber - 1n,
              blockHash: blockBefore?.blockHash ?? null,
              timestamp: blockBefore?.timestamp ?? null,
              baseFeePerGas: blockBefore?.baseFeePerGas ?? null,
            },
            read,
          ),
          after: await readAtBlock(
            client,
            {
              number: blockNumber,
              blockHash: evidence.block?.hash ?? null,
              timestamp: evidence.block?.timestamp ?? null,
              baseFeePerGas: evidence.block?.baseFeePerGas ?? null,
            },
            read,
          ),
        };
      }
      cases.push({ id: c.id, evidence, blockBefore, identityQuota });
    } catch (err) {
      cases.push({
        id: c.id,
        evidence: null,
        blockBefore: null,
        identityQuota: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const safeBlock = async (number: string | undefined): Promise<BlockRef | null> =>
    number ? resolveBlock(client, BigInt(number)).catch(() => null) : null;
  const [reportInitialBlock, reportFinalBlock] = await Promise.all([
    safeBlock(manifest.window.reportInitialBlock),
    safeBlock(manifest.window.reportFinalBlock),
  ]);

  const accounts: HistoricalEvidence["window"]["accounts"] = [];
  for (const w of manifest.window.accounts) {
    const address = getAddress(manifest.accounts[w.key].address);
    const [initialRef, finalRef] = await Promise.all([
      safeBlock(w.initialBlock),
      safeBlock(w.finalBlock),
    ]);
    const observe = async (ref: BlockRef | null): Promise<AccountStateObservation> => {
      if (!ref) return { block: null, nonce: null, balance: null, budget: null };
      return {
        block: ref,
        nonce: await readAtBlock(client, ref, (n) =>
          client.getTransactionCount({ address, blockNumber: n }),
        ),
        balance: await readAtBlock(client, ref, (n) =>
          client.getBalance({ address, blockNumber: n }),
        ),
        budget: await readAtBlock(client, ref, budgetOf(address)),
      };
    };
    accounts.push({
      key: w.key,
      role: manifest.accounts[w.key].role,
      address,
      initial: await observe(initialRef),
      final: await observe(finalRef),
    });
  }

  const v = manifest.window.sponsorVault;
  const [vaultInitialRef, vaultFinalRef] = await Promise.all([
    safeBlock(v.initialBlock),
    safeBlock(v.finalBlock),
  ]);
  const readVault = (n: bigint) =>
    client.readContract({
      address: registry,
      abi: SPONSOR_REGISTRY_ABI,
      functionName: "lockedBalanceOf",
      args: [sponsor],
      blockNumber: n,
    });
  const sponsorVault: HistoricalEvidence["window"]["sponsorVault"] = { sponsor, initial: null, final: null };
  if (vaultInitialRef) sponsorVault.initial = await readAtBlock(client, vaultInitialRef, readVault);
  if (vaultFinalRef) sponsorVault.final = await readAtBlock(client, vaultFinalRef, readVault);

  return {
    chainId,
    cases,
    window: { reportInitialBlock, reportFinalBlock, accounts, sponsorVault },
  };
}

// ── Verification (pure) ─────────────────────────────────────────────────────

export interface HistoricalCaseResult {
  id: string;
  short: string;
  label: string;
  group: string;
  txHash: Hex;
  explorerUrl: string;
  status: VerificationStatus;
  assertions: VerificationAssertion[];
  /** Current-engine attribution for this transaction. */
  attribution: FeeAttributionResult | null;
  evidenceConfidence: FeeAttributionResult["evidenceConfidence"] | null;
  traceAvailability: TraceAvailability | null;
  blockNumber: bigint | null;
  blockHash: Hex | null;
  /** Decoded application operation from tx.input (e.g. ReferenceApp.run(0), ChallengeSponsor.willPay(...)). */
  decodedOperation: string | null;
  limitations: string[];
}

export interface FinancialReconciliation {
  transactions: Array<{
    id: string;
    feeWei: string | null;
    payer: FeeAttributionResult["feeBearer"] | null;
    /** Policy quota consumed at N−1 → N, when observed. */
    quotaDeltaWei: string | null;
  }>;
  totals: {
    gasExpenditureWei: string | null;
    sponsorPaidWei: string | null;
    senderPaidWei: string | null;
    /** Sum of gas fees for transactions whose fee bearer is UNRESOLVED (never silently folded into 0). */
    unresolvedFeeWei: string | null;
    /** True only when every recorded transaction has a known fee and a resolved fee bearer. */
    attributionComplete: boolean;
    quotaConsumedWei: string | null;
  };
  /** Per approved transaction: what the policy reserved versus what gas actually cost. */
  reservations: Array<{
    id: string;
    feeWei: string | null;
    /** Manifest's expected reservation (wei). */
    expectedReservationWei: string;
    /** Observed reservation decoded from on-chain QuotaReserved log (wei), or null when unavailable. */
    observedReservationWei: string | null;
    /** Observed policy quota consumption N−1 → N (wei), or null when unavailable. */
    observedQuotaConsumptionWei: string | null;
    /** Backward-compatible alias for observedReservationWei. */
    quotaReservedWei: string | null;
    /** True when observedReservationWei equals expectedReservationWei; null when unobserved. */
    reservationMatches: boolean | null;
    gasLimit: string | null;
    maxFeePerGasWei: string | null;
    /** gasLimit × maxFeePerGas — the policy's upfront reservation. */
    reservationProductWei: string | null;
    /** Observed reservation ÷ actual fee, to four decimals (null when observed reservation is missing or fee is 0). */
    reservedPerFee: string | null;
  }>;
  sponsorVaultWindow: {
    movementWei: string | null;
    recordedSponsorPaidFeesWei: string | null;
    unresolvedFeeWei: string | null;
    residualWei: string | null;
    residualAttribution: "UNEXPLAINED" | "NOT_COMPUTED";
    note: string;
  };
  accounts: Array<{
    key: AccountKey;
    role: string;
    address: Address;
    nonceDelta: string | null;
    recordedTxsSent: number;
    balanceChangeWei: string | null;
    feesPaidWei: string;
    unresolvedFeeWei: string | null;
    balanceReconciles: boolean | null;
    budgetChangeWei: string | null;
    quotaConsumedWei: string;
    budgetReconciles: boolean | null;
  }>;
  assertions: VerificationAssertion[];
  status: VerificationStatus;
}

export interface HistoricalVerificationResult {
  schema: "pharos-sponsor-guard/historical-verification/v1";
  generatedAt: string;
  mode: HistoricalMode;
  verifier: { release: string };
  evidenceProducer: HistoricalManifest["evidenceProducer"];
  sources: string[];
  network: { name: string; expectedChainId: number; observedChainId: number | null };
  manifestSha256: string;
  integrity: { assertions: VerificationAssertion[]; status: VerificationStatus };
  cases: HistoricalCaseResult[];
  groups: Array<{ id: string; kind: string; label: string; caseIds: string[]; status: VerificationStatus }>;
  statusCounts: Record<VerificationStatus, number>;
  availability: {
    receipts: { available: number; total: number };
    senderBalance: { available: number; total: number };
    policyQuota: { available: number; total: number };
    sponsorVault: { available: number; total: number };
    accountSnapshots: { available: number; total: number };
    trace: Record<TraceAvailability, number>;
    traceDetail: string | null;
  };
  window: HistoricalEvidence["window"];
  finance: FinancialReconciliation;
  overall: VerificationStatus;
  exitCode: number;
}

/** Exact integer (wei) as a decimal string; null when the value was never observed. */
const str = (value: bigint | number | null | undefined): string | null =>
  value === null || value === undefined ? null : value.toString();

const lower = (value: string | undefined | null): string | undefined =>
  value?.toLowerCase();

/** PASS only when every status is PASS; any FAIL wins, then any non-PASS. */
function combine(statuses: readonly VerificationStatus[]): VerificationStatus {
  if (statuses.length === 0 || statuses.every((s) => s === "NOT_EXECUTED")) {
    return "NOT_EXECUTED";
  }
  if (statuses.includes("FAIL")) return "FAIL";
  if (statuses.includes("PASS")) return statuses.every((s) => s === "PASS") ? "PASS" : "INCONCLUSIVE";
  return "INCONCLUSIVE";
}

function verifyCase(
  c: HistoricalManifestCase,
  collected: HistoricalCaseEvidence | undefined,
  manifest: HistoricalManifest,
): HistoricalCaseResult {
  const base = {
    id: c.id,
    short: c.short,
    label: c.label,
    group: c.group,
    txHash: c.txHash,
    explorerUrl: explorerTxUrl(c.txHash),
  };
  const ev = collected?.evidence;
  if (!ev) {
    return {
      ...base,
      status: "INCONCLUSIVE",
      assertions: [
        stateAssertion(
          "evidence_collection",
          "Evidence could be collected",
          "INCONCLUSIVE",
          collected?.error ?? "no evidence was collected for this case",
          true,
        ),
      ],
      attribution: null,
      evidenceConfidence: null,
      traceAvailability: null,
      blockNumber: null,
      blockHash: null,
      decodedOperation: null,
      limitations: [collected?.error ?? "no evidence was collected for this case"],
    };
  }

  let decodedOperation: string | null = null;

  const account = (key: AccountKey) => lower(manifest.accounts[key].address);
  const contract = (key: ContractKey) => lower(manifest.contracts[key]);
  const result = interpretAttributionEvidence(ev, challengeSponsorAdapter);
  const found = Boolean(ev.tx && ev.receipt);
  const a: VerificationAssertion[] = [
    stateAssertion(
      "transaction_found",
      "Transaction and receipt are known to the queried node",
      found ? "PASS" : "INCONCLUSIVE",
      undefined,
      true,
    ),
  ];

  if (found) {
    const tx = ev.tx!;

    // ── V119-03: Decode & verify application calldata and spoofed payerData ──
    const txInput = tx.input;
    if (c.to === "referenceApp") {
      const expectedArg = c.id === "B2_APP_REVERT_ATTRIBUTION" ? "0" : "1";
      const expectedOp = `ReferenceApp.run(${expectedArg})`;
      if (!txInput || txInput === "0x") {
        a.push(
          checkAssertion({
            id: "call_operation",
            label: "Decoded application operation (calldata)",
            expected: expectedOp,
            observed: null,
            note: "tx.input was empty or unavailable",
          }),
        );
      } else {
        try {
          const decoded = decodeFunctionData({
            abi: REFERENCE_APP_ABI,
            data: txInput,
          });
          const argText = decoded.args?.map((x) => String(x)).join(", ") ?? "";
          decodedOperation = `ReferenceApp.${decoded.functionName}(${argText})`;
          a.push(
            checkAssertion({
              id: "call_operation",
              label: "Decoded application operation (calldata)",
              expected: expectedOp,
              observed: decodedOperation,
            }),
          );
        } catch {
          decodedOperation = `unrecognized(${txInput.slice(0, 10)})`;
          a.push(
            checkAssertion({
              id: "call_operation",
              label: "Decoded application operation (calldata)",
              expected: expectedOp,
              observed: decodedOperation,
              note: "calldata did not decode against ReferenceApp ABI",
            }),
          );
        }
      }
    } else if (c.to === "challengeSponsor") {
      const expectedOp = `ChallengeSponsor.willPay(sender=${account(c.sender)})`;
      if (!txInput || txInput === "0x") {
        a.push(
          checkAssertion({
            id: "call_operation",
            label: "Decoded application operation (calldata)",
            expected: expectedOp,
            observed: null,
            note: "tx.input was empty or unavailable",
          }),
        );
      } else {
        try {
          const decoded = decodeFunctionData({
            abi: CHALLENGE_SPONSOR_ABI,
            data: txInput,
          });
          if (decoded.functionName === "willPay") {
            const ctx = decoded.args[0] as { sender: Address };
            decodedOperation = `ChallengeSponsor.willPay(sender=${lower(ctx.sender)})`;
          } else {
            decodedOperation = `ChallengeSponsor.${decoded.functionName}(...)`;
          }
          a.push(
            checkAssertion({
              id: "call_operation",
              label: "Decoded application operation (calldata)",
              expected: expectedOp,
              observed: decodedOperation,
            }),
          );
        } catch {
          decodedOperation = `unrecognized(${txInput.slice(0, 10)})`;
          a.push(
            checkAssertion({
              id: "call_operation",
              label: "Decoded application operation (calldata)",
              expected: expectedOp,
              observed: decodedOperation,
              note: "calldata did not decode against ChallengeSponsor ABI",
            }),
          );
        }
      }
    }

    if (c.identityQuotaAccount) {
      const expectedSpoofAddr = getAddress(
        manifest.accounts[c.identityQuotaAccount].address,
      );
      const expectedPayerData = lower(padHex(expectedSpoofAddr, { size: 32 }))!;
      const rawPayerData = tx.payerData ?? tx.payer_data;
      a.push(
        checkAssertion({
          id: "spoofed_payer_data",
          label: `Spoofed payerData encodes Account ${c.identityQuotaAccount} (${expectedSpoofAddr})`,
          expected: expectedPayerData,
          observed: rawPayerData ? lower(rawPayerData) : null,
          note: rawPayerData ? undefined : "tx.payerData was not returned by the node",
        }),
      );
    }

    a.push(
      checkAssertion({ id: "tx_hash", label: "Transaction hash", expected: lower(c.txHash), observed: lower(tx.hash) }),
      checkAssertion({ id: "tx_type", label: "Transaction type", expected: lower(c.txType), observed: lower(tx.type) }),
      checkAssertion({ id: "sender", label: "Sender", expected: account(c.sender), observed: lower(tx.from) }),
      checkAssertion({ id: "target", label: "Target contract", expected: contract(c.to), observed: lower(tx.to ?? undefined) }),
      checkAssertion({ id: "block_number", label: "Inclusion block", expected: c.blockNumber, observed: str(result.blockNumber) }),
      checkAssertion({ id: "execution_status", label: "Execution status", expected: c.status, observed: result.status }),
      checkAssertion({ id: "value_wei", label: "Value transferred (wei)", expected: c.valueWei, observed: str(result.valueWei) }),
      checkAssertion({ id: "gas_used", label: "Gas used", expected: c.gasUsed, observed: str(result.gasUsed) }),
      checkAssertion({ id: "effective_gas_price_wei", label: "Effective gas price (wei)", expected: c.effectiveGasPriceWei, observed: str(result.effectiveGasPriceWei) }),
      checkAssertion({ id: "fee_wei", label: "Actual gas expenditure = gasUsed × effectiveGasPrice (wei)", expected: c.totalFeeWei, observed: str(result.totalFeeWei) }),
      checkAssertion({ id: "classification", label: "Fee classification (current attribution engine)", expected: c.classification, observed: result.classification }),
      checkAssertion({ id: "fee_bearer", label: "Fee bearer", expected: c.feeBearer, observed: result.feeBearer }),
      checkAssertion({ id: "transaction_index", label: "Transaction index in block", expected: c.transactionIndex, observed: str(result.transactionIndex), mandatory: false }),
    );
    if (c.payer) {
      a.push(
        checkAssertion({ id: "sponsor", label: "Sponsor (payer)", expected: contract(c.payer), observed: lower(tx.payer ?? undefined) }),
      );
      if (c.quotaReservedWei !== null) {
        // Approved: positive, transaction-specific approval evidence is required.
        a.push(
          stateAssertion(
            "sponsor_approval",
            "Positive sponsor approval evidence (QuotaReserved log in this receipt)",
            result.sponsorApproved === true ? "PASS" : result.sponsorApproved === false ? "FAIL" : "INCONCLUSIVE",
            undefined,
            true,
          ),
          checkAssertion({ id: "quota_reserved_log_wei", label: "Reservation decoded from the QuotaReserved log (wei)", expected: c.quotaReservedWei, observed: str(result.quotaReservedWei) }),
        );
        // An exact reservation, not merely "quota went down".
        const consumed =
          result.quotaBeforeWei !== null && result.quotaAfterWei !== null
            ? result.quotaBeforeWei - result.quotaAfterWei
            : null;
        a.push(
          checkAssertion({ id: "quota_reservation_wei", label: "Policy quota consumed at N−1 → N (exact amount)", expected: c.quotaReservedWei, observed: str(consumed) }),
        );
        const gasLimit = tx.gas ? hexToBigInt(tx.gas) : null;
        const maxFee = tx.maxFeePerGas ? hexToBigInt(tx.maxFeePerGas) : null;
        a.push(
          checkAssertion({
            id: "reservation_formula_wei",
            label: "Reservation equals gasLimit × maxFeePerGas (wei)",
            expected: c.quotaReservedWei,
            observed: gasLimit !== null && maxFee !== null ? (gasLimit * maxFee).toString() : null,
            note: `${gasLimit ?? "?"} gas × ${maxFee ?? "?"} wei`,
            mandatory: false,
          }),
        );
      } else {
        // Declined: no approval evidence and the sender must have paid.
        a.push(
          stateAssertion(
            "sponsor_decline",
            "Sponsor declined at execution (no approval evidence for this transaction)",
            result.sponsorApproved === false ? "PASS" : result.sponsorApproved === true ? "FAIL" : "INCONCLUSIVE",
            undefined,
            true,
          ),
          checkAssertion({
            id: "no_quota_reserved",
            label: "No QuotaReserved log in this receipt",
            expected: "none",
            observed: result.quotaReservedWei === null ? "none" : str(result.quotaReservedWei),
          }),
        );
      }
    }
    if (c.quotaBeforeWei !== null) {
      a.push(checkAssertion({ id: "quota_before_wei", label: "Policy quota at N−1 (wei)", expected: c.quotaBeforeWei, observed: str(result.quotaBeforeWei) }));
    }
    if (c.quotaAfterWei !== null) {
      a.push(checkAssertion({ id: "quota_after_wei", label: "Policy quota at N (wei)", expected: c.quotaAfterWei, observed: str(result.quotaAfterWei) }));
    }
    // A recorded zero is only reproduced by an observed zero; a missing balance read stays inconclusive.
    a.push(
      checkAssertion({ id: "sender_balance_delta_wei", label: "Sender ordinary balance delta N−1 → N (wei)", expected: c.senderOrdinaryDeltaWei, observed: str(result.senderOrdinaryDeltaWei) }),
    );
    if (c.payerVaultDeltaWei !== null) {
      a.push(
        checkAssertion({ id: "vault_delta_wei", label: "Sponsor vault locked-balance delta N−1 → N (wei; block-level aggregate)", expected: c.payerVaultDeltaWei, observed: str(result.payerVaultDeltaWei), mandatory: false }),
      );
    }
    const traceItem = result.evidence.find((e) => e.source === "debug_trace");
    if (result.traceAvailability !== "NOT_APPLICABLE") {
      a.push(
        stateAssertion(
          "trace_availability",
          `Execution-time sponsor trace: ${result.traceAvailability}`,
          // Informational: a refused or unusable trace is evidence not obtained, never a finding against the case.
          result.traceAvailability === "AVAILABLE" ? "PASS" : "NOT_EXECUTED",
          traceItem?.limitation,
          false,
        ),
      );
    }
    a.push(
      stateAssertion(
        "evidence_confidence",
        `Evidence confidence: ${result.evidenceConfidence}`,
        result.evidenceConfidence === "UNRESOLVED" ? "INCONCLUSIVE" : "PASS",
        undefined,
        false,
      ),
    );
  }

  if (collected?.identityQuota) {
    const { before, after } = collected.identityQuota;
    const identity = c.identityQuotaAccount ?? "";
    a.push(
      checkAssertion({
        id: "identity_quota_unchanged",
        label: `Budget of the spoofed identity (Account ${identity}) unchanged by this transaction (wei)`,
        expected: "0",
        observed: before.value !== null && after.value !== null ? (after.value - before.value).toString() : null,
      }),
    );
  }

  const status = combineMandatory(a);
  return {
    ...base,
    status,
    assertions: a,
    attribution: found ? result : null,
    evidenceConfidence: found ? result.evidenceConfidence : null,
    traceAvailability: found ? result.traceAvailability : null,
    blockNumber: found ? result.blockNumber : null,
    blockHash: found ? ev.block?.hash ?? null : null,
    decodedOperation,
    limitations: found
      ? result.evidence.filter((e) => e.availability === "UNAVAILABLE").map((e) => `${e.source}: ${e.limitation ?? e.interpretation}`)
      : [],
  };
}

/** Status from mandatory assertions only (optional ones are reported, never deciding). */
function combineMandatory(assertions: readonly VerificationAssertion[]): VerificationStatus {
  return combine(assertions.filter((x) => x.mandatory).map((x) => x.status));
}

const sum = (values: Array<bigint | null>): bigint | null =>
  values.some((v) => v === null) ? null : (values as bigint[]).reduce((acc, v) => acc + v, 0n);

function reconcileFinances(
  results: HistoricalCaseResult[],
  evidence: HistoricalEvidence,
  manifest: HistoricalManifest,
): FinancialReconciliation {
  const attribution = new Map(
    results.filter((r) => r.attribution).map((r) => [r.id, r.attribution!]),
  );
  const transactions = manifest.cases.map((c) => {
    const r = attribution.get(c.id);
    return {
      id: c.id,
      feeWei: r ? r.totalFeeWei.toString() : null,
      payer: r ? r.feeBearer : null,
      quotaDeltaWei:
        r && r.quotaBeforeWei !== null && r.quotaAfterWei !== null
          ? (r.quotaBeforeWei - r.quotaAfterWei).toString()
          : null,
    };
  });
  const approved = manifest.cases.filter((c) => c.quotaReservedWei !== null);
  const quotaDeltaOf = (id: string): bigint | null => {
    const value = transactions.find((x) => x.id === id)?.quotaDeltaWei;
    return value === null || value === undefined ? null : BigInt(value);
  };
  // V119-01: Exact financial totals — never drop unresolved fees or fold unknown values into 0.
  const allAttributed = manifest.cases.every((c) => attribution.has(c.id));
  const sumForBearers = (
    predicate: (r: FeeAttributionResult) => boolean,
  ): string | null => {
    if (!allAttributed) return null;
    let acc = 0n;
    for (const c of manifest.cases) {
      const r = attribution.get(c.id)!;
      if (predicate(r)) acc += r.totalFeeWei;
    }
    return acc.toString();
  };
  const gasExpenditureWei = sumForBearers(() => true);
  const sponsorPaidWei = sumForBearers((r) => r.feeBearer === "SPONSOR_VAULT");
  const senderPaidWei = sumForBearers(
    (r) => r.feeBearer === "SENDER_ORDINARY_BALANCE",
  );
  const unresolvedFeeWei = sumForBearers(
    (r) =>
      r.feeBearer === "UNRESOLVED" ||
      (r.feeBearer === "NONE" && r.totalFeeWei > 0n),
  );
  const attributionComplete =
    allAttributed && unresolvedFeeWei !== null && BigInt(unresolvedFeeWei) === 0n;
  const totals = {
    gasExpenditureWei,
    sponsorPaidWei,
    senderPaidWei,
    unresolvedFeeWei,
    attributionComplete,
    quotaConsumedWei: str(sum(approved.map((c) => quotaDeltaOf(c.id)))),
  };

  // V119-05: Separate expected vs observed reservation; compute ratio from OBSERVED reservation only.
  const reservations = approved.map((c) => {
    const r = attribution.get(c.id);
    const tx = evidence.cases.find((x) => x.id === c.id)?.evidence?.tx;
    const gasLimit = tx?.gas ? hexToBigInt(tx.gas) : null;
    const maxFee = tx?.maxFeePerGas ? hexToBigInt(tx.maxFeePerGas) : null;
    const observedRes = r?.quotaReservedWei ?? null;
    const observedConsumed =
      r && r.quotaBeforeWei !== null && r.quotaAfterWei !== null
        ? r.quotaBeforeWei - r.quotaAfterWei
        : null;
    const feeWei = r ? r.totalFeeWei : null;
    const reservedPerFee =
      observedRes !== null && feeWei !== null && feeWei > 0n
        ? ((observedRes * 10_000n) / feeWei)
            .toString()
            .padStart(5, "0")
            .replace(/(\d{4})$/, ".$1")
        : null;
    return {
      id: c.id,
      feeWei: str(feeWei),
      expectedReservationWei: c.quotaReservedWei!,
      observedReservationWei: str(observedRes),
      observedQuotaConsumptionWei: str(observedConsumed),
      quotaReservedWei: str(observedRes),
      reservationMatches:
        observedRes !== null
          ? observedRes.toString() === c.quotaReservedWei
          : null,
      gasLimit: str(gasLimit),
      maxFeePerGasWei: str(maxFee),
      reservationProductWei:
        gasLimit !== null && maxFee !== null
          ? (gasLimit * maxFee).toString()
          : null,
      reservedPerFee,
    };
  });

  const v = evidence.window.sponsorVault;
  const movement =
    v.initial?.value !== null && v.initial?.value !== undefined && v.final?.value !== null && v.final?.value !== undefined
      ? v.initial.value - v.final.value
      : null;
  // Do not compute a vault residual if attribution is incomplete (unresolved fees could belong to the vault).
  const residual =
    movement !== null &&
    totals.sponsorPaidWei !== null &&
    totals.attributionComplete
      ? movement - BigInt(totals.sponsorPaidWei)
      : null;
  const sponsorVaultWindow = {
    movementWei: str(movement),
    recordedSponsorPaidFeesWei: totals.sponsorPaidWei,
    unresolvedFeeWei: totals.unresolvedFeeWei,
    residualWei: str(residual),
    residualAttribution: residual === null ? ("NOT_COMPUTED" as const) : ("UNEXPLAINED" as const),
    note: !totals.attributionComplete
      ? "Whole-window vault residual is NOT_COMPUTED because one or more recorded transactions have unresolved or unavailable fee attribution."
      : "Whole-window movement of a sponsor vault shared with other users, versus the fees of the sponsor-paid transactions recorded here. The residual is not attributed to this project or to anyone else: the evidence does not say which transactions caused it.",
  };

  const accounts = evidence.window.accounts.map((acc) => {
    // Only gas the account itself paid touches its ordinary balance; only
    // approved transactions touch its policy quota.
    const mine = manifest.cases.filter((c) => lower(manifest.accounts[c.sender].address) === acc.address.toLowerCase());
    const hasMissingAttr = mine.some((c) => !attribution.get(c.id));
    const unresolvedMine = mine.filter((c) => {
      const r = attribution.get(c.id);
      return r !== undefined && (r.feeBearer === "UNRESOLVED" || (r.feeBearer === "NONE" && r.totalFeeWei > 0n));
    });
    const accountUnresolvedWei = hasMissingAttr
      ? null
      : sum(unresolvedMine.map((c) => attribution.get(c.id)!.totalFeeWei));
    const senderPaid = mine.filter((c) => attribution.get(c.id)?.feeBearer === "SENDER_ORDINARY_BALANCE");
    // An unattributed or unresolved transaction of this account makes its fee liability unknown, never zero.
    const feesPaid =
      hasMissingAttr || unresolvedMine.length > 0
        ? null
        : sum(senderPaid.map((c) => attribution.get(c.id)!.totalFeeWei));
    const approvedMine = mine.filter((c) => c.quotaReservedWei !== null);
    const quotaConsumedByAccount = sum(approvedMine.map((c) => quotaDeltaOf(c.id)));
    const balanceChange = acc.initial.balance?.value != null && acc.final.balance?.value != null ? acc.initial.balance.value - acc.final.balance.value : null;
    const budgetChange = acc.initial.budget?.value != null && acc.final.budget?.value != null ? acc.initial.budget.value - acc.final.budget.value : null;
    const nonceDelta = acc.initial.nonce?.value != null && acc.final.nonce?.value != null ? acc.final.nonce.value - acc.initial.nonce.value : null;
    return {
      key: acc.key,
      role: acc.role,
      address: acc.address,
      nonceDelta: nonceDelta !== null ? String(nonceDelta) : null,
      recordedTxsSent: mine.length,
      balanceChangeWei: str(balanceChange),
      feesPaidWei: feesPaid === null ? "unavailable" : feesPaid.toString(),
      unresolvedFeeWei: str(accountUnresolvedWei),
      balanceReconciles: balanceChange !== null && feesPaid !== null ? balanceChange === feesPaid : null,
      budgetChangeWei: str(budgetChange),
      quotaConsumedWei: quotaConsumedByAccount === null ? "unavailable" : quotaConsumedByAccount.toString(),
      budgetReconciles: budgetChange !== null && quotaConsumedByAccount !== null ? budgetChange === quotaConsumedByAccount : null,
    };
  });

  const a: VerificationAssertion[] = [];
  const snapshot = (label: string, ref: BlockRef | undefined | null): string =>
    `${label}${ref ? ` (block ${ref.number})` : ""}`;
  for (const acc of evidence.window.accounts) {
    const w = manifest.window.accounts.find((x) => x.key === acc.key)!;
    a.push(
      checkAssertion({ id: `account_${acc.key}_balance_initial_wei`, label: `Account ${acc.key} ordinary balance, initial snapshot (wei)`, expected: w.initial.balanceWei, observed: str(acc.initial.balance?.value), note: snapshot("", acc.initial.block) }),
      checkAssertion({ id: `account_${acc.key}_budget_initial_wei`, label: `Account ${acc.key} remainingBudgetWei, initial snapshot (wei)`, expected: w.initial.budgetWei, observed: str(acc.initial.budget?.value), note: snapshot("", acc.initial.block) }),
      checkAssertion({ id: `account_${acc.key}_balance_final_wei`, label: `Account ${acc.key} ordinary balance, final snapshot (wei)`, expected: w.final.balanceWei, observed: str(acc.final.balance?.value), note: snapshot("", acc.final.block) }),
      checkAssertion({ id: `account_${acc.key}_budget_final_wei`, label: `Account ${acc.key} remainingBudgetWei, final snapshot (wei)`, expected: w.final.budgetWei, observed: str(acc.final.budget?.value), note: snapshot("", acc.final.block) }),
      checkAssertion({ id: `account_${acc.key}_nonce_initial`, label: `Account ${acc.key} nonce, initial snapshot`, expected: w.initial.nonce, observed: acc.initial.nonce?.value === null || acc.initial.nonce?.value === undefined ? undefined : String(acc.initial.nonce.value), note: snapshot("", acc.initial.block), mandatory: false }),
      checkAssertion({ id: `account_${acc.key}_nonce_final`, label: `Account ${acc.key} nonce, final snapshot`, expected: w.final.nonce, observed: acc.final.nonce?.value === null || acc.final.nonce?.value === undefined ? undefined : String(acc.final.nonce.value), note: snapshot("", acc.final.block), mandatory: false }),
    );
  }
  const sv = manifest.window.sponsorVault;
  a.push(
    checkAssertion({ id: `vault_initial_wei`, label: `ChallengeSponsor vault locked balance at the initial pool snapshot (wei)`, expected: sv.initialLockedWei, observed: str(evidence.window.sponsorVault.initial?.value), note: snapshot("", evidence.window.sponsorVault.initial?.block) }),
    checkAssertion({ id: `vault_final_wei`, label: `ChallengeSponsor vault locked balance at the final pool snapshot (wei)`, expected: sv.finalLockedWei, observed: str(evidence.window.sponsorVault.final?.value), note: snapshot("", evidence.window.sponsorVault.final?.block) }),
    checkAssertion({ id: "total_gas_expenditure_wei", label: "Total gas expenditure of the six recorded transactions (wei)", expected: manifest.totals.recordedGasExpenditureWei, observed: totals.gasExpenditureWei }),
    checkAssertion({ id: "sponsor_paid_wei", label: "Gas paid by the sponsor vault (wei)", expected: manifest.totals.sponsorPaidWei, observed: totals.sponsorPaidWei }),
    checkAssertion({ id: "sender_paid_wei", label: "Gas paid by senders (wei)", expected: manifest.totals.senderPaidWei, observed: totals.senderPaidWei }),
    checkAssertion({ id: "unresolved_fee_wei", label: "Unresolved gas fees (wei)", expected: "0", observed: totals.unresolvedFeeWei }),
    checkAssertion({ id: "quota_consumed_wei", label: "Policy quota consumed by the approved transactions (wei)", expected: manifest.totals.quotaConsumedWei, observed: totals.quotaConsumedWei }),
  );
  if (
    totals.gasExpenditureWei !== null &&
    totals.sponsorPaidWei !== null &&
    totals.senderPaidWei !== null &&
    totals.unresolvedFeeWei !== null
  ) {
    const sumOfParts =
      BigInt(totals.sponsorPaidWei) +
      BigInt(totals.senderPaidWei) +
      BigInt(totals.unresolvedFeeWei);
    a.push(
      checkAssertion({
        id: "financial_totals_balance",
        label: "Total gas expenditure equals sponsor-paid + sender-paid + unresolved fees (wei)",
        expected: totals.gasExpenditureWei,
        observed: sumOfParts.toString(),
      }),
    );
  }
  // Cross-checks that depend on the accounts having no other activity: reported, not deciding.
  for (const acc of accounts) {
    const reconciles = (flag: boolean | null): VerificationStatus =>
      flag === null ? "INCONCLUSIVE" : flag ? "PASS" : "FAIL";
    a.push(
      stateAssertion(`account_${acc.key}_balance_reconciles`, `Account ${acc.key}: balance change across the window equals the gas fees of its recorded transactions`, reconciles(acc.balanceReconciles), undefined, false),
      stateAssertion(`account_${acc.key}_budget_reconciles`, `Account ${acc.key}: budget change across the window equals the quota consumed by its recorded transactions`, reconciles(acc.budgetReconciles), undefined, false),
      checkAssertion({ id: `account_${acc.key}_nonce_delta`, label: `Account ${acc.key}: nonce delta equals its number of recorded transactions`, expected: String(acc.recordedTxsSent), observed: acc.nonceDelta ?? undefined, mandatory: false }),
    );
  }
  for (const r of reservations) {
    a.push(
      checkAssertion({ id: `reservation_${r.id}_formula`, label: `${r.id}: observed reservation equals gasLimit × maxFeePerGas`, expected: r.observedReservationWei ?? r.expectedReservationWei, observed: r.reservationProductWei ?? undefined, mandatory: false }),
    );
  }
  return { transactions, totals, reservations, sponsorVaultWindow, accounts, assertions: a, status: combineMandatory(a) };
}

export function verifyHistoricalEvidence(
  evidence: HistoricalEvidence,
  manifest: HistoricalManifest,
  context: {
    mode: HistoricalMode;
    generatedAt: string;
    verifierRelease: string;
    manifestSha256: string;
    integrity: VerificationAssertion[];
  },
): HistoricalVerificationResult {
  const cases = manifest.cases.map((c) =>
    verifyCase(c, evidence.cases.find((x) => x.id === c.id), manifest),
  );

  const networkAssertion = checkAssertion({
    id: "chain_id",
    label: "Network chain id",
    expected: String(manifest.chainId),
    observed: evidence.chainId === null ? undefined : String(evidence.chainId),
  });
  const integrity = {
    assertions: [networkAssertion, ...context.integrity],
    status: combineMandatory([networkAssertion, ...context.integrity]),
  };

  const groups = manifest.groups.map((g) => {
    const members = g.caseIds.map((id) => cases.find((c) => c.id === id));
    return {
      id: g.id,
      kind: g.kind,
      label: g.label,
      caseIds: g.caseIds,
      status: combine(members.map((c) => c?.status ?? "NOT_EXECUTED")),
    };
  });

  const sponsored = cases.filter((c) => manifest.cases.find((m) => m.id === c.id)?.payer);
  const pairAvailable = (read: (e: AttributionEvidence) => { before: bigint | null; after: bigint | null } | null): number =>
    evidence.cases.filter((x) => { const p = x.evidence ? read(x.evidence) : null; return p !== null && p.before !== null && p.after !== null; }).length;
  const traceCounts: Record<TraceAvailability, number> = {
    AVAILABLE: 0, UNAVAILABLE: 0, UNSUPPORTED: 0, INCOMPLETE: 0, UNINTERPRETABLE: 0, NOT_APPLICABLE: 0,
  };
  for (const c of cases) if (c.traceAvailability) traceCounts[c.traceAvailability]++;
  const traceDetail =
    cases.map((c) => c.assertions.find((x) => x.id === "trace_availability")?.note).find((n) => n) ?? null;
  const accountSnapshots = {
    available: evidence.window.accounts.flatMap((a) => [a.initial, a.final]).filter((s) => s.block && s.balance?.available && s.budget?.available).length,
    total: evidence.window.accounts.length * 2,
  };
  const availability = {
    receipts: { available: evidence.cases.filter((x) => x.evidence?.tx && x.evidence?.receipt).length, total: evidence.cases.length },
    senderBalance: { available: pairAvailable((e) => e.senderBalance), total: evidence.cases.length },
    policyQuota: { available: pairAvailable((e) => e.policyQuota), total: sponsored.length },
    sponsorVault: { available: pairAvailable((e) => e.payerVault), total: sponsored.length },
    accountSnapshots,
    trace: traceCounts,
    traceDetail,
  };

  const finance = reconcileFinances(cases, evidence, manifest);
  const overall = combine([integrity.status, ...cases.map((c) => c.status), finance.status]);
  return {
    schema: "pharos-sponsor-guard/historical-verification/v1",
    generatedAt: context.generatedAt,
    mode: context.mode,
    verifier: { release: context.verifierRelease },
    evidenceProducer: manifest.evidenceProducer,
    sources: manifest.sources,
    network: { name: manifest.network, expectedChainId: manifest.chainId, observedChainId: evidence.chainId },
    manifestSha256: context.manifestSha256,
    integrity,
    cases,
    groups,
    statusCounts: countByStatus(cases.map((c) => c.status)),
    availability,
    window: evidence.window,
    finance,
    overall,
    exitCode:
      overall === "PASS" ? HISTORICAL_EXIT.PASS : overall === "FAIL" ? HISTORICAL_EXIT.FAIL : HISTORICAL_EXIT.INCONCLUSIVE,
  };
}

// ── Integrity of evidence files ─────────────────────────────────────────────

/**
 * Verifies every file listed in `evidence/checksums.sha256`. Files that are
 * present are mandatory (a mismatch FAILS the verification); files absent from
 * the installation — e.g. the historical report inside an npm consumer — are
 * reported as not executed without affecting the result.
 */
export async function checkEvidenceIntegrity(
  rootDir: string = PROJECT_ROOT,
): Promise<{ assertions: VerificationAssertion[]; manifestSha256: string }> {
  const entries = parseChecksums(await readFile(join(rootDir, EVIDENCE_FILES.checksums), "utf8"));
  const assertions: VerificationAssertion[] = [];
  for (const entry of entries) {
    const path = join(rootDir, entry.path);
    const present = existsSync(path);
    assertions.push(
      await (async () => {
        if (!present) {
          return stateAssertion(`checksum:${entry.path}`, `Checksum of ${entry.path}`, "NOT_EXECUTED", "file is not part of this installation", false);
        }
        const actual = await sha256Normalized(path);
        return checkAssertion({
          id: `checksum:${entry.path}`,
          label: `Checksum of ${entry.path} (SHA-256, LF-normalized)`,
          expected: entry.sha256.toLowerCase(),
          observed: actual,
        });
      })(),
    );
  }
  return { assertions, manifestSha256: await sha256Normalized(join(rootDir, EVIDENCE_FILES.manifest)) };
}

// ── Rendering ──────────────────────────────────────────────────────────────

const pros = (wei: string | null | undefined): string =>
  wei === null || wei === undefined || wei === "unavailable" ? "UNKNOWN" : `${formatEther(BigInt(wei))} PROS`;

const pad = (value: string, width: number): string => value.length >= width ? value : value.padEnd(width);

/** The integrity summary never hides files that could not be checked (e.g. absent from an installed package). */
function integritySummary(result: HistoricalVerificationResult): string {
  const assertions = result.integrity.assertions;
  const skipped = assertions.filter((a) => a.status === "NOT_EXECUTED").length;
  return skipped
    ? `${result.integrity.status} — ${skipped} of ${assertions.length} check(s) not executed: those files are not part of this installation`
    : result.integrity.status;
}

export function renderHistoricalText(result: HistoricalVerificationResult): string {
  const lines: string[] = [
    "PHAROS SPONSOR GUARD",
    "Historical Evidence Verification",
    "",
    `Network:            ${result.network.name} (expected chain id ${result.network.expectedChainId}, observed ${result.network.observedChainId ?? "UNKNOWN"})`,
    `Evidence producer:  ${result.evidenceProducer.release} (${result.evidenceProducer.commit.slice(0, 8)}), generated ${result.evidenceProducer.generatedAt}`,
    `Verifier:           ${result.verifier.release} — run at ${result.generatedAt}`,
    `Mode:               ${result.mode === "READ_ONLY" ? "READ-ONLY (queried the chain; no keys, no broadcasts)" : "OFFLINE REPLAY (version-controlled evidence fixture; the chain was NOT queried)"}`,
    "",
  ];
  for (const c of result.cases) {
    const fee = c.attribution ? pros(c.attribution.totalFeeWei.toString()) : "fee UNKNOWN";
    const bearer = c.attribution ? `${c.attribution.feeBearer.replace(/_/g, " ").toLowerCase()}` : "attribution unavailable";
    lines.push(`${pad(`${c.short} ${c.label}`, 34)}${pad(c.status, 14)}${c.attribution ? `${c.attribution.classification} · ${fee} · ${bearer} · confidence ${c.attribution.evidenceConfidence}` : c.limitations[0] ?? ""}`);
  }
  lines.push("");
  for (const g of result.groups) {
    lines.push(`${pad(g.label, 52)}${g.status}`);
  }
  const av = result.availability;
  const trace = Object.entries(av.trace).filter(([k, n]) => k !== "NOT_APPLICABLE" && n > 0).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(", ") || "not needed";
  lines.push(
    "",
    `Receipt evidence             ${av.receipts.available}/${av.receipts.total} available`,
    `Historical observations      sender balance ${av.senderBalance.available}/${av.senderBalance.total} · policy quota ${av.policyQuota.available}/${av.policyQuota.total} · sponsor vault ${av.sponsorVault.available}/${av.sponsorVault.total} · account snapshots ${av.accountSnapshots.available}/${av.accountSnapshots.total}`,
    `Trace availability           ${trace}${av.traceDetail ? ` — ${av.traceDetail}` : ""}`,
    `Finance reconciliation       ${result.finance.status}`,
    `Evidence file integrity      ${integritySummary(result)}`,
    "",
    "Private keys required        0",
    "Transactions broadcast       0",
    "Quota consumed               0 PROS",
    "",
    `Overall: ${result.overall} (exit code ${result.exitCode})`,
  );
  const failing = [...result.cases, ...result.groups].flatMap((x) => ("assertions" in x ? x.assertions : [])).filter((a) => a.mandatory && a.status !== "PASS");
  for (const a of failing) {
    lines.push(`  [${a.status}] ${a.id}: expected ${a.expected ?? "—"}, observed ${a.observed ?? "unavailable"}${a.note ? ` (${a.note})` : ""}`);
  }
  for (const a of [...result.integrity.assertions, ...result.finance.assertions].filter((x) => x.mandatory && x.status !== "PASS")) {
    lines.push(`  [${a.status}] ${a.id}: expected ${a.expected ?? "—"}, observed ${a.observed ?? "unavailable"}`);
  }
  return lines.join("\n");
}

export function renderHistoricalMarkdown(result: HistoricalVerificationResult): string {
  const lines: string[] = [
    "# Historical Evidence Verification — `pharos-sponsor-guard`",
    "",
    `- **Mode:** \`${result.mode}\`${result.mode === "OFFLINE_REPLAY" ? " — replay of the version-controlled evidence fixture. The chain was **not** queried by this run." : " — read-only chain queries. No keys, no transactions broadcast, no quota consumed."}`,
    `- **Verified at:** ${result.generatedAt} (verification time — distinct from the historical transaction timestamps below)`,
    `- **Verifier:** ${result.verifier.release} · **Evidence producer:** ${result.evidenceProducer.release} (\`${result.evidenceProducer.commit}\`, generated ${result.evidenceProducer.generatedAt})`,
    `- **Network:** ${result.network.name} — expected chain id ${result.network.expectedChainId}, observed ${result.network.observedChainId ?? "UNKNOWN"}`,
    `- **Manifest SHA-256 (LF-normalized):** \`${result.manifestSha256}\``,
    `- **Overall:** \`${result.overall}\` · exit code ${result.exitCode}`,
    "",
    "## 1. Transactions",
    "",
    "| Case | Status | Block | Operation | Classification | Actual gas fee | Fee bearer | Confidence | Trace |",
    "| :--- | :--- | ---: | :--- | :--- | ---: | :--- | :--- | :--- |",
  ];
  for (const c of result.cases) {
    lines.push(
      `| **${c.short}** ${c.label} · [\`${c.txHash.slice(0, 12)}…\`](${c.explorerUrl}) | ${c.status} | ${c.blockNumber ?? "—"} | \`${c.decodedOperation ?? "unavailable"}\` | ${c.attribution?.classification ?? "UNKNOWN"} | ${c.attribution ? pros(c.attribution.totalFeeWei.toString()) : "UNKNOWN"} | ${c.attribution?.feeBearer ?? "UNKNOWN"} | ${c.attribution?.evidenceConfidence ?? "NOT_APPLICABLE"} | ${c.traceAvailability ?? "NOT_APPLICABLE"} |`,
    );
  }
  lines.push("", "## 2. Boundaries and control", "", "| Group | Cases | Status |", "| :--- | :--- | :--- |");
  for (const g of result.groups) {
    lines.push(`| ${g.label} | ${g.caseIds.join(", ")} | ${g.status} |`);
  }
  lines.push("", "## 3. Assertions", "");
  const table = (assertions: VerificationAssertion[]) => {
    lines.push("| Assertion | Mandatory | Status | Expected (wei unless stated) | Observed | Note |", "| :--- | :---: | :--- | ---: | ---: | :--- |");
    for (const a of assertions) {
      lines.push(`| ${a.id} — ${a.label} | ${a.mandatory ? "yes" : "no"} | ${a.status} | ${a.expected ?? "—"} | ${a.observed ?? "unavailable"} | ${a.note ?? ""} |`);
    }
    lines.push("");
  };
  for (const c of result.cases) {
    lines.push(`### ${c.short} ${c.label} — \`${c.status}\``, "");
    table(c.assertions);
  }
  lines.push("### Evidence file integrity and network", "");
  table(result.integrity.assertions);
  const win = result.window;
  const nums = (values: Array<bigint | null | undefined>): bigint[] =>
    values.filter((v): v is bigint => v !== null && v !== undefined);
  const range = (values: bigint[]): string => {
    if (values.length === 0) return "not observed";
    const lo = values.reduce((a, b) => (a < b ? a : b));
    const hi = values.reduce((a, b) => (a > b ? a : b));
    return lo === hi ? `#${lo}` : `#${lo} → #${hi}`;
  };
  const reportWindow = nums([win.reportInitialBlock?.number, win.reportFinalBlock?.number]);
  const txBlocks = nums(result.cases.map((c) => c.blockNumber));
  const initialSnaps = win.accounts.map((a) => a.initial.block).filter((b): b is BlockRef => b !== null);
  const finalSnaps = win.accounts.map((a) => a.final.block).filter((b): b is BlockRef => b !== null);
  const all = [...reportWindow, ...txBlocks, ...initialSnaps.map((b) => b.number), ...finalSnaps.map((b) => b.number)];
  const at = (b: BlockRef): string => `#${b.number} (${b.timestamp === null ? "timestamp unknown" : `timestamp ${b.timestamp}`})`;
  lines.push(
    "## 4. Block ranges — why the v1.1.0 report shows two ranges",
    "",
    "The v1.1.0 report states its window as one range, while its final account snapshots carry later block numbers. Both are correct: they are different observations, shown here from the recorded block identities.",
    "",
    "| Observation | Blocks | Covers |",
    "| :--- | :--- | :--- |",
    `| Report window (as stated) | ${range(reportWindow)} | First pool snapshot → final pool snapshot |`,
    `| Transaction execution | ${range(txBlocks)} | The six transactions, each in its own block |`,
    `| Account snapshots, initial | ${range(nums(initialSnaps.map((b) => b.number)))} | Nonce, balance and budget of A, B and C before the run |`,
    `| Account snapshots, final | ${finalSnaps.map((b) => `#${b.number}`).join(", ") || "not observed"} | The same accounts after the run |`,
    `| Everything together | ${range(all)} | Complete span of the recorded evidence |`,
    "",
    `The final pool snapshot was read at ${win.reportFinalBlock ? at(win.reportFinalBlock) : "an unobserved block"}. The final account snapshots were taken afterwards as separate unpinned \`latest\` reads and landed on ${
      finalSnaps.map(at).join(", ") || "unobserved blocks"
    }. In this report every observation is pinned to an explicit block number and hash.`,
    "",
  );
  lines.push("## 5. Availability of evidence", "");
  const av = result.availability;
  lines.push(
    `- Receipts: ${av.receipts.available}/${av.receipts.total} available`,
    `- Sender balance N−1→N: ${av.senderBalance.available}/${av.senderBalance.total} · policy quota: ${av.policyQuota.available}/${av.policyQuota.total} · sponsor vault: ${av.sponsorVault.available}/${av.sponsorVault.total} · account snapshots: ${av.accountSnapshots.available}/${av.accountSnapshots.total}`,
    `- Execution-time trace: ${Object.entries(av.trace).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ") || "none"}${av.traceDetail ? ` — ${av.traceDetail}` : ""}`,
    "",
  );
  lines.push("## 6. Financial reconciliation (exact wei)", "", "### Per transaction", "", "| Case | Actual gas fee (wei) | Paid by | Policy quota consumed N−1→N (wei) |", "| :--- | ---: | :--- | ---: |");
  for (const t of result.finance.transactions) {
    lines.push(`| ${t.id} | ${t.feeWei ?? "UNKNOWN"} | ${t.payer ?? "NOT_APPLICABLE"} | ${t.quotaDeltaWei ?? "NOT_APPLICABLE"} |`);
  }
  lines.push("", "### Totals over the six recorded transactions", "", "| Measure | Re-derived (wei) |", "| :--- | ---: |");
  for (const [k, v] of Object.entries(result.finance.totals)) {
    lines.push(`| ${k} | ${v ?? "UNKNOWN"} |`);
  }
  if (result.finance.reservations.length > 0) {
    lines.push("", "### Policy quota reserved versus actual gas expenditure", "", "| Case | Observed reservation (wei) | Expected reservation (wei) | Actual gas fee (wei) | Observed reserved ÷ fee |", "| :--- | ---: | ---: | ---: | ---: |");
    for (const r of result.finance.reservations) {
      lines.push(`| ${r.id} | ${r.observedReservationWei ?? "unavailable"} (${r.gasLimit ?? "?"} × ${r.maxFeePerGasWei ?? "?"}) | ${r.expectedReservationWei} | ${r.feeWei ?? "unavailable"} | ${r.reservedPerFee ?? "unavailable"} |`);
    }
    lines.push(
      "",
      "The reservation is what the sponsor policy holds back upfront (`gasLimit × maxFeePerGas`); the gas fee is what execution actually cost (`gasUsed × effectiveGasPrice`) and what the SponsorRegistry settles from the vault. The ratio is computed from observed reservation evidence only (unavailable when missing or fee is zero) and is a property of these specific transactions, not a protocol constant.",
    );
  }
  const w = result.finance.sponsorVaultWindow;
  lines.push(
    "",
    "### Whole-window sponsor vault movement",
    "",
    `- ChallengeSponsor vault movement across the report window: **${w.movementWei ?? "UNKNOWN"} wei**`,
    `- Fees of the sponsor-paid transactions recorded here: **${w.recordedSponsorPaidFeesWei ?? "UNKNOWN"} wei**`,
    `- Residual: **${w.residualWei ?? "UNKNOWN"} wei** — \`${w.residualAttribution}\`. ${w.note}`,
    "",
    "### Accounts across the window",
    "",
    "| Account | Nonce delta (recorded txs) | Balance change (wei) | Gas fees of recorded txs (wei) | Reconciles | Budget change (wei) | Quota consumed (wei) | Reconciles |",
    "| :--- | :---: | ---: | ---: | :---: | ---: | ---: | :---: |",
  );
  for (const acc of result.finance.accounts) {
    lines.push(`| ${acc.key} — ${acc.role} | ${acc.nonceDelta ?? "UNKNOWN"} (${acc.recordedTxsSent}) | ${acc.balanceChangeWei ?? "UNKNOWN"} | ${acc.feesPaidWei} | ${acc.balanceReconciles === null ? "INCONCLUSIVE" : acc.balanceReconciles ? "PASS" : "FAIL"} | ${acc.budgetChangeWei ?? "UNKNOWN"} | ${acc.quotaConsumedWei} | ${acc.budgetReconciles === null ? "INCONCLUSIVE" : acc.budgetReconciles ? "PASS" : "FAIL"} |`);
  }
  lines.push("", "### Window assertions", "");
  for (const a of result.finance.assertions) {
    lines.push(`- \`${a.status}\` (${a.mandatory ? "mandatory" : "optional"}) \`${a.id}\` — ${a.label}: expected ${a.expected ?? "—"}, observed ${a.observed ?? "unavailable"}`);
  }
  lines.push("", "## 7. Provenance", "", `Source of expectations: ${result.sources.join(", ")} (produced by ${result.evidenceProducer.release}; never rewritten by this verifier).`, "");
  return lines.join("\n");
}

// ── Command ────────────────────────────────────────────────────────────────

export interface HistoricalCommandOptions {
  offline: boolean;
  rpcUrl?: string;
  outJson?: string;
  outMd?: string;
  /** Online only: record every read-only response as a chain-evidence fixture at this path. */
  writeFixture?: string;
  rootDir?: string;
  log?: (line: string) => void;
}

/** Only the scheme and host of an RPC URL: a path may carry an API key. */
function rpcOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "<invalid RPC URL>";
  }
}

async function readVerifierRelease(rootDir: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(rootDir, "package.json"), "utf8")) as { version?: string };
    return pkg.version ? `v${pkg.version}` : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Keyless historical verification. Online mode performs read-only RPC calls
 * (no signing, no broadcast); offline mode replays a version-controlled
 * fixture through the same collection and assertion code. Returns the process
 * exit code. Reports go to separate destinations and never touch the v1.1.0
 * evidence files.
 */
export async function runHistoricalVerification(
  opts: HistoricalCommandOptions,
): Promise<number> {
  const rootDir = opts.rootDir ?? PROJECT_ROOT;
  const outJson =
    opts.outJson ?? join(rootDir, `reports/historical-${opts.offline ? "replay" : "verification"}.json`);
  const outMd =
    opts.outMd ?? join(rootDir, `reports/historical-${opts.offline ? "replay" : "verification"}.md`);
  assertOutputsAreNotProtected([outJson, outMd, opts.writeFixture], rootDir);

  const manifest = await loadHistoricalManifest(join(rootDir, EVIDENCE_FILES.manifest));
  const integrity = await checkEvidenceIntegrity(rootDir);
  const verifierRelease = await readVerifierRelease(rootDir);
  const rpcUrl = opts.rpcUrl ?? PHAROS_ATLANTIC.publicRpcUrl;

  let client: PublicClient;
  let calls: ChainEvidenceFixture["calls"] | null = null;
  if (opts.offline) {
    const fixture = await loadChainEvidenceFixture(join(rootDir, EVIDENCE_FILES.chainEvidence));
    client = createFixtureClient(fixture.calls);
  } else {
    const live = createPharosClient(opts.rpcUrl);
    // A wrong or unreachable endpoint is an error, not a verdict on the evidence.
    const where = rpcOrigin(rpcUrl);
    const chainId = await live.getChainId().catch((err: unknown) => {
      const detail = (err instanceof Error ? err.message : String(err)).split(rpcUrl).join(where);
      throw new Error(`Could not read the chain id from the RPC at ${where}: ${detail}. Nothing was verified.`);
    });
    if (chainId !== manifest.chainId) {
      throw new Error(
        `The RPC at ${where} reports chain id ${chainId}; this evidence belongs to chain ${manifest.chainId} (${manifest.network}). Nothing was verified.`,
      );
    }
    if (opts.writeFixture) {
      const recording = createRecordingClient(live);
      client = recording.client;
      calls = recording.calls;
    } else {
      client = live;
    }
  }

  const evidence = await collectHistoricalEvidence(client, manifest);
  const generatedAt = new Date().toISOString();
  const result = verifyHistoricalEvidence(evidence, manifest, {
    mode: opts.offline ? "OFFLINE_REPLAY" : "READ_ONLY",
    generatedAt,
    verifierRelease,
    manifestSha256: integrity.manifestSha256,
    integrity: integrity.assertions,
  });

  await mkdir(dirname(outJson), { recursive: true });
  await writeFile(outJson, JSON.stringify(result, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2), "utf8");
  await writeFile(outMd, renderHistoricalMarkdown(result), "utf8");
  if (calls) {
    // Sorted and de-duplicated so re-capturing the same chain state yields the same file.
    const unique = new Map(calls.map((c) => [`${c.action}\n${JSON.stringify(c.params)}`, c]));
    const fixture: ChainEvidenceFixture = {
      schema: "pharos-sponsor-guard/chain-evidence/v1",
      capturedBy: `pharos-sponsor-guard ${verifierRelease} verify-historical (read-only; no keys, no broadcasts)`,
      capturedAt: generatedAt,
      network: manifest.network,
      chainId: manifest.chainId,
      rpcUrl,
      calls: [...unique.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, c]) => c),
    };
    await mkdir(dirname(opts.writeFixture!), { recursive: true });
    await writeFile(opts.writeFixture!, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
  }
  const log = opts.log ?? ((line: string) => console.log(line));
  log(renderHistoricalText(result));
  return result.exitCode;
}
