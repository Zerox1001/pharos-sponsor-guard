/**
 * Custom SponsorAdapter — offline example (mocked client, no keys, no RPC).
 *
 * The attribution engine is payer-agnostic: payer-specific evidence (which
 * approval event to read, how to interpret it) lives behind the public
 * `SponsorAdapter` interface. To support a sponsor whose policy speaks a
 * different event language, implement an adapter and pass `{ adapter }` to
 * `attributeTransactionFee` — the engine itself is not modified.
 *
 * The fixture below is a reverted 0x53 transaction paid by an "allow-list"
 * sponsor that emits `SponsorApproved(sender, txDigest)` instead of
 * ChallengeSponsor's `QuotaReserved`, with every historical balance read
 * unavailable (as on pruned public RPCs). Only an adapter that can read the
 * sponsor's own event can settle the fee bearer.
 *
 * Run: npx tsx examples/custom-adapter.ts
 */
import { pathToFileURL } from "node:url";
import {
  decodeEventLog,
  encodeEventTopics,
  formatEther,
  parseAbi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import {
  ATLANTIC_CONTRACTS,
  ChallengeSponsorAdapter,
  attributeTransactionFee,
  type SponsorAdapter,
  type SponsorLogLike,
} from "../src/index.js";

const ALLOW_LIST_SPONSOR_ABI = parseAbi([
  "event SponsorApproved(address indexed sender, bytes32 indexed txDigest)",
]);

const SPONSOR = "0x2222222222222222222222222222222222222222" as Address;
const SENDER = "0x1111111111111111111111111111111111111111" as Address;
const TARGET = "0x3333333333333333333333333333333333333333" as Address;
const TX_HASH = ("0x" + "cc".repeat(32)) as Hex;

/**
 * Reads the allow-list sponsor's approval event and inherits the default
 * adapter's conservative heuristics (contradictions stay unresolved).
 */
class AllowListSponsorAdapter extends ChallengeSponsorAdapter {
  override readonly id = "allow-list-sponsor";

  override supportsPayer(payer: Address): boolean {
    return payer.toLowerCase() === SPONSOR.toLowerCase();
  }

  override decodeSponsorEvents(
    logs: readonly SponsorLogLike[],
    payer: Address,
    sender: Address,
  ) {
    for (const log of logs) {
      if (log.address.toLowerCase() !== payer.toLowerCase()) continue;
      if (!log.topics.length) continue;
      try {
        const decoded = decodeEventLog({
          abi: ALLOW_LIST_SPONSOR_ABI,
          data: log.data,
          topics: log.topics as [Hex, ...Hex[]],
        });
        if (
          decoded.eventName === "SponsorApproved" &&
          decoded.args.sender.toLowerCase() === sender.toLowerCase()
        ) {
          // This sponsor has no quota concept: nothing was reserved.
          return { hasApprovalLog: true, quotaReservedWei: null };
        }
      } catch {
        // Not an event this sponsor's policy emits — keep looking.
      }
    }
    return { hasApprovalLog: false, quotaReservedWei: null };
  }
}

/** Deterministic fixture: reverted 0x53 tx with a SponsorApproved log; every historical read is unavailable. */
function fixtureClient(): PublicClient {
  const block = { number: "0x20ac6a0", hash: ("0x" + "11".repeat(32)) as Hex };
  const approvalLog = {
    address: SPONSOR,
    topics: encodeEventTopics({
      abi: ALLOW_LIST_SPONSOR_ABI,
      eventName: "SponsorApproved",
      args: { sender: SENDER, txDigest: ("0x" + "dd".repeat(32)) as Hex },
    }),
    data: "0x",
    logIndex: "0x0",
  };
  const pruned = async () => {
    throw new Error("pruned historical state (fixture)");
  };
  return {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_getTransactionByHash") {
        return {
          hash: TX_HASH,
          type: "0x53",
          from: SENDER,
          to: TARGET,
          nonce: "0x5",
          value: "0x0",
          gas: "0x249f0",
          input: "0x",
          blockNumber: block.number,
          blockHash: block.hash,
          transactionIndex: "0x0",
          payer: SPONSOR,
          payerData: "0x",
        };
      }
      if (method === "eth_getTransactionReceipt") {
        return {
          transactionHash: TX_HASH,
          type: "0x53",
          status: "0x0",
          from: SENDER,
          to: TARGET,
          blockNumber: block.number,
          blockHash: block.hash,
          transactionIndex: "0x0",
          gasUsed: "0x85da",
          cumulativeGasUsed: "0x85da",
          effectiveGasPrice: "0x3b9aca00",
          logs: [approvalLog],
        };
      }
      if (method === "debug_traceTransaction") {
        throw new Error("debug_traceTransaction is not available on this endpoint (fixture)");
      }
      throw new Error(`Unexpected RPC (fixture): ${method}`);
    },
    getBlock: async () => ({ number: 0x20ac6a0n, hash: block.hash, baseFeePerGas: 1_000_000_000n }),
    getBalance: pruned,
    readContract: pruned,
  } as unknown as PublicClient;
}

export async function runCustomAdapterDemo(): Promise<string[]> {
  const lines: string[] = [];
  const say = (s: string) => {
    lines.push(s);
    console.log(s);
  };
  const describe = async (label: string, adapter?: SponsorAdapter) => {
    const result = await attributeTransactionFee(
      fixtureClient(),
      TX_HASH,
      ATLANTIC_CONTRACTS.sponsorRegistry,
      undefined,
      adapter ? { adapter } : undefined,
    );
    say(`[${label}] classification=${result.classification}  confidence=${result.evidenceConfidence}  feeBearer=${result.feeBearer}`);
    say(`           decision source=${result.sponsorDecisionSource ?? "none"}  fee=${formatEther(result.totalFeeWei)} PROS  reasons=${result.reasons.join(", ")}`);
  };

  say("pharos-sponsor-guard — CUSTOM SPONSOR ADAPTER EXAMPLE (offline: mocked client, no keys, no RPC)");
  say("Fixture: reverted 0x53 tx paid by an allow-list sponsor emitting SponsorApproved(sender, txDigest);");
  say("          historical balance/vault/quota reads are unavailable. Same evidence for both runs.");
  say("");
  await describe("DEFAULT ADAPTER  ");
  say("           -> cannot read this sponsor's approval event and nothing else is observable: it refuses to guess.");
  await describe("CUSTOM ADAPTER  ", new AllowListSponsorAdapter());
  say("           -> the adapter taught the same engine to read SponsorApproved: a transaction-specific decision.");
  say("");
  say("No transactions were broadcast.");
  return lines;
}

const isMain =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]!).href;
if (isMain) {
  runCustomAdapterDemo().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
