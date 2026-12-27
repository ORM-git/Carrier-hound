import { describe, expect, it } from "vitest";
import { normalizeSkillItems, parseResumeProfileRules } from "../resumeProfile";

/**
 * A parenthesised skill list must survive a PDF line wrap as one skill.
 *
 * Owner report 21 Dec, read off a live stored profile: it held "AWS (ECS, S3" and "Lambda)" beside a clean "AWS",
 * and two more profiles held "GCP (Dataflow" / "Vertex AI)" / "Rekognition)", "Python (Tkinter" / "Flask)" and
 * "Sensor Integration (DHT11" / "Ultrasonic)". The document named the services inside one parenthesis and the PDF
 * wrapped the line inside it, so the section reader saw two lines. The line-level join repairs a hyphen break and
 * knows nothing about brackets; the item-level join did, but it only ran when a stored row was read, so the damage
 * reached disk and stayed there.
 *
 * The rule pinned here: the parent stays whole. "AWS (ECS, S3, Lambda)" is what the section splitter already stores
 * for an intact line, so splitting the wrapped one would make the same resume parse two ways depending on where the
 * PDF broke, and "AWS" is already in the list on its own.
 */
describe("a bracketed skill list wrapped by the PDF", () => {
  it("comes back as one skill, exactly as the intact line reads", () => {
    const wrapped = parseResumeProfileRules("Priya Sharma\nBackend Engineer\n\nSkills\nAWS (ECS, S3,\nLambda), Docker\n");
    expect(wrapped.skills).toContain("AWS (ECS, S3, Lambda)");
    expect(wrapped.skills).not.toContain("AWS (ECS, S3");
    expect(wrapped.skills).not.toContain("Lambda)");
    expect(wrapped.skills).toContain("Docker");

    const intact = parseResumeProfileRules("Priya Sharma\nBackend Engineer\n\nSkills\nAWS (ECS, S3, Lambda), Docker\n");
    expect(intact.skills).toContain("AWS (ECS, S3, Lambda)");
  });

  it("repairs the other shapes the same profile set carried", () => {
    expect(normalizeSkillItems(["GCP (Dataflow", "Vertex AI)", "Rekognition)"])).toEqual(["GCP (Dataflow, Vertex AI, Rekognition)"]);
    expect(normalizeSkillItems(["Python (Tkinter", "Flask)"])).toEqual(["Python (Tkinter, Flask)"]);
    expect(normalizeSkillItems(["Sensor Integration (DHT11", "Ultrasonic)"])).toEqual(["Sensor Integration (DHT11, Ultrasonic)"]);
  });

  it("keeps a word whose opener was lost, and drops only the stray bracket", () => {
    // "VNet)" alone in the stored list: the document read "Virtual Network (VNet)" and the head of the line was lost
    // before the parenthesis. The word is the skill; the closing bracket makes it match nothing.
    expect(normalizeSkillItems(["VNet)"])).toEqual(["VNet"]);
    expect(normalizeSkillItems(["Azure VNet)", "Docker"])).toEqual(["Azure VNet", "Docker"]);
  });

  it("still splits a comma at depth zero, and still keeps a slash together", () => {
    expect(normalizeSkillItems(["Python, SQL"])).toEqual(["Python", "SQL"]);
    expect(normalizeSkillItems(["HTML5/CSS3"])).toEqual(["HTML5/CSS3"]);
    expect(normalizeSkillItems(["Node.js | Express"])).toEqual(["Node.js", "Express"]);
    expect(normalizeSkillItems(["Java [Spring Boot, Hibernate]"])).toEqual(["Java [Spring Boot, Hibernate]"]);
  });
});
