// Pure business rules shared by the Worker and the browser. No I/O here,
// so everything in this file is covered by fast unit tests.

export const PAYER_TYPES = ["subscriber", "outside_team", "unsubscribed_player"] as const;
export type PayerType = (typeof PAYER_TYPES)[number];

/** "none": nothing has been charged or paid yet, so there is nothing to call paid. */
export type BalanceStatus = "none" | "paid" | "partial" | "unpaid";

/** Largest single amount accepted anywhere: ₹1,00,000 in paise. */
export const MAX_AMOUNT_PAISE = 10_000_000;

// ---------------------------------------------------------------------------
// Names and phones
// ---------------------------------------------------------------------------

/** Tidy a display name: trim and collapse inner spaces. */
export function cleanName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

/** Key used to spot two people with the same name (ignores case and spacing). */
export function nameKey(name: string): string {
  return cleanName(name).toLowerCase();
}

/**
 * Normalise an Indian mobile number to its 10 digits.
 * Accepts "+91 90000 00001", "090000 00001", "9000000001". Returns null if invalid.
 */
export function normalizeIndianPhone(input: string): string | null {
  let digits = input.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? digits : null;
}

export function phoneLast4(phone: string): string {
  return phone.slice(-4);
}

// ---------------------------------------------------------------------------
// Money
// ---------------------------------------------------------------------------

/**
 * Each team's share of the ground fee, rounded to the nearest rupee.
 * Outside teams are charged this; the fund absorbs any paise left over.
 */
export function groundShare(groundFeePaise: number, teamCount: number): number {
  if (!Number.isInteger(teamCount) || teamCount < 1) {
    throw new Error("teamCount must be a positive integer");
  }
  return Math.round(groundFeePaise / teamCount / 100) * 100;
}

export interface GroundFees {
  /** What the ground charges us per slot. New slots start at this; subscriptions share it. */
  perSlotPaise: number | null;
  /** The fee quoted to outside teams; they pay an equal share of it and the extra goes to the fund. */
  outsideQuotePaise: number | null;
}

export type SubscriptionMode = "fixed" | "ground_share";

/**
 * Each subscriber's equal share of the quarter's ground cost, rounded up to
 * the rupee so the ground is always covered (any spare paise go to the fund).
 */
export function subscriptionShare(totalPaise: number, subscribers: number): number {
  if (subscribers <= 0 || totalPaise <= 0) return 0;
  return Math.ceil(totalPaise / subscribers / 100) * 100;
}

/** A slot to be shared: its date and what the ground charges for it. */
export interface ShareSlot {
  date: string;
  feePaise: number;
}

/** Someone sharing the quarter: from the start (`from` null) or only from a date. */
export interface ShareMember {
  id: string;
  from: string | null;
}

export interface MatchSplit {
  /** Each member's share, rounded up to the rupee. */
  amounts: Map<string, number>;
  /** What someone in for every slot pays (whether or not anyone is). */
  fullSharePaise: number;
  /** Ground cost of the slots at least one member is in for. */
  coveredPaise: number;
}

/**
 * Split each slot's fee equally among the members in on that day (everyone
 * whose `from` is on or before it), then round each member's total up to the
 * rupee; the spare paise go to the fund. With everyone in from the start this
 * equals `subscriptionShare`. Someone joining part-way shares only the slots
 * from their date, and for those slots everyone else pays a little less.
 */
export function splitByMatch(slots: ShareSlot[], members: ShareMember[]): MatchSplit {
  const raw = new Map(members.map((m) => [m.id, 0]));
  let full = 0;
  let coveredPaise = 0;
  for (const slot of slots) {
    if (slot.feePaise <= 0) continue;
    const inToday = members.filter((m) => m.from === null || m.from <= slot.date);
    if (inToday.length === 0) continue;
    const each = slot.feePaise / inToday.length;
    for (const m of inToday) raw.set(m.id, (raw.get(m.id) ?? 0) + each);
    full += each;
    coveredPaise += slot.feePaise;
  }
  // Round up to the rupee, ignoring floating-point dust from adding fractions.
  const toRupee = (paise: number) => (paise <= 0 ? 0 : Math.ceil((paise - 1e-6) / 100) * 100);
  return {
    amounts: new Map([...raw].map(([id, paise]) => [id, toRupee(paise)])),
    fullSharePaise: toRupee(full),
    coveredPaise,
  };
}

export interface ChargeForStatus {
  amountPaise: number;
  chargeDate: string;
  createdAt?: string;
}

export interface BalanceSummary {
  owedPaise: number;
  paidPaise: number;
  /** Positive = still owes; negative = paid in advance. */
  balancePaise: number;
  balanceStatus: BalanceStatus;
}

function oldestFirst<T extends ChargeForStatus>(charges: T[]): T[] {
  return [...charges].sort(
    (a, b) => a.chargeDate.localeCompare(b.chargeDate) || (a.createdAt ?? "").localeCompare(b.createdAt ?? ""),
  );
}

export type QuarterFeeStatus = "not_charged" | "paid" | "partial" | "unpaid";

export interface QuarterFee {
  status: QuarterFeeStatus;
  /** The subscription charged for the quarter (0 when not charged). */
  feePaise: number;
  /** How much of it is paid, using the same oldest-charge-first rule as the balance. */
  paidPaise: number;
}

/** Has this subscriber paid a given quarter's subscription? */
export function quarterFeeStatus(
  charges: (ChargeForStatus & { kind?: string; quarter?: string | null })[],
  paidPaise: number,
  quarter: string,
): QuarterFee {
  let remaining = paidPaise;
  for (const charge of oldestFirst(charges)) {
    const covered = Math.min(remaining, charge.amountPaise);
    remaining -= covered;
    if (charge.kind === "quarter_fee" && charge.quarter === quarter) {
      if (charge.amountPaise === 0) return { status: "not_charged", feePaise: 0, paidPaise: 0 };
      const status = covered >= charge.amountPaise ? "paid" : covered > 0 ? "partial" : "unpaid";
      return { status, feePaise: charge.amountPaise, paidPaise: covered };
    }
  }
  return { status: "not_charged", feePaise: 0, paidPaise: 0 };
}

/**
 * Balance and colour for one payer. Payments are applied to the oldest charge
 * first, and the colour follows what is outstanding now:
 *  - paid:    nothing outstanding (green)
 *  - partial: the oldest unpaid charge is partly paid (orange)
 *  - unpaid:  something is outstanding and none of it is paid (red),
 *             e.g. last quarter cleared but nothing yet for this one
 */
export function balanceSummary(charges: ChargeForStatus[], paidPaise: number): BalanceSummary {
  const owedPaise = charges.reduce((sum, c) => sum + c.amountPaise, 0);
  const balancePaise = owedPaise - paidPaise;
  if (owedPaise === 0 && paidPaise === 0) return { owedPaise, paidPaise, balancePaise, balanceStatus: "none" };
  if (balancePaise <= 0) return { owedPaise, paidPaise, balancePaise, balanceStatus: "paid" };

  let remaining = paidPaise;
  for (const charge of oldestFirst(charges)) {
    if (remaining >= charge.amountPaise) {
      remaining -= charge.amountPaise;
      continue;
    }
    return { owedPaise, paidPaise, balancePaise, balanceStatus: remaining > 0 ? "partial" : "unpaid" };
  }
  return { owedPaise, paidPaise, balancePaise, balanceStatus: "paid" };
}

/** "₹1,00,000" or "₹1,234.50" with Indian digit grouping. */
export function formatINR(paise: number): string {
  const fractional = paise % 100 !== 0;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: fractional ? 2 : 0,
    maximumFractionDigits: fractional ? 2 : 0,
  }).format(paise / 100);
}

/** Parse what a person typed ("1500", "1,500.50") into paise; null if invalid. */
export function parseRupees(input: string): number | null {
  const cleaned = input.replace(/[,\s₹]/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(cleaned)) return null;
  const paise = Math.round(Number(cleaned) * 100);
  return paise <= MAX_AMOUNT_PAISE ? paise : null;
}

/** Paise to a plain rupee string for form fields ("1500" or "1500.50"). */
export function paiseToInput(paise: number): string {
  return paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2);
}

// ---------------------------------------------------------------------------
// Dates (all club dates are IST calendar dates, "YYYY-MM-DD")
// ---------------------------------------------------------------------------

const IST_OFFSET_MS = 330 * 60 * 1000;

export function istToday(nowMs: number = Date.now()): string {
  return new Date(nowMs + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function isValidDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "Sat 20 Dec 2026" (or without the year). */
export function formatDate(value: string, withYear = true): string {
  if (!isValidDate(value)) return value;
  const d = new Date(`${value}T00:00:00Z`);
  const base = `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return withYear ? `${base} ${d.getUTCFullYear()}` : base;
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** 0 = Sunday … 6 = Saturday. */
export function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The first date on or after `from` that falls on `weekday`. */
export function nextWeekday(from: string, weekday: number): string {
  return addDays(from, (weekday - weekdayOf(from) + 7) % 7);
}

/** Most slots one weekly booking may create: a year of one weekday. */
export const MAX_BULK_SLOTS = 53;

/**
 * Every `weekday` from `from` to `until` (both included), oldest first.
 * Stops after `limit + 1` dates so a careless range can't build a huge list;
 * callers treat more than `limit` as "range too long".
 */
export function weeklyDates(from: string, until: string, weekday: number, limit = MAX_BULK_SLOTS): string[] {
  if (!isValidDate(from) || !isValidDate(until) || until < from) return [];
  const dates: string[] = [];
  for (let d = nextWeekday(from, weekday); d <= until && dates.length <= limit; d = addDays(d, 7)) dates.push(d);
  return dates;
}

/** Last day of the quarter after the one `date` falls in: a natural booking horizon. */
export function endOfNextQuarter(date: string, shift = 0): string {
  return quarterEnd(nextQuarter(quarterOf(date, shift)), shift);
}

/** "07:00" -> "7:00 AM" */
export function formatTime(value: string | null | undefined): string {
  if (!value || !/^\d{2}:\d{2}$/.test(value)) return value ?? "";
  const [h, m] = value.split(":").map(Number) as [number, number];
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m).padStart(2, "0")} ${suffix}`;
}

// ---------------------------------------------------------------------------
// Quarters. A club picks which month its quarters start in (Settings): by
// default Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec; a club can use Dec–Feb,
// Mar–May, Jun–Aug, Sep–Nov instead.
//
// A quarter's id is "YYYY-Qn": the calendar quarter it lines up with once its
// dates are moved forward by `shift` months (0, 1 or 2). With quarters
// starting in December (shift 1), Dec 2026–Feb 2027 is "2027-Q1".
// ---------------------------------------------------------------------------

export const QUARTER_PATTERN = /^\d{4}-Q[1-4]$/;

/** Months to move dates forward so the club's quarters line up with calendar ones. */
export function quarterShift(startMonth: number): number {
  return (((1 - startMonth) % 3) + 3) % 3;
}

/** The three ways quarters can run, by their first month (1 = Jan/Apr/Jul/Oct). */
export const QUARTER_CYCLES = [
  { startMonth: 1, label: "Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec" },
  { startMonth: 2, label: "Feb–Apr, May–Jul, Aug–Oct, Nov–Jan" },
  { startMonth: 3, label: "Mar–May, Jun–Aug, Sep–Nov, Dec–Feb" },
] as const;

function addMonths(date: string, months: number): string {
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

export function quarterOf(date: string, shift = 0): string {
  const moved = addMonths(date, shift);
  const year = Number(moved.slice(0, 4));
  const month = Number(moved.slice(5, 7));
  return `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
}

/** First day of the quarter. */
export function quarterStart(quarter: string, shift = 0): string {
  const year = quarter.slice(0, 4);
  const q = Number(quarter.slice(6));
  return addMonths(`${year}-${String((q - 1) * 3 + 1).padStart(2, "0")}-01`, -shift);
}

/** Last day of the quarter. */
export function quarterEnd(quarter: string, shift = 0): string {
  return addDays(quarterStart(nextQuarter(quarter), shift), -1);
}

/** "Jan–Mar 2027", or "Dec 2026–Feb 2027" across a new year. */
export function quarterLabel(quarter: string, shift = 0): string {
  const start = quarterStart(quarter, shift);
  const end = quarterEnd(quarter, shift);
  const first = MONTHS[Number(start.slice(5, 7)) - 1];
  const last = MONTHS[Number(end.slice(5, 7)) - 1];
  return start.slice(0, 4) === end.slice(0, 4)
    ? `${first}–${last} ${end.slice(0, 4)}`
    : `${first} ${start.slice(0, 4)}–${last} ${end.slice(0, 4)}`;
}

/** "Dec–Feb": for tight spaces where the year is clear. */
export function quarterShortLabel(quarter: string, shift = 0): string {
  const first = MONTHS[Number(quarterStart(quarter, shift).slice(5, 7)) - 1];
  const last = MONTHS[Number(quarterEnd(quarter, shift).slice(5, 7)) - 1];
  return `${first}–${last}`;
}

export function previousQuarter(quarter: string): string {
  const year = Number(quarter.slice(0, 4));
  const q = Number(quarter.slice(6));
  return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
}

export function nextQuarter(quarter: string): string {
  const year = Number(quarter.slice(0, 4));
  const q = Number(quarter.slice(6));
  return q === 4 ? `${year + 1}-Q1` : `${year}-Q${q + 1}`;
}

// ---------------------------------------------------------------------------
// UPI payment links (NPCI deep-link format, also used as QR content)
// ---------------------------------------------------------------------------

export const UPI_ID_PATTERN = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z0-9.\-]{2,64}$/;

/** Keep notes short and plain so every UPI app accepts them. */
export function upiNote(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9 \-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40);
}

export function buildUpiUri(input: {
  upiId: string;
  payeeName: string;
  amountPaise?: number | null;
  note?: string | null;
}): string {
  const enc = (v: string) => encodeURIComponent(v);
  const parts = [`pa=${enc(input.upiId).replace(/%40/g, "@")}`, `pn=${enc(input.payeeName)}`];
  if (input.amountPaise && input.amountPaise > 0) {
    parts.push(`am=${(input.amountPaise / 100).toFixed(2)}`);
  }
  parts.push("cu=INR");
  if (input.note) parts.push(`tn=${enc(upiNote(input.note))}`);
  return `upi://pay?${parts.join("&")}`;
}

/** A UPI transaction reference (UTR/RRN) is 12 digits. */
export const UPI_REF_PATTERN = /^\d{12}$/;
