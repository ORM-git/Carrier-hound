import { readFileSync } from "fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CompanyLogo from "../CompanyLogo";
import JobCardContent from "@/components/jobs/JobCardContent";
import type { LiveJob } from "@/lib/jobs/service";
import { LEGACY_MASKED_COMPANY_LABEL, MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

// CM mobile item 14: locked (free/guest) jobs get a silhouette with no protected identity in the DOM.
describe("CompanyLogo locked silhouette (item 14)", () => {
  const props = { company: "Acme Rockets", logoUrl: "https://cdn.example/acme.png", domain: "acme.com", applyUrl: "https://acme.com/jobs/1" };

  it("locked: no name, initial, alt, logo URL or domain lookup in the markup", () => {
    const html = renderToStaticMarkup(<CompanyLogo {...props} locked />);
    expect(html).toContain('data-testid="company-logo-locked"');
    expect(html).not.toMatch(/<img/);
    for (const leak of ["Acme", ">A<", "acme.com", "cdn.example", "unavatar"]) expect(html).not.toContain(leak);
  });

  it("unlocked: the genuine logo is shown", () => {
    const html = renderToStaticMarkup(<CompanyLogo {...props} />);
    expect(html).toContain('src="https://cdn.example/acme.png"');
    expect(html).toContain('alt="Acme Rockets logo"');
  });

  it("every job card/detail logo passes the lock, and locked company text is a placeholder, not CSS-blurred", () => {
    const page = readFileSync("src/app/jobs/page.tsx", "utf8");
    const card = readFileSync("src/components/jobs/JobCardContent.tsx", "utf8");
    // Intent, not literal: the card's isPro prop is what decides whether the unlocked logo renders, so assert the
    // value is the Pro decision the page actually made. The rule changed on 14 Dec (owner decision): an unresolved
    // billing answer is neither Pro nor Free, so the plan-gated slots are silent - proFieldsVisible is now the
    // definitive Pro answer and planUnknown marks the window. Pinning the old `isPro || !isProDefinitive` would
    // fail that correct refactor; pinning the derivation instead keeps a page that hands the card a constant out.
    expect(page).toMatch(/const planUnknown = [^;]*!isProDefinitive[^;]*entitlementUnknown[^;]*;/);
    expect(page).toMatch(/const proFieldsVisible = isPro && !planUnknown;/);
    expect(page).toMatch(/<JobCardContent\b[\s\S]*?isPro=\{proFieldsVisible\}/);
    expect(page).not.toMatch(/<JobCardContent\b[\s\S]*?isPro=\{(?:true|false)\}/);
    const detail = readFileSync("src/components/jobs/JobDetailView.tsx", "utf8");
    // Owner, 14 Dec (guest demo funnel): Pro is no longer the only way out of the lock - the demo flag is the other,
    // so the card derives the lock once and both logos take that decision. Still one derivation, still every call
    // site, and a constant still fails.
    // The derivation gained a third legitimate unlock in the card-entitlement pass: a row the server already opened
    // for this reader. Still one derivation, still both logos taking it, and a constant still fails.
    // Owner, 19 Dec 2026: this used to pin the derivation's spelling, which made it a spelling check rather than a
    // test of the rule. The rule is what the card renders, and the two cases below assert it: a comp_masked row is
    // blurred with no employer identity in the markup, and a row that is not comp_masked renders identity normally.
    // Both logos still take the lock from that one decision, which is what the count below keeps.
    expect(card.match(/<CompanyLogo\s+company=\{job\.company\}\s+locked=\{[^}]+\}/g)).toHaveLength(2);
    // Every logo and the menu still take the lock from the entitlement decision, never a constant: planLocked is
    // that decision, minus the window where the plan is unread (a lock that unlocks is its own wrong claim).
    expect(detail).toMatch(/const planLocked = !isUnlocked && !planUnknown;/);
    expect(detail.match(/<CompanyLogo\b[^>]*locked=\{planLocked\}/g)).toHaveLength(6);
    // The detail no longer carries a card menu: it went with the Hidden Jobs concept (owner, 26 Dec 2026), its only
    // row there being Remove From List. Every logo still takes the lock from planLocked, which the line above keeps.
    expect(detail).not.toMatch(/locked=\{(?:true|false)\}/);
    expect(card).not.toContain('{job.company || "Verified Employer"}');
    expect(detail).not.toMatch(/\{(job|simJob)\.company \|\| "Verified Employer"\}/);
  });
});

// Gradient-only masked tile (user-approved): no icon, palette from constants, pick from the opaque job id only.
describe("CompanyLogo masked gradient tile", () => {
  const base = { company: "Acme Rockets", logoUrl: "https://cdn.example/acme.png", domain: "acme.com" };
  it("renders a gradient tile with no svg icon, text or image", () => {
    const html = renderToStaticMarkup(<CompanyLogo {...base} locked maskSeed="job-1" />);
    expect(html).toContain("bg-gradient-to-br");
    expect(html).not.toMatch(/<svg|<img|<span/);
    for (const leak of ["Acme", "acme.com", "cdn.example"]) expect(html).not.toContain(leak);
  });
  it("colour depends on the job id, never on the company", () => {
    const a = renderToStaticMarkup(<CompanyLogo {...base} locked maskSeed="job-1" />);
    const b = renderToStaticMarkup(<CompanyLogo {...base} company="Zeta Corp" domain="zeta.io" locked maskSeed="job-1" />);
    expect(a).toBe(b);
    const picks = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((id) => renderToStaticMarkup(<CompanyLogo {...base} locked maskSeed={id} />)));
    expect(picks.size).toBeGreaterThan(2);
  });
  it("no seed gives one fixed tile; unlocked chain is unchanged", () => {
    expect(renderToStaticMarkup(<CompanyLogo {...base} locked />)).toBe(renderToStaticMarkup(<CompanyLogo company="Other" locked />));
    expect(renderToStaticMarkup(<CompanyLogo {...base} />)).toContain('alt="Acme Rockets logo"');
  });
});


describe("approved job-list palette", () => {
  const gradients = [
    "linear-gradient(160deg,#8ec5fc,#4a7de0)", "linear-gradient(160deg,#f6d365,#e0653a)",
    "linear-gradient(160deg,#a8e063,#3f9d4f)", "linear-gradient(160deg,#fbc2eb,#a64ac9)",
    "linear-gradient(160deg,#89f7fe,#3a8fd9)", "linear-gradient(160deg,#fda085,#d4456f)",
    "linear-gradient(160deg,#cfd9ff,#5d6ee0)", "linear-gradient(160deg,#ffe29f,#e08a2e)",
  ];
  it("uses all eight exact preview angles/stops without identity in locked DOM", () => {
    const rendered = Array.from({length:8},(_,i)=>renderToStaticMarkup(<CompanyLogo company="Secret Employer" domain="secret.example" logoUrl="https://secret.example/logo.png" locked maskSeed={String.fromCharCode(104+i)} maskedPalette="job-list-preview" />));
    for(const gradient of gradients) expect(rendered.some(html=>html.includes(gradient))).toBe(true);
    for(const html of rendered) { expect(html).not.toMatch(/Secret|secret|<img|<svg|<span/); }
    expect(rendered[0]).toBe(renderToStaticMarkup(<CompanyLogo company="Another Employer" locked maskSeed="h" maskedPalette="job-list-preview" />));
  });
  it("keeps unlocked logos and non-list default tiles unchanged", () => {
    const props={company:"Acme", logoUrl:"https://cdn.example/logo.png"};
    expect(renderToStaticMarkup(<CompanyLogo {...props} maskedPalette="job-list-preview" />)).toBe(renderToStaticMarkup(<CompanyLogo {...props} />));
    expect(renderToStaticMarkup(<CompanyLogo {...props} locked />)).not.toContain("background-image");
  });
  it("opts in phone job-list cards only, preserving desktop", () => {
    const source=readFileSync("src/components/jobs/JobCardContent.tsx","utf8");
    expect(source.match(/maskedPalette="job-list-preview"/g)).toHaveLength(1);
    const desktop=source.slice(source.indexOf("DESKTOP VIEW"),source.indexOf("MOBILE VIEW"));
    expect(desktop).not.toContain('maskedPalette="job-list-preview"');
  });
});

// Owner, 14 Dec (guest demo funnel): the demo flag is the one other way out of the lock, and it opens only what a
// guest is allowed to see. A card without the flag is locked exactly as it was, a comp_masked row keeps the place and
// the pay masked even with the flag, and each path is asserted here rather than inferred from the source scan above.
describe("the demo flag is the only other way out of the lock", () => {
  const job = {
    id: "lock-1",
    title: "Social Media Executive",
    company: "Acme Rockets",
    location: "Ahmedabad, Gujarat, India",
    country: "India",
    remote: false,
    remoteScope: "onsite",
    salary: "₹2,40,000 - ₹3,60,000 /yr",
    category: "marketing",
    type: "Full-time",
    description: "",
    skills: [],
    applyUrl: "https://example.test/apply",
    date: "",
    directSource: true,
    logoUrl: "https://cdn.example/acme.png",
    companyDomain: "acme.com",
  } as unknown as LiveJob;
  const props = {
    index: 0, isPro: false, isSaved: false, matchScore: null, isRecent: false, postedRelative: null,
    companyPills: [], getTagColorClass: () => "", formatRelativeTime: () => "", handleToggleApplied: () => {}, handleSaveJob: () => {},
    handleSelectJob: () => {}, handleLockedAction: () => {},
  };

  it("without the flag a guest card is locked: silhouette logo, placeholder company, locked place and pay", () => {
    const html = renderToStaticMarkup(<JobCardContent job={job} {...props} />);
    expect(html).toContain('data-testid="company-logo-locked"');
    expect(html).not.toContain("Acme Rockets");
    expect(html).not.toContain("cdn.example");
    expect(html).toContain("Company hidden");
    expect(html).toContain("Location locked");
    expect(html).toContain("Salary locked");
  });

  it("with the flag the card opens the company, the logo, the place and the pay", () => {
    const html = renderToStaticMarkup(<JobCardContent job={job} demoUnlocked {...props} />);
    expect(html).not.toContain('data-testid="company-logo-locked"');
    expect(html).toContain("Acme Rockets");
    expect(html).not.toContain("Verified Employer");
    expect(html).not.toContain("Company hidden");
    expect(html).not.toContain("Location locked");
    expect(html).not.toContain("Salary locked");
  });

  it("a comp_masked row keeps the place and the pay masked even with the flag", () => {
    const html = renderToStaticMarkup(<JobCardContent job={{ ...job, comp_masked: true } as LiveJob} demoUnlocked {...props} />);
    expect(html).toContain("Location locked");
    expect(html).toContain("Salary locked");
  });

  // Owner, 19 Dec 2026: "Company hidden" standing in for a company he cannot see is a text substitution he objected
  // to. A comp_masked row is blurred instead, and the employer is not in the markup at all - not blurred over, absent.
  it("a comp_masked row renders the blurred treatment, and no employer identity is in its markup", () => {
    // demoUnlocked, so the row would otherwise be open: the blur here can only be the mask's doing.
    const html = renderToStaticMarkup(<JobCardContent job={{ ...job, comp_masked: true } as LiveJob} demoUnlocked {...props} />);
    expect(html).toContain("blur-");
    expect(html).not.toContain("Acme Rockets");
    expect(html).not.toContain("cdn.example");
    expect(html).not.toContain("acme.com");
  });

  // Row 191, owner 20 Dec 20:18: the mask sentinel is not a company. A row whose company is the sentinel must never
  // print it, whatever the plan says - that label read as a verification claim on a paid promise that had nothing
  // behind it.
  it("never prints the mask sentinel as a company, even for a Pro reader", () => {
    const html = renderToStaticMarkup(
      <JobCardContent {...props} isPro job={{ ...job, company: LEGACY_MASKED_COMPANY_LABEL, comp_masked: undefined } as unknown as LiveJob} />
    );
    // The fixture carries the view's spelling; the card must print neither that nor itself as a name, and says the
    // label instead.
    expect(html).not.toContain(LEGACY_MASKED_COMPANY_LABEL);
    expect(html).toContain(MASKED_COMPANY_PLACEHOLDER);
  });

  // The other half: a row the server did not mask renders its identity normally, so the blur above is the mask's doing
  // and not a treatment the card applies to everyone.
  it("a row that is not comp_masked renders its employer normally", () => {
    const html = renderToStaticMarkup(<JobCardContent job={job} demoUnlocked {...props} />);
    expect(html).toContain("Acme Rockets");
    expect(html).not.toMatch(/blur-\[4px\][^>]*>\s*Acme Rockets/);
  });
});
