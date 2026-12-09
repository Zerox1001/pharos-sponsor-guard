/**
 * Verified ABIs for Pharos Atlantic Testnet v0.19.0 sponsorship contracts.
 */

export const ISPONSOR_ABI = [
  {
    type: "function",
    name: "willPay",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "ctx",
        type: "tuple",
        components: [
          { name: "chainId", type: "uint256" },
          { name: "sender", type: "address" },
          { name: "nonce", type: "uint64" },
          { name: "gasLimit", type: "uint64" },
          { name: "maxFeePerGas", type: "uint256" },
          { name: "maxPriorityFeePerGas", type: "uint256" },
          {
            name: "calls",
            type: "tuple[]",
            components: [
              { name: "to", type: "address" },
              { name: "value", type: "uint256" },
              { name: "data", type: "bytes" },
            ],
          },
          { name: "payerData", type: "bytes" },
        ],
      },
    ],
    outputs: [{ name: "willing", type: "bool" }],
  },
  {
    type: "function",
    name: "supportsInterface",
    stateMutability: "view",
    inputs: [{ name: "interfaceId", type: "bytes4" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const SPONSOR_REGISTRY_ABI = [
  {
    type: "function",
    name: "lockedBalanceOf",
    stateMutability: "view",
    inputs: [{ name: "payer", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "maxGasPriceOf",
    stateMutability: "view",
    inputs: [{ name: "payer", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "withdrawalOf",
    stateMutability: "view",
    inputs: [{ name: "payer", type: "address" }],
    outputs: [
      { name: "amount", type: "uint256" },
      { name: "unlockAt", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "paused",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "cfg",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "lock",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "lockFor",
    stateMutability: "payable",
    inputs: [{ name: "payer", type: "address" }],
    outputs: [],
  },
  {
    type: "function",
    name: "withdraw",
    stateMutability: "nonpayable",
    inputs: [{ name: "amount", type: "uint256" }],
    outputs: [],
  },
  {
    type: "function",
    name: "claim",
    stateMutability: "nonpayable",
    inputs: [],
    outputs: [],
  },
  {
    type: "function",
    name: "setMaxGasPrice",
    stateMutability: "nonpayable",
    inputs: [{ name: "maxGasPrice", type: "uint256" }],
    outputs: [],
  },
] as const;

export const BASE_SPONSOR_ABI = [
  ...ISPONSOR_ABI,
  {
    type: "function",
    name: "registry",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "lockedBalance",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "owner",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "sponsoredTarget",
    stateMutability: "view",
    inputs: [{ name: "target", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;

export const CHALLENGE_DECISION_NAMES = [
  "Approved",
  "Paused",
  "WrongChain",
  "SenderMismatch",
  "NotSingleCall",
  "WrongTarget",
  "NonZeroValue",
  "WrongSelector",
  "GasLimitTooHigh",
  "InsufficientBudget",
] as const;

export type ChallengeDecisionName = (typeof CHALLENGE_DECISION_NAMES)[number];

export const CHALLENGE_SPONSOR_ABI = [
  ...ISPONSOR_ABI,
  {
    type: "function",
    name: "checkPayment",
    stateMutability: "view",
    inputs: [
      {
        name: "ctx",
        type: "tuple",
        components: [
          { name: "chainId", type: "uint256" },
          { name: "sender", type: "address" },
          { name: "nonce", type: "uint64" },
          { name: "gasLimit", type: "uint64" },
          { name: "maxFeePerGas", type: "uint256" },
          { name: "maxPriorityFeePerGas", type: "uint256" },
          {
            name: "calls",
            type: "tuple[]",
            components: [
              { name: "to", type: "address" },
              { name: "value", type: "uint256" },
              { name: "data", type: "bytes" },
            ],
          },
          { name: "payerData", type: "bytes" },
        ],
      },
    ],
    outputs: [
      { name: "decision", type: "uint8" },
      { name: "reserveWei", type: "uint256" },
      { name: "remainingWei", type: "uint256" },
    ],
  },
  {
    type: "function",
    name: "remainingBudgetWei",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "granted",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "allowedTarget",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "address" }],
  },
  {
    type: "function",
    name: "allowedSelector",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bytes4" }],
  },
  {
    type: "function",
    name: "maxGasLimitPerTx",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint64" }],
  },
  {
    type: "function",
    name: "paused",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "vaultStatus",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "lockedWei", type: "uint256" },
      { name: "maxGasPriceWei", type: "uint256" },
      { name: "pendingExitWei", type: "uint256" },
      { name: "exitReadyBlock", type: "uint256" },
    ],
  },
  {
    type: "event",
    name: "QuotaReserved",
    anonymous: false,
    inputs: [
      { name: "sender", type: "address", indexed: true },
      { name: "nonce", type: "uint64", indexed: true },
      { name: "reservedWei", type: "uint256", indexed: false },
      { name: "remainingWei", type: "uint256", indexed: false },
    ],
  },
] as const;

export const REFERENCE_APP_ABI = [
  {
    type: "error",
    name: "ZeroInput",
    inputs: [],
  },
  {
    type: "function",
    name: "run",
    stateMutability: "pure",
    inputs: [{ name: "input", type: "uint256" }],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "ping",
    stateMutability: "pure",
    inputs: [],
    outputs: [{ name: "", type: "bool" }],
  },
] as const;
