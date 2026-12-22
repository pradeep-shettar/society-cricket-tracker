import type { BalanceStatus, GroundFees, PayerType, QuarterFee, SubscriptionMode } from "../shared/domain";

export type Role = "owner" | "admin" | "viewer";
export type UserStatus = "unlinked" | "pending" | "active" | "rejected" | "inactive";

export interface Me {
  id: string;
  email: string;
  name: string | null;
  role: Role;
  status: UserStatus;
  subscriberId: string | null;
  subscriberName: string | null;
}

export interface Balance {
  owedPaise: number;
  paidPaise: number;
  balancePaise: number;
  balanceStatus: BalanceStatus;
}

export interface SlotItem {
  id: string;
  slotDate: string;
  startTime: string;
  endTime: string | null;
  ground: string | null;
  groundFeePaise: number;
  status: "booked" | "played" | "cancelled";
  display: "played" | "upcoming" | "cancelled" | "needs_update";
  cancelReason: string | null;
  notes: string | null;
  movedToDate: string | null;
  movedFromDate: string | null;
  replacesSlotId: string | null;
  matchDayId: string | null;
  matchStatus: string | null;
  groundPaidPaise: number;
  version: number;
}

export interface Dashboard {
  today: string;
  me: { subscriberId: string | null };
  subscribers: (Balance & { id: string; name: string; status: "active" | "left"; isMe: boolean })[];
  fund: {
    openingPaise: number;
    openingDate: string | null;
    fromSubscribersPaise: number;
    fromOutsideTeamsPaise: number;
    fromUnsubscribedPlayersPaise: number;
    groundPaise: number;
    ballsPaise: number;
    balancePaise: number;
    toCollectPaise: number;
  };
  expenses: {
    ground: ExpenseItem[];
    balls: ExpenseItem[];
  };
  slots: SlotItem[];
  upiConfigured: boolean;
  pending: { joinRequests: number; paymentClaims: number } | null;
  /** This quarter's subscription, for the note on rounding under the fund. */
  subscription: QuarterSubscription;
}

export interface ExpenseItem {
  id: string;
  category: "ground" | "balls";
  amountPaise: number;
  spentOn: string;
  slotId?: string | null;
  ballCount: number | null;
  note: string | null;
  slotDate: string | null;
  movedToDate: string | null;
  version?: number;
}

export interface Subscriber extends Balance {
  id: string;
  name: string;
  status: "active" | "left";
  joinedOn: string;
  /** Shares only the slots from this date on in the quarter it falls in (null: every slot). */
  sharesFrom: string | null;
  version: number;
  hasLogin: boolean;
  loginPending: boolean;
  loginEmail: string | null;
  isMe: boolean;
  /** This quarter's subscription: charged? paid? */
  quarterFee: QuarterFee;
}

/** How a quarter's subscription is worked out, with the club's quarter dates. */
export interface QuarterSubscription {
  quarter: string;
  /** "Dec 2026–Feb 2027" and "Dec–Feb" */
  label: string;
  shortLabel: string;
  start: string;
  end: string;
  mode: SubscriptionMode;
  /** What each subscriber owes for the quarter (null: fixed mode with no fee set). */
  feePaise: number | null;
  /** Shared mode: slots counted, their total cost, and how many share it. */
  slotCount: number;
  totalPaise: number;
  subscriberCount: number;
  /** Shared mode: how many of them share only the slots from a later date. */
  partCount: number;
  /** Shared mode: what rounding shares up to whole rupees adds; it goes into the club fund. */
  roundingExtraPaise: number;
}

export type QuarterInfo = QuarterSubscription;

export interface OutsideTeam extends Balance {
  id: string;
  name: string;
  contactName: string | null;
  contactPhone: string | null;
  totalTheyOwePaise: number;
  playedOnDates: string[];
  version: number;
}

export interface Player extends Balance {
  id: string;
  name: string;
  phone: string | null;
  phoneLast4: string | null;
  sharesName: boolean;
  totalTheyOwePaise: number;
  playedOnDates: string[];
  version: number;
}

export interface MatchDaySummary {
  id: string;
  status: "scheduled" | "played";
  version: number;
  slotId: string;
  slotDate: string;
  startTime: string;
  endTime: string | null;
  ground: string | null;
  groundFeePaise: number;
  matchFeePaise: number | null;
  teams: { name: string; outside: boolean }[];
  guestCount: number;
}

export interface MatchDayDetail {
  id: string;
  status: "scheduled" | "played";
  version: number;
  notes: string | null;
  playedAt: string | null;
  matchFeePaise: number | null;
  /** Ground fee quoted to outside teams for this match (null when none play). */
  outsideQuotePaise: number | null;
  currentMatchFeePaise: number | null;
  slot: {
    id: string;
    slotDate: string;
    startTime: string;
    endTime: string | null;
    ground: string | null;
    groundFeePaise: number;
    status: string;
  };
  teams: { id: string; kind: "internal" | "outside"; name: string; sharePaise: number | null }[];
  guests: {
    playerId: string;
    name: string;
    phoneLast4: string | null;
    internalTeamId: string;
    teamName: string;
    feePaise: number | null;
  }[];
  charges: { id: string; payerType: PayerType; payerId: string; kind: string; amountPaise: number; payerName: string }[];
}

export interface Settings {
  clubName: string;
  internalTeams: { id: string; name: string }[];
  quarterFeePaise: number | null;
  matchFeePaise: number | null;
  groundFees: GroundFees;
  /** Admins: booked slots from this quarter on whose fee differs from the usual ground fee. */
  slotFeesToMove: { feePaise: number; count: number; firstDate: string }[];
  subscriptionMode: SubscriptionMode;
  subscription: QuarterSubscription;
  /** Quarters start in this month and every third one after it (1 = Jan/Apr/Jul/Oct). */
  quarterStartMonth: number;
  upi: { upiId: string; payeeName: string } | null;
  fundOpening: { amountPaise: number; asOfDate: string | null } | null;
  joinCode: string | null;
  feeHistory: { kind: string; amountPaise: number; effectiveFrom: string; createdAt: string; createdBy: string | null }[];
}

export interface LedgerResponse {
  payerType: PayerType;
  payerId: string;
  name: string;
  balance: Balance;
  charges: {
    id: string;
    kind: string;
    quarter: string | null;
    /** "Dec 2026–Feb 2027", by the club's quarter dates */
    quarterLabel: string | null;
    matchDayId: string | null;
    amountPaise: number;
    chargeDate: string;
    note: string | null;
    version: number;
    voidedAt: string | null;
    voidReason: string | null;
  }[];
  payments: {
    id: string;
    amountPaise: number;
    paidOn: string;
    mode: string;
    upiRef: string | null;
    note: string | null;
    status: "claimed" | "confirmed" | "rejected";
    version: number;
    voidedAt: string | null;
    voidReason: string | null;
  }[];
}

export interface PayInfo {
  payerName: string;
  payeeName: string;
  upiId: string;
  amountPaise: number;
  note: string;
  uri: string;
  uriWithoutAmount: string;
}

/** What adding a subscriber would do to this quarter's shares. */
export interface SharePreview {
  quarter: string;
  label: string;
  totalMatches: number;
  matches: number;
  sharePaise: number;
  fullShareNowPaise: number;
  fullShareAfterPaise: number;
}
