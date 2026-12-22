/** Rules a drafted reply must pass before a person even sees it. */

const PROMISES = [
  /guarante\w*/i, /risk[- ]free/i, /assured (return|profit|rent)/i, /can(?:'|no)t lose/i,
  /गारंटी/, /ਗਾਰੰਟੀ/,
];

/** All AED amounts in a text, so "AED 1.65M" and "AED 1,650,000" both become 1650000. */
export function aedAmounts(text: string): number[] {
  return [...text.matchAll(/(?:AED|Dhs?\.?)\s*(\d[\d,]*(?:\.\d+)?)\s*(million|thousand|m|k)?\b/gi)].map((m) => {
    const unit = (m[2] ?? "").toLowerCase();
    const scale = unit.startsWith("m") ? 1e6 : unit === "k" || unit === "thousand" ? 1e3 : 1;
    return Math.round(Number(m[1]!.replaceAll(",", "")) * scale);
  });
}

export function checkDraft(body: string, allowedAmounts: number[]): string[] {
  const problems: string[] = [];
  for (const rule of PROMISES) {
    const hit = body.match(rule);
    if (hit) problems.push(`Remove "${hit[0]}": we never promise returns or outcomes.`);
  }
  for (const amount of aedAmounts(body)) {
    if (!allowedAmounts.includes(amount)) problems.push(`AED ${amount.toLocaleString("en")} is not a price from search_projects or the client's own budget.`);
  }
  if (/\d\s*%/.test(body)) problems.push("Remove percentages. Write payment plans as 60/40, and do not quote yields.");
  if (body.length > 1500) problems.push(`Too long (${body.length} characters). Keep it under 1500.`);
  return problems;
}
