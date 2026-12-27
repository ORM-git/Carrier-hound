import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { interpretPytestRun, runPythonIdentityContract } from "../../../scripts/test-python-identity-contract";

// Row 209: a Python test file can report success while running no assertions. The identity-contract wrapper used to
// fall back to executing the pytest file as a plain script when pytest failed, and a pytest file run that way defines
// its test functions, asserts nothing and exits 0 - a recorded pass over zero tests. These cells pin the two halves of
// the fix: the runner only accepts a pytest run that collected tests, and a zero-test collection is a failure.

const pytestAvailable =
  spawnSync(process.platform === "win32" ? "python" : "python3", ["-m", "pytest", "--version"], { encoding: "utf8" }).status === 0;

describe("the Python identity contract runner (row 209)", () => {
  it("reads a pytest exit code as a result, not as a boolean", () => {
    expect(interpretPytestRun({ status: 0, stdout: "12 passed in 0.31s", stderr: "" }).ok).toBe(true);
    expect(interpretPytestRun({ status: 0, stdout: "no tests ran in 0.01s", stderr: "" }).ok).toBe(false);
    expect(interpretPytestRun({ status: 0, stdout: "", stderr: "" }).ok).toBe(false);
    expect(interpretPytestRun({ status: 5, stdout: "", stderr: "" })).toEqual({ ok: false, reason: "pytest collected no tests" });
    expect(interpretPytestRun({ status: 1, stdout: "1 failed", stderr: "" }).ok).toBe(false);
  });

  // The shape the row was filed for: a pytest file with no test functions. Running it as a plain script exits 0 having
  // asserted nothing, which is how the old fallback recorded a pass. The runner must reject it instead.
  it.skipIf(!pytestAvailable)("fails when the file collects no tests, instead of passing on a zero-assertion run", async () => {
    const dir = mkdtempSync(join(tmpdir(), "py-contract-"));
    try {
      const file = join(dir, "test_zero.py");
      writeFileSync(
        file,
        "# A pytest file with no test functions: pytest collects nothing, and a plain `python3 test_zero.py`\n" +
          "# exits 0 having asserted nothing - the pass this row removed.\n" +
          "def helper():\n    return 1\n",
      );
      await expect(runPythonIdentityContract({ testScript: file })).rejects.toThrow(/collected no tests/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
