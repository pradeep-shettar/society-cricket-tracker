import type { BalanceStatus, GroundFees, PayerType, QuarterFee } from "../shared/domain";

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
  version: number;
  hasLogin: boolean;
  loginPending: boolean;
  loginEmail: string | null;
  isMe: boolean;
  /** This quarter's subscription: charged? paid? */
  quarterFee: QuarterFee;
}

export interface QuarterInfo {
  quarter: string;
  label: string;
  start: string;
  /** The subscription for this quarter, or null if no quarterly fee is set yet. */
  feePaise: number | null;
}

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
