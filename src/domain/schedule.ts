/** Finds call times that suit both the Dubai office and a client in another time zone. */

const OFFICE_TZ = "Asia/Dubai";
const OFFICE = { open: 10, close: 18 };          // Monday to Saturday
const EXTENDED = { open: 8, close: 22 };         // used only when office hours never overlap
const CLIENT = { open: 8, close: 21 };           // polite hours to phone someone
const SLOT_MS = 30 * 60_000;

export interface CallSlot { startsAt: string; dubai: string; client: string; outsideOfficeHours: boolean }

export function isTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}

function local(date: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone, weekday: "short", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    hour: Number(parts.hour) + Number(parts.minute) / 60,
    weekday: parts.weekday!,
    label: `${parts.weekday} ${parts.day} ${parts.month}, ${parts.hour}:${parts.minute}`,
  };
}

const within = (hour: number, w: { open: number; close: number }) => hour >= w.open && hour + 0.5 <= w.close;

export function findCallSlots(clientTz: string, now = new Date(), count = 3): CallSlot[] {
  const first = Math.ceil((now.getTime() + 2 * 3600_000) / SLOT_MS) * SLOT_MS; // at least two hours away
  const search = (window: typeof OFFICE, outside: boolean): CallSlot[] => {
    const slots: CallSlot[] = [];
    let lastDay = "";
    for (let t = first; t < first + 7 * 86_400_000 && slots.length < count; t += SLOT_MS) {
      const date = new Date(t);
      const dubai = local(date, OFFICE_TZ);
      const client = local(date, clientTz);
      const day = dubai.label.slice(0, 10);
      if (day === lastDay || dubai.weekday === "Sun") continue; // one option per day
      if (!within(dubai.hour, window) || !within(client.hour, CLIENT)) continue;
      lastDay = day;
      slots.push({ startsAt: date.toISOString(), dubai: dubai.label, client: client.label, outsideOfficeHours: outside });
    }
    return slots;
  };
  const normal = search(OFFICE, false);
  return normal.length ? normal : search(EXTENDED, true);
}
