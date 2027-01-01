/** Migration 20270101p adds `rule_version` to public.job_function_title_map. Until it is applied, writers leave it out. */
export async function titleMapHasRuleVersion(client: { from: (table: string) => any }): Promise<boolean> {
  try {
    const { error } = await client.from("job_function_title_map").select("rule_version").limit(1);
    return !error;
  } catch {
    return false;
  }
}
