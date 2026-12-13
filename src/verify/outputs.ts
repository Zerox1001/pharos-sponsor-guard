import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Project root (src/ and dist/ are both two levels below it). */
export const PROJECT_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * The v1.1.0 evidence files. They are immutable: no verification mode —
 * offline, dry-run, historical replay or live — may write to them.
 */
export const PROTECTED_HISTORICAL_PATHS = [
  "SUBMISSION_PROOF.md",
  "reports/verification-report.json",
  "reports/verification-report.md",
] as const;

const normalize = (path: string): string =>
  process.platform === "win32" ? resolve(path).toLowerCase() : resolve(path);

/**
 * Throws before any work is done when an output path would overwrite immutable
 * historical evidence. Paths are compared in full (resolved), so a file with
 * the same name in another directory is unaffected.
 */
export function assertOutputsAreNotProtected(
  paths: Array<string | undefined>,
  rootDir: string = PROJECT_ROOT,
): void {
  const protectedPaths = new Set(
    PROTECTED_HISTORICAL_PATHS.map((p) => normalize(join(rootDir, p))),
  );
  const clashes = paths.filter(
    (p): p is string => Boolean(p) && protectedPaths.has(normalize(p!)),
  );
  if (clashes.length > 0) {
    throw new Error(
      `Refusing to write to immutable historical evidence: ${clashes.join(", ")}. The v1.1.0 proof files are never overwritten by this tool — choose another output path.`,
    );
  }
}
