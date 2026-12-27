/**
 * The categories the picker can submit, as a file a plain node script can read.
 *
 * The demo's sample generator is a `.mjs` and cannot import the app's TypeScript, so the list it draws from lives in
 * `pickerCategories.json` beside this file. The risk that shape creates is drift - someone adds a category to the
 * taxonomy and the sample silently never covers it - so `pickerCategories.test.ts` asserts this list equals
 * `JOB_FUNCTION_VALUES` exactly. A taxonomy change fails that test rather than leaving a category with an empty demo.
 *
 * Main, 19 Dec 2026: "commit a JSON list of the picker's values, and add a test that imports JOB_FUNCTION_VALUES and
 * asserts the committed list equals it... Do not have the script parse the TS file - a parser is a second source of
 * truth."
 */
import committed from "./pickerCategories.json";

export const PICKER_CATEGORIES: readonly string[] = committed;
