import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { istToday, quarterEnd, quarterLabel, quarterOf, quarterShift, quarterStart } from "../src/shared/domain";
import { Client, OWNER, setupTestApp, type TestCtx } from "./helpers";

// One club, played through end to end. Tests run in order and share state.
let ctx: TestCtx;
let owner: Client;
let ravi: Client;
const ids: Record<string, string> = {};

beforeAll(async () => {
  ctx = await setupTestApp();
  owner = new Client(ctx, "10.0.0.1");
  ravi = new Client(ctx, "10.0.0.2");
});

afterAll(async () => {
  await ctx?.proxy.dispose();
});

describe("security basics", () => {
  it("needs a session for API data", async () => {
    const c = new Client(ctx);
    expect((await c.get("/api/me")).status).toBe(401);
    expect((await c.get("/api/dashboard")).status).toBe(401);
  });

  it("blocks writes without this site's Origin", async () => {
    const c = new Client(ctx);
    const res = await c.req("POST", "/api/auth/google", { credential: `test:${OWNER}:Owner` }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("bad_origin");
  });

  it("only accepts JSON writes", async () => {
    const c = new Client(ctx);
    const res = await c.req("POST", "/api/auth/logout", {}, { "content-type": "text/plain" });
    expect(res.status).toBe(415);
  });

  it("refuses an unknown Google account without the join code", async () => {
    const res = await new Client(ctx).signIn("stranger@example.com");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("not_registered");
  });

  it("sets security headers and a hardened cookie", async () => {
    const res = await ctx.app.request(
      "/api/auth/google",
      {
        method: "POST",
        headers: { origin: "http://localhost", "content-type": "application/json", "cf-connecting-ip": "10.0.0.9" },
        body: JSON.stringify({ credential: `test:${OWNER}:Owner Person` }),
      },
      ctx.env,
    );
    expect(res.status).toBe(200);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("__Host-session=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("owner set-up", () => {
  it("signs the owner in with full rights", async () => {
    const res = await owner.signIn(OWNER, "Owner Person");
    expect(res.status).toBe(200);
    expect(res.body.user.role).toBe("owner");
    expect(res.body.user.status).toBe("active");
  });

  it("creates a join code on first visit to settings", async () => {
    const res = await owner.get("/api/settings");
    expect(res.status).toBe(200);
    expect(res.body.joinCode).toMatch(/^[a-z0-9]{10}$/);
    ids.joinCode = res.body.joinCode;
  });

  it("sets the quarterly and match fees", async () => {
    expect((await owner.put("/api/settings/fees", { kind: "quarter_fee", amountPaise: 150_000, effectiveFrom: "2026-01-01" })).status).toBe(200);
    expect((await owner.put("/api/settings/fees", { kind: "match_fee", amountPaise: 20_000, effectiveFrom: "2026-01-01" })).status).toBe(200);
    const s = await owner.get("/api/settings");
    expect(s.body.quarterFeePaise).toBe(150_000);
    expect(s.body.matchFeePaise).toBe(20_000);
  });

  it("adds subscribers and refuses a duplicate name", async () => {
    for (const [key, name, joinedOn] of [
      ["ravi", "Ravi Kumar", "2026-01-01"],
      ["asha", "Asha Rao", "2026-01-01"],
      ["kiran", "Kiran", "2026-11-20"],
    ] as const) {
      const res = await owner.post("/api/subscribers", { name, joinedOn });
      expect(res.status).toBe(201);
      ids[key] = res.body.id;
    }
    const dup = await owner.post("/api/subscribers", { name: "  ravi   kumar ", joinedOn: "2026-01-01" });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("duplicate_name");
  });
});

describe("members join with one link", () => {
  it("lets a new Google account in with the join code, then pick a name", async () => {
    const res = await ravi.signIn("ravi@example.com", "Ravi K", ids.joinCode);
    expect(res.status).toBe(200);
    expect(res.body.user.status).toBe("unlinked");
    const names = await ravi.get("/api/join/names");
    expect(names.body.names.map((n: { name: string }) => n.name)).toContain("Ravi Kumar");
    const join = await ravi.post("/api/join", { subscriberId: ids.ravi });
    expect(join.body.status).toBe("pending");
  });

  it("keeps a pending member out of club data", async () => {
    const res = await ravi.get("/api/dashboard");
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("not_approved");
  });

  it("refuses a wrong join code", async () => {
    const res = await new Client(ctx).signIn("other@example.com", "Other", "wrongcode1");
    expect(res.status).toBe(403);
  });

  it("lets an admin approve the request", async () => {
    const list = await owner.get("/api/join-requests");
    expect(list.body.requests).toHaveLength(1);
    const req = list.body.requests[0];
    expect(req.subscriberName).toBe("Ravi Kumar");
    expect((await owner.post(`/api/join-requests/${req.id}/approve`, { version: req.version })).status).toBe(200);
    const me = await ravi.get("/api/me");
    expect(me.body.user.status).toBe("active");
    expect(me.body.user.subscriberName).toBe("Ravi Kumar");
    expect((await ravi.get("/api/dashboard")).status).toBe(200);
  });

  it("no longer offers a claimed name", async () => {
    const names = await ravi.get("/api/join/names");
    expect(names.body.names.map((n: { id: string }) => n.id)).not.toContain(ids.ravi);
  });

  it("keeps viewers read-only", async () => {
    const res = await ravi.post("/api/subscribers", { name: "Hacker", joinedOn: "2026-01-01" });
    expect(res.status).toBe(403);
  });

  it("lets the owner say which subscriber they are, and undo a wrong pick", async () => {
    expect((await owner.post("/api/join", { subscriberId: ids.asha })).body.status).toBe("active");
    expect((await owner.get("/api/me")).body.user.subscriberName).toBe("Asha Rao");
    const home = await owner.get("/api/dashboard");
    expect(home.body.subscribers.find((s: { isMe: boolean }) => s.isMe)?.name).toBe("Asha Rao");
    expect((await owner.get("/api/join/names")).body.names.map((n: { id: string }) => n.id)).not.toContain(ids.asha);

    expect((await owner.del("/api/join")).status).toBe(200);
    expect((await owner.get("/api/me")).body.user.subscriberId).toBeNull();
    // A member's link was approved by an admin, so only an admin changes it.
    expect((await ravi.del("/api/join")).status).toBe(403);
  });

  it("shows database timing to admins only", async () => {
    const anonymous = await ctx.app.request("/api/config", { headers: { "cf-connecting-ip": "10.0.0.9" } }, ctx.env);
    expect(anonymous.status).toBe(200);
    expect(anonymous.headers.get("server-timing")).toBeNull();
    const admin = await ctx.app.request("/api/config", { headers: { "cf-connecting-ip": "10.0.0.1", cookie: owner.cookie } }, ctx.env);
    expect(admin.headers.get("server-timing") ?? "").toMatch(/^db;desc="\d+ trips, slowest \d+ms";dur=\d+, app;dur=\d+$/);
  });
});

describe("quarterly dues", () => {
  it("raises dues for subscribers active at the quarter start only", async () => {
    const res = await owner.post("/api/quarters/2026-Q4/raise-dues", {});
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(2); // Ravi and Asha; Kiran joined mid-quarter
    expect((await owner.post("/api/quarters/2026-Q4/raise-dues", {})).body.created).toBe(0);
  });

  it("lets an admin set a mid-quarter joiner's amount, once", async () => {
    const charge = { payerType: "subscriber", payerId: ids.kiran, kind: "quarter_fee", quarter: "2026-Q4", amountPaise: 50_000 };
    expect((await owner.post("/api/charges", charge)).status).toBe(201);
    const dup = await owner.post("/api/charges", charge);
    expect(dup.status).toBe(409);
  });

  it("never re-raises a voided quarter charge", async () => {
    const ledger = await owner.get(`/api/ledger/subscriber/${ids.kiran}`);
    const charge = ledger.body.charges[0];
    expect((await owner.del(`/api/charges/${charge.id}`, { reason: "waived for first quarter" })).status).toBe(200);
    expect((await owner.post("/api/quarters/2026-Q4/raise-dues", {})).body.created).toBe(0);
  });

  it("refuses future quarters", async () => {
    expect((await owner.post("/api/quarters/2099-Q1/raise-dues", {})).status).toBe(400);
  });
});

describe("guests and outside teams", () => {
  it("adds an outside team", async () => {
    const res = await owner.post("/api/outside-teams", { name: "Riverside XI", contactName: "Manju", contactPhone: "90000 00001" });
    expect(res.status).toBe(201);
    ids.riverside = res.body.id;
  });

  it("needs phones only when two players share a name", async () => {
    const first = await owner.post("/api/unsubscribed-players", { name: "Suresh" });
    expect(first.status).toBe(201);
    ids.suresh1 = first.body.id;

    const clash = await owner.post("/api/unsubscribed-players", { name: "suresh", phone: "9000000002" });
    expect(clash.status).toBe(409);
    expect(clash.body.code).toBe("name_clash");
    expect(clash.body.details.existing[0].hasPhone).toBe(false);

    const players = await owner.get("/api/unsubscribed-players");
    const s1 = players.body.players.find((p: { id: string }) => p.id === ids.suresh1);
    expect((await owner.put(`/api/unsubscribed-players/${ids.suresh1}`, { name: "Suresh", phone: "9000000003", version: s1.version })).status).toBe(200);

    const second = await owner.post("/api/unsubscribed-players", { name: "Suresh", phone: "9000000002" });
    expect(second.status).toBe(201);
    ids.suresh2 = second.body.id;

    const reused = await owner.post("/api/unsubscribed-players", { name: "Someone", phone: "9000000002" });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe("duplicate_phone");

    for (const [key, name] of [["vinay", "Vinay"], ["manoj", "Manoj"]] as const) {
      ids[key] = (await owner.post("/api/unsubscribed-players", { name })).body.id;
    }
  });

  it("hides phone numbers from viewers", async () => {
    const res = await ravi.get("/api/unsubscribed-players");
    expect(res.body.players.every((p: { phone: unknown }) => p.phone === null)).toBe(true);
  });
});

describe("a match day: ₹3,000 slot, two club teams + one outside team, four guests", () => {
  it("books the slot and records the ground payment", async () => {
    const slot = await owner.post("/api/slots", { slotDate: "2026-12-13", startTime: "07:00", endTime: "10:00", ground: "City ground", groundFeePaise: 300_000 });
    expect(slot.status).toBe(201);
    ids.slot = slot.body.id;
    const exp = await owner.post("/api/expenses", { category: "ground", amountPaise: 300_000, spentOn: "2026-12-10", slotId: ids.slot });
    expect(exp.status).toBe(201);
  });

  it("creates the match day", async () => {
    const res = await owner.post("/api/match-days", {
      slotId: ids.slot,
      internalTeamIds: ["brigadiers", "mavericks"],
      outsideTeamIds: [ids.riverside],
      guests: [
        { playerId: ids.suresh1, internalTeamId: "brigadiers" },
        { playerId: ids.manoj, internalTeamId: "brigadiers" },
        { playerId: ids.suresh2, internalTeamId: "mavericks" },
        { playerId: ids.vinay, internalTeamId: "mavericks" },
      ],
    });
    expect(res.status).toBe(201);
    ids.match = res.body.id;
  });

  it("rejects a guest playing for a team that isn't in the match", async () => {
    const slot = await owner.post("/api/slots", { slotDate: "2026-12-06", startTime: "07:00", groundFeePaise: 200_000 });
    const res = await owner.post("/api/match-days", {
      slotId: slot.body.id,
      internalTeamIds: ["brigadiers"],
      outsideTeamIds: [ids.riverside],
      guests: [{ playerId: ids.vinay, internalTeamId: "mavericks" }],
    });
    expect(res.status).toBe(400);
  });

  it("marks it played: ₹1,000 share for the outside team, ₹200 per guest", async () => {
    const detail = await owner.get(`/api/match-days/${ids.match}`);
    const res = await owner.post(`/api/match-days/${ids.match}/played`, { version: detail.body.version });
    expect(res.status).toBe(200);
    expect(res.body.sharePaise).toBe(100_000);
    expect(res.body.matchFeePaise).toBe(20_000);

    const after = await owner.get(`/api/match-days/${ids.match}`);
    const byPayer = Object.fromEntries(after.body.charges.map((c: { payerId: string; amountPaise: number }) => [c.payerId, c.amountPaise]));
    expect(byPayer[ids.riverside]).toBe(100_000);
    expect(byPayer[ids.suresh1]).toBe(20_000);
    expect(byPayer[ids.vinay]).toBe(20_000);
    expect(after.body.charges).toHaveLength(5);
  });

  it("refuses to mark it played twice, and refuses stale edits", async () => {
    expect((await owner.post(`/api/match-days/${ids.match}/played`, { version: 2 })).status).toBe(409);
    const stale = await owner.put(`/api/match-days/${ids.match}`, {
      slotId: ids.slot,
      internalTeamIds: ["brigadiers", "mavericks"],
      outsideTeamIds: [ids.riverside],
      guests: [],
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe("stale");
  });

  it("shows played-on dates and what each owes", async () => {
    const teams = await owner.get("/api/outside-teams");
    const riverside = teams.body.teams.find((t: { id: string }) => t.id === ids.riverside);
    expect(riverside.playedOnDates).toEqual(["2026-12-13"]);
    expect(riverside.balancePaise).toBe(100_000);
    expect(riverside.balanceStatus).toBe("unpaid");
  });

  it("recalculates when a played match is corrected", async () => {
    const detail = await owner.get(`/api/match-days/${ids.match}`);
    const res = await owner.put(`/api/match-days/${ids.match}`, {
      slotId: ids.slot,
      internalTeamIds: ["brigadiers", "mavericks"],
      outsideTeamIds: [ids.riverside],
      guests: [
        { playerId: ids.suresh1, internalTeamId: "brigadiers" },
        { playerId: ids.manoj, internalTeamId: "brigadiers" },
        { playerId: ids.suresh2, internalTeamId: "mavericks" },
      ],
      version: detail.body.version,
    });
    expect(res.status).toBe(200);
    const vinay = await owner.get(`/api/ledger/unsubscribed_player/${ids.vinay}`);
    expect(vinay.body.balance.balancePaise).toBe(0);

    // The ground raises the fee to ₹3,300: the outside team's share follows.
    const slots = await owner.get("/api/slots");
    const slot = slots.body.slots.find((s: { id: string }) => s.id === ids.slot);
    const upd = await owner.put(`/api/slots/${ids.slot}`, {
      slotDate: slot.slotDate, startTime: slot.startTime, endTime: slot.endTime, ground: slot.ground,
      groundFeePaise: 330_000, notes: null, version: slot.version,
    });
    expect(upd.status).toBe(200);
    const riverside = await owner.get(`/api/ledger/outside_team/${ids.riverside}`);
    expect(riverside.body.balance.balancePaise).toBe(110_000);
  });
});

describe("payments, colours and the fund", () => {
  it("shows Ravi red with ₹1,500 due", async () => {
    const dash = await ravi.get("/api/dashboard");
    const row = dash.body.subscribers.find((s: { id: string }) => s.id === ids.ravi);
    expect(row.balancePaise).toBe(150_000);
    expect(row.balanceStatus).toBe("unpaid");
    expect(row.isMe).toBe(true);
  });

  it("needs the club's UPI ID before showing a QR", async () => {
    const res = await ravi.get(`/api/pay/subscriber/${ids.ravi}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("upi_not_configured");
  });

  it("lets only the owner set the UPI ID", async () => {
    expect((await ravi.put("/api/settings/upi", { upiId: "thief@example", payeeName: "Thief" })).status).toBe(403);
    expect((await owner.put("/api/settings/upi", { upiId: "cricketclub@example", payeeName: "Society Cricket Fund" })).status).toBe(200);
  });

  it("gives a member their own QR with the amount due, and nobody else's", async () => {
    const mine = await ravi.get(`/api/pay/subscriber/${ids.ravi}`);
    expect(mine.status).toBe(200);
    expect(mine.body.amountPaise).toBe(150_000);
    expect(mine.body.uri).toContain("pa=cricketclub@example");
    expect(mine.body.uri).toContain("am=1500.00");
    expect((await ravi.get(`/api/pay/subscriber/${ids.asha}`)).status).toBe(403);
    const team = await owner.get(`/api/pay/outside_team/${ids.riverside}`);
    expect(team.body.amountPaise).toBe(110_000);
  });

  it("counts a member's claim only after an admin confirms it", async () => {
    const claim = await ravi.post("/api/payments/claim", { amountPaise: 150_000, upiRef: "123456789012" });
    expect(claim.status).toBe(201);
    const dup = await ravi.post("/api/payments/claim", { amountPaise: 150_000, upiRef: "123456789012" });
    expect(dup.status).toBe(409);

    let row = (await ravi.get("/api/dashboard")).body.subscribers.find((s: { id: string }) => s.id === ids.ravi);
    expect(row.balanceStatus).toBe("unpaid");

    const claims = await owner.get("/api/payments?status=claimed");
    expect(claims.body.payments).toHaveLength(1);
    const c = claims.body.payments[0];
    expect((await ravi.post(`/api/payments/${c.id}/confirm`, { version: c.version })).status).toBe(403);
    expect((await owner.post(`/api/payments/${c.id}/confirm`, { version: c.version })).status).toBe(200);

    row = (await ravi.get("/api/dashboard")).body.subscribers.find((s: { id: string }) => s.id === ids.ravi);
    expect(row.balanceStatus).toBe("paid");
    expect(row.balancePaise).toBe(0);
  });

  it("shows a part payment as orange", async () => {
    await owner.post("/api/payments", { payerType: "subscriber", payerId: ids.asha, amountPaise: 50_000, paidOn: "2026-12-14", mode: "cash" });
    const row = (await owner.get("/api/dashboard")).body.subscribers.find((s: { id: string }) => s.id === ids.asha);
    expect(row.balanceStatus).toBe("partial");
    expect(row.balancePaise).toBe(100_000);
  });

  it("adds up the fund", async () => {
    await owner.put("/api/settings/fund-opening", { amountPaise: 200_000, asOfDate: "2026-12-01" });
    await owner.post("/api/payments", { payerType: "outside_team", payerId: ids.riverside, amountPaise: 110_000, paidOn: "2026-12-14", mode: "upi", upiRef: "999988887777" });
    await owner.post("/api/payments", { payerType: "unsubscribed_player", payerId: ids.manoj, amountPaise: 20_000, paidOn: "2026-12-14", mode: "cash" });
    await owner.post("/api/expenses", { category: "balls", amountPaise: 60_000, spentOn: "2026-12-12", ballCount: 6 });

    const fund = (await ravi.get("/api/dashboard")).body.fund;
    expect(fund.openingPaise).toBe(200_000);
    expect(fund.fromSubscribersPaise).toBe(200_000); // 1500 + 500
    expect(fund.fromOutsideTeamsPaise).toBe(110_000);
    expect(fund.fromUnsubscribedPlayersPaise).toBe(20_000);
    expect(fund.groundPaise).toBe(300_000);
    expect(fund.ballsPaise).toBe(60_000);
    expect(fund.balancePaise).toBe(200_000 + 200_000 + 110_000 + 20_000 - 300_000 - 60_000);
  });
});

describe("roles", () => {
  let raviUserId = "";

  it("lets the owner grant admin, and the grant works at once", async () => {
    const users = await owner.get("/api/users");
    const u = users.body.users.find((x: { email: string }) => x.email === "ravi@example.com");
    raviUserId = u.id;
    expect((await owner.put(`/api/users/${u.id}/role`, { role: "admin", version: u.version })).status).toBe(200);
    expect((await ravi.post("/api/slots", { slotDate: "2026-12-27", startTime: "07:00", groundFeePaise: 300_000 })).status).toBe(201);
  });

  it("keeps role changes owner-only", async () => {
    const res = await ravi.get("/api/users");
    expect(res.status).toBe(403);
  });

  it("protects the owner's own role", async () => {
    const users = await owner.get("/api/users");
    const me = users.body.users.find((x: { email: string }) => x.email === OWNER);
    expect((await owner.put(`/api/users/${me.id}/role`, { role: "viewer", version: me.version })).status).toBe(403);
  });

  it("takes admin away on the next click", async () => {
    const users = await owner.get("/api/users");
    const u = users.body.users.find((x: { id: string }) => x.id === raviUserId);
    expect((await owner.put(`/api/users/${u.id}/role`, { role: "viewer", version: u.version })).status).toBe(200);
    expect((await ravi.post("/api/slots", { slotDate: "2026-12-28", startTime: "07:00", groundFeePaise: 300_000 })).status).toBe(403);
  });
});

describe("cancelled slots", () => {
  it("moves a scheduled match day to the replacement slot", async () => {
    const slots = (await owner.get("/api/slots")).body.slots;
    const slot = slots.find((s: { slotDate: string }) => s.slotDate === "2026-12-27");
    const md = await owner.post("/api/match-days", { slotId: slot.id, internalTeamIds: ["brigadiers", "mavericks"], outsideTeamIds: [], guests: [] });
    expect(md.status).toBe(201);
    const res = await owner.post(`/api/slots/${slot.id}/cancel`, {
      newSlotDate: "2027-01-03", newStartTime: "07:00", reason: "Rain, ground waterlogged", version: slot.version,
    });
    expect(res.status).toBe(201);
    const after = (await owner.get("/api/slots")).body.slots;
    const old = after.find((s: { id: string }) => s.id === slot.id);
    expect(old.display).toBe("cancelled");
    expect(old.movedToDate).toBe("2027-01-03");
    const fresh = after.find((s: { id: string }) => s.id === res.body.id);
    expect(fresh.groundFeePaise).toBe(300_000);
    expect(fresh.matchDayId).toBe(md.body.id);
    expect(fresh.display).toBe("upcoming");
  });
});

describe("weekly slot booking", () => {
  const sundays = ["2027-01-10", "2027-01-03", "2027-01-17"];

  it("books every date in one go and skips dates already booked at that time", async () => {
    const res = await owner.post("/api/slots/bulk", { dates: sundays, startTime: "07:00", ground: "City ground", groundFeePaise: 300_000 });
    expect(res.status).toBe(201);
    expect(res.body.created.map((s: { slotDate: string }) => s.slotDate)).toEqual(["2027-01-10", "2027-01-17"]);
    expect(res.body.skipped).toEqual(["2027-01-03"]);
    const slots = (await owner.get("/api/slots")).body.slots.filter(
      (s: { slotDate: string; startTime: string; display: string }) => sundays.includes(s.slotDate) && s.startTime === "07:00" && s.display !== "cancelled",
    );
    expect(slots).toHaveLength(3);
    const jan10 = slots.find((s: { slotDate: string }) => s.slotDate === "2027-01-10");
    expect(jan10).toMatchObject({ ground: "City ground", groundFeePaise: 300_000, status: "booked" });
  });

  it("does nothing the second time", async () => {
    const res = await owner.post("/api/slots/bulk", { dates: sundays, startTime: "07:00", groundFeePaise: 300_000 });
    expect(res.status).toBe(200);
    expect(res.body.created).toEqual([]);
    expect(res.body.skipped).toEqual(["2027-01-03", "2027-01-10", "2027-01-17"]);
  });

  it("allows another start time on the same day, and a date whose slot was cancelled", async () => {
    const res = await owner.post("/api/slots/bulk", { dates: ["2027-01-10", "2026-12-27"], startTime: "14:00", groundFeePaise: 300_000 });
    expect(res.status).toBe(201);
    expect(res.body.created).toHaveLength(2);
    const again = await owner.post("/api/slots/bulk", { dates: ["2026-12-27"], startTime: "07:00", groundFeePaise: 300_000 });
    expect(again.body.created).toHaveLength(1);
  });

  it("writes one audit entry listing every slot", async () => {
    const entries = (await owner.get("/api/audit-log?limit=100")).body.entries.filter((e: { action: string }) => e.action === "slot.bulk_create");
    expect(entries.length).toBe(3);
    const first = entries.find((e: { after: { slots: unknown[] } }) => e.after.slots.length === 2 && e.after.ground === "City ground");
    expect(first.after.startTime).toBe("07:00");
  });

  it("refuses repeated dates, too many dates and non-admins", async () => {
    expect((await owner.post("/api/slots/bulk", { dates: ["2027-02-07", "2027-02-07"], startTime: "07:00", groundFeePaise: 1 })).status).toBe(400);
    const many = Array.from({ length: 54 }, (_, i) => new Date(Date.UTC(2028, 0, 2 + i * 7)).toISOString().slice(0, 10));
    expect((await owner.post("/api/slots/bulk", { dates: many, startTime: "07:00", groundFeePaise: 1 })).status).toBe(400);
    expect((await owner.post("/api/slots/bulk", { dates: [], startTime: "07:00", groundFeePaise: 1 })).status).toBe(400);
    expect((await ravi.post("/api/slots/bulk", { dates: ["2027-02-07"], startTime: "07:00", groundFeePaise: 1 })).status).toBe(403);
  });

  it("books a full year of Sundays within the free plan's query limits", async () => {
    const year = Array.from({ length: 53 }, (_, i) => new Date(Date.UTC(2029, 0, 7 + i * 7)).toISOString().slice(0, 10));
    const res = await owner.post("/api/slots/bulk", { dates: year, startTime: "14:00", groundFeePaise: 250_000, notes: "Season 2029" });
    expect(res.status).toBe(201);
    expect(res.body.created).toHaveLength(53);
  });
});

describe("subscription tracking for this quarter", () => {
  // The quarter the tests run in; the quarterly fee (₹1,500) has been in force since 2026.
  const thisQuarter = quarterOf(istToday());
  const today = istToday();
  const sub = async (id: string) =>
    (await owner.get("/api/subscribers")).body.subscribers.find((s: { id: string }) => s.id === id);

  it("says 'no dues yet', not paid, for someone never charged", async () => {
    const res = await owner.post("/api/subscribers", { name: "Nikhil", joinedOn: today });
    ids.nikhil = res.body.id;
    const list = await owner.get("/api/subscribers");
    expect(list.body.quarter).toMatchObject({ quarter: thisQuarter, feePaise: 150_000 });
    const nikhil = list.body.subscribers.find((s: { id: string }) => s.id === ids.nikhil);
    expect(nikhil.balanceStatus).toBe("none");
    expect(nikhil.quarterFee).toEqual({ status: "not_charged", feePaise: 0, paidPaise: 0 });
  });

  it("charges this quarter when adding someone who owes it", async () => {
    const res = await owner.post("/api/subscribers", { name: "Deepa", joinedOn: today, thisQuarter: "owes" });
    expect(res.status).toBe(201);
    ids.deepa = res.body.id;
    const deepa = await sub(ids.deepa);
    expect(deepa).toMatchObject({ balancePaise: 150_000, balanceStatus: "unpaid" });
    expect(deepa.quarterFee).toEqual({ status: "unpaid", feePaise: 150_000, paidPaise: 0 });
  });

  it("records an earlier payment when adding someone who already paid", async () => {
    const res = await owner.post("/api/subscribers", { name: "Farhan", joinedOn: today, thisQuarter: "paid", paidMode: "upi" });
    expect(res.status).toBe(201);
    const farhan = await sub(res.body.id);
    expect(farhan).toMatchObject({ balancePaise: 0, balanceStatus: "paid" });
    expect(farhan.quarterFee.status).toBe("paid");
    const ledger = await owner.get(`/api/ledger/subscriber/${res.body.id}`);
    expect(ledger.body.payments[0]).toMatchObject({ amountPaise: 150_000, mode: "upi" });
  });

  it("shows part paid after a partial payment", async () => {
    await owner.post("/api/payments", { payerType: "subscriber", payerId: ids.deepa, amountPaise: 50_000, paidOn: today, mode: "cash" });
    const deepa = await sub(ids.deepa);
    expect(deepa.quarterFee).toEqual({ status: "partial", feePaise: 150_000, paidPaise: 50_000 });
  });

  it("charges everyone not yet charged, mid-quarter joiners included, but never a waived one", async () => {
    const waived = (await owner.post("/api/subscribers", { name: "Gopal", joinedOn: today, thisQuarter: "owes" })).body.id;
    const charge = (await owner.get(`/api/ledger/subscriber/${waived}`)).body.charges[0];
    expect((await owner.del(`/api/charges/${charge.id}`, { reason: "joined late, waived" })).status).toBe(200);

    const res = await owner.post(`/api/quarters/${thisQuarter}/raise-dues`, { includeJoinedDuringQuarter: true });
    expect(res.status).toBe(200);
    expect((await sub(ids.nikhil)).quarterFee.status).toBe("unpaid");
    expect((await sub(waived)).quarterFee.status).toBe("not_charged");
    expect((await sub(ids.deepa)).quarterFee.paidPaise).toBe(50_000); // not charged twice
  });

  it("refuses a subscription for someone who has left", async () => {
    const res = await owner.post("/api/subscribers", { name: "Left Already", joinedOn: today, status: "left", thisQuarter: "owes" });
    expect(res.status).toBe(400);
  });
});

describe("outside teams share a quoted ground fee", () => {
  it("lets admins set the ground fee and the outside-team quote, and only admins", async () => {
    expect((await owner.put("/api/settings/ground-fees", { perSlotPaise: 300_000, outsideQuotePaise: 500_000 })).status).toBe(200);
    expect((await ravi.put("/api/settings/ground-fees", { perSlotPaise: 1, outsideQuotePaise: 1 })).status).toBe(403);
    const settings = await owner.get("/api/settings");
    expect(settings.body.groundFees).toEqual({ perSlotPaise: 300_000, outsideQuotePaise: 500_000 });
  });

  const slotFee = async (id: string) =>
    (await owner.get("/api/slots")).body.slots.find((s: { id: string }) => s.id === id).groundFeePaise;

  it("quotes ₹5,000 to outside teams while the slot keeps its real ₹3,000", async () => {
    ids.feeSlot = (await owner.post("/api/slots", { slotDate: "2026-11-29", startTime: "16:00", groundFeePaise: 300_000 })).body.id;
    const md = await owner.post("/api/match-days", {
      slotId: ids.feeSlot, internalTeamIds: ["brigadiers", "mavericks"], outsideTeamIds: [ids.riverside], guests: [],
    });
    expect(md.status).toBe(201);
    expect(md.body.outsideQuotePaise).toBe(500_000);
    expect(await slotFee(ids.feeSlot)).toBe(300_000);
    ids.feeMatch = md.body.id;
  });

  it("charges the outside team its share of the quote when played", async () => {
    const detail = await owner.get(`/api/match-days/${ids.feeMatch}`);
    expect((await owner.post(`/api/match-days/${ids.feeMatch}/played`, { version: detail.body.version })).status).toBe(200);
    const after = await owner.get(`/api/match-days/${ids.feeMatch}`);
    const share = after.body.charges.find((c: { payerType: string }) => c.payerType === "outside_team");
    expect(share.amountPaise).toBe(166_700); // ₹5,000 ÷ 3 teams, to the rupee
    expect(after.body.outsideQuotePaise).toBe(500_000);
    expect(await slotFee(ids.feeSlot)).toBe(300_000);
  });

  it("keeps a typed quote, and has no quote without outside teams", async () => {
    const typedSlot = (await owner.post("/api/slots", { slotDate: "2027-02-21", startTime: "16:00", groundFeePaise: 300_000 })).body.id;
    const typed = await owner.post("/api/match-days", {
      slotId: typedSlot, internalTeamIds: ["brigadiers", "mavericks"], outsideTeamIds: [ids.riverside], guests: [], outsideQuotePaise: 450_000,
    });
    expect(typed.body.outsideQuotePaise).toBe(450_000);
    const plainSlot = (await owner.post("/api/slots", { slotDate: "2027-02-28", startTime: "16:00", groundFeePaise: 300_000 })).body.id;
    const plain = await owner.post("/api/match-days", { slotId: plainSlot, internalTeamIds: ["brigadiers", "mavericks"], outsideTeamIds: [], guests: [] });
    expect(plain.body.outsideQuotePaise).toBeNull();
  });
});

describe("subscriptions share the quarter's ground cost", () => {
  const today = istToday();
  const quarterInfo = async () => (await owner.get("/api/subscribers")).body;
  const expectedShare = (total: number, n: number) => (n > 0 && total > 0 ? Math.ceil(total / n / 100) * 100 : 0);

  it("splits the quarter's booked slots equally once switched on", async () => {
    expect((await owner.put("/api/settings/subscription-mode", { mode: "ground_share" })).status).toBe(200);
    expect((await owner.post("/api/slots", { slotDate: today, startTime: "05:00", groundFeePaise: 300_000 })).status).toBe(201);
    const { quarter, subscribers } = await quarterInfo();
    expect(quarter.mode).toBe("ground_share");
    expect(quarter.totalPaise).toBeGreaterThanOrEqual(300_000);
    expect(quarter.feePaise).toBe(expectedShare(quarter.totalPaise, quarter.subscriberCount));
    const sharing = subscribers.filter((s: { quarterFee: { status: string } }) => s.quarterFee.status !== "not_charged");
    expect(sharing).toHaveLength(quarter.subscriberCount);
    for (const s of sharing) expect(s.quarterFee.feePaise).toBe(quarter.feePaise);
  });

  it("rounds shares up to whole rupees and shows the extra going to the fund", async () => {
    const { quarter } = await quarterInfo();
    expect(quarter.roundingExtraPaise).toBe(quarter.feePaise * quarter.subscriberCount - quarter.totalPaise);
    expect(quarter.roundingExtraPaise).toBeGreaterThanOrEqual(0);
    expect(quarter.roundingExtraPaise).toBeLessThan(100 * quarter.subscriberCount);
    const home = (await owner.get("/api/dashboard")).body;
    expect(home.subscription.roundingExtraPaise).toBe(quarter.roundingExtraPaise);
  });

  it("re-splits when a subscriber joins, and when they're removed again", async () => {
    const before = (await quarterInfo()).quarter;
    const hari = (await owner.post("/api/subscribers", { name: "Hari", joinedOn: today })).body.id;
    const withHari = await quarterInfo();
    expect(withHari.quarter.subscriberCount).toBe(before.subscriberCount + 1);
    expect(withHari.quarter.feePaise).toBe(expectedShare(before.totalPaise, before.subscriberCount + 1));
    const row = withHari.subscribers.find((s: { id: string }) => s.id === hari);
    expect(row.quarterFee).toMatchObject({ status: "unpaid", feePaise: withHari.quarter.feePaise });

    // Added by mistake: removable even though the split charged them.
    expect((await owner.del(`/api/subscribers/${hari}`, { reason: "added twice" })).status).toBe(200);
    const after = (await quarterInfo()).quarter;
    expect(after.subscriberCount).toBe(before.subscriberCount);
    expect(after.feePaise).toBe(before.feePaise);
  });

  it("re-splits when a slot is added or removed", async () => {
    const before = (await quarterInfo()).quarter;
    const extra = (await owner.post("/api/slots", { slotDate: today, startTime: "06:00", groundFeePaise: 300_000 })).body.id;
    const more = (await quarterInfo()).quarter;
    expect(more.totalPaise).toBe(before.totalPaise + 300_000);
    expect(more.feePaise).toBe(expectedShare(more.totalPaise, more.subscriberCount));
    expect((await owner.del(`/api/slots/${extra}`, { reason: "booked by mistake" })).status).toBe(200);
    expect((await quarterInfo()).quarter.feePaise).toBe(before.feePaise);
  });

  it("records a payment from someone who already paid when added", async () => {
    const res = await owner.post("/api/subscribers", { name: "Irfan", joinedOn: today, thisQuarter: "paid", paidPaise: 100_000, paidMode: "cash" });
    expect(res.status).toBe(201);
    const ledger = await owner.get(`/api/ledger/subscriber/${res.body.id}`);
    expect(ledger.body.payments[0].amountPaise).toBe(100_000);
    expect((await owner.post("/api/subscribers", { name: "Jaya", joinedOn: today, thisQuarter: "paid" })).status).toBe(400);
  });

  it("leaves a waived subscriber out of the split", async () => {
    const res = await owner.post("/api/subscribers", { name: "Kavya", joinedOn: today, thisQuarter: "skip" });
    const { quarter, subscribers } = await quarterInfo();
    expect(subscribers.find((s: { id: string }) => s.id === res.body.id).quarterFee.status).toBe("not_charged");
    expect(quarter.feePaise).toBe(expectedShare(quarter.totalPaise, quarter.subscriberCount));
  });

  it("won't let a shared subscription be edited by hand", async () => {
    const ledger = await owner.get(`/api/ledger/subscriber/${ids.nikhil}`);
    const charge = ledger.body.charges.find((ch: { kind: string }) => ch.kind === "quarter_fee");
    const res = await owner.put(`/api/charges/${charge.id}`, { amountPaise: 1, reason: "trying", version: charge.version });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("shared_subscription");
  });

  it("keeps shares up to date from the nightly job without changing anything needlessly", async () => {
    const { runDailyJob } = await import("../src/worker/services/dues");
    const result = await runDailyJob(ctx.env);
    expect(result).toMatchObject({ updated: 0, created: 0 });
  });

  it("follows the club's quarters when they start in December", async () => {
    expect((await owner.put("/api/settings/quarters", { startMonth: 3 })).status).toBe(200);
    expect((await ravi.put("/api/settings/quarters", { startMonth: 1 })).status).toBe(403);
    const shift = quarterShift(3);
    const q = quarterOf(today, shift);
    const { quarter, subscribers } = await quarterInfo();
    expect(quarter).toMatchObject({ quarter: q, start: quarterStart(q, shift), end: quarterEnd(q, shift), label: quarterLabel(q, shift) });
    expect(quarter.feePaise).toBe(expectedShare(quarter.totalPaise, quarter.subscriberCount));
    const sharing = subscribers.filter((s: { quarterFee: { status: string } }) => s.quarterFee.status !== "not_charged");
    for (const s of sharing) expect(s.quarterFee.feePaise).toBe(quarter.feePaise);
    expect((await owner.get("/api/settings")).body.quarterStartMonth).toBe(3);
    expect((await owner.put("/api/settings/quarters", { startMonth: 1 })).status).toBe(200);
    expect((await quarterInfo()).quarter.quarter).toBe(quarterOf(today));
  });

  it("clears a stale share left in the previous quarter on the nightly run", async () => {
    const { previousQuarter } = await import("../src/shared/domain");
    const { runDailyJob } = await import("../src/worker/services/dues");
    const prev = previousQuarter(quarterOf(today));
    // What an older version could leave behind: a share in a quarter with nothing booked.
    const subscriber = { id: (await owner.post("/api/subscribers", { name: "Lata", joinedOn: today })).body.id };
    await ctx.db
      .prepare(
        `INSERT INTO charges (id, payer_type, payer_id, kind, quarter, amount_paise, charge_date, created_at, updated_at)
         VALUES ('stale-share', 'subscriber', ?, 'quarter_fee', ?, 600000, ?, '2026-12-17', '2026-12-17')`,
      )
      .bind(subscriber.id, prev, quarterStart(prev))
      .run();
    await runDailyJob(ctx.env);
    const row = await ctx.db.prepare("SELECT amount_paise FROM charges WHERE id = 'stale-share'").first<{ amount_paise: number }>();
    const slots = (await owner.get("/api/slots")).body.slots.filter(
      (s: { slotDate: string; status: string }) => s.slotDate >= quarterStart(prev) && s.slotDate <= quarterEnd(prev) && s.status !== "cancelled",
    );
    if (slots.length === 0) expect(row?.amount_paise).toBe(0);
    else expect(row?.amount_paise).not.toBe(600000);
  });

  it("moves booked slots and re-splits shares when the ground fee per slot changes", async () => {
    const outsideQuotePaise = (await owner.get("/api/settings")).body.groundFees.outsideQuotePaise;
    expect((await owner.put("/api/settings/ground-fees", { perSlotPaise: 300_000, outsideQuotePaise })).status).toBe(200);
    const q = quarterOf(today);
    const count = async (fee: number, to = "9999-12-31") =>
      (await ctx.db
        .prepare(
          `SELECT COUNT(*) AS n FROM slots WHERE voided_at IS NULL AND status != 'cancelled'
             AND ground_fee_paise = ? AND slot_date >= ? AND slot_date <= ?`,
        )
        .bind(fee, quarterStart(q), to)
        .first<{ n: number }>())!.n;
    const atOld = await count(300_000);
    const inQuarter = await count(300_000, quarterEnd(q));
    expect(inQuarter).toBeGreaterThan(0);
    const custom = (await owner.post("/api/slots", { slotDate: today, startTime: "04:00", groundFeePaise: 350_000 })).body.id;
    const before = (await quarterInfo()).quarter;

    const res = await owner.put("/api/settings/ground-fees", { perSlotPaise: 500_000, outsideQuotePaise });
    expect(res.body).toMatchObject({ ok: true, movedSlots: atOld });
    expect(await count(300_000)).toBe(0);
    const { quarter, subscribers } = await quarterInfo();
    expect(quarter.totalPaise).toBe(before.totalPaise + inQuarter * 200_000);
    expect(quarter.feePaise).toBe(expectedShare(quarter.totalPaise, quarter.subscriberCount));
    const sharing = subscribers.filter((s: { quarterFee: { status: string } }) => s.quarterFee.status !== "not_charged");
    for (const s of sharing) expect(s.quarterFee.feePaise).toBe(quarter.feePaise);
    // A slot with its own fee keeps it; slots in earlier quarters are untouched.
    const slots = (await owner.get("/api/slots")).body.slots;
    expect(slots.find((s: { id: string }) => s.id === custom).groundFeePaise).toBe(350_000);
    const log = (await owner.get("/api/audit-log?limit=20")).body.entries;
    expect(log.find((e: { action: string }) => e.action === "slot.fee_change").after.groundFeePaise).toBe(500_000);
    expect((await ravi.post("/api/settings/ground-fees/apply", { fromPaise: 350_000 })).status).toBe(403);

    // Settings offers to bring the odd one into line, and does it on request.
    const offered = (await owner.get("/api/settings")).body.slotFeesToMove;
    expect(offered).toContainEqual(expect.objectContaining({ feePaise: 350_000, count: 1 }));
    const total = (await quarterInfo()).quarter.totalPaise;
    expect((await owner.post("/api/settings/ground-fees/apply", { fromPaise: 350_000 })).body.movedSlots).toBe(1);
    expect((await owner.get("/api/settings")).body.slotFeesToMove).not.toContainEqual(expect.objectContaining({ feePaise: 350_000 }));
    expect((await quarterInfo()).quarter.totalPaise).toBe(total + 150_000);

    // And back again, so later tests see the usual fee.
    expect((await owner.del(`/api/slots/${custom}`, { reason: "test slot" })).status).toBe(200);
    expect((await owner.put("/api/settings/ground-fees", { perSlotPaise: 300_000, outsideQuotePaise })).body.movedSlots).toBe(atOld);
  });

  it("adds someone for only the Sundays from a date, showing the admin the shares first", async () => {
    const q = quarterOf(today);
    const lastDay = quarterEnd(q);
    const original = (await quarterInfo()).quarter.feePaise;
    const slot = (await owner.post("/api/slots", { slotDate: lastDay, startTime: "07:00", groundFeePaise: 300_000 })).body.id;
    const before = await quarterInfo();
    const someone = before.subscribers.find((s: { quarterFee: { status: string } }) => s.quarterFee.status !== "not_charged");

    // The admin sees what it would cost before adding them.
    expect((await ravi.get(`/api/subscribers/share-preview?from=${lastDay}`)).status).toBe(403);
    const preview = (await owner.get(`/api/subscribers/share-preview?from=${lastDay}`)).body;
    const fromLastDay = (await owner.get("/api/slots")).body.slots.filter(
      (s: { slotDate: string; status: string }) => s.slotDate === lastDay && s.status !== "cancelled",
    ).length;
    expect(preview).toMatchObject({ quarter: q, totalMatches: before.quarter.slotCount, matches: fromLastDay, fullShareNowPaise: before.quarter.feePaise });
    expect(preview.sharePaise).toBeGreaterThan(0);
    expect(preview.sharePaise).toBeLessThan(preview.fullShareAfterPaise);
    expect(preview.fullShareAfterPaise).toBeLessThanOrEqual(preview.fullShareNowPaise);
    const whole = (await owner.get("/api/subscribers/share-preview")).body;
    expect(whole.matches).toBe(before.quarter.slotCount);
    expect(whole.sharePaise).toBe(whole.fullShareAfterPaise);

    // Adding them does exactly what the preview said, for them and for everyone else.
    const res = await owner.post("/api/subscribers", { name: "Mohan", joinedOn: today, thisQuarter: "owes", sharesFrom: lastDay });
    expect(res.status).toBe(201);
    const after = await quarterInfo();
    const mohan = after.subscribers.find((s: { id: string }) => s.id === res.body.id);
    expect(mohan).toMatchObject({ sharesFrom: lastDay, quarterFee: { status: "unpaid", feePaise: preview.sharePaise } });
    expect(after.quarter).toMatchObject({ feePaise: preview.fullShareAfterPaise, partCount: before.quarter.partCount + 1 });
    const theirs = after.subscribers.find((s: { id: string }) => s.id === someone.id);
    expect(theirs.quarterFee.feePaise).toBe(preview.fullShareAfterPaise);
    // Their share went down, so what they owe goes down by the same amount (in credit if already paid).
    expect(theirs.balancePaise - someone.balancePaise).toBe(preview.fullShareAfterPaise - preview.fullShareNowPaise);

    // The date must fall in this quarter, and only for someone sharing it.
    const bad = (extra: object) => owner.post("/api/subscribers", { name: "Nisha", joinedOn: today, ...extra });
    expect((await bad({ thisQuarter: "skip", sharesFrom: lastDay })).status).toBe(400);
    expect((await bad({ thisQuarter: "owes", sharesFrom: "2099-01-01" })).status).toBe(400);

    // Undo, so later tests see the quarter as before.
    expect((await owner.del(`/api/subscribers/${res.body.id}`, { reason: "test subscriber" })).status).toBe(200);
    expect((await owner.del(`/api/slots/${slot}`, { reason: "test slot" })).status).toBe(200);
    expect((await quarterInfo()).quarter.feePaise).toBe(original);
  });

  it("goes back to a fixed fee when switched off", async () => {
    expect((await owner.put("/api/settings/subscription-mode", { mode: "fixed" })).status).toBe(200);
    expect((await quarterInfo()).quarter.mode).toBe("fixed");
    const res = await owner.post("/api/subscribers", { name: "Omkar", joinedOn: today, thisQuarter: "owes", sharesFrom: today });
    expect(res.status).toBe(400);
  });
});

describe("audit log", () => {
  it("records admin changes with before and after", async () => {
    const res = await owner.get("/api/audit-log?limit=100");
    const actions = res.body.entries.map((e: { action: string }) => e.action);
    expect(actions).toContain("match_day.mark_played");
    expect(actions).toContain("user.grant_admin");
    expect(actions).toContain("payment.confirm_claim");
    const upi = res.body.entries.find((e: { action: string }) => e.action === "settings.upi");
    expect(upi.after.upiId).toBe("cricketclub@example");
  });

  it("is append-only, even for direct database access", async () => {
    await expect(ctx.db.prepare("UPDATE audit_log SET action = 'x'").run()).rejects.toThrow(/append-only/);
    await expect(ctx.db.prepare("DELETE FROM audit_log").run()).rejects.toThrow(/append-only/);
  });

  it("is hidden from viewers", async () => {
    expect((await ravi.get("/api/audit-log")).status).toBe(403);
  });
});

describe("deactivation and sign-out", () => {
  it("locks a deactivated login out immediately", async () => {
    const users = await owner.get("/api/users");
    const u = users.body.users.find((x: { email: string }) => x.email === "ravi@example.com");
    expect((await owner.put(`/api/users/${u.id}/status`, { status: "inactive", version: u.version })).status).toBe(200);
    expect((await ravi.get("/api/me")).status).toBe(401);
    expect((await ravi.signIn("ravi@example.com", "Ravi K")).status).toBe(403);
  });

  it("signs out", async () => {
    expect((await owner.post("/api/auth/logout", {})).status).toBe(200);
    expect((await owner.get("/api/me")).status).toBe(401);
  });

  it("throttles repeated sign-in attempts", async () => {
    const c = new Client(ctx, "10.9.9.9");
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await c.signIn(`nobody${i}@example.com`)).status;
    expect(last).toBe(429);
  });
});
