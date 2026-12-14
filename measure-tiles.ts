import { readFileSync } from "node:fs";
import { jobLevel, levelFromTitle, fieldsForTitle } from "./src/lib/jobs/recommendations";

const rows = JSON.parse(readFileSync("./sample.json", "utf8")) as any[];
let skills = 0, level = 0, titleLevel = 0, industry = 0;
let hasSkillsArr = 0, hasDesc = 0, hasCategory = 0;
for (const r of rows) {
  const skillsArr = Array.isArray(r.skills) ? r.skills.filter((s: any) => typeof s === "string" && s.trim()) : [];
  const desc = typeof r.description === "string" ? r.description.trim() : "";
  if (skillsArr.length) hasSkillsArr++;
  if (desc) hasDesc++;
  if (r.category) hasCategory++;
  if (skillsArr.length || desc) skills++;
  if (jobLevel(r).level !== null) level++;
  if (levelFromTitle(r.title) !== null) titleLevel++;
  if (fieldsForTitle(r.title).size > 0 || r.category) industry++;
}
const pct = (n: number) => ((n / rows.length) * 100).toFixed(1) + "%";
console.log("rows", rows.length);
console.log("skills array present", pct(hasSkillsArr), "| description present", pct(hasDesc), "| category present", pct(hasCategory));
console.log("Skills tile stated", pct(skills));
console.log("Experience tile stated (job level known)", pct(level));
console.log("Seniority tile stated (job title states a level)", pct(titleLevel));
console.log("Industry tile stated (field or category)", pct(industry));
const fromLabel = rows.filter((r) => ["entry","mid","senior","staff","lead","director"].includes(String(r.seniority||"").toLowerCase())).length;
console.log("seniority column a real label", pct(fromLabel));
const senDist: Record<string, number> = {};
for (const r of rows) senDist[String(r.seniority || "null")] = (senDist[String(r.seniority || "null")] || 0) + 1;
console.log("seniority distribution", JSON.stringify(senDist));
