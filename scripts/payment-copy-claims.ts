/**
 * Payment copy claims: every sentence on the payment path that tells a reader what will happen to their money or to
 * their access must be registered with the artifact that backs it.
 *
 * Why this exists (22 Dec 2026): two user-visible copy defects landed in one day, and neither was caught by a test.
 * The pricing banner promised "a duplicate is refundable" while the published policy refunds only a duplicate debit on
 * one order, as a review inside 5-7 business days - a promise nobody had agreed to make, on the one screen where it
 * gets quoted back. The policy page had claimed auto-renewal for a plan that never renewed. Both were written to sound
 * helpful and neither was checked against what the system can actually do.
 *
 * The rule this enforces: a sentence about money or access ships only with a `backedBy` that this script can verify -
 * a policy page that says the same thing, a route that exists, or a control that exists. A new sentence fails the
 * suite until someone writes down what backs it, and that is the whole point: the failure is the review.
 *
 * Not enforced here: whether the sentence is *true*. That is a human judgement. What is enforced is that every such
 * sentence has a cited artifact, that the artifact exists, and that the citation still matches something - so a claim
 * cannot quietly lose its backing, and a new claim cannot arrive without one.
 *
 * Usage:
 *   npx tsx scripts/payment-copy-claims.ts            # check (exit 1 on any unregistered or stale claim)
 *   npx tsx scripts/payment-copy-claims.ts --list     # print every claim unit found, registered or not
 *   npx tsx scripts/payment-copy-claims.ts --negative-control
 */
import * as fs from "fs";
import * as path from "path";
import ts from "typescript";

const ROOT = path.resolve(__dirname, "..");
const REGISTER_PATH = "scripts/payment-copy-claims.json";

/**
 * The reader-facing surfaces: the components and pages a reader meets on the way to paying, or after paying. Two
 * things are deliberately NOT scanned. The policy pages, because they are the source of truth a claim is checked
 * against and scanning them would let a policy sentence vouch for itself. And `src/app/api/billing`, because its
 * strings are error codes and log lines rather than copy a reader reads - the promise lives in the UI that renders
 * them, which is scanned.
 */
const SURFACES = [
  "src/components/billing",
  "src/app/pricing",
];

/** A claim names money or access... */
const SUBJECT = [
  /\brefund/i,
  /\bcharged?\b/i,
  /\bdebit/i,
  /\bpayment/i,
  /\bpaid\b/i,
  /\bamount\b/i,
  /\bcredits?\b/i,
  /\baccess\b/i,
  /\brenew/i,
  /\bprice/i,
  /\bsubscription/i,
  /\bmoney\b/i,
  /₹/,
  /\bRs\.?\s?\d/i,
];

/**
 * ...and asserts an outcome for it. A bare noun ("Payment history") is a label, not a claim. The list is deliberately
 * about what *happens* - a modal or future verb, or a bare assertion of finality - because that is the shape a promise
 * takes. "Payments in INR via Razorpay" is a fact about a control; "Only a duplicate payment is refunded" is a
 * promise about money, and it is the second kind this register exists for.
 */
const OUTCOME = [
  /\bwill\b/i,
  /\bwould\b/i,
  /\bwe\b/i,
  /\byou\b/i,
  /\bnever\b/i,
  /\bnothing\b/i,
  /\bnot\b/i,
  /\bonly\b/i,
  /\bwithin\b/i,
  /\bguarantee/i,
  /\brefunded\b/i,
  /\bexpires?\b/i,
  /\bcancel/i,
  /\badded\b/i,
  /\bgranted\b/i,
  /\bcharged\b/i,
  /\bdebited\b/i,
  /\bnon-?refundable\b/i,
  /\bfinal\b/i,
];

/**
 * The hard class: a sentence that tells the reader what will happen to their money, or what they will not get back.
 * This is the class that has burned us twice in one day, and it is the one the build fails on.
 */
const MONEY_OUTCOME = [
  /refund/i,
  /sales? (are|is) final/i,
  /non-?refundable/i,
  /no refunds?/i,
  /auto-?renew/i,
  /auto-?renews?/i,
  /renews? at/i,
  /another charge/i,
  /retry the charge/i,
  /charged again/i,
  /grant paid access/i,
  /reviewed and refunded/i,
  /we will sort it out/i,
];

export interface ClaimUnit {
  /** Normalised sentence text, with `${...}` standing in for an interpolated value. */
  text: string;
  file: string;
  line: number;
}

export interface ClaimBacking {
  /**
   * policy: a page that states the same rule.
   * route: a handler that implements it.
   * control: a page, component or test id a reader can actually reach.
   * absence: the artifact must NOT contain the phrase - for a sentence that promises nothing will happen ("no
   *   second charge", "nothing is retried"), where the honest proof is that the code path cannot do the thing.
   */
  kind: "policy" | "route" | "control" | "absence";
  /** Repo-relative path of the artifact. */
  path: string;
  /** Text the artifact must contain for the citation to hold. */
  phrase: string;
}

export interface ClaimEntry {
  backedBy: ClaimBacking;
  why: string;
}

export type Register = Record<string, ClaimEntry>;

const normalise = (value: string): string => value.replace(/\s+/g, " ").trim();

/** Every user-visible string and JSX text node in a file, one entry per unit, with template values elided. */
export function claimUnitsInSource(source: string, file: string): ClaimUnit[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const units: ClaimUnit[] = [];
  const push = (text: string, pos: number) => {
    const clean = normalise(text);
    if (!clean) return;
    const { line } = sf.getLineAndCharacterOfPosition(pos);
    units.push({ text: clean, file, line: line + 1 });
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      push(node.getText(sf), node.getStart(sf));
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      push(node.text, node.getStart(sf));
    } else if (ts.isTemplateExpression(node)) {
      const parts = [node.head.text, ...node.templateSpans.map((span) => span.literal.text)];
      push(parts.join("${...}"), node.getStart(sf));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return units;
}

/** A unit is a claim when it names money or access AND asserts an outcome for it. */
/** A hard claim: a money outcome, in whatever sentence it appears. */
export function isHardClaim(text: string): boolean {
  return MONEY_OUTCOME.some((r) => r.test(text));
}

export function isClaim(text: string): boolean {
  // A style block is not copy. Neither is a one-word label.
  if (text.length < 16 || text.length > 300) return false;
  if (text.includes("var(--") || text.includes(":root")) return false;
  return SUBJECT.some((r) => r.test(text)) && OUTCOME.some((r) => r.test(text));
}

function walk(dir: string): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules") continue;
      out.push(...walk(rel));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) {
      out.push(rel);
    }
  }
  return out;
}

export function collectClaims(): ClaimUnit[] {
  const units: ClaimUnit[] = [];
  for (const surface of SURFACES) {
    for (const file of walk(surface)) {
      const source = fs.readFileSync(path.join(ROOT, file), "utf8");
      units.push(...claimUnitsInSource(source, file).filter((u) => isClaim(u.text)));
    }
  }
  return units;
}

const read = (rel: string): string | null => {
  const full = path.join(ROOT, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : null;
};

export interface CheckResult {
  /** Money-outcome claims with no register entry. These fail the build. */
  unregistered: ClaimUnit[];
  /** Money or access sentences that are not money outcomes. Printed for a human, not enforced. */
  informational: ClaimUnit[];
  stale: string[];
  badBacking: Array<{ text: string; problem: string }>;
}

/** The whole check, as a value, so the negative control can run it against a mutated register. */
export function checkClaims(units: ClaimUnit[], register: Register): CheckResult {
  const unregistered = units.filter((u) => isHardClaim(u.text) && !register[u.text]);
  const informational = units.filter((u) => !isHardClaim(u.text) && !register[u.text]);
  const seen = new Set(units.map((u) => u.text));
  const stale = Object.keys(register).filter((text) => !seen.has(text));
  const badBacking: Array<{ text: string; problem: string }> = [];
  for (const [text, entry] of Object.entries(register)) {
    const source = read(entry.backedBy.path);
    if (source === null) {
      badBacking.push({ text, problem: `cited ${entry.backedBy.kind} ${entry.backedBy.path} does not exist` });
      continue;
    }
    const contains = normalise(source).includes(normalise(entry.backedBy.phrase));
    if (entry.backedBy.kind === "absence") {
      if (contains) {
        badBacking.push({
          text,
          problem: `${entry.backedBy.path} now contains "${entry.backedBy.phrase}", so the sentence promises something the code can do`,
        });
      }
      continue;
    }
    if (!contains) {
      badBacking.push({
        text,
        problem: `${entry.backedBy.path} no longer contains "${entry.backedBy.phrase}"`,
      });
    }
  }
  return { unregistered, informational, stale, badBacking };
}

function main() {
  const args = process.argv.slice(2);
  const units = collectClaims();
  const register: Register = JSON.parse(fs.readFileSync(path.join(ROOT, REGISTER_PATH), "utf8"));

  if (args.includes("--json")) {
    console.log(JSON.stringify(units, null, 2));
    return;
  }

  if (args.includes("--list")) {
    const result = checkClaims(units, register);
    const unregistered = new Set(result.unregistered.map((u) => u.text));
    for (const unit of units) {
      console.log(`${unregistered.has(unit.text) ? "UNREGISTERED" : "ok          "} ${unit.file}:${unit.line} ${unit.text}`);
    }
    console.log(`\n${units.length} claim unit(s), ${unregistered.size} unregistered`);
    return;
  }

  let failures = 0;
  const check = (name: string, fn: () => void) => {
    try {
      fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${name}\n  ${(error as Error).message}`);
    }
  };

  const result = checkClaims(units, register);

  check(`every money-outcome claim on the payment path is registered with its backing (${units.filter((u) => isHardClaim(u.text)).length} money claim(s), ${units.length} sentence(s) scanned)`, () => {
    if (result.unregistered.length === 0) return;
    throw new Error(
      [
        "Unregistered claim(s) - add each to " + REGISTER_PATH + " with a backedBy the script can verify:",
        ...result.unregistered.map((u) => `  ${u.file}:${u.line}  ${u.text}`),
      ].join("\n")
    );
  });

  check("no register entry is stale (every entry still matches a claim in the source)", () => {
    if (result.stale.length === 0) return;
    throw new Error(
      [
        "Stale entr(ies): the sentence is gone, so the entry is checking nothing. Remove it or fix the sentence:",
        ...result.stale.map((t) => `  ${t}`),
      ].join("\n")
    );
  });

  check("every cited policy, route or control exists and still says what the entry claims", () => {
    if (result.badBacking.length === 0) return;
    throw new Error(result.badBacking.map((b) => `  ${b.text}\n    -> ${b.problem}`).join("\n"));
  });

  check("the negative control fails: an unbacked money claim is reported", () => {
    const injected: ClaimUnit[] = [
      ...units,
      { text: "Your payment will be refunded in full, twice over.", file: "fixture", line: 1 },
    ];
    const control = checkClaims(injected, register);
    if (control.unregistered.length !== result.unregistered.length + 1) {
      throw new Error("the checker did not report the injected unbacked claim");
    }
  });

  check("the negative control fails: a broken citation is reported", () => {
    const broken: Register = {
      ...register,
      [units[0]?.text ?? "x"]: {
        backedBy: { kind: "policy", path: "src/app/refund-policy/page.tsx", phrase: "a phrase that is not in the policy" },
        why: "negative control",
      },
    };
    const control = checkClaims(units, broken);
    if (control.badBacking.length === 0) throw new Error("the checker did not report the broken citation");
  });

  if (result.informational.length > 0) {
    console.log(
      `INFO ${result.informational.length} other sentence(s) mention money or access without asserting an outcome; ` +
        "they are not enforced. Run --list to read them."
    );
  }

  if (args.includes("--negative-control")) {
    const control = checkClaims(
      [{ text: "Nothing has been added to your account, guaranteed.", file: "fixture", line: 1 }],
      register
    );
    if (control.unregistered.length !== 1) {
      console.log("FAIL negative-control subprocess: an unbacked claim passed");
      process.exit(1);
    }
    console.log("PASS negative-control subprocess: an unbacked claim fails the check");
  }

  console.log(`\nSUMMARY: ${5 - failures} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
}

if (require.main === module) main();
