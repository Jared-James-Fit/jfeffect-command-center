import { businessEpochSeconds, isDateString } from "@/lib/billing-schedule";
import { unixToDay } from "./plan-stripe";

export type PlanScheduleInput = {
  action: "change" | "cancel";
  toSlug: string;
  additionalCycles?: number;
  startDate?: string;
  billDate?: string;
  priceCents?: number;
};

export type FreePlanCancellation = {
  saleId: string;
  endsOn: string;
  status: "confirmed" | "ended" | "pending" | "mismatch" | "unavailable";
  /** Null means Stripe confirms no renewal. Undefined means we can't tell. */
  nextRenewalOn?: string | null;
  hasOpenInvoice?: boolean;
};

/** Selecting Free in Change Plan uses the existing Stripe cancellation path.
 * An explicit Cancel Plan with a paid replacement retains its existing fallback semantics. */
export function scheduledPlanAction(
  requested: PlanScheduleInput["action"],
  targetFamily?: string,
): PlanScheduleInput["action"] {
  return targetFamily === "free" ? "cancel" : requested;
}

export type PlanScheduleQuote = {
  from: string;
  to: string;
  startDate: string;
  billDate: string | null;
  priceCents: number;
  currency: string;
  authorization: boolean;
  additionalCycles: number;
  keepsCoaching: boolean;
  losesCoaching: boolean;
  beforePaidEnd: boolean;
  otherAccess: boolean;
  bookingCount: number;
  token: string;
};

/** A Stripe monthly anchor uses UTC and keeps its original day after a short month. */
function monthlyAnchor(periodEnd: number, originalDay: number, cycles: number) {
  if (!cycles) return periodEnd;
  const end = new Date(periodEnd * 1000);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + cycles);
  end.setUTCDate(
    Math.min(
      originalDay,
      new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate(),
    ),
  );
  return end.getTime() / 1000;
}

export function planScheduleDates(
  input: PlanScheduleInput,
  paidEnd: number,
  now: number,
  paid: boolean,
  anchor = paidEnd,
) {
  const cycles = input.additionalCycles ?? 0;
  if (!Number.isSafeInteger(cycles) || cycles < 0)
    throw new Error("Enter a whole number of additional billing cycles.");
  if (input.startDate && cycles) throw new Error("Choose additional cycles or a custom date.");
  if (input.startDate && !isDateString(input.startDate))
    throw new Error("Enter a valid start date.");
  if (input.billDate && !isDateString(input.billDate))
    throw new Error("Enter a valid first billing date.");
  const validDate = (date: string) => unixToDay(businessEpochSeconds(date)) === date;
  if (
    (input.startDate && !validDate(input.startDate)) ||
    (input.billDate && !validDate(input.billDate))
  ) {
    throw new Error("Enter a valid calendar date.");
  }
  const originalDay = new Date(anchor * 1000).getUTCDate();
  const start = input.startDate
    ? businessEpochSeconds(input.startDate)
    : monthlyAnchor(paidEnd, originalDay, cycles);
  const bill = paid
    ? input.billDate
      ? businessEpochSeconds(input.billDate)
      : Math.max(start, paidEnd)
    : null;
  if (!Number.isFinite(start) || start <= now) throw new Error("Choose a future effective date.");
  if (bill !== null && (!Number.isFinite(bill) || bill < Math.max(start, paidEnd))) {
    throw new Error(
      "First billing must be on or after the effective date and the end of the current paid period.",
    );
  }
  // Stripe caps a subscription trial at 730 days and measures it from creation of the trial.
  if (bill !== null && bill - start > 730 * 86400)
    throw new Error("First billing must be within 730 days of the start date.");
  const startMonth = new Date(start * 1000);
  const endMonth = new Date(paidEnd * 1000);
  const months =
    (startMonth.getUTCFullYear() - endMonth.getUTCFullYear()) * 12 +
    startMonth.getUTCMonth() -
    endMonth.getUTCMonth();
  const additionalCycles =
    start > paidEnd ? months + Number(monthlyAnchor(paidEnd, originalDay, months) < start) : 0;
  return { start, bill, additionalCycles };
}
