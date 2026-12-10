import type { Address, Hex } from "viem";

/**
 * Pharos Atlantic Testnet (v0.19.0) network & native sponsored transaction (0x53) constants.
 * Protocol parameters are taken directly from PharosNetwork/pharos-proposal/proposals/sponsored_transaction.md.
 */
export const PHAROS_ATLANTIC = {
  name: "Pharos Atlantic Testnet",
  chainId: 688689n,
  nativeSymbol: "PROS",
  nativeDecimals: 18,
  publicRpcUrl: "https://atlantic.dplabs-internal.com/",
  explorerUrl: "https://atlantic.pharosscan.xyz",
} as const;

/** EIP-2718 transaction type byte for Pharos native sponsored transactions. */
export const SPONSORED_TX_TYPE = 0x53;
export const SPONSORED_TX_TYPE_HEX: Hex = "0x53";

/** Domain-separation byte appended to TX_TYPE for EOA payer digest. */
export const PAYER_AUTHORIZATION_MAGIC = 0x00;
export const PAYER_AUTHORIZATION_MAGIC_HEX: Hex = "0x00";

/** Maximum uint64 value enforced on chain_id, nonce, fee fields, and gas_limit in 0x53 payloads. */
export const MAX_UINT64 = (1n << 64n) - 1n;
export const MAX_UINT256 = (1n << 256n) - 1n;

/** secp256k1 curve order n and half-order n/2 (EIP-2 low-s constraint). */
export const SECP256K1_N =
  0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const SECP256K1_HALF_N = SECP256K1_N / 2n;

/** Contract payer authorization gas cap: min(G, 20,000,000). */
export const MAX_WILL_PAY_GAS_CAP = 20_000_000n;

/**
 * Pharos Atlantic SponsorRegistry water-level multiplier in gas units:
 * waterLevelWei = ATLANTIC_WATER_LEVEL_GAS_UNITS * maxGasPriceOf(payer)
 * (e.g., 200 PROS at a 10 gwei cap, 400 PROS at a 20 gwei cap).
 * A payer whose lockedBalance falls below this line is rejected with TX_SPONSOR_BELOW_WATER_LEVEL.
 *
 * shortcut: Derived from starter-kit docs/SPONSOR_POLICY_NOTES.md ("200 PROS at 10 gwei cap",
 * "400 PROS at 20 gwei cap"). Override via `MonitorOptions.waterLevelGasUnits` if chain params change.
 */
export const ATLANTIC_WATER_LEVEL_GAS_UNITS = 20_000_000_000n;

/** ERC-165 interface IDs probed by SponsorRegistry on contract deposits/top-ups. */
export const INTERFACE_IDS = {
  IERC165: "0x01ffc9a7" as Hex,
  INVALID: "0xffffffff" as Hex,
  ISPONSOR: "0x1e0cf379" as Hex, // bytes4(keccak256("willPay((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))"))
} as const;

/** Verified Atlantic Testnet (v0.19.0) contract addresses. */
export const ATLANTIC_CONTRACTS = {
  sponsorRegistry: "0x6971878d08a820dcd2ac83a879752788ade4f6c5" as Address,
  chainConfig: "0x3100000000000000000000000000000000000000" as Address,
  faucetSponsor: "0x0873E89858D3B08da1B7Bd63a8846a12FfdB1356" as Address,
  targetedSponsor: "0x78e4F60a08118F57b63f063bAC296cC38a4adA66" as Address,
  challengeSponsor: "0xfa219F1493D5ee63cEbC266327E40F0A299D431B" as Address,
  referenceApp: "0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983" as Address,
} as const;

/**
 * Public ChallengeSponsor A/B/C wallet addresses from the live boundary proof
 * (SUBMISSION_PROOF.md). Used ONLY to seed read-only dry-run preflights when no
 * private keys are loaded, so `verify --dry-run` can demonstrate real
 * ALLOW/BLOCK predictions key-lessly. Never used for signing/broadcasting.
 */
export const CHALLENGE_PUBLIC_ACCOUNTS = {
  accountA: "0x6b176265Ad5e7c71e1F5cA777AeCDF1402D8a8Bf" as Address,
  accountB: "0x795F5Bb699f7248D5ADb818b152543be7ECceb2b" as Address,
  accountC: "0xEfE928df91bd730b25C065bcf1cC533E25CE11b2" as Address,
} as const;

/** Pre-encoded ReferenceApp calldata for Step 2 exercises: run(uint256) selector 0xa444f5e9. */
export const REFERENCE_APP_CALLDATA = {
  allowedSelector: "0xa444f5e9" as Hex,
  /** run(1) — succeeds cleanly. */
  runSuccess:
    "0xa444f5e90000000000000000000000000000000000000000000000000000000000000001" as Hex,
  /** run(0) — reverts with ZeroInput(). */
  runRevert:
    "0xa444f5e90000000000000000000000000000000000000000000000000000000000000000" as Hex,
} as const;

export const ZERO_ADDRESS: Address =
  "0x0000000000000000000000000000000000000000";

export function explorerTxUrl(txHash: Hex): string {
  return `${PHAROS_ATLANTIC.explorerUrl}/tx/${txHash}`;
}

export function explorerAddressUrl(address: Address): string {
  return `${PHAROS_ATLANTIC.explorerUrl}/address/${address}`;
}
