import { formatEther, formatGwei } from "viem";
import { explorerAddressUrl } from "../protocol/constants.js";
import type { BoundaryCaseOutcome, VerificationReport } from "./runner.js";
import type {
  VerificationAssertion,
  VerificationStatus,
} from "./assertions.js";

/** Distinct renderings for things that must never be confused with a measured zero. */
const UNKNOWN = "UNKNOWN";
const NOT_EXECUTED = "NOT_EXECUTED";
const NOT_APPLICABLE = "NOT_APPLICABLE";

const statusOf = (c: BoundaryCaseOutcome): VerificationStatus =>
  c.status ?? (c.passed ? "PASS" : "FAIL");

const cell = (value: string): string => value.replace(/\|/g, "/");

const count = (report: VerificationReport, status: VerificationStatus): number =>
  report.summary.statusCounts?.[status] ??
  report.cases.filter((c) => statusOf(c) === status).length;

const summaryLine = (report: VerificationReport): string =>
  `PASS ${count(report, "PASS")} · FAIL ${count(report, "FAIL")} · INCONCLUSIVE ${count(report, "INCONCLUSIVE")} · NOT_EXECUTED ${count(report, "NOT_EXECUTED")} — ${report.summary.totalCases} case(s)`;

const assertionLine = (a: VerificationAssertion): string =>
  `\`${a.status}\` (${a.mandatory ? "mandatory" : "optional"}) \`${a.id}\` — ${cell(a.label)}: expected ${cell(a.expected ?? "—")}, observed ${cell(a.observed ?? "unavailable")}${a.note ? ` (${cell(a.note)})` : ""}`;

const assertionsOf = (c: BoundaryCaseOutcome): VerificationAssertion[] =>
  c.assertions ?? [];

export function renderVerificationMarkdown(report: VerificationReport): string {
  const dryRun = report.mode === "DRY_RUN";
  const lines: string[] = [
    dryRun
      ? "# Pharos Sponsor Guard — Preflight Prediction Report (dry-run)"
      : "# Pharos Sponsor Guard — On-Chain Boundary Verification & Fee-Attribution Report",
    "",
    `- **Generated:** ${report.generatedAt} (time of this run — not a transaction timestamp)`,
    `- **Produced by:** \`${report.producedByCommit ?? "unknown"}\``,
    `- **Mode:** \`${report.mode}\``,
    ...(dryRun
      ? [
          "",
          "> No transactions were broadcast and no quota was spent. Every status below describes a **preflight prediction** against live state; on-chain outcomes were `NOT_EXECUTED`.",
        ]
      : []),
    `- **Network:** ${report.network} (Chain ID \`${report.chainId}\`)`,
    `- **Blocks observed:** initial \`#${report.initialBlock}\` → final \`#${report.finalBlock}\``,
    `- **Statuses:** ${summaryLine(report)}`,
    `- **SponsorRegistry:** [\`${report.sponsorRegistry}\`](${explorerAddressUrl(report.sponsorRegistry)})`,
    `- **ChallengeSponsor:** [\`${report.challengeSponsor}\`](${explorerAddressUrl(report.challengeSponsor)})`,
    `- **ReferenceApp:** [\`${report.targetApp}\`](${explorerAddressUrl(report.targetApp)})`,
    "",
    "Status meanings: `PASS` all mandatory assertions hold · `FAIL` a mandatory assertion is contradicted · `INCONCLUSIVE` required evidence was unavailable · `NOT_EXECUTED` the on-chain step was not performed in this mode.",
    "",
    "## 1. Account Balances & ChallengeSponsor Quota Snapshots",
    "",
    "### Accounts",
    "| Role | Address | Initial Block | Initial Nonce | Initial Balance (PROS) | Initial Quota (PROS) | Final Block | Final Nonce | Final Balance (PROS) | Final Quota (PROS) |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (let i = 0; i < report.initialAccounts.length; i++) {
    const init = report.initialAccounts[i];
    const fin = report.finalAccounts[i];
    lines.push(
      `| ${init.role} | \`${init.address}\` | \`#${init.blockNumber}\` | ${init.nonce} | ${init.ordinaryBalancePros} | ${init.challengeBudgetPros ?? UNKNOWN} | ${fin ? `#${fin.blockNumber}` : UNKNOWN} | ${fin?.nonce ?? UNKNOWN} | ${fin?.ordinaryBalancePros ?? UNKNOWN} | ${fin?.challengeBudgetPros ?? UNKNOWN} |`,
    );
  }
  if (report.initialAccounts.length === 0) {
    lines.push(`| *(no account snapshots in this run)* | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} |`);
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
    // An unreadable balance is a 0 placeholder in the snapshot: show it as unknown.
    const locked = (s: typeof init): string =>
      s.lockedBalanceUnknown ? UNKNOWN : formatEther(s.lockedBalanceWei);
    lines.push(
      `| ${init.label ?? "Sponsor"} | \`${init.sponsor}\` | ${locked(init)} | ${fin ? locked(fin) : UNKNOWN} | ${init.waterLevelWei !== null ? formatEther(init.waterLevelWei) : UNKNOWN} | ${marginWei !== null ? formatEther(marginWei) : UNKNOWN} | ${init.vaultMaxGasPriceWei !== null ? `${formatGwei(init.vaultMaxGasPriceWei)} gwei` : UNKNOWN} | ${init.pendingWithdrawalWei} | ${fin?.health ?? init.health} |`,
    );
  }

  lines.push(
    "",
    "## 2. Case Results & Fee Attribution",
    "",
    "| Case | Status | Preflight | Classification | Fee Bearer | Total Fee (PROS) | Explorer Link |",
    "| :--- | :---: | :---: | :--- | :--- | ---: | :--- |",
  );

  for (const c of report.cases) {
    const status = statusOf(c);
    const executed = status !== "NOT_EXECUTED";
    lines.push(
      `| **${c.id}** | ${status} | \`${c.preflightVerdict}\` | \`${c.attribution?.classification ?? (executed ? UNKNOWN : NOT_EXECUTED)}\` | \`${c.attribution?.feeBearer ?? (executed ? UNKNOWN : NOT_APPLICABLE)}\` | ${c.attribution ? formatEther(c.attribution.totalFeeWei) : executed ? UNKNOWN : NOT_EXECUTED} | ${c.txHash && c.explorerUrl ? `[\`${c.txHash.slice(0, 12)}...\`](${c.explorerUrl})` : NOT_EXECUTED} |`,
    );
  }

  lines.push("", "## 3. Assertions & Fee-Attribution Notes", "");
  for (const c of report.cases) {
    lines.push(`### ${c.title} (\`${statusOf(c)}\`)`);
    if (c.txHash) {
      lines.push(`- **Tx Hash:** [\`${c.txHash}\`](${c.explorerUrl})`);
    }
    if (c.attribution) {
      const a = c.attribution;
      const sponsored = a.txType?.toLowerCase() === "0x53";
      lines.push(
        `- **Block / Index:** \`#${a.blockNumber ?? UNKNOWN}\` / \`${a.transactionIndex ?? UNKNOWN}\``,
        `- **Gas Used / Effective Price:** \`${a.gasUsed}\` @ \`${formatGwei(a.effectiveGasPriceWei)} gwei\``,
        `- **Fee Split:** baseFee=\`${formatEther(a.baseFeeComponentWei)} PROS\`, priorityFee=\`${formatEther(a.priorityFeeComponentWei)} PROS\``,
        `- **Decision Source:** \`${a.sponsorDecisionSource ?? NOT_APPLICABLE}\``,
        `- **Evidence Confidence:** \`${a.evidenceConfidence}\` · **Trace:** \`${a.traceAvailability}\``,
        `- **Sender Ordinary Delta:** \`${a.senderOrdinaryDeltaWei !== null ? `${formatEther(a.senderOrdinaryDeltaWei)} PROS` : UNKNOWN}\``,
        `- **Payer Vault Delta (block-level):** \`${a.payerVaultDeltaWei !== null ? `${formatEther(a.payerVaultDeltaWei)} PROS` : sponsored ? UNKNOWN : NOT_APPLICABLE}\``,
        `- **ChallengeSponsor Quota Delta:** \`${a.quotaBeforeWei !== null && a.quotaAfterWei !== null ? `${formatEther(a.quotaBeforeWei)} -> ${formatEther(a.quotaAfterWei)} PROS` : sponsored ? UNKNOWN : NOT_APPLICABLE}\``,
      );
    }
    for (const n of c.notes) {
      lines.push(`- ${cell(n)}`);
    }
    const assertions = assertionsOf(c);
    if (assertions.length > 0) {
      lines.push("- **Assertions:**");
      for (const a of assertions) {
        lines.push(`  - ${assertionLine(a)}`);
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}

export function renderSubmissionProofMarkdown(
  report: VerificationReport,
  paths: { reportMarkdownPath?: string; reportJsonPath?: string } = {},
): string {
  const dryRun = report.mode === "DRY_RUN";
  const rows = report.cases
    .map((c) => {
      const a = c.attribution;
      const status = statusOf(c);
      const outcome = a
        ? `${a.status.toUpperCase()}`
        : status === "NOT_EXECUTED"
          ? `PREDICTED ${c.preflightVerdict}`
          : "NOT OBSERVED";
      // A dry run predicts; live, a case that did not pass carries its status in the row.
      const shown = dryRun || status === "PASS" ? outcome : `${status} — ${outcome.toLowerCase()}`;
      const sender = a?.sender ? `\`${a.sender.slice(0, 10)}...\`` : "—";
      const fee = a ? `\`${formatEther(a.totalFeeWei)} PROS\`` : status === "NOT_EXECUTED" ? `\`${NOT_EXECUTED}\`` : `\`${UNKNOWN}\``;
      const bearer = a?.feeBearer ?? (status === "NOT_EXECUTED" ? NOT_APPLICABLE : UNKNOWN);
      const link =
        c.txHash && c.explorerUrl
          ? `[\`${c.txHash.slice(0, 12)}...\`](${c.explorerUrl})`
          : "—";
      return `| **${c.id}** | \`${c.preflightVerdict}\` | \`${a?.txType ?? "—"}\` | ${shown} | ${sender} | ${fee} | \`${bearer}\` | ${link} |`;
    })
    .join("\n");
  // Why each case that did not pass did not pass, taken from its own assertions.
  const findings = report.cases
    .filter((c) => statusOf(c) !== "PASS")
    .map((c) => {
      const first =
        c.assertions?.find((x) => x.mandatory && x.status !== "PASS") ??
        c.assertions?.find((x) => x.status !== "PASS");
      const why = first ? `${first.label}${first.note ? ` — ${first.note}` : ""}` : c.broadcastError;
      return `- **${c.id}** — ${statusOf(c)}: ${cell(why ?? "see the full report")}`;
    })
    .join("\n");

  const quotaRows = report.initialAccounts
    .map((init, i) => {
      const fin = report.finalAccounts[i];
      return `| ${init.role} | \`${init.address}\` | \`#${init.blockNumber}\` | \`${init.challengeBudgetPros ?? UNKNOWN} PROS\` | \`${fin ? `#${fin.blockNumber}` : UNKNOWN}\` | \`${fin?.challengeBudgetPros ?? UNKNOWN} PROS\` |`;
    })
    .join("\n");

  const byId = new Map(report.cases.map((c) => [c.id, c]));
  const describeCase = (c: BoundaryCaseOutcome): string => {
    const a = c.attribution;
    if (a) {
      const payer =
        a.feeBearer === "SPONSOR_VAULT"
          ? "the sponsor vault"
          : a.feeBearer === "SENDER_ORDINARY_BALANCE"
            ? "the sender"
            : a.feeBearer;
      const senderDelta =
        a.senderOrdinaryDeltaWei !== null
          ? `sender balance delta ${formatEther(a.senderOrdinaryDeltaWei)} PROS`
          : "sender balance delta UNKNOWN";
      return `\`${c.id}\`: ${a.classification}, fee ${formatEther(a.totalFeeWei)} PROS paid by ${payer} (${senderDelta}; evidence confidence ${a.evidenceConfidence})`;
    }
    return `\`${c.id}\`: ${c.broadcastError ? `on-chain outcome not observed (${cell(c.broadcastError)})` : `on-chain step ${statusOf(c)}`}`;
  };
  // Every sentence below is generated from the cases' structured results; no outcome is asserted by the template itself.
  const summarizeGroup = (
    heading: string,
    ids: string[],
  ): string => {
    const found = ids
      .map((id) => byId.get(id))
      .filter((c): c is BoundaryCaseOutcome => Boolean(c));
    if (found.length === 0) {
      return `- **${heading}:** *Not executed in this run.*`;
    }
    const statuses = found.map(statusOf);
    const details = found.map(describeCase).join("; ");
    if (statuses.every((s) => s === "PASS") && report.mode === "LIVE") {
      return `- **${heading} (\`PASS\`):** ${details}.`;
    }
    if (statuses.every((s) => s === "PASS") && report.mode === "DRY_RUN") {
      return `- **${heading} (\`DRY_RUN PASS\`):** Preflight predictions matched for ${found.map((c) => `\`${c.id}\``).join(", ")} (no on-chain transactions broadcast; on-chain outcomes \`NOT_EXECUTED\`).`;
    }
    const groupStatus = statuses.includes("FAIL")
      ? "FAIL"
      : statuses.includes("INCONCLUSIVE")
        ? "INCONCLUSIVE"
        : "NOT_EXECUTED";
    return `- **${heading} (\`${groupStatus}\`):** ${details}.`;
  };

  const boundarySummaryLines = [
    summarizeGroup(
      "Boundary #1 — Identity & Call Isolation (`A1_IDENTITY_SPOOF`, `A2_CALL_ISOLATION`)",
      ["A1_IDENTITY_SPOOF", "A2_CALL_ISOLATION"],
    ),
    summarizeGroup(
      "Boundary #2 — Revert-Drain Prevention & Fee Attribution (`B2_APP_REVERT_ATTRIBUTION`, `B3_SELF_PAID_DIRECT_WILLPAY`)",
      ["B2_APP_REVERT_ATTRIBUTION", "B3_SELF_PAID_DIRECT_WILLPAY"],
    ),
    summarizeGroup(
      "Clean Control Transaction (`B4_ACCOUNT_B_CONTROL`)",
      ["B4_ACCOUNT_B_CONTROL"],
    ),
  ].join("\n");

  const control = byId.get("B4_ACCOUNT_B_CONTROL");
  const controlStatus = control ? statusOf(control) : "NOT_EXECUTED";

  return `# ${dryRun ? "Preflight Prediction (dry-run)" : "Boundary & Fee Attribution Proof"} — \`pharos-sponsor-guard\`

- **Track:** Track 2 — Reusable Preflight Guard, Fee-Attribution Parser & Pool Monitor (CLI + TypeScript SDK)
- **Mode:** \`${report.mode}\`${dryRun ? " — no transactions broadcast, no quota spent; statuses are preflight predictions" : ""}
- **Generated:** ${report.generatedAt} (time of this run — not a transaction timestamp)
${report.producedByCommit ? `- **Produced By:** \`${report.producedByCommit}\`\n` : ""}- **Network:** ${report.network} (Chain ID \`${report.chainId}\`)
- **Blocks observed:** \`#${report.initialBlock}\` -> \`#${report.finalBlock}\`
- **ChallengeSponsor:** [\`${report.challengeSponsor}\`](${explorerAddressUrl(report.challengeSponsor)})
- **ReferenceApp:** [\`${report.targetApp}\`](${explorerAddressUrl(report.targetApp)})
- **SponsorRegistry:** [\`${report.sponsorRegistry}\`](${explorerAddressUrl(report.sponsorRegistry)})
- **Summary:** \`${summaryLine(report)}\` | Account B Control: \`${controlStatus}\`

## 1. ${dryRun ? "Predicted Outcomes (dry-run — no transactions broadcast)" : "On-Chain Transactions & Boundary Evidence"}

| Boundary / Case | Preflight | Tx Type | Status | Sender | Actual Fee | Fee Bearer | Explorer Link |
| :--- | :---: | :---: | :---: | :--- | ---: | :--- | :--- |
${rows}
${findings ? `\n${findings}\n` : ""}
## 2. ChallengeSponsor \`remainingBudgetWei\` Before & After

| Role | Address | Start Block | Initial Budget | End Block | Final Budget |
| :--- | :--- | ---: | ---: | ---: | ---: |
${quotaRows || `| *(no account snapshots in this run)* | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} | ${NOT_APPLICABLE} |`}

## 3. ${dryRun ? "Predicted Outcomes" : "Observed Boundary Outcomes"}

${boundarySummaryLines}

## 4. Reproduction

Keyless — no private keys, no funded wallets, no quota spent (all a judge needs):

\`\`\`bash
npm ci
npm test
npm run judge-demo                      # offline: simulated scenarios, labelled
npm run verify-historical -- --offline  # offline: replay of the version-controlled evidence fixture
npm run verify-historical               # read-only: re-verify the historical transactions against the chain
npm run verify -- --dry-run             # read-only: preflight predictions against live budgets
\`\`\`

Optional live verification — **not needed for evaluation**. It broadcasts transactions and spends sponsor quota; it needs the holder's A/B/C test keys in a local \`.env\` and an explicit confirmation:

\`\`\`bash
npm run verify -- --confirm-live
\`\`\`

The immutable historical evidence (v1.1.0) is \`SUBMISSION_PROOF.md\` and \`reports/verification-report.*\`; this tool never overwrites those files.${
    paths.reportJsonPath && paths.reportMarkdownPath
      ? `\n\nMachine-readable copy of this report: [JSON](${paths.reportJsonPath}) · [Markdown](${paths.reportMarkdownPath}).`
      : ""
  }
`;
}
