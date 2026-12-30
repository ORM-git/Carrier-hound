import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

const cat = (title: string) => detectCategory(title, []);

describe("French fallback: the marker is the trigger", () => {
  it("maps French role words when a gender marker is present", () => {
    expect(cat("Ingénieur développement C++ (H/F)")).toBe("engineering");
    expect(cat("Technicien de maintenance chauffage froid (F/H)")).toBe("construction-trades");
    expect(cat("Second de cuisine H/F")).toBe("hospitality");
    expect(cat("Acheteur technique (H/F)")).toBe("logistics");
    expect(cat("Infirmier.e / Technicien.ne en électrophysiologie (F/H)")).toBe("healthcare");
    expect(cat("Technicien Contrôle Qualité (F/H/X)")).toBe("qa-testing");
    expect(cat("Responsable Recrutement et RH en Implant (H/F)")).toBe("hr");
    expect(cat("Développeur Java/Angular (H/F)")).toBe("engineering");
  });

  it("does not fire without a marker, however French the word looks", () => {
    expect(cat("Salesforce Lead Consultant")).toBe("other");
    expect(cat("Assistant Manager, Operations")).toBe("operations");
    // these two are already sales from the English branches; the French block must not change them
    expect(cat("Commercial Account Executive")).toBe("sales");
    expect(cat("Chargé of Partnerships")).toBe("sales");
  });

  it("reads chargé only as a phrase, never the bare word", () => {
    expect(cat("Chargé d'affaires travaux - F/H")).toBe("construction-trades");
    expect(cat("Chargé de maintenance (H/F)")).toBe("construction-trades");
    expect(cat("Chargé (H/F)")).toBe("other");
  });

  it("leaves the marker-bearing English titles to the English branches that already answer them", () => {
    expect(cat("Head of Internal Control, Operational Risk - CDI (F/H)")).toBe("finance");
  });

  it("does not treat an English weekday slash as a French marker", () => {
    expect(cat("After School Care Leader (M/T/Th/F: 2:30pm-5:30pm)")).toBe("other");
  });
});
