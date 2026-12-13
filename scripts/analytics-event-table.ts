import { ANALYTICS_EVENTS } from "../src/lib/analytics/taxonomy";

const rows: string[] = [];
rows.push("| Event | When it fires | What it carries |");
rows.push("| --- | --- | --- |");
for (const [name, spec] of Object.entries(ANALYTICS_EVENTS) as [string, any][]) {
  const props = Object.keys(spec.props);
  const propsText = props.length
    ? props
        .map((p) => `\`${p}\` (${spec.props[p].type.replace("string_array", "string[]")})`)
        .join(", ")
    : "nothing";
  rows.push(`| \`${name}\` | ${spec.description} ${spec.fires} | ${propsText} |`);
}
console.log(rows.join("\n"));
console.log("\nTOTAL " + Object.keys(ANALYTICS_EVENTS).length);
