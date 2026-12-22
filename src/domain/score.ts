/** Lead scoring. Claude reads the facts out of the message; this code decides what they are worth. */

export interface Qualification {
  is_spam: boolean;
  goal: "off_plan" | "land" | "ready_home" | "portfolio" | "selling" | "other";
  budget_amount: number | null;
  budget_currency: string | null;
  timeline: "now" | "3_months" | "6_months" | "later" | "unknown";
  purpose: "investment" | "own_use" | "both" | "unknown";
  funding_ready: boolean;
  timezone: string | null;
  language: "en" | "hi" | "pa";
  summary: string;
}

/** Indicative rates to AED, for sorting leads only. The dirham is pegged to the dollar at 3.6725. */
export const RATES_TO_AED: Record<string, number> = {
  AED: 1, USD: 3.6725, CAD: 2.65, GBP: 4.85, EUR: 4.2, AUD: 2.4, SGD: 2.8, INR: 0.042,
};

export function toAed(amount: number | null, currency: string | null): number | null {
  if (amount == null || amount <= 0) return null;
  const rate = RATES_TO_AED[(currency ?? "AED").toUpperCase()];
  return rate ? Math.round(amount * rate) : null;
}

export type Tier = "hot" | "warm" | "cold";

export function scoreLead(q: Qualification): { score: number; tier: Tier; reasons: string[]; budgetAed: number | null } {
  const budgetAed = toAed(q.budget_amount, q.budget_currency);
  if (q.is_spam) return { score: 0, tier: "cold", reasons: ["Marked as spam"], budgetAed };

  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => { score += points; reasons.push(`+${points} ${reason}`); };

  if (budgetAed == null) reasons.push("+0 No budget given");
  else if (budgetAed >= 2_000_000) add(35, "Budget of AED 2M or more");
  else if (budgetAed >= 1_000_000) add(25, "Budget of AED 1M or more");
  else if (budgetAed >= 500_000) add(15, "Budget covers entry-level units");
  else add(3, "Budget below current inventory");

  const timeline = { now: 35, "3_months": 25, "6_months": 12, later: 4, unknown: 0 }[q.timeline];
  add(timeline, `Timeline: ${q.timeline.replace("_", " ")}`);

  if (q.funding_ready) add(15, "Funds or mortgage approval in place");
  if (q.goal !== "other") add(10, `Clear goal: ${q.goal.replace("_", " ")}`);
  if (q.purpose !== "unknown") add(5, `Purpose: ${q.purpose.replace("_", " ")}`);

  return { score, tier: score >= 70 ? "hot" : score >= 40 ? "warm" : "cold", reasons, budgetAed };
}
