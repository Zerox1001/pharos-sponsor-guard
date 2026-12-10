import { formatEther, formatGwei } from "viem";
import { explorerAddressUrl } from "../protocol/constants.js";
import type { BoundaryCaseOutcome, VerificationReport } from "./runner.js";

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
    const marginWei =
      fin?.marginAboveWaterLevelWei !== null &&
      fin?.marginAboveWaterLevelWei !== undefined
        ? fin.marginAboveWaterLevelWei
        : init.marginAboveWaterLevelWei;
    lines.push(
      `| ${init.label ?? "Sponsor"} | \`${init.sponsor}\` | ${formatEther(init.lockedBalanceWei)} | ${fin ? formatEther(fin.lockedBalanceWei) : "-"} | ${init.waterLevelWei !== null ? formatEther(init.waterLevelWei) : "-"} | ${marginWei !== null ? formatEther(marginWei) : "-"} | ${init.vaultMaxGasPriceWei !== null ? `${formatGwei(init.vaultMaxGasPriceWei)} gwei` : "-"} | ${formatEther(init.pendingWithdrawalWei)} | ${fin?.health ?? init.health} |`,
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
        `- **Decision Source:** \`${a.sponsorDecisionSource ?? "standard_tx"}\``,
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
      "Preflight flagged `ReferenceApp.run(0)` as `BLOCK (REVERT-DRAIN RISK: ZeroInput())` even though `willPay` returned `true`. On-chain execution proved the revert still deducted Account A's sponsor quota and billed the sponsor vault (`senderOrdinaryDeltaWei == 0`), contrasted against self-paid EIP-1559 tx `B3_SELF_PAID_DIRECT_WILLPAY`.",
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
${report.producedByCommit ? `- **Produced By Commit:** \`${report.producedByCommit}\`\n` : ""}- **Network:** ${report.network} (Chain ID \`${report.chainId}\`)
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

Key-less path (no submitter keys needed — dry-run seeds the public A/B/C proof
addresses above for read-only preflight predictions, zero quota spent):

\`\`\`bash
npm ci
npm test
npm run build
npm run verify -- --dry-run   # Seeds public A/B/C addresses; ALLOW/BLOCK predictions vs real budgets
npm run attribute -- <txHash from §1>   # Standalone fee attribution per hash (archive RPC)
\`\`\`

Keyed path (submitter-held A/B/C test keys; never commit .env):

\`\`\`bash
cp .env.example .env   # Populate held-back A / B / C test keys (never commit .env)
npm run verify                # Live on-chain verification against ChallengeSponsor
\`\`\`

Full machine-readable evidence is saved in [reports/verification-report.json](reports/verification-report.json) and [reports/verification-report.md](reports/verification-report.md).
`;
}
