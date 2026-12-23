/** Rules a drafted reply must pass before a person even sees it. */

const PROMISES = [
  /guarante\w*/i, /risk[- ]free/i, /assured (return|profit|rent)/i, /can(?:'|no)t lose/i,
  /गारंटी/, /ਗਾਰੰਟੀ/,
];

/** All AED amounts in a text, so "AED 1.65M", "AED 1,650,000" and "1,650,000 AED" all become 1650000. */
export function aedAmounts(text: string): number[] {
  const before = text.matchAll(/(?:AED|Dhs?\.?)\s*(\d[\d,]*(?:\.\d+)?)\s*(million|thousand|m|k)?\b/gi);
  // With the currency last, ask for a comma or a unit, so "a 60/40 AED plan" is not read as a price.
  const after = text.matchAll(/(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?(?=\s*(?:million|thousand|m|k)\b))\s*(million|thousand|m|k)?\s*(?:AED|Dhs?)\b/gi);
  return [...before, ...after].map((m) => {
    const unit = (m[2] ?? "").toLowerCase();
    const scale = unit.startsWith("m") ? 1e6 : unit === "k" || unit === "thousand" ? 1e3 : 1;
    return Math.round(Number(m[1]!.replaceAll(",", "")) * scale);
  });
}

export function checkDraft(body: string, allowedAmounts: number[], clientName = ""): string[] {
  const problems: string[] = [];
  // We write in English, Hindi or Punjabi. Smaller models sometimes slip in letters from another alphabet.
  const text = clientName ? body.replaceAll(clientName, "") : body;
  const strange = text.split(/\s+/).filter((word) => /(?![\p{Script=Latin}\p{Script=Devanagari}\p{Script=Gurmukhi}])\p{L}/u.test(word));
  if (strange.length) problems.push(`These words contain letters from another alphabet, rewrite them: ${strange.slice(0, 5).join(", ")}`);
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
