import {
  formatEther,
  formatGwei,
  getAddress,
  type Address,
  type PublicClient,
} from "viem";
import { BASE_SPONSOR_ABI, SPONSOR_REGISTRY_ABI } from "../protocol/abis.js";
import { ATLANTIC_CONTRACTS } from "../protocol/constants.js";

export type PoolHealth = "HEALTHY" | "WARNING" | "CRITICAL";

export interface SponsorPoolSnapshot {
  timestamp: string;
  blockNumber: bigint;
  baseFeePerGasWei: bigint;
  sponsorRegistry: Address;
  registryPaused: boolean;
  chainConfigAddress: Address | null;
  sponsor: Address;
  label?: string;
  payerKind: "EOA" | "CONTRACT";
  sponsorOwner: Address | null;
  lockedBalanceWei: bigint;
  vaultMaxGasPriceWei: bigint | null;
  pendingWithdrawalWei: bigint;
  withdrawalUnlockAt: bigint;
  /** Estimated number of average 150k-gas sponsored txs remaining at current baseFee (or 1 gwei floor). */
  estimatedTxRunway: bigint;
  health: PoolHealth;
  alerts: string[];
}

export interface MonitorOptions {
  client: PublicClient;
  sponsors: Array<{ address: Address; label?: string }>;
  sponsorRegistry?: Address;
  /** Warn when locked balance drops below this threshold in wei (default: 10 PHRS). */
  warnThresholdWei?: bigint;
  /** Critical alert when locked balance drops below this threshold in wei (default: 1 PHRS). */
  criticalThresholdWei?: bigint;
  /** Assumed average gas per sponsored tx for runway estimation (default: 150,000). */
  avgGasPerTx?: bigint;
}

const DEFAULT_WARN_WEI = 10n * 10n ** 18n;
const DEFAULT_CRITICAL_WEI = 1n * 10n ** 18n;
const DEFAULT_AVG_GAS = 150_000n;

/**
 * Fetches live SponsorRegistry vault metrics for one or more sponsors on Pharos Atlantic Testnet.
 */
export async function snapshotSponsorPools(
  options: MonitorOptions,
): Promise<SponsorPoolSnapshot[]> {
  const {
    client,
    sponsors,
    sponsorRegistry = ATLANTIC_CONTRACTS.sponsorRegistry,
    warnThresholdWei = DEFAULT_WARN_WEI,
    criticalThresholdWei = DEFAULT_CRITICAL_WEI,
    avgGasPerTx = DEFAULT_AVG_GAS,
  } = options;

  const [block, registryPaused, chainConfigAddress] = await Promise.all([
    client.getBlock({ blockTag: "latest" }),
    client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "paused",
      })
      .catch(() => false),
    client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "cfg",
      })
      .catch(() => null),
  ]);

  const baseFee = block.baseFeePerGas ?? 0n;
  const effectivePriceFloor = baseFee > 0n ? baseFee : 1_000_000_000n; // 1 gwei fallback
  const avgTxCostWei = avgGasPerTx * effectivePriceFloor;

  const results: SponsorPoolSnapshot[] = [];

  for (const item of sponsors) {
    const sponsor = getAddress(item.address);
    const [code, lockedBalance, withdrawal, owner, vaultMaxGasPrice] =
      await Promise.all([
        client.getCode({ address: sponsor }),
        client.readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "lockedBalanceOf",
          args: [sponsor],
        }),
        client.readContract({
          address: sponsorRegistry,
          abi: SPONSOR_REGISTRY_ABI,
          functionName: "withdrawalOf",
          args: [sponsor],
        }),
        client
          .readContract({
            address: sponsor,
            abi: BASE_SPONSOR_ABI,
            functionName: "owner",
          })
          .catch(() => null),
        client
          .readContract({
            address: sponsorRegistry,
            abi: SPONSOR_REGISTRY_ABI,
            functionName: "maxGasPriceOf",
            args: [sponsor],
          })
          .catch(() => null),
      ]);

    const payerKind: "EOA" | "CONTRACT" =
      code && code !== "0x" ? "CONTRACT" : "EOA";
    const pendingWithdrawalWei = withdrawal[0];
    const withdrawalUnlockAt = withdrawal[1];
    const estimatedTxRunway =
      avgTxCostWei > 0n ? lockedBalance / avgTxCostWei : 0n;

    const alerts: string[] = [];
    let health: PoolHealth = "HEALTHY";

    if (registryPaused) {
      health = "CRITICAL";
      alerts.push("SponsorRegistry is PAUSED — all sponsorships halted");
    }
    if (pendingWithdrawalWei > 0n) {
      health = "CRITICAL";
      alerts.push(
        `Pending withdrawal of ${formatEther(pendingWithdrawalWei)} PROS blocks ALL 0x53 sponsorship eligibility (spec requires withdraw_pending_amount == 0)`,
      );
    }
    if (lockedBalance <= criticalThresholdWei) {
      health = "CRITICAL";
      alerts.push(
        `Locked balance (${formatEther(lockedBalance)} PROS) <= critical threshold (${formatEther(criticalThresholdWei)} PROS)`,
      );
    } else if (lockedBalance <= warnThresholdWei) {
      if (health === "HEALTHY") health = "WARNING";
      alerts.push(
        `Locked balance (${formatEther(lockedBalance)} PROS) <= warning threshold (${formatEther(warnThresholdWei)} PROS)`,
      );
    }

    results.push({
      timestamp: new Date().toISOString(),
      blockNumber: block.number,
      baseFeePerGasWei: baseFee,
      sponsorRegistry,
      registryPaused: Boolean(registryPaused),
      chainConfigAddress,
      sponsor,
      label: item.label,
      payerKind,
      sponsorOwner: owner,
      lockedBalanceWei: lockedBalance,
      vaultMaxGasPriceWei: vaultMaxGasPrice,
      pendingWithdrawalWei,
      withdrawalUnlockAt,
      estimatedTxRunway,
      health,
      alerts,
    });
  }

  return results;
}

export function formatPoolSnapshotText(snap: SponsorPoolSnapshot): string {
  const title = snap.label
    ? `${snap.label} (${snap.sponsor})`
    : snap.sponsor;
  const lines = [
    `[${snap.health}] ${title} (${snap.payerKind})`,
    `  Block:              #${snap.blockNumber} (baseFee: ${formatGwei(snap.baseFeePerGasWei)} gwei)`,
    `  Locked Balance:     ${formatEther(snap.lockedBalanceWei)} PROS`,
    `  Vault Max GasPrice: ${snap.vaultMaxGasPriceWei !== null ? `${formatGwei(snap.vaultMaxGasPriceWei)} gwei` : "n/a"}`,
    `  Pending Withdrawal: ${formatEther(snap.pendingWithdrawalWei)} PROS (unlockAt: ${snap.withdrawalUnlockAt})`,
    `  Est. Tx Runway:     ~${snap.estimatedTxRunway.toLocaleString()} txs (at 150k gas/tx)`,
    `  Registry Paused:    ${snap.registryPaused}`,
  ];
  if (snap.alerts.length > 0) {
    lines.push("  Alerts:");
    for (const a of snap.alerts) {
      lines.push(`    - ${a}`);
    }
  }
  return lines.join("\n");
}
