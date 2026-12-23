import { describe, expect, it } from "vitest";
import { aedAmounts, checkDraft } from "../src/domain/draft-check.ts";
import { findCallSlots } from "../src/domain/schedule.ts";
import { scoreLead, toAed, type Qualification } from "../src/domain/score.ts";
import { createSession, decrypt, encrypt, hmac, validSession, verifyWebhook } from "../src/security.ts";

const base: Qualification = {
  is_spam: false, goal: "off_plan", budget_amount: 700_000, budget_currency: "CAD", timeline: "now",
  purpose: "investment", funding_ready: true, timezone: "America/Toronto", language: "en", summary: "",
};

describe("scoring", () => {
  it("converts currencies in code", () => {
    expect(toAed(700_000, "CAD")).toBe(1_855_000);
    expect(toAed(60_000_000, "INR")).toBe(2_520_000);
    expect(toAed(1000, "XYZ")).toBeNull();
  });
  it("puts a funded buyer who is ready now in the hot tier", () => expect(scoreLead(base)).toMatchObject({ score: 90, tier: "hot" }));
  it("puts a vague enquiry in the cold tier", () =>
    expect(scoreLead({ ...base, goal: "other", budget_amount: null, timeline: "unknown", funding_ready: false, purpose: "unknown" })).toMatchObject({ score: 0, tier: "cold" }));
  it("gives spam nothing", () => expect(scoreLead({ ...base, is_spam: true }).score).toBe(0));
});

describe("call times", () => {
  const tuesday = new Date("2026-12-22T08:00:00Z");
  it("finds the short Toronto overlap at the end of the Dubai day", () => {
    const slots = findCallSlots("America/Toronto", tuesday);
    expect(slots[0]).toMatchObject({ dubai: "Tue 22 Dec, 17:00", client: "Tue 22 Dec, 08:00", outsideOfficeHours: false });
    expect(slots).toHaveLength(3);
  });
  it("falls back to extended hours for Vancouver, which never overlaps", () => {
    const slots = findCallSlots("America/Vancouver", tuesday);
    expect(slots.length).toBeGreaterThan(0);
    expect(slots.every((s) => s.outsideOfficeHours)).toBe(true);
  });
  it("never offers a Sunday in Dubai", () => {
    const slots = findCallSlots("Asia/Kolkata", new Date("2026-12-26T15:00:00Z")); // Saturday evening
    expect(slots[0]!.dubai).toMatch(/^Mon/);
  });
});

describe("draft rules", () => {
  it("reads amounts in different formats", () => expect(aedAmounts("AED 1.65M or AED 1,650,000 or Dhs 720k")).toEqual([1_650_000, 1_650_000, 720_000]));
  it("accepts a clean draft", () => expect(checkDraft("Marasi Pearl starts from AED 1,650,000 on a 60/40 plan.", [1_650_000])).toEqual([]));
  it("blocks letters from other alphabets, but not in the client's name", () => {
    expect(checkDraft("ਵਿਲਾ ਦੀ ਖੋਜ ਬ\u0627\u0628\u062A ਪ੍ਰੋਜੈ\u05E7\u05D8", [])).toHaveLength(1);
    expect(checkDraft("ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਹਰਪ੍ਰੀਤ ਜੀ। नमस्ते, Café 60/40 £650,000", [])).toEqual([]);
    expect(checkDraft("Hi \u0633\u0627\u0631\u0629, thank you.", [], "\u0633\u0627\u0631\u0629")).toEqual([]);
  });
  it("finds prices written with the currency last", () => {
    expect(aedAmounts("2,900,000 AED or 1.65M AED, 60/40 AED plan")).toEqual([2_900_000, 1_650_000]);
    expect(checkDraft("ਕੀਮਤ 999,000 AED", [1_650_000])).toHaveLength(1);
  });
  it("blocks promises, invented prices and yields", () => expect(checkDraft("Guaranteed 8% return from AED 999,000", [1_650_000])).toHaveLength(3));
});

describe("security", () => {
  const now = () => String(Math.floor(Date.now() / 1000));
  it("accepts only a fresh, correctly signed webhook", async () => {
    const t = now(), old = String(Number(t) - 3600);
    expect(await verifyWebhook("s", "{}", t, await hmac("s", `${t}.{}`))).toBe(true);
    expect(await verifyWebhook("s", "{ }", t, await hmac("s", `${t}.{}`))).toBe(false);
    expect(await verifyWebhook("s", "{}", old, await hmac("s", `${old}.{}`))).toBe(false);
    expect(await verifyWebhook("s", "{}", "abc", await hmac("s", "abc.{}"))).toBe(false);
    expect(await verifyWebhook("", "{}", t, "x")).toBe(false);
  });
  it("rejects forged sessions", async () => {
    const token = await createSession("s");
    expect(await validSession("s", token)).toBe(true);
    expect(await validSession("other", token)).toBe(false);
    expect(await validSession("s", `9999999999.${token.split(".")[1]}`)).toBe(false);
  });
  it("encrypts and decrypts", async () => {
    const box = await encrypt("s", "refresh-token");
    expect(box).not.toContain("refresh");
    expect(await decrypt("s", box)).toBe("refresh-token");
  });
});
