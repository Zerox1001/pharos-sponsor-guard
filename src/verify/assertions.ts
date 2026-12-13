/**
 * Verification status of a case (or of a single assertion):
 * - PASS:          all mandatory assertions are established.
 * - FAIL:          at least one mandatory assertion is contradicted.
 * - INCONCLUSIVE:  required evidence is unavailable or insufficient (and nothing
 *                  is contradicted). Never reported as PASS or as a failure of
 *                  the thing being verified.
 * - NOT_EXECUTED:  the verification was intentionally not performed in this mode.
 */
export type VerificationStatus =
  | "PASS"
  | "FAIL"
  | "INCONCLUSIVE"
  | "NOT_EXECUTED";

/**
 * One independently evaluated, machine-readable claim. `expected`/`observed`
 * carry exact values (wei as decimal strings) so a reader can re-check the
 * comparison without trusting the verdict.
 */
export interface VerificationAssertion {
  /** Stable id, e.g. `classification`, `fee_wei`, `quota_reservation_wei`. */
  id: string;
  label: string;
  /** Mandatory assertions decide the status of their case; optional ones are reported only. */
  mandatory: boolean;
  status: VerificationStatus;
  expected?: string;
  observed?: string;
  note?: string;
}

/**
 * Derives a status from assertions so that no caller can report a stronger
 * conclusion than the underlying observations support.
 */
export function evaluateVerificationStatus(
  assertions: readonly VerificationAssertion[],
): VerificationStatus {
  const mandatory = assertions.filter((a) => a.mandatory);
  if (mandatory.every((a) => a.status === "NOT_EXECUTED")) {
    return "NOT_EXECUTED";
  }
  if (mandatory.some((a) => a.status === "FAIL")) return "FAIL";
  if (mandatory.some((a) => a.status !== "PASS")) return "INCONCLUSIVE";
  return "PASS";
}

const known = (value: string | null | undefined): value is string =>
  value !== undefined && value !== null;

/**
 * PASS when expected and observed are both known and equal, FAIL when both are
 * known and differ, INCONCLUSIVE when either side is unavailable (a missing
 * observation is never treated as a match or a mismatch).
 */
export function checkAssertion(spec: {
  id: string;
  label: string;
  expected?: string | null;
  observed?: string | null;
  mandatory?: boolean;
  note?: string;
}): VerificationAssertion {
  const status: VerificationStatus = !known(spec.expected) || !known(spec.observed)
    ? "INCONCLUSIVE"
    : spec.expected === spec.observed
      ? "PASS"
      : "FAIL";
  return {
    id: spec.id,
    label: spec.label,
    mandatory: spec.mandatory ?? true,
    status,
    ...(spec.expected !== undefined && spec.expected !== null
      ? { expected: spec.expected }
      : {}),
    ...(spec.observed !== undefined && spec.observed !== null
      ? { observed: spec.observed }
      : {}),
    ...(spec.note ? { note: spec.note } : {}),
  };
}

/** An assertion whose status is stated directly (e.g. an availability observation). */
export function stateAssertion(
  id: string,
  label: string,
  status: VerificationStatus,
  note?: string,
  mandatory = false,
): VerificationAssertion {
  return { id, label, mandatory, status, ...(note ? { note } : {}) };
}

export function countByStatus(
  statuses: readonly VerificationStatus[],
): Record<VerificationStatus, number> {
  const counts: Record<VerificationStatus, number> = {
    PASS: 0,
    FAIL: 0,
    INCONCLUSIVE: 0,
    NOT_EXECUTED: 0,
  };
  for (const s of statuses) counts[s]++;
  return counts;
}
