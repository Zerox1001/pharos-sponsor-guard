import {
  formatEther,
  formatGwei,
  getAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { BASE_SPONSOR_ABI, SPONSOR_REGISTRY_ABI } from "../protocol/abis.js";
import {
  ATLANTIC_CONTRACTS,
  ATLANTIC_WATER_LEVEL_GAS_UNITS,
} from "../protocol/constants.js";

export type PoolHealth = "HEALTHY" | "WARNING" | "CRITICAL";

export interface WaterLevelStatus {
  waterLevelWei: bigint | null;
  marginAboveWaterLevelWei: bigint | null;
  belowWaterLevel: boolean;
}

/**
 * Computes the SponsorRegistry water-level floor (`waterLevelGasUnits * maxGasPriceOf(payer)`)
 * and spendable margin above it. Shared by both the pool monitor and the preflight guard.
 */
export function computeVaultWaterLevel(
  lockedBalanceWei: bigint,
  vaultMaxGasPriceWei: bigint | null,
  waterLevelGasUnits: bigint = ATLANTIC_WATER_LEVEL_GAS_UNITS,
): WaterLevelStatus {
  if (vaultMaxGasPriceWei === null || vaultMaxGasPriceWei <= 0n) {
    return {
      waterLevelWei: null,
      marginAboveWaterLevelWei: null,
      belowWaterLevel: false,
    };
  }
  const waterLevelWei = vaultMaxGasPriceWei * waterLevelGasUnits;
  const marginAboveWaterLevelWei = lockedBalanceWei - waterLevelWei;
  return {
    waterLevelWei,
    marginAboveWaterLevelWei,
    belowWaterLevel: marginAboveWaterLevelWei < 0n,
  };
}

export interface SponsorPoolSnapshot {
  timestamp: string;
  blockNumber: bigint;
  /** Hash of `blockNumber`; every registry read of this snapshot was taken at that block. */
  blockHash?: Hex | null;
  baseFeePerGasWei: bigint;
  sponsorRegistry: Address;
  registryPaused: boolean | null;
  chainConfigAddress: Address | null;
  sponsor: Address;
  label?: string;
  payerKind: "EOA" | "CONTRACT";
  /** True when the sponsor's code could not be read: `payerKind` is then unverified. */
  payerKindUnverified?: boolean;
  sponsorOwner: Address | null;
  lockedBalanceWei: bigint;
  /** True when lockedBalanceOf could not be read: `lockedBalanceWei` is then a 0 placeholder, not an observation. */
  lockedBalanceUnknown?: boolean;
  vaultMaxGasPriceWei: bigint | null;
  /** Minimum locked balance required by SponsorRegistry (waterLevelGasUnits * vaultMaxGasPriceWei). */
  waterLevelWei: bigint | null;
  /** Spendable margin above the SponsorRegistry water level (negative = below cutoff). */
  marginAboveWaterLevelWei: bigint | null;
  pendingWithdrawalWei: bigint;
  withdrawalUnlockAt: bigint;
  /** Estimated number of average 150k-gas sponsored txs remaining from spendable margin above water level. */
  estimatedTxRunway: bigint;
  health: PoolHealth;
  alerts: string[];
}

export interface MonitorOptions {
  client: PublicClient;
  sponsors: Array<{ address: Address; label?: string }>;
  sponsorRegistry?: Address;
  /** Warn when spendable margin above water level drops below this threshold in wei (default: 25 PROS). */
  warnThresholdWei?: bigint;
  /** Critical alert when spendable margin above water level drops below this threshold in wei (default: 1 PROS). */
  criticalThresholdWei?: bigint;
  /** Water-level gas-unit multiplier (default: 20,000,000,000 = 400 PROS @ 20 gwei). */
  waterLevelGasUnits?: bigint;
  /** Assumed average gas per sponsored tx for runway estimation (default: 150,000). */
  avgGasPerTx?: bigint;
}

const DEFAULT_WARN_WEI = 25n * 10n ** 18n;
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
    waterLevelGasUnits = ATLANTIC_WATER_LEVEL_GAS_UNITS,
    avgGasPerTx = DEFAULT_AVG_GAS,
  } = options;

  // Resolve the block first so every registry read of this snapshot is pinned
  // to it (several `latest` reads are not guaranteed to share a chain state).
  const block = await client.getBlock({ blockTag: "latest" });
  const [registryPaused, chainConfigAddress] = await Promise.all([
    client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "paused",
        blockNumber: block.number,
      })
      .catch(() => null),
    client
      .readContract({
        address: sponsorRegistry,
        abi: SPONSOR_REGISTRY_ABI,
        functionName: "cfg",
        blockNumber: block.number,
      })
      .catch(() => null),
  ]);

  const baseFee = block.baseFeePerGas ?? 0n;
  const effectivePriceFloor = baseFee > 0n ? baseFee : 1_000_000_000n; // 1 gwei fallback
  const avgTxCostWei = avgGasPerTx * effectivePriceFloor;

  const results: SponsorPoolSnapshot[] = [];

  for (const item of sponsors) {
    const sponsor = getAddress(item.address);
    const [code, lockedBalanceRaw, withdrawalRaw, owner, vaultMaxGasPrice] =
      await Promise.all([
        client.getCode({ address: sponsor }).catch(() => null),
        client
          .readContract({
            address: sponsorRegistry,
            abi: SPONSOR_REGISTRY_ABI,
            functionName: "lockedBalanceOf",
            args: [sponsor],
            blockNumber: block.number,
          })
          .catch(() => null),
        client
          .readContract({
            address: sponsorRegistry,
            abi: SPONSOR_REGISTRY_ABI,
            functionName: "withdrawalOf",
            args: [sponsor],
            blockNumber: block.number,
          })
          .catch(() => null),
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
            blockNumber: block.number,
          })
          .catch(() => null),
      ]);

    const payerKindUnverified = code === null;
    const payerKind: "EOA" | "CONTRACT" =
      code && code !== "0x" ? "CONTRACT" : "EOA";
    // Read failures degrade to a CRITICAL snapshot for this sponsor only,
    // instead of aborting the whole monitor run (L6).
    const lockedBalance = lockedBalanceRaw ?? 0n;
    const withdrawal = withdrawalRaw ?? ([0n, 0n] as const);
    const pendingWithdrawalWei = withdrawal[0];
    const withdrawalUnlockAt = withdrawal[1];

    const { waterLevelWei, marginAboveWaterLevelWei, belowWaterLevel } =
      computeVaultWaterLevel(lockedBalance, vaultMaxGasPrice, waterLevelGasUnits);
    const spendableWei =
      marginAboveWaterLevelWei !== null
        ? marginAboveWaterLevelWei > 0n
          ? marginAboveWaterLevelWei
          : 0n
        : lockedBalance;
    const estimatedTxRunway =
      avgTxCostWei > 0n ? spendableWei / avgTxCostWei : 0n;

    const alerts: string[] = [];
    let health: PoolHealth = "HEALTHY";

    if (payerKindUnverified) {
      if (health === "HEALTHY") health = "WARNING";
      alerts.push(
        `Could not read the code of ${sponsor} — payer kind not verified`,
      );
    }
    if (lockedBalanceRaw === null) {
      health = "CRITICAL";
      alerts.push(
        `Could not read lockedBalanceOf(${sponsor}) from SponsorRegistry ${sponsorRegistry} — balance UNKNOWN`,
      );
    }
    if (withdrawalRaw === null) {
      health = "CRITICAL";
      alerts.push(
        `Could not read withdrawalOf(${sponsor}) from SponsorRegistry ${sponsorRegistry} — pending-withdrawal state unknown`,
      );
    }
    if (registryPaused === true) {
      health = "CRITICAL";
      alerts.push("SponsorRegistry is PAUSED — all sponsorships halted");
    } else if (registryPaused === null) {
      if (health === "HEALTHY") health = "WARNING";
      alerts.push(
        `Could not read paused() from SponsorRegistry ${sponsorRegistry} — pause state unknown`,
      );
    }
    if (vaultMaxGasPrice === null) {
      if (health === "HEALTHY") health = "WARNING";
      alerts.push(
        `Could not read maxGasPriceOf(${sponsor}) from SponsorRegistry — water-level floor check unavailable`,
      );
    }
    if (pendingWithdrawalWei > 0n) {
      health = "CRITICAL";
      alerts.push(
        `Pending withdrawal of ${formatEther(pendingWithdrawalWei)} PROS blocks ALL 0x53 sponsorship eligibility (spec requires withdraw_pending_amount == 0)`,
      );
    }
    if (waterLevelWei !== null && marginAboveWaterLevelWei !== null) {
      if (belowWaterLevel) {
        health = "CRITICAL";
        alerts.push(
          `Locked balance (${formatEther(lockedBalance)} PROS) is BELOW SponsorRegistry water level (${formatEther(waterLevelWei)} PROS at ${formatGwei(vaultMaxGasPrice!)} gwei cap) — sponsorship halted (TX_SPONSOR_BELOW_WATER_LEVEL)`,
        );
      } else if (marginAboveWaterLevelWei <= criticalThresholdWei) {
        health = "CRITICAL";
        alerts.push(
          `Margin above water level (${formatEther(marginAboveWaterLevelWei)} PROS above ${formatEther(waterLevelWei)} PROS floor) <= critical threshold (${formatEther(criticalThresholdWei)} PROS)`,
        );
      } else if (marginAboveWaterLevelWei <= warnThresholdWei) {
        if (health === "HEALTHY") health = "WARNING";
        alerts.push(
          `Margin above water level (${formatEther(marginAboveWaterLevelWei)} PROS above ${formatEther(waterLevelWei)} PROS floor) <= warning threshold (${formatEther(warnThresholdWei)} PROS)`,
        );
      }
    } else if (lockedBalance <= criticalThresholdWei) {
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
      blockHash: block.hash ?? null,
      baseFeePerGasWei: baseFee,
      sponsorRegistry,
      registryPaused,
      chainConfigAddress,
      sponsor,
      label: item.label,
      payerKind,
      payerKindUnverified,
      sponsorOwner: owner,
      lockedBalanceWei: lockedBalance,
      lockedBalanceUnknown: lockedBalanceRaw === null,
      vaultMaxGasPriceWei: vaultMaxGasPrice,
      waterLevelWei,
      marginAboveWaterLevelWei,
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
    `[${snap.health}] ${title} (${snap.payerKind}${snap.payerKindUnverified ? ", unverified" : ""})`,
    `  Block:              #${snap.blockNumber} (baseFee: ${formatGwei(snap.baseFeePerGasWei)} gwei)`,
    `  Locked Balance:     ${snap.lockedBalanceUnknown ? "UNKNOWN" : `${formatEther(snap.lockedBalanceWei)} PROS`}`,
    `  Vault Max GasPrice: ${snap.vaultMaxGasPriceWei !== null ? `${formatGwei(snap.vaultMaxGasPriceWei)} gwei` : "n/a"}`,
    `  Water Level Floor:  ${snap.waterLevelWei !== null ? `${formatEther(snap.waterLevelWei)} PROS` : "n/a"}`,
    `  Margin Above Floor: ${snap.marginAboveWaterLevelWei !== null ? `${formatEther(snap.marginAboveWaterLevelWei)} PROS` : "n/a"}`,
    `  Pending Withdrawal: ${formatEther(snap.pendingWithdrawalWei)} PROS (unlockAt: ${snap.withdrawalUnlockAt})`,
    `  Est. Tx Runway:     ~${snap.estimatedTxRunway.toLocaleString()} txs (from spendable margin @ current baseFee)`,
    `  Registry Paused:    ${snap.registryPaused === null ? "unknown" : snap.registryPaused}`,
  ];
  if (snap.alerts.length > 0) {
    lines.push("  Alerts:");
    for (const a of snap.alerts) {
      lines.push(`    - ${a}`);
    }
  }
  return lines.join("\n");
}
