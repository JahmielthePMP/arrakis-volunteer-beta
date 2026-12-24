import { createPublicKey, randomUUID, verify as verifySignature } from "node:crypto";
import { z } from "zod";

const PACIFICA_API = "https://api.pacifica.fi/api/v1";
const REQUEST_TIMEOUT_MS = 12_000;
const PACIFICA_EXPIRY_WINDOW_MS = 30_000;

function objectValue(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function finiteOrNull(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map([...BASE58].map((character, index) => [character, index]));

const triggerSchema = z.object({
  stop_price: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Stop price must be positive."),
  limit_price: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Limit price must be positive.").optional(),
  client_order_id: z.string().uuid().optional(),
  trigger_price_type: z.enum(["mark_price", "last_trade_price", "mid_price"]).optional(),
}).strict();

const schemas = {
  create_order: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    price: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Limit price must be positive."),
    amount: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Order amount must be positive."),
    side: z.enum(["bid", "ask"]),
    tif: z.enum(["GTC", "IOC", "ALO", "TOB"]),
    reduce_only: z.boolean(),
    client_order_id: z.string().uuid().optional(),
    take_profit: triggerSchema.optional(),
    stop_loss: triggerSchema.optional(),
  }).strict(),
  create_market_order: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    amount: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Order amount must be positive."),
    side: z.enum(["bid", "ask"]),
    slippage_percent: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) >= 0.1 && Number(value) <= 5, "Slippage must be between 0.1% and 5%."),
    reduce_only: z.boolean(),
    client_order_id: z.string().uuid().optional(),
    take_profit: triggerSchema.optional(),
    stop_loss: triggerSchema.optional(),
  }).strict(),
  create_stop_order: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    side: z.enum(["bid", "ask"]),
    reduce_only: z.boolean(),
    stop_order: z.object({
      stop_price: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Stop price must be positive."),
      limit_price: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Limit price must be positive.").optional(),
      client_order_id: z.string().uuid().optional(),
      trigger_price_type: z.enum(["mark_price", "last_trade_price", "mid_price"]).optional(),
      amount: z.string().regex(/^\d+(?:\.\d+)?$/).refine((value) => Number(value) > 0, "Order amount must be positive.").optional(),
    }).strict(),
  }).strict(),
  cancel_order: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    order_id: z.number().int().positive().optional(),
    client_order_id: z.string().uuid().optional(),
  }).strict().refine((data) => data.order_id !== undefined || data.client_order_id !== undefined, "Provide order_id or client_order_id."),
  cancel_stop_order: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    order_id: z.number().int().positive().optional(),
    client_order_id: z.string().uuid().optional(),
  }).strict().refine((data) => data.order_id !== undefined || data.client_order_id !== undefined, "Provide order_id or client_order_id."),
  cancel_all_orders: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]).optional(),
  }).strict(),
  set_position_tpsl: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    side: z.enum(["bid", "ask"]),
    take_profit: triggerSchema.optional(),
    stop_loss: triggerSchema.optional(),
  }).strict().refine((data) => Boolean(data.take_profit || data.stop_loss), "Provide a take-profit or stop-loss trigger."),
  update_leverage: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    leverage: z.number().int().min(1).max(100),
  }).strict(),
  update_margin_mode: z.object({
    symbol: z.enum(["BTC", "ETH", "SOL"]),
    is_isolated: z.boolean(),
  }).strict(),
};

export type PacificaOperationType = keyof typeof schemas;

const endpoints: Record<PacificaOperationType, string> = {
  create_order: "/orders/create",
  create_market_order: "/orders/create_market",
  create_stop_order: "/orders/stop/create",
  cancel_order: "/orders/cancel",
  cancel_stop_order: "/orders/stop/cancel",
  cancel_all_orders: "/orders/cancel_all",
  set_position_tpsl: "/positions/tpsl",
  update_leverage: "/account/leverage",
  update_margin_mode: "/account/margin",
};

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (typeof value === "object" && value !== null) {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) sorted[key] = sortJson(source[key]);
    return sorted;
  }
  return value;
}

export function canonicalPacificaMessage(
  type: PacificaOperationType,
  timestamp: number,
  expiryWindow: number,
  data: Record<string, unknown>,
) {
  return JSON.stringify(sortJson({
    type,
    timestamp,
    expiry_window: expiryWindow,
    data,
  }));
}

export function validatePacificaActionData(type: PacificaOperationType, data: unknown): Record<string, unknown> {
  const parsed = schemas[type].safeParse(data);
  if (!parsed.success) throw new Error(parsed.error.issues.map((issue) => issue.message).join("; "));
  const normalized = { ...parsed.data } as Record<string, unknown>;
  if (type === "create_order" || type === "create_market_order") {
    normalized.client_order_id ??= randomUUID();
    for (const key of ["take_profit", "stop_loss"]) {
      const trigger = normalized[key];
      if (typeof trigger === "object" && trigger !== null) {
        const value = trigger as Record<string, unknown>;
        value.client_order_id ??= randomUUID();
      }
    }
  }
  if (type === "create_stop_order") {
    const stopOrder = normalized.stop_order as Record<string, unknown>;
    stopOrder.client_order_id ??= randomUUID();
  }
  if (type === "set_position_tpsl") {
    for (const key of ["take_profit", "stop_loss"]) {
      const trigger = normalized[key];
      if (typeof trigger === "object" && trigger !== null) {
        const value = trigger as Record<string, unknown>;
        value.client_order_id ??= randomUUID();
      }
    }
  }
  return normalized;
}

export function preparePacificaAction(type: PacificaOperationType, rawData: unknown) {
  const data = validatePacificaActionData(type, rawData);
  const timestamp = Date.now();
  const expiryWindow = PACIFICA_EXPIRY_WINDOW_MS;
  const message = canonicalPacificaMessage(type, timestamp, expiryWindow, data);
  return {
    type,
    data,
    timestamp,
    expiryWindow,
    messageBase64: Buffer.from(message, "utf8").toString("base64"),
    expiresAt: timestamp + expiryWindow,
  };
}

function decodeBase58(value: string): Buffer {
  let decoded = 0n;
  for (const character of value) {
    const digit = BASE58_MAP.get(character);
    if (digit === undefined) throw new Error("Invalid base58 signature or wallet address.");
    decoded = decoded * 58n + BigInt(digit);
  }
  let leadingZeroes = 0;
  while (leadingZeroes < value.length && value[leadingZeroes] === "1") leadingZeroes += 1;
  const bytes: number[] = [];
  while (decoded > 0n) {
    bytes.unshift(Number(decoded & 255n));
    decoded >>= 8n;
  }
  return Buffer.from([...new Array(leadingZeroes).fill(0), ...bytes]);
}

export class PacificaSubmissionUncertainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PacificaSubmissionUncertainError";
  }
}

const usedSignatures = new Map<string, number>();

export async function submitPacificaAction(input: {
  account: string;
  type: PacificaOperationType;
  data: unknown;
  timestamp: number;
  expiryWindow: number;
  signature: string;
}) {
  if (!Number.isSafeInteger(input.timestamp) || !Number.isSafeInteger(input.expiryWindow) ||
      input.expiryWindow < 1_000 || input.expiryWindow > PACIFICA_EXPIRY_WINDOW_MS ||
      Date.now() - input.timestamp > input.expiryWindow || input.timestamp > Date.now() + 5_000) {
    throw new Error("Pacifica signing request has expired. Prepare a new wallet signature.");
  }
  const data = validatePacificaActionData(input.type, input.data);
  const message = canonicalPacificaMessage(input.type, input.timestamp, input.expiryWindow, data);
  const signatureBytes = decodeBase58(input.signature);
  const publicKeyBytes = decodeBase58(input.account);
  if (signatureBytes.length !== 64 || publicKeyBytes.length !== 32) {
    throw new Error("Invalid Pacifica wallet signature or account key length.");
  }
  const spkiPrefix = Buffer.from("302a300506032b6570032100", "hex");
  const publicKey = createPublicKey({ key: Buffer.concat([spkiPrefix, publicKeyBytes]), format: "der", type: "spki" });
  const valid = verifySignature(null, Buffer.from(message, "utf8"), publicKey, signatureBytes);
  if (!valid) throw new Error("Pacifica wallet signature verification failed.");

  const now = Date.now();
  for (const [signature, expiresAt] of usedSignatures) if (expiresAt < now) usedSignatures.delete(signature);
  if (usedSignatures.has(input.signature)) throw new Error("This signed Pacifica request has already been submitted.");
  usedSignatures.set(input.signature, input.timestamp + input.expiryWindow);

  const requestBody = {
    account: input.account,
    signature: input.signature,
    timestamp: input.timestamp,
    expiry_window: input.expiryWindow,
    ...data,
  };
  let response: Response;
  try {
    response = await fetch(`${PACIFICA_API}${endpoints[input.type]}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(requestBody),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new PacificaSubmissionUncertainError("Pacifica did not confirm the submission. Check open orders and positions before retrying.");
  }
  const payload = objectValue(await response.json().catch(() => ({})));
  if (response.status >= 500) {
    throw new PacificaSubmissionUncertainError("Pacifica returned a server error after submission. Check open orders and positions before retrying.");
  }
  if (!response.ok || payload.success === false || payload.error) {
    const detail = typeof payload.error === "string" ? payload.error : `HTTP ${response.status}`;
    throw new Error(`Pacifica rejected the signed action: ${detail}`);
  }
  if (payload.success !== true) {
    throw new PacificaSubmissionUncertainError("Pacifica returned an unrecognized response. Check open orders and positions before retrying.");
  }
  return {
    success: true,
    type: input.type,
    data: payload.data ?? payload,
    code: payload.code ?? null,
    timestamp: finiteOrNull(payload.timestamp ?? payload.t),
    response: payload,
  };
}
