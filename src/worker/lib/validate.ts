import type { Context } from "hono";
import { z } from "zod";
import {
  MAX_AMOUNT_PAISE,
  PAYER_TYPES,
  QUARTER_PATTERN,
  UPI_ID_PATTERN,
  UPI_REF_PATTERN,
  isValidDate,
} from "../../shared/domain";
import { ApiError } from "./errors";

export const zDate = z.string().refine(isValidDate, "must be a date like 2027-01-31");
export const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "must be a time like 07:00");
export const zPaise = z.number().int().min(0).max(MAX_AMOUNT_PAISE);
export const zPositivePaise = z.number().int().min(1).max(MAX_AMOUNT_PAISE);
export const zName = z.string().trim().min(1).max(60);
export const zOptionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v ? v : null));
export const zVersion = z.number().int().min(1);
export const zId = z.string().min(1).max(64);
export const zPayerType = z.enum(PAYER_TYPES);
export const zQuarter = z.string().regex(QUARTER_PATTERN, "must look like 2027-Q1");
export const zUpiId = z.string().trim().regex(UPI_ID_PATTERN, "must look like name@bank");
export const zUpiRef = z.string().trim().regex(UPI_REF_PATTERN, "must be the 12-digit UPI reference");
export const zReason = z.object({ reason: z.string().trim().min(3).max(200) });

/** Parse and validate a JSON body; 400 with readable messages on failure. */
export async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  let data: unknown;
  try {
    data = await c.req.json();
  } catch {
    throw new ApiError(400, "bad_json", "The request body must be JSON.");
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const message = result.error.issues
      .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
      .join("; ");
    throw new ApiError(400, "invalid", message, result.error.issues);
  }
  return result.data;
}

/** Validate query-string parameters. */
export function query<S extends z.ZodType>(c: Context, schema: S): z.infer<S> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) {
    throw new ApiError(400, "invalid", result.error.issues.map((i) => i.message).join("; "));
  }
  return result.data;
}
