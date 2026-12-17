import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../env";

export class ApiError extends Error {
  constructor(
    public status: ContentfulStatusCode,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new ApiError(400, "invalid", message, details);
export const notFound = (what: string) => new ApiError(404, "not_found", `${what} not found`);
export const conflict = (code: string, message: string, details?: unknown) =>
  new ApiError(409, code, message, details);
export const forbidden = (message = "You don't have permission to do that") =>
  new ApiError(403, "forbidden", message);

/** Turn database constraint failures into answers a person can act on. */
function fromDatabaseError(err: Error): ApiError | null {
  const msg = err.message ?? "";
  if (msg.includes("concurrency_guard.must_match")) {
    return conflict("stale", "Someone else changed this just now. Reload and try again.");
  }
  if (msg.includes("UNIQUE constraint failed")) {
    if (msg.includes("unsubscribed_players.phone")) {
      return conflict("duplicate_phone", "That phone number already belongs to another player.");
    }
    if (msg.includes("outside_teams.name_key")) {
      return conflict("duplicate_team", "An outside team with that name already exists.");
    }
    if (msg.includes("unsubscribed_players.name_key")) {
      return conflict("name_clash", "A player with that name already exists. Add phone numbers to tell them apart.");
    }
    if (msg.includes("app_users.subscriber_id")) {
      return conflict("already_linked", "That name is already linked to another login.");
    }
    if (msg.includes("payments.upi_ref")) {
      return conflict("duplicate_upi_ref", "That UPI reference has already been used.");
    }
    if (msg.includes("charges.")) {
      return conflict("duplicate_charge", "That charge already exists. Adjust the existing one instead.");
    }
    if (msg.includes("match_days.slot_id")) {
      return conflict("slot_taken", "That slot already has a match day.");
    }
    return conflict("duplicate", "That record already exists.");
  }
  if (msg.includes("FOREIGN KEY constraint failed")) {
    return badRequest("A linked record does not exist.");
  }
  if (msg.includes("CHECK constraint failed")) {
    return badRequest("A value is outside the allowed range.");
  }
  return null;
}

export function errorHandler(err: Error, c: Context<AppEnv>) {
  const apiError = err instanceof ApiError ? err : fromDatabaseError(err);
  if (apiError) {
    return c.json(
      { code: apiError.code, message: apiError.message, details: apiError.details ?? null },
      apiError.status,
    );
  }
  // Log the error type and message only: no request bodies, no personal data.
  console.error(`unhandled: ${err.name}: ${err.message}`);
  return c.json({ code: "internal", message: "Something went wrong. Please try again." }, 500);
}
