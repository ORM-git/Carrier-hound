/**
 * scripts/test-python-identity-contract.ts
 *
 * Runs the Python identity contract test suite (scripts/scraper/test_identity_contract.py) through pytest, which is the
 * only runner that can collect it, and fails when pytest collects no tests.
 *
 * Row 209: this used to fall back to running the file as a plain script (`python3 test_identity_contract.py`). A pytest
 * file has no `if __name__ == "__main__"` block, so that run defines the test functions, asserts nothing and exits 0 -
 * a recorded pass over zero tests. A missing pytest took the same path, because the fallback fired on any non-zero
 * pytest exit. A suite that passes when nothing ran is worse than no suite: the gate reports green for a contract
 * nobody checked. There is one runner now, and a run that collects nothing is a failure rather than a pass.
 */

import { spawnSync } from "child_process";
import * as path from "path";

export interface PytestRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * pytest's own exit codes: 5 means "no tests were collected". That is a failure here, not a pass - the whole point of
 * the row is that a green result has to mean tests ran.
 */
export function interpretPytestRun(run: PytestRun): { ok: boolean; reason?: string } {
  const output = `${run.stdout}\n${run.stderr}`.trim();
  if (run.status === 0) {
    if (/\bno tests ran\b/i.test(output)) return { ok: false, reason: "pytest exited 0 but reported that no tests ran" };
    const passed = output.match(/(\d+) passed/);
    if (!passed || Number(passed[1]) === 0) {
      return { ok: false, reason: "pytest exited 0 without reporting a single passing test" };
    }
    return { ok: true };
  }
  if (run.status === 5) return { ok: false, reason: "pytest collected no tests" };
  return { ok: false, reason: `pytest exited with status ${run.status}:\n${output}` };
}

export async function runPythonIdentityContract(options: { testScript?: string } = {}): Promise<void> {
  const repoRoot = path.resolve(__dirname, "..");
  const testScript = options.testScript ?? path.resolve(__dirname, "scraper/test_identity_contract.py");

  const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
  const missing: string[] = [];

  for (const cmd of candidates) {
    const res = spawnSync(cmd, ["-m", "pytest", testScript, "-q"], {
      cwd: repoRoot,
      env: { ...process.env, PYTHONPATH: repoRoot },
      encoding: "utf8",
    });
    if (res.error) {
      missing.push(`${cmd}: ${res.error.message}`);
      continue;
    }

    const verdict = interpretPytestRun({ status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" });
    if (verdict.ok) {
      console.log(`[PASS] Python identity contract tests passed via ${cmd} -m pytest:`);
      console.log((res.stdout || "").trim());
      return;
    }

    // A binary that answered is the answer: try the next candidate only when pytest itself is absent from this
    // interpreter. Never fall back to executing the file directly - that is the run this row removed.
    if (/No module named pytest/i.test(`${res.stderr || ""}${res.stdout || ""}`)) {
      missing.push(`${cmd}: pytest is not installed`);
      continue;
    }
    throw new Error(verdict.reason);
  }

  throw new Error(
    `Failed to run the Python identity contract through pytest: ${missing.join("; ") || "no python binary answered"}. ` +
      `Install pytest (pip install pytest) - running the file without it asserts nothing.`,
  );
}

if (require.main === module) {
  runPythonIdentityContract()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
