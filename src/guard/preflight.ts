import {
  decodeErrorResult,
  formatEther,
  formatGwei,
  getAddress,
  type Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { computeVaultWaterLevel } from "../monitor/poolMonitor.js";
import {
  CHALLENGE_DECISION_NAMES,
  CHALLENGE_SPONSOR_ABI,
  REFERENCE_APP_ABI,
  SPONSOR_REGISTRY_ABI,
} from "../protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  MAX_WILL_PAY_GAS_CAP,
} from "../protocol/constants.js";
import {
  buildPaymentContext,
  decodeWillPayReturn,
  encodeWillPayCalldata,
} from "../protocol/paymentContext.js";
import { resolvePendingNonce } from "../rpc/client.js";
import {
  computeIntrinsicGas,
  recoverEoaPayer,
  validateSponsoredTxFields,
  type SponsoredTxUnsigned,
} from "../protocol/tx0x53.js";

export type CheckSeverity = "PASS" | "WARN" | "FAIL";

export interface PreflightCheck {
  id: string;
  label: string;
  severity: CheckSeverity;
  summary: string;
  details?: Record<string, string | number | boolean>;
}

export type PreflightVerdict = "ALLOW" | "WARN" | "BLOCK";

export interface PreflightReport {
  verdict: PreflightVerdict;
  timestamp: string;
  chainId: bigint;
  sender: Address;
  payer: Address;
  payerKind: "EOA" | "CONTRACT";
  intrinsicGas: bigint;
  recommendedGasLimit: bigint | null;
  worstCaseSponsorLiabilityWei: bigint;
  checks: PreflightCheck[];
}

export interface PreflightOptions {
  client: PublicClient;
  tx: SponsoredTxUnsigned;
  sender: Address;
  sponsorRegistry?: Address;
  /** Gas buffer multiplier percentage applied on top of eth_estimateGas (default: 125 = +25%). */
  gasBufferPercent?: number;
  /** Optional target contract ABI used to decode custom Solidity revert errors (e.g. ZeroInput()). */
  targetAbi?: Abi;
}

/**
 * Runs a 6-stage preflight analysis on a candidate 0x53 sponsored transaction BEFORE broadcast:
 *  1. 0x53 field bounds, fee ordering, and EIP-2028/0x53 intrinsic gas
 *  2. Sender account state (nonce match, code/delegation check, ordinary balance >= value)
 *  3. SponsorRegistry vault health (paused, lockedBalance > 0, withdraw_pending == 0)
 *  4. Payer authorization (EOA 65-byte ECDSA recovery OR Contract `willPay(PaymentContext)` eth_call)
 *  5. Target body simulation (`eth_call` revert-drain detection — warns that app reverts STILL burn sponsor quota!)
 *  6. Gas sizing & Pharos refund-buffer safety check (`eth_estimateGas` + 25% buffer)
 */
export async function runPreflightGuard(
  options: PreflightOptions,
): Promise<PreflightReport> {
  const {
    client,
    tx,
    sender: rawSender,
    sponsorRegistry = ATLANTIC_CONTRACTS.sponsorRegistry,
    gasBufferPercent = 125,
    targetAbi,
  } = options;

  const sender = getAddress(rawSender);
  const payer = getAddress(tx.payer);
  const checks: PreflightCheck[] = [];

  // ── 1. Payload shape, uint64 bounds, fee ordering, intrinsic gas ─────────
  const fieldErrors = validateSponsoredTxFields(tx);
  const intrinsicGas = computeIntrinsicGas(tx);

  let block: Awaited<ReturnType<PublicClient["getBlock"]>>;
  let chainIdNum: number;
  try {
    [block, chainIdNum] = await Promise.all([
      client.getBlock({ blockTag: "latest" }),
      client.getChainId(),
    ]);
  } catch (err) {
    // Missing latest-block/chain data is a hard preflight failure, not a crash:
    // fee and chain invariants cannot be verified without it.
    fieldErrors.push(
      `latest block/chain unavailable: ${err instanceof Error ? err.message : String(err)}`,
    );
    block = { baseFeePerGas: 0n } as Awaited<ReturnType<PublicClient["getBlock"]>>;
    chainIdNum = Number(tx.chainId);
  }
  const baseFeePerGas = block.baseFeePerGas ?? 0n;

  if (BigInt(chainIdNum) !== tx.chainId) {
    fieldErrors.push(
      `chainId mismatch: tx=${tx.chainId}, rpc=${chainIdNum}`,
    );
  }
  if (tx.maxFeePerGas < baseFeePerGas) {
    fieldErrors.push(
      `maxFeePerGas (${formatGwei(tx.maxFeePerGas)} gwei) < latest baseFee (${formatGwei(baseFeePerGas)} gwei)`,
    );
  }
  if (tx.gasLimit < intrinsicGas) {
    fieldErrors.push(
      `gasLimit (${tx.gasLimit}) < intrinsic gas (${intrinsicGas}, includes payerData bytes)`,
    );
  }

  checks.push({
    id: "payload_bounds",
    label: "0x53 Payload & Fee Invariants",
    severity: fieldErrors.length === 0 ? "PASS" : "FAIL",
    summary:
      fieldErrors.length === 0
        ? `Valid 14-field bounds; intrinsicGas=${intrinsicGas}, baseFee=${formatGwei(baseFeePerGas)} gwei`
        : fieldErrors.join(" | "),
    details: {
      intrinsicGas: intrinsicGas.toString(),
      baseFeePerGasWei: baseFeePerGas.toString(),
      gasLimit: tx.gasLimit.toString(),
    },
  });

  // ── 2. Sender state (nonce, code, ordinary balance for value) ────────────
  // Nonce resolution prefers the `pending` tag (queued mempool txs included);
  // falling back to `latest` is surfaced as a diagnostic, never silent.
  const [nonceResolutionOrNull, senderCodeResult, senderBalanceResult] =
    await Promise.all([
      resolvePendingNonce(client, sender).catch(() => null),
      client.getCode({ address: sender }).catch(() => null),
      client.getBalance({ address: sender }).catch(() => null),
    ]);
  const nonceResolution = nonceResolutionOrNull ?? {
    nonce: -1,
    latestNonce: -1,
    pendingNonce: null,
    source: "latest" as const,
    pendingSupported: false,
  };
  const senderNonce = nonceResolution.nonce;
  const senderCode = senderCodeResult;
  const senderBalance = senderBalanceResult;

  const senderIssues: string[] = [];
  const senderWarnings: string[] = [];
  if (!nonceResolutionOrNull) {
    senderIssues.push(
      "sender nonce unavailable from RPC (could not resolve pending/latest nonce) — default-deny",
    );
  }
  if (senderCode === null) {
    senderIssues.push(
      "sender code unavailable from RPC (could not verify empty/EIP-7702 delegation code) — default-deny",
    );
  }
  if (senderBalance === null) {
    senderIssues.push(
      "sender balance unavailable from RPC (could not verify value funding) — default-deny",
    );
  }
  if (nonceResolutionOrNull && !nonceResolution.pendingSupported) {
    senderWarnings.push(
      "RPC does not support the 'pending' nonce tag; fell back to 'latest' nonce — queued transactions for this sender may be missed (refresh and re-check before broadcast)",
    );
  }
  if (nonceResolutionOrNull && BigInt(senderNonce) !== tx.nonce) {
    // FAIL (not WARN): a stale/queued 0x53 nonce burns the sender's nonce+gas on
    // decline, so guardedSend must never broadcast a mismatched nonce.
    senderIssues.push(
      `nonce mismatch: tx.nonce=${tx.nonce}, on-chain nonce=${senderNonce} (expected ${senderNonce} from '${nonceResolution.source}' lookup, latest mined=${nonceResolution.latestNonce} — refresh the nonce before broadcasting)`,
    );
  }
  // Per spec: sender MUST have empty code or EIP-7702 delegation code (0xef0100...)
  const hasCode = Boolean(senderCode && senderCode !== "0x");
  const isDelegated = Boolean(
    senderCode && senderCode.toLowerCase().startsWith("0xef0100"),
  );
  if (hasCode && !isDelegated) {
    senderIssues.push(
      "sender has non-delegation contract code (0x53 requires empty code or EIP-7702 delegation)",
    );
  }
  if (senderBalance !== null && senderBalance < tx.value) {
    senderIssues.push(
      `sender ordinary balance (${formatEther(senderBalance)} PROS) < tx.value (${formatEther(tx.value)} PROS)`,
    );
  }

  checks.push({
    id: "sender_state",
    label: "Sender Nonce, Code & Value Balance",
    severity:
      senderIssues.length > 0
        ? "FAIL"
        : senderWarnings.length > 0
          ? "WARN"
          : "PASS",
    summary:
      senderIssues.length > 0
        ? senderIssues.join(" | ")
        : senderWarnings.length > 0
          ? senderWarnings.join(" | ")
          : `nonce=${senderNonce}, ordinaryBalance=${formatEther(senderBalance ?? 0n)} PROS`,
    details: {
      onChainNonce: nonceResolution.latestNonce,
      pendingNonce: nonceResolution.pendingNonce ?? -1,
      nonceSource: nonceResolution.source,
      pendingSupported: nonceResolution.pendingSupported,
      txNonce: tx.nonce.toString(),
      // "unknown" when the balance could not be read: never a stand-in zero.
      ordinaryBalanceWei: senderBalance?.toString() ?? "unknown",
      hasDelegationCode: isDelegated,
    },
  });

  // ── 2b. Sender Decline-Gas Reserve (advisory WARN only) ──────────────────
  // On Atlantic 0x53, if a sponsor declines at execution time, the transaction
  // is still included with status=0 and the sender pays gas from its ordinary
  // balance. Warn (never FAIL) when ordinary balance < value + worst-case gas
  // so valid sponsor-approved gasless transactions remain usable.
  const worstCaseDeclineGasWei = tx.gasLimit * tx.maxFeePerGas;
  const recommendedMinimumBalanceWei = tx.value + worstCaseDeclineGasWei;
  if (senderBalance === null) {
    checks.push({
      id: "sender_decline_gas",
      label: "Sender Decline-Gas Reserve",
      severity: "WARN",
      summary: `sender ordinary balance unavailable — cannot verify decline-gas reserve (recommended minimum ${formatEther(recommendedMinimumBalanceWei)} PROS = tx.value + worst-case gas)`,
      details: {
        ordinaryBalanceWei: "unknown",
        valueWei: tx.value.toString(),
        worstCaseDeclineGasWei: worstCaseDeclineGasWei.toString(),
        recommendedMinimumBalanceWei: recommendedMinimumBalanceWei.toString(),
        shortfallWei: "unknown",
      },
    });
  } else if (senderBalance < recommendedMinimumBalanceWei) {
    const shortfallWei = recommendedMinimumBalanceWei - senderBalance;
    checks.push({
      id: "sender_decline_gas",
      label: "Sender Decline-Gas Reserve",
      severity: "WARN",
      summary: `sender ordinary balance (${formatEther(senderBalance)} PROS) covers ${senderBalance >= tx.value ? "tx.value" : "less than tx.value"} but is below tx.value + worst-case decline gas (${formatEther(recommendedMinimumBalanceWei)} PROS; shortfall ${formatEther(shortfallWei)} PROS) — if the sponsor declines at execution, the sender must fund decline gas`,
      details: {
        ordinaryBalanceWei: senderBalance.toString(),
        valueWei: tx.value.toString(),
        worstCaseDeclineGasWei: worstCaseDeclineGasWei.toString(),
        recommendedMinimumBalanceWei: recommendedMinimumBalanceWei.toString(),
        shortfallWei: shortfallWei.toString(),
      },
    });
  } else {
    checks.push({
      id: "sender_decline_gas",
      label: "Sender Decline-Gas Reserve",
      severity: "PASS",
      summary: `ordinaryBalance (${formatEther(senderBalance)} PROS) covers tx.value + worst-case decline gas (${formatEther(recommendedMinimumBalanceWei)} PROS)`,
      details: {
        ordinaryBalanceWei: senderBalance.toString(),
        valueWei: tx.value.toString(),
        worstCaseDeclineGasWei: worstCaseDeclineGasWei.toString(),
        recommendedMinimumBalanceWei: recommendedMinimumBalanceWei.toString(),
        shortfallWei: "0",
      },
    });
  }

  // ── 3. SponsorRegistry Vault Eligibility ─────────────────────────────────
  const [payerCode, lockedBalance, withdrawal, registryPaused, vaultMaxGasPrice] =
    await Promise.all([
      client.getCode({ address: payer }).catch(() => null),
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "lockedBalanceOf",
          args: [payer],
        })
        .catch(() => null),
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "withdrawalOf",
          args: [payer],
        })
        .catch(() => null),
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "paused",
        })
        .catch(() => null),
      client
        .readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "maxGasPriceOf",
          args: [payer],
        })
        .catch(() => null),
    ]);

  // `null` means the code could not be read: that is not evidence of an EOA.
  const payerCodeUnavailable = payerCode === null;
  const payerKind: "EOA" | "CONTRACT" =
    payerCode && payerCode !== "0x" ? "CONTRACT" : "EOA";

  const worstCaseSponsorLiabilityWei = tx.gasLimit * tx.maxFeePerGas;
  const vaultFails: string[] = [];
  const vaultWarns: string[] = [];

  if (registryPaused === true) {
    vaultFails.push("SponsorRegistry is currently paused");
  } else if (registryPaused === null) {
    vaultWarns.push(
      `Could not read paused() from SponsorRegistry ${sponsorRegistry}`,
    );
  }
  if (lockedBalance === null) {
    vaultWarns.push(
      `Could not read lockedBalanceOf(${payer}) from SponsorRegistry ${sponsorRegistry}`,
    );
  } else {
    if (lockedBalance === 0n) {
      vaultFails.push("Payer SponsorRegistry lockedBalance is 0");
    } else if (lockedBalance < worstCaseSponsorLiabilityWei) {
      vaultFails.push(
        `lockedBalance (${formatEther(lockedBalance)} PROS) < worst-case tx fee (${formatEther(worstCaseSponsorLiabilityWei)} PROS)`,
      );
    }
  }
  if (withdrawal === null) {
    vaultWarns.push(
      `Could not read withdrawalOf(${payer}) from SponsorRegistry ${sponsorRegistry}`,
    );
  } else if (withdrawal[0] > 0n) {
    vaultFails.push(
      `Payer has pending withdrawal (${formatEther(withdrawal[0])} PROS); spec requires withdraw_pending_amount == 0`,
    );
  }
  if (vaultMaxGasPrice === null) {
    vaultWarns.push(
      `Could not read maxGasPriceOf(${payer}) from SponsorRegistry ${sponsorRegistry} — water-level and gas-price cap checks unavailable`,
    );
  } else if (vaultMaxGasPrice === 0n) {
    vaultFails.push(
      `maxGasPriceOf(${payer}) is 0 — no gas-price cap configured on SponsorRegistry (sponsorship disabled)`,
    );
  } else if (vaultMaxGasPrice > 0n && tx.maxFeePerGas > vaultMaxGasPrice) {
    vaultFails.push(
      `tx.maxFeePerGas (${formatGwei(tx.maxFeePerGas)} gwei) exceeds SponsorRegistry maxGasPriceOf (${formatGwei(vaultMaxGasPrice)} gwei)`,
    );
  }

  const waterLevel =
    lockedBalance !== null
      ? computeVaultWaterLevel(lockedBalance, vaultMaxGasPrice)
      : { waterLevelWei: null, marginAboveWaterLevelWei: null, belowWaterLevel: false };
  if (waterLevel.belowWaterLevel && waterLevel.waterLevelWei !== null) {
    vaultFails.push(
      `lockedBalance (${formatEther(lockedBalance!)} PROS) is below SponsorRegistry water level (${formatEther(waterLevel.waterLevelWei)} PROS) — node rejects with TX_SPONSOR_BELOW_WATER_LEVEL`,
    );
  }

  checks.push({
    id: "vault_eligibility",
    label: "SponsorRegistry Vault Eligibility",
    severity:
      vaultFails.length > 0
        ? "FAIL"
        : vaultWarns.length > 0
          ? "WARN"
          : "PASS",
    summary:
      vaultFails.length > 0
        ? vaultFails.join(" | ")
        : vaultWarns.length > 0
          ? vaultWarns.join(" | ")
          : `lockedBalance=${lockedBalance !== null ? formatEther(lockedBalance) : "?"} PROS, waterLevel=${waterLevel.waterLevelWei !== null ? `${formatEther(waterLevel.waterLevelWei)} PROS` : "n/a"}, pendingWithdraw=0, maxGasPrice=${vaultMaxGasPrice !== null ? `${formatGwei(vaultMaxGasPrice)} gwei` : "n/a"}, paused=false`,
    details: {
      sponsorRegistry,
      payerKind,
      lockedBalanceWei: lockedBalance?.toString() ?? "unknown",
      waterLevelWei: waterLevel.waterLevelWei?.toString() ?? "unknown",
      marginAboveWaterLevelWei:
        waterLevel.marginAboveWaterLevelWei?.toString() ?? "unknown",
      pendingWithdrawalWei: withdrawal ? withdrawal[0].toString() : "unknown",
      vaultMaxGasPriceWei: vaultMaxGasPrice?.toString() ?? "unknown",
      paused: registryPaused === null ? "unknown" : registryPaused,
    },
  });

  // ── 4. Payer Authorization (EOA ECDSA vs Contract willPay) ───────────────
  if (payerCodeUnavailable) {
    checks.push({
      id: "payer_auth",
      label: "Payer Authorization",
      severity: "FAIL",
      summary:
        "payer code unavailable from RPC (cannot select the EOA-signature or contract willPay check) — default-deny",
      details: { simulationUnavailable: true },
    });
  } else if (payerKind === "EOA") {
    try {
      const recovered = await recoverEoaPayer(tx, sender);
      if (recovered.toLowerCase() === payer.toLowerCase()) {
        checks.push({
          id: "payer_auth",
          label: "EOA Payer ECDSA Authorization",
          severity: "PASS",
          summary: `Valid 65-byte low-s signature recovering to payer ${payer}`,
        });
      } else {
        checks.push({
          id: "payer_auth",
          label: "EOA Payer ECDSA Authorization",
          severity: "FAIL",
          summary: `Signature recovered to ${recovered}, expected payer ${payer}`,
        });
      }
    } catch (err) {
      checks.push({
        id: "payer_auth",
        label: "EOA Payer ECDSA Authorization",
        severity: "FAIL",
        summary: err instanceof Error ? err.message : String(err),
      });
    }
  } else {
    const ctx = buildPaymentContext(tx, sender);
    const willPayData = encodeWillPayCalldata(ctx);
    const remainingGas =
      tx.gasLimit > intrinsicGas ? tx.gasLimit - intrinsicGas : 0n;
    const authGasAllowance =
      remainingGas < MAX_WILL_PAY_GAS_CAP ? remainingGas : MAX_WILL_PAY_GAS_CAP;

    if (authGasAllowance <= 0n) {
      checks.push({
        id: "payer_auth",
        label: "Contract Payer willPay(PaymentContext)",
        severity: "FAIL",
        summary: "No gas remaining after intrinsic gas for willPay call",
      });
    } else {
      try {
        const callRes = await client.call({
          account: sender,
          to: payer,
          data: willPayData,
          value: 0n,
          gas: authGasAllowance,
        });
        const decoded = decodeWillPayReturn(callRes.data ?? "0x");
        if (decoded.canonical && decoded.willing) {
          checks.push({
            id: "payer_auth",
            label: "Contract Payer willPay(PaymentContext)",
            severity: "PASS",
            summary:
              "willPay(PaymentContext) succeeded and returned canonical 32-byte true",
            details: { authGasAllowance: authGasAllowance.toString() },
          });
        } else {
          // Optional enrichment for ChallengeSponsor-compatible policies exposing checkPayment()
          const preview = await client
            .readContract({
              address: payer,
              abi: CHALLENGE_SPONSOR_ABI,
              functionName: "checkPayment",
              args: [ctx],
            })
            .catch(() => null);

          let reason = decoded.reason ?? "willPay did not return canonical true";
          const details: Record<string, string | number | boolean> = {};
          if (preview) {
            const [decisionIdx, reserveWei, remainingWei] = preview;
            const decisionName =
              CHALLENGE_DECISION_NAMES[decisionIdx] ?? `Code(${decisionIdx})`;
            reason = `${reason} [policy checkPayment=${decisionName}, reserve=${formatEther(reserveWei)} PROS, remaining=${formatEther(remainingWei)} PROS]`;
            details.policyDecision = decisionName;
            details.reserveWei = reserveWei.toString();
            details.remainingBudgetWei = remainingWei.toString();
          }

          checks.push({
            id: "payer_auth",
            label: "Contract Payer willPay(PaymentContext)",
            severity: "FAIL",
            summary: reason,
            details: Object.keys(details).length > 0 ? details : undefined,
          });
        }
      } catch (err) {
        // A revert is the sponsor contract's answer; a transport/RPC failure is
        // not. Both FAIL closed, but only a revert may be reported as the
        // sponsor's decision (same distinction as the body simulation below).
        const reverted =
          findRevertHexData(err) !== null ||
          /revert/i.test(extractRevertReason(err));
        checks.push({
          id: "payer_auth",
          label: "Contract Payer willPay(PaymentContext)",
          severity: "FAIL",
          summary: reverted
            ? `willPay reverted during simulation: ${extractRevertReason(err)}`
            : `willPay simulation unavailable (RPC/transport error, not a sponsor decision): ${extractRevertReason(err)} — default-deny`,
          ...(reverted ? {} : { details: { simulationUnavailable: true } }),
        });
      }
    }
  }

  // ── 5 & 6. Target Body Simulation (Revert-Drain Guard) & Gas Sizing ──────
  let recommendedGasLimit: bigint | null = null;

  if (tx.to !== null) {
    try {
      await client.call({
        account: sender,
        to: tx.to,
        data: tx.data,
        value: tx.value,
      });

      checks.push({
        id: "body_simulation",
        label: "Target Body Execution Simulation (Revert-Drain Guard)",
        severity: "PASS",
        summary: `eth_call to ${tx.to} succeeded with no application revert (simulation only — chain state may change before inclusion, so this is not a guarantee of on-chain execution)`,
      });

      try {
        const estimated = await client.estimateGas({
          account: sender,
          to: tx.to,
          data: tx.data,
          value: tx.value,
        });
        // Add payerData calldata gas + headroom for willPay execution + Pharos refund buffer.
        // M4 fix: also try a payer-aware eth_estimateGas (payer/payerData fields) per spec
        // guidance so heavy custom sponsors size accurately; keep the heuristic total as a
        // floor and take the max, so an RPC that silently ignores the extra fields (or a
        // mock) cannot undersize the limit. Implausible results (>100M gas, e.g. a tx hash
        // returned by a naive mock) are discarded.
        const payerDataExtraGas =
          computeIntrinsicGas(tx) -
          computeIntrinsicGas({ ...tx, payerData: "0x" });
        const willPayOverhead = payerKind === "CONTRACT" ? 65_000n : 0n;
        const heuristicTotal = estimated + payerDataExtraGas + willPayOverhead;
        let payerAwareEstimate: bigint | null = null;
        try {
          const req = (
            client as unknown as {
              request?: (args: {
                method: string;
                params: unknown;
              }) => Promise<unknown>;
            }
          ).request;
          if (typeof req === "function") {
            const raw = await req({
              method: "eth_estimateGas",
              params: [
                {
                  from: sender,
                  to: tx.to,
                  data: tx.data,
                  value: `0x${tx.value.toString(16)}`,
                  payer: tx.payer,
                  payerData: tx.payerData,
                },
              ],
            });
            if (typeof raw === "string" && /^0x[0-9a-fA-F]+$/.test(raw)) {
              const parsed = BigInt(raw);
              if (parsed > 0n && parsed <= 100_000_000n) {
                payerAwareEstimate = parsed;
              }
            }
          }
        } catch {
          payerAwareEstimate = null;
        }
        const rawTotal =
          payerAwareEstimate !== null && payerAwareEstimate > heuristicTotal
            ? payerAwareEstimate
            : heuristicTotal;
        recommendedGasLimit =
          (rawTotal * BigInt(gasBufferPercent)) / 100n;

        if (tx.gasLimit < rawTotal) {
          checks.push({
            id: "gas_sizing",
            label: "Gas Limit & Pharos Refund Buffer",
            severity: "FAIL",
            summary: `gasLimit (${tx.gasLimit}) is below estimated total (${rawTotal}); high OOG risk that still drains sponsor quota. Recommended: ${recommendedGasLimit}`,
            details: {
              bodyEstimate: estimated.toString(),
              recommendedGasLimit: recommendedGasLimit.toString(),
            },
          });
        } else if (tx.gasLimit < recommendedGasLimit) {
          checks.push({
            id: "gas_sizing",
            label: "Gas Limit & Pharos Refund Buffer",
            severity: "WARN",
            summary: `gasLimit (${tx.gasLimit}) is tight relative to Pharos's recommended +${gasBufferPercent - 100}% buffer (${recommendedGasLimit})`,
            details: {
              bodyEstimate: estimated.toString(),
              recommendedGasLimit: recommendedGasLimit.toString(),
            },
          });
        } else {
          checks.push({
            id: "gas_sizing",
            label: "Gas Limit & Pharos Refund Buffer",
            severity: "PASS",
            summary: `gasLimit (${tx.gasLimit}) covers estimate (${rawTotal}) with >=${gasBufferPercent - 100}% buffer`,
            details: {
              bodyEstimate: estimated.toString(),
              recommendedGasLimit: recommendedGasLimit.toString(),
            },
          });
        }
      } catch (estErr) {
        checks.push({
          id: "gas_sizing",
          label: "Gas Limit & Pharos Refund Buffer",
          severity: "WARN",
          summary: `Could not estimate target gas: ${extractRevertReason(estErr)}`,
        });
      }
    } catch (callErr) {
      // Distinguish a confirmed application revert (revert-drain risk) from a
      // simulation that simply could not run (transport/RPC failure). Both
      // FAIL closed, but only the former may be *claimed* as a revert.
      const revertLike =
        findRevertHexData(callErr) !== null ||
        /revert/i.test(extractRevertReason(callErr, targetAbi));
      checks.push({
        id: "body_simulation",
        label: "Target Body Execution Simulation (Revert-Drain Guard)",
        severity: "FAIL",
        summary: revertLike
          ? `REVERT-DRAIN RISK: Target call reverts (${extractRevertReason(callErr, targetAbi)}). On Pharos 0x53, an included app-level revert STILL consumes sponsor quota and charges gas to the payer!`
          : `Target body simulation unavailable (RPC/transport error, not a confirmed revert): ${extractRevertReason(callErr)} — default-deny`,
      });
    }
  } else {
    checks.push({
      id: "body_simulation",
      label: "Target Body Execution Simulation",
      severity: "WARN",
      summary: "Contract creation (to=null); skipping eth_call body simulation",
    });
  }

  const hasFail = checks.some((c) => c.severity === "FAIL");
  const hasWarn = checks.some((c) => c.severity === "WARN");
  const verdict: PreflightVerdict = hasFail
    ? "BLOCK"
    : hasWarn
      ? "WARN"
      : "ALLOW";

  return {
    verdict,
    timestamp: new Date().toISOString(),
    chainId: tx.chainId,
    sender,
    payer,
    payerKind,
    intrinsicGas,
    recommendedGasLimit,
    worstCaseSponsorLiabilityWei,
    checks,
  };
}

function findRevertHexData(err: unknown): Hex | null {
  if (!err || typeof err !== "object") return null;
  const visited = new Set<unknown>();
  let curr: unknown = err;
  while (curr && typeof curr === "object" && !visited.has(curr)) {
    visited.add(curr);
    const e = curr as {
      data?: unknown;
      cause?: unknown;
      details?: string;
      message?: string;
    };
    if (typeof e.data === "string" && /^0x[0-9a-fA-F]{8,}$/.test(e.data)) {
      return e.data as Hex;
    }
    if (e.data && typeof e.data === "object") {
      const nested = (e.data as { data?: unknown }).data;
      if (typeof nested === "string" && /^0x[0-9a-fA-F]{8,}$/.test(nested)) {
        return nested as Hex;
      }
    }
    const text = e.details || e.message || "";
    const match = text.match(/0x[0-9a-fA-F]{8,}/);
    if (match) return match[0] as Hex;
    curr = e.cause;
  }
  return null;
}

const DEFAULT_ERROR_ABIS: readonly Abi[] = [
  REFERENCE_APP_ABI as unknown as Abi,
  CHALLENGE_SPONSOR_ABI as unknown as Abi,
];

export function extractRevertReason(err: unknown, targetAbi?: Abi): string {
  const revertData = findRevertHexData(err);
  if (revertData && revertData !== "0x") {
    const abis: Abi[] = targetAbi
      ? [targetAbi, ...DEFAULT_ERROR_ABIS]
      : [...DEFAULT_ERROR_ABIS];
    for (const abi of abis) {
      try {
        const decoded = decodeErrorResult({ abi, data: revertData });
        const args = decoded.args?.length
          ? decoded.args.map((a) => String(a)).join(", ")
          : "";
        return `${decoded.errorName}(${args})`;
      } catch {
        // Try next ABI
      }
    }
    // Standard Error(string) / Panic(uint256) fallback via empty ABI
    try {
      const decoded = decodeErrorResult({ abi: [], data: revertData });
      const args = decoded.args?.length
        ? decoded.args.map((a) => String(a)).join(", ")
        : "";
      return `${decoded.errorName}(${args})`;
    } catch {
      return `custom error ${revertData.slice(0, 10)}`;
    }
  }
  if (err && typeof err === "object") {
    const e = err as { shortMessage?: string; details?: string; message?: string };
    return e.shortMessage || e.details || e.message || String(err);
  }
  return String(err);
}
