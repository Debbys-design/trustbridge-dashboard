import "server-only";

import { createHash } from "crypto";

import {
  buildCursorResult,
  validatePaginationOptions,
  type CursorPaginationOptions,
} from "@/lib/cursor-pagination";
import { prisma } from "@/lib/prisma";

/**
 * Records an initial address registration for a user.
 * Called when a user first registers a Stellar address.
 */
export async function recordInitialAddress(
  userId: string,
  stellarAddress: string
): Promise<void> {
  const registration = await prisma.registration.findUnique({
    where: { userId },
  });

  if (!registration || registration.deletedAt) return;

  await prisma.addressHistoryRecord.create({
    data: {
      userId,
      previousAddress: null,
      newAddress: stellarAddress,
      changeType: "initial",
    },
  });
}

/**
 * Records an address change for a user.
 * Called when a user updates their registered Stellar address.
 */
export async function recordAddressChange(
  userId: string,
  previousAddress: string | null,
  newAddress: string
): Promise<void> {
  await prisma.addressHistoryRecord.create({
    data: {
      userId,
      previousAddress,
      newAddress,
      changeType: "updated",
    },
  });
}

/**
 * Retrieves the complete address history for a user.
 */
export async function getAddressHistory(
  userId: string
): Promise<
  {
    stellarAddress: string;
    changeType: string;
    recordedAt: Date;
  }[]
> {
  const history = await prisma.addressHistoryRecord.findMany({
    where: { userId },
    select: {
      newAddress: true,
      changeType: true,
      recordedAt: true,
    },
    orderBy: { recordedAt: "desc" },
  });

  return history.map((record) => ({
    stellarAddress: record.newAddress,
    changeType: record.changeType,
    recordedAt: record.recordedAt,
  }));
}

export interface AddressHistoryEntryRecord {
  stellarAddress: string;
  changeType: string;
  recordedAt: Date;
}

export interface AddressHistoryPage {
  history: AddressHistoryEntryRecord[];
  nextCursor: string | null;
  hasMore: boolean;
}

/**
 * Retrieves one cursor-paginated page of history, newest first with `id` as
 * the tie-breaker so records sharing a timestamp have a stable order.
 */
export async function getAddressHistoryPage(
  userId: string,
  options: CursorPaginationOptions = {}
): Promise<AddressHistoryPage> {
  const rawLimit = options.limit;
  const { decodedCursor, limit } = validatePaginationOptions({
    cursor: options.cursor,
    limit:
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? rawLimit
        : undefined,
  });

  const rows = await prisma.addressHistoryRecord.findMany({
    where: { userId },
    select: {
      id: true,
      newAddress: true,
      changeType: true,
      recordedAt: true,
    },
    orderBy: [{ recordedAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    ...(decodedCursor
      ? { cursor: { id: decodedCursor }, skip: 1 }
      : {}),
  });

  const page = buildCursorResult(rows, (row) => row.id, limit);

  return {
    history: page.data.map((row) => ({
      stellarAddress: row.newAddress,
      changeType: row.changeType,
      recordedAt: row.recordedAt,
    })),
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}

export interface AddressHistoryViewer {
  isSelf: boolean;
  isMaintainer: boolean;
}

export interface ProjectedAddressHistoryEntry
  extends AddressHistoryEntryRecord {
  addressRedacted: boolean;
}

function pseudonymizeAddress(address: string): string {
  return `redacted:${createHash("sha256").update(address).digest("hex").slice(0, 12)}`;
}

/**
 * Pure field-level projection for one history entry. Self viewers get the raw
 * address; maintainers looking at someone else see a stable pseudonym. The
 * previous address is never exposed to any viewer.
 */
export function projectAddressHistoryEntry(
  record: AddressHistoryEntryRecord,
  viewer: AddressHistoryViewer
): ProjectedAddressHistoryEntry {
  if (viewer.isSelf) {
    return {
      stellarAddress: record.stellarAddress,
      changeType: record.changeType,
      recordedAt: record.recordedAt,
      addressRedacted: false,
    };
  }

  return {
    stellarAddress: viewer.isMaintainer
      ? pseudonymizeAddress(record.stellarAddress)
      : "[unavailable]",
    changeType: record.changeType,
    recordedAt: record.recordedAt,
    addressRedacted: true,
  };
}

/**
 * Gets the most recent address registration for a user.
 */
export async function getLatestAddress(userId: string): Promise<string | null> {
  const latest = await prisma.addressHistoryRecord.findFirst({
    where: { userId },
    select: { newAddress: true },
    orderBy: { recordedAt: "desc" },
  });

  return latest?.newAddress ?? null;
}

/**
 * Supported export serialization formats for address history.
 */
export type AddressHistoryExportFormat = "json" | "csv";

/**
 * Redaction modes for address-history exports. `self` exposes the caller's
 * own addresses verbatim; `admin` applies the documented masking policy so
 * operator-facing exports never leak raw addresses.
 */
export type AddressHistoryRedactionMode = "self" | "admin";

/**
 * Stable error codes surfaced by the address-history export flow.
 */
export type AddressHistoryExportErrorCode =
  | "invalid_format"
  | "invalid_redaction_mode"
  | "empty_history"
  | "forbidden";

/**
 * Raised when an export request cannot be fulfilled. Carries a stable code
 * so API routes can map it to a deterministic HTTP response.
 */
export class AddressHistoryExportError extends Error {
  readonly code: AddressHistoryExportErrorCode;

  constructor(code: AddressHistoryExportErrorCode, message: string) {
    super(message);
    this.name = "AddressHistoryExportError";
    this.code = code;
  }
}

const EXPORT_FORMATS: readonly AddressHistoryExportFormat[] = ["json", "csv"];
const REDACTION_MODES: readonly AddressHistoryRedactionMode[] = [
  "self",
  "admin",
];

/**
 * Normalizes and validates a requested export format. Defaults to JSON when
 * unspecified; rejects unknown formats with a stable error.
 */
export function parseExportFormat(
  raw: unknown
): AddressHistoryExportFormat {
  if (raw === undefined || raw === null || raw === "") return "json";
  if (typeof raw !== "string" || !EXPORT_FORMATS.includes(raw as AddressHistoryExportFormat)) {
    throw new AddressHistoryExportError(
      "invalid_format",
      `Unsupported export format. Expected one of: ${EXPORT_FORMATS.join(", ")}.`
    );
  }
  return raw as AddressHistoryExportFormat;
}

/**
 * Normalizes and validates a requested redaction mode. Defaults to `self`
 * when unspecified; rejects unknown modes with a stable error.
 */
export function parseRedactionMode(
  raw: unknown
): AddressHistoryRedactionMode {
  if (raw === undefined || raw === null || raw === "") return "self";
  if (
    typeof raw !== "string" ||
    !REDACTION_MODES.includes(raw as AddressHistoryRedactionMode)
  ) {
    throw new AddressHistoryExportError(
      "invalid_redaction_mode",
      `Unsupported redaction mode. Expected one of: ${REDACTION_MODES.join(", ")}.`
    );
  }
  return raw as AddressHistoryRedactionMode;
}

/**
 * Derives the redaction mode from the authenticated viewer. Self viewers
 * export their own addresses; maintainers exporting another user's history
 * use the admin masking policy.
 */
export function resolveRedactionMode(
  viewer: AddressHistoryViewer
): AddressHistoryRedactionMode {
  return viewer.isSelf ? "self" : "admin";
}

function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Serializes address history records into the requested export format.
 * Reuses the same record shape returned by `getAddressHistory`. When a
 * redaction mode is supplied, each address is projected through the
 * documented masking policy before serialization.
 */
export function serializeAddressHistory(
  records: Awaited<ReturnType<typeof getAddressHistory>>,
  format: AddressHistoryExportFormat,
  redactionMode: AddressHistoryRedactionMode = "self"
): string {
  const projected = records.map((record) => {
    if (redactionMode === "self") {
      return {
        stellarAddress: record.stellarAddress,
        changeType: record.changeType,
        recordedAt: record.recordedAt,
        addressRedacted: false,
      };
    }
    return {
      stellarAddress: pseudonymizeAddress(record.stellarAddress),
      changeType: record.changeType,
      recordedAt: record.recordedAt,
      addressRedacted: true,
    };
  });

  if (format === "json") {
    return JSON.stringify(
      projected.map((entry) => ({
        stellarAddress: entry.stellarAddress,
        changeType: entry.changeType,
        recordedAt: entry.recordedAt.toISOString(),
        addressRedacted: entry.addressRedacted,
      })),
      null,
      2
    );
  }

  const header = "stellarAddress,changeType,recordedAt,addressRedacted";
  const rows = projected.map((entry) =>
    [
      escapeCsvField(entry.stellarAddress),
      escapeCsvField(entry.changeType),
      escapeCsvField(entry.recordedAt.toISOString()),
      String(entry.addressRedacted),
    ].join(",")
  );
  return [header, ...rows].join("\n");
}

export interface AddressHistoryExport {
  format: AddressHistoryExportFormat;
  redactionMode: AddressHistoryRedactionMode;
  contentType: string;
  filename: string;
  body: string;
}

/**
 * Builds a complete export payload for the authenticated viewer. A self
 * viewer requesting `admin` redaction is downgraded to `self` so the caller
 * can never be tricked into masking their own export, and a non-self viewer
 * requesting `self` is upgraded to `admin` so other contributors' raw
 * addresses are never leaked.
 */
export function buildAddressHistoryExport(
  records: Awaited<ReturnType<typeof getAddressHistory>>,
  viewer: AddressHistoryViewer,
  options: { format?: unknown; redactionMode?: unknown } = {}
): AddressHistoryExport {
  const format = parseExportFormat(options.format);
  const requestedMode = parseRedactionMode(options.redactionMode);
  const resolvedMode = resolveRedactionMode(viewer);

  let redactionMode: AddressHistoryRedactionMode;
  if (viewer.isSelf) {
    redactionMode = "self";
  } else {
    redactionMode = requestedMode === "self" ? resolvedMode : requestedMode;
  }

  if (records.length === 0) {
    throw new AddressHistoryExportError(
      "empty_history",
      "No address history records available to export."
    );
  }

  const body = serializeAddressHistory(records, format, redactionMode);
  const contentType =
    format === "json" ? "application/json" : "text/csv; charset=utf-8";
  const filename = `address-history.${format}`;

  return { format, redactionMode, contentType, filename, body };
}
