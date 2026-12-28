// The profile LinkedIn field accepts a pasted URL and rejects anything that is not a personal profile. A real reader in
// India copies the address bar, which reads in.linkedin.com - LinkedIn serves country subdomains - and that URL was
// refused as "URL must be on linkedin.com" although it is the same profile on the same site. These cells pin the
// country subdomains and, just as important, that a company, job or post URL is still refused.
import { describe, expect, it } from "vitest";
import { validateAndNormalizeLinkedInUrl } from "@/lib/onboarding/step2";

describe("a LinkedIn profile URL copied from a country subdomain", () => {
  it("is accepted and normalized to the canonical profile URL", () => {
    const cases: Array<[string, string]> = [
      ["https://in.linkedin.com/in/suryakant-sahoo-1a2b3c", "suryakant-sahoo-1a2b3c"],
      ["https://uk.linkedin.com/in/john-doe", "john-doe"],
      ["https://de.linkedin.com/in/john-doe/", "john-doe"],
      ["in.linkedin.com/in/john-doe", "john-doe"],
      ["https://in.linkedin.com/in/john-doe?trk=public_profile", "john-doe"],
    ];
    for (const [url, handle] of cases) {
      const result = validateAndNormalizeLinkedInUrl(url);
      expect(result.valid, `${url} -> ${result.error ?? "ok"}`).toBe(true);
      expect(result.normalizedUrl, url).toBe(`https://www.linkedin.com/in/${handle}`);
    }
  });

  it("still refuses a company, job or post URL, whatever the subdomain", () => {
    for (const url of [
      "https://www.linkedin.com/company/acme",
      "https://in.linkedin.com/company/acme",
      "https://www.linkedin.com/jobs/view/123456",
      "https://www.linkedin.com/posts/john-doe_activity-123",
      "https://evil.example/in/john-doe",
      "https://linkedin.com.evil.example/in/john-doe",
    ]) {
      expect(validateAndNormalizeLinkedInUrl(url).valid, url).toBe(false);
    }
  });
});
