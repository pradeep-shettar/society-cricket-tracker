import { describe, expect, it } from "vitest";
import {
  balanceSummary,
  buildUpiUri,
  endOfNextQuarter,
  formatDate,
  formatINR,
  MAX_BULK_SLOTS,
  nextWeekday,
  groundShare,
  istToday,
  nameKey,
  normalizeIndianPhone,
  parseRupees,
  quarterEnd,
  quarterFeeStatus,
  quarterLabel,
  quarterShift,
  quarterShortLabel,
  quarterOf,
  quarterStart,
  splitByMatch,
  subscriptionShare,
  upiNote,
  weeklyDates,
} from "../src/shared/domain";

describe("ground fee split", () => {
  it("splits ₹3,000 across three teams as ₹1,000 each (plan example)", () => {
    expect(groundShare(300_000, 3)).toBe(100_000);
  });
  it("rounds an uneven split to the nearest rupee", () => {
    expect(groundShare(250_000, 3)).toBe(83_300); // ₹833.33 -> ₹833
    expect(groundShare(200_000, 3)).toBe(66_700); // ₹666.67 -> ₹667
  });
  it("rejects zero teams", () => {
    expect(() => groundShare(100_000, 0)).toThrow();
  });
});

describe("balance colours (oldest charge paid first)", () => {
  const q4 = { amountPaise: 150_000, chargeDate: "2026-10-01" };
  const q1 = { amountPaise: 150_000, chargeDate: "2027-01-01" };

  it("says no dues until something is charged, green once covered", () => {
    expect(balanceSummary([], 0).balanceStatus).toBe("none");
    expect(balanceSummary([], 50_000).balanceStatus).toBe("paid");
    expect(balanceSummary([q4], 150_000).balanceStatus).toBe("paid");
  });
  it("green with an advance", () => {
    const s = balanceSummary([q4], 200_000);
    expect(s.balanceStatus).toBe("paid");
    expect(s.balancePaise).toBe(-50_000);
  });
  it("red when nothing of what is due has been paid", () => {
    expect(balanceSummary([q4], 0).balanceStatus).toBe("unpaid");
  });
  it("red when last quarter is cleared but this one is untouched", () => {
    expect(balanceSummary([q4, q1], 150_000).balanceStatus).toBe("unpaid");
  });
  it("orange when the oldest unpaid charge is partly paid", () => {
    expect(balanceSummary([q4, q1], 200_000).balanceStatus).toBe("partial");
    expect(balanceSummary([q4], 50_000).balanceStatus).toBe("partial");
  });
});

describe("names and phones", () => {
  it("treats case and spacing as the same name", () => {
    expect(nameKey("  Ravi   Kumar ")).toBe(nameKey("ravi kumar"));
  });
  it("normalises Indian mobile numbers", () => {
    expect(normalizeIndianPhone("+91 90000 00001")).toBe("9000000001");
    expect(normalizeIndianPhone("090000-00001")).toBe("9000000001");
    expect(normalizeIndianPhone("12345")).toBeNull();
    expect(normalizeIndianPhone("5845012345")).toBeNull();
  });
});

describe("money", () => {
  it("formats with Indian grouping", () => {
    expect(formatINR(10_000_000)).toBe("₹1,00,000");
    expect(formatINR(123_450)).toBe("₹1,234.50");
  });
  it("parses typed rupees", () => {
    expect(parseRupees("1,500")).toBe(150_000);
    expect(parseRupees("₹ 99.5")).toBe(9_950);
    expect(parseRupees("abc")).toBeNull();
    expect(parseRupees("100000.01")).toBeNull();
  });
});

describe("dates and quarters", () => {
  it("works out the quarter", () => {
    expect(quarterOf("2026-12-16")).toBe("2026-Q4");
    expect(quarterOf("2027-01-01")).toBe("2027-Q1");
    expect(quarterStart("2027-Q2")).toBe("2027-04-01");
    expect(quarterLabel("2027-Q1")).toBe("Jan–Mar 2027");
  });
  it("uses IST for today", () => {
    // 2026-12-31 20:00 UTC is already 1 Jan in India.
    expect(istToday(Date.UTC(2026, 11, 31, 20, 0))).toBe("2027-01-01");
  });
  it("formats dates without time-zone drift", () => {
    expect(formatDate("2026-12-20")).toBe("Sun 20 Dec 2026");
  });
});

describe("this quarter's subscription", () => {
  const opening = { amountPaise: 50_000, chargeDate: "2026-09-30", kind: "opening", quarter: null };
  const q4 = { amountPaise: 150_000, chargeDate: "2026-10-01", kind: "quarter_fee", quarter: "2026-Q4" };
  it("is not charged until there is a charge for that quarter", () => {
    expect(quarterFeeStatus([opening], 0, "2026-Q4").status).toBe("not_charged");
  });
  it("pays older dues first, then the quarter", () => {
    expect(quarterFeeStatus([q4, opening], 50_000, "2026-Q4")).toEqual({ status: "unpaid", feePaise: 150_000, paidPaise: 0 });
    expect(quarterFeeStatus([q4, opening], 100_000, "2026-Q4")).toEqual({ status: "partial", feePaise: 150_000, paidPaise: 50_000 });
    expect(quarterFeeStatus([q4, opening], 200_000, "2026-Q4").status).toBe("paid");
  });
  it("knows the quarter's last day", () => {
    expect(quarterEnd("2026-Q4")).toBe("2026-12-31");
    expect(quarterEnd("2028-Q1")).toBe("2028-03-31");
  });
});

describe("quarters that start in December", () => {
  const shift = quarterShift(12);
  it("puts Dec 2026–Feb 2027 in one quarter", () => {
    expect(quarterOf("2026-12-17", shift)).toBe("2027-Q1");
    expect(quarterOf("2027-02-28", shift)).toBe("2027-Q1");
    expect(quarterOf("2027-03-01", shift)).toBe("2027-Q2");
    expect(quarterOf("2026-11-30", shift)).toBe("2026-Q4");
  });
  it("knows its first and last days, leap years included", () => {
    expect(quarterStart("2027-Q1", shift)).toBe("2026-12-01");
    expect(quarterEnd("2027-Q1", shift)).toBe("2027-02-28");
    expect(quarterEnd("2028-Q1", shift)).toBe("2028-02-29");
  });
  it("labels quarters that cross a new year", () => {
    expect(quarterLabel("2027-Q1", shift)).toBe("Dec 2026–Feb 2027");
    expect(quarterLabel("2027-Q2", shift)).toBe("Mar–May 2027");
    expect(quarterShortLabel("2027-Q1", shift)).toBe("Dec–Feb");
    expect(endOfNextQuarter("2026-12-17", shift)).toBe("2027-05-31");
  });
  it("covers all three cycles, calendar quarters by default", () => {
    expect([quarterShift(1), quarterShift(2), quarterShift(3)]).toEqual([0, 2, 1]);
    expect(quarterLabel("2027-Q1")).toBe("Jan–Mar 2027");
    expect(quarterStart("2027-Q1", quarterShift(2))).toBe("2026-11-01"); // Nov–Jan
  });
});

describe("shared ground cost", () => {
  it("splits the quarter's slots equally, rounded up to the rupee", () => {
    expect(subscriptionShare(3_600_000, 12)).toBe(300_000); // 12 Sundays × ₹3,000 ÷ 12
    expect(subscriptionShare(3_600_000, 7)).toBe(514_300); // ₹5,142.86 → ₹5,143
    expect(subscriptionShare(3_900_000, 23)).toBe(169_600); // 13 Sundays ÷ 23: ₹1,695.65 → ₹1,696, ₹8 extra in all
  });
  it("is zero with no slots or nobody to share", () => {
    expect(subscriptionShare(0, 5)).toBe(0);
    expect(subscriptionShare(300_000, 0)).toBe(0);
  });
  it("treats a zero subscription as nothing charged", () => {
    const zero = { amountPaise: 0, chargeDate: "2026-10-01", kind: "quarter_fee", quarter: "2026-Q4" };
    expect(quarterFeeStatus([zero], 0, "2026-Q4").status).toBe("not_charged");
  });
});

describe("weekly slot dates", () => {
  it("lists every Sunday in the range, both ends included", () => {
    expect(weeklyDates("2026-12-17", "2027-01-10", 0)).toEqual(["2026-12-20", "2026-12-27", "2027-01-03", "2027-01-10"]);
  });
  it("starts on the from date when it is already that weekday", () => {
    expect(nextWeekday("2026-12-20", 0)).toBe("2026-12-20");
    expect(nextWeekday("2026-12-21", 0)).toBe("2026-12-27");
  });
  it("handles leap years and empty or backwards ranges", () => {
    expect(weeklyDates("2028-02-26", "2028-03-05", 2)).toEqual(["2028-02-29"]);
    expect(weeklyDates("2027-01-10", "2027-01-01", 0)).toEqual([]);
    expect(weeklyDates("2027-01-04", "2027-01-09", 0)).toEqual([]);
  });
  it("stops just past the limit so a huge range can be refused", () => {
    expect(weeklyDates("2027-01-01", "2035-12-31", 0)).toHaveLength(MAX_BULK_SLOTS + 1);
  });
  it("defaults the booking horizon to the end of next quarter", () => {
    expect(endOfNextQuarter("2026-12-17")).toBe("2027-03-31");
    expect(endOfNextQuarter("2027-02-10")).toBe("2027-06-30");
  });
});

describe("UPI links", () => {
  it("builds an NPCI deep link with amount", () => {
    const uri = buildUpiUri({ upiId: "club@example", payeeName: "Cricket Club", amountPaise: 150_000, note: "Cricket 2026-Q4 Ravi" });
    expect(uri).toBe("upi://pay?pa=club@example&pn=Cricket%20Club&am=1500.00&cu=INR&tn=Cricket%202026-Q4%20Ravi");
  });
  it("omits the amount when there is none", () => {
    expect(buildUpiUri({ upiId: "club@example", payeeName: "Club" })).toBe("upi://pay?pa=club@example&pn=Club&cu=INR");
  });
  it("keeps notes plain and short", () => {
    expect(upiNote("Dues <script> & more ".repeat(5)).length).toBeLessThanOrEqual(40);
    expect(upiNote("a&b")).toBe("ab");
  });
});

describe("splitByMatch", () => {
  const sundays = ["2026-12-06", "2026-12-13", "2026-12-20", "2026-12-27", "2027-01-03", "2027-01-10", "2027-01-17",
    "2027-01-24", "2027-01-31", "2027-02-07", "2027-02-14", "2027-02-21", "2027-02-28"].map((date) => ({ date, feePaise: 500_000 }));
  const club = Array.from({ length: 23 }, (_, i) => ({ id: `m${i}`, from: null }));

  it("matches the equal share when everyone is in from the start", () => {
    const split = splitByMatch(sundays, club);
    expect(split.fullSharePaise).toBe(subscriptionShare(6_500_000, 23)); // ₹2,827
    expect(split.amounts.get("m0")).toBe(282_700);
    expect(split.coveredPaise).toBe(6_500_000);
  });

  it("splits each Sunday among whoever is in that day", () => {
    // Someone joins from 27 Dec: 23 share the first three Sundays, 24 share the other ten.
    const split = splitByMatch(sundays, [...club, { id: "late", from: "2026-12-27" }]);
    expect(split.amounts.get("late")).toBe(208_400); // 10 × 5,000 ÷ 24 = ₹2,083.33 → ₹2,084
    expect(split.amounts.get("m0")).toBe(273_600); // 3 × 5,000 ÷ 23 + 10 × 5,000 ÷ 24 = ₹2,735.51 → ₹2,736
    expect(split.fullSharePaise).toBe(273_600);
    const collected = [...split.amounts.values()].reduce((a, b) => a + b, 0);
    expect(collected - split.coveredPaise).toBe(1_200); // ₹12 of rounding to the fund
  });

  it("charges a full-quarter joiner an equal share of everything", () => {
    const split = splitByMatch(sundays, [...club, { id: "late", from: null }]);
    expect(split.amounts.get("late")).toBe(270_900); // 65,000 ÷ 24 = ₹2,708.33 → ₹2,709
    expect(split.amounts.get("m0")).toBe(270_900);
  });

  it("leaves a slot nobody is in for out of the cost, and charges nothing for no slots", () => {
    const split = splitByMatch(sundays.slice(0, 2), [{ id: "a", from: "2027-01-01" }]);
    expect(split.amounts.get("a")).toBe(0);
    expect(split.coveredPaise).toBe(0);
    expect(splitByMatch([], club).fullSharePaise).toBe(0);
  });
});
