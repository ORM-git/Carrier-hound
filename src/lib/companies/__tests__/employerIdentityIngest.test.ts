import { describe, expect, it } from "vitest";
import { employerIdentityIngestColumns } from "../employerIdentityIngest";

describe("employerIdentityIngestColumns (row 34 ingest wiring)", () => {
  it("returns employer_identity plus its version, with the display name as the employer claim", () => {
    const r = employerIdentityIngestColumns({
      company: "Acme Corp",
      source: "arbeitnow",
      source_type: "feed",
      source_job_id: "abc-1",
      apply_url: "https://jobs.acme.example/apply/1",
    });
    expect(typeof r.employer_identity_version).toBe("string");
    expect(r.employer_identity_version).toBe(r.employer_identity.contractVersion);
    expect(r.employer_identity.employer.decision).toBe("source_name");
    expect(r.employer_identity.employer.employer).toBe("Acme Corp");
    // No adapter emits agency declarations today: agency stays unknown, never guessed.
    expect(r.employer_identity.agency.classification).toBe("unknown");
  });

  it("never throws on a malformed apply_url; host evidence is just absent", () => {
    const r = employerIdentityIngestColumns({ company: "Globex", apply_url: "not a url" });
    expect(r.employer_identity.employer.employer).toBe("Globex");
  });

  it("reports unknown employer when no display name exists", () => {
    const r = employerIdentityIngestColumns({ source: "feed", source_type: "feed" });
    expect(r.employer_identity.employer.decision).toBe("unknown");
    expect(r.employer_identity.employer.employer).toBeNull();
  });
});
