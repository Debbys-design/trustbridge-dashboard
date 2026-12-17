import {
  AddressHistoryExportError,
  buildAddressHistoryExport,
  parseExportFormat,
  parseRedactionMode,
  resolveRedactionMode,
  serializeAddressHistory,
  type AddressHistoryRecord,
} from "./address-history";

describe("parseExportFormat", () => {
  it("accepts csv and json (case-insensitive)", () => {
    expect(parseExportFormat("csv")).toBe("csv");
    expect(parseExportFormat("CSV")).toBe("csv");
    expect(parseExportFormat("json")).toBe("json");
    expect(parseExportFormat("Json")).toBe("json");
  });

  it("rejects unknown formats with a stable error", () => {
    expect(() => parseExportFormat("xml")).toThrow(AddressHistoryExportError);
    expect(() => parseExportFormat("xml")).toThrow(/format/i);
    expect(() => parseExportFormat("")).toThrow(AddressHistoryExportError);
  });
});

describe("parseRedactionMode", () => {
  it("accepts self and admin", () => {
    expect(parseRedactionMode("self")).toBe("self");
    expect(parseRedactionMode("admin")).toBe("admin");
  });

  it("rejects unknown modes with a stable error", () => {
    expect(() => parseRedactionMode("public")).toThrow(
      AddressHistoryExportError
    );
    expect(() => parseRedactionMode("public")).toThrow(/redaction/i);
  });
});

describe("resolveRedactionMode", () => {
  it("downgrades a self-view requesting admin redaction", () => {
    expect(
      resolveRedactionMode({ isSelf: true, isMaintainer: true }, "admin")
    ).toBe("self");
  });

  it("allows admin redaction for maintainer lookups of other users", () => {
    expect(
      resolveRedactionMode({ isSelf: false, isMaintainer: true }, "admin")
    ).toBe("admin");
  });

  it("defaults to self for non-maintainers", () => {
    expect(
      resolveRedactionMode({ isSelf: false, isMaintainer: false }, "admin")
    ).toBe("self");
  });
});

const rows: AddressHistoryRecord[] = [
  {
    id: "rec-1",
    userId: "user-1",
    address: "GABC1234567890",
    label: "Primary",
    createdAt: "2024-01-01T00:00:00.000Z",
  },
  {
    id: "rec-2",
    userId: "user-1",
    address: "GDEF0987654321",
    label: "Backup",
    createdAt: "2024-02-01T00:00:00.000Z",
  },
];

describe("serializeAddressHistory", () => {
  it("serializes the same rows to CSV and JSON", () => {
    const csv = serializeAddressHistory(rows, "csv", "self");
    const json = serializeAddressHistory(rows, "json", "self");

    expect(csv).toContain("rec-1");
    expect(csv).toContain("rec-2");
    expect(csv.split("\n")[0]).toMatch(/id/i);

    const parsed = JSON.parse(json);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].id).toBe("rec-1");
    expect(parsed[1].id).toBe("rec-2");
  });

  it("handles empty history", () => {
    expect(serializeAddressHistory([], "csv", "self")).toBe("");
    expect(JSON.parse(serializeAddressHistory([], "json", "self"))).toEqual(
      []
    );
  });
});

describe("buildAddressHistoryExport", () => {
  it("builds an export for the same rows in both formats", () => {
    const csv = buildAddressHistoryExport(rows, {
      format: "csv",
      redactionMode: "self",
    });
    const json = buildAddressHistoryExport(rows, {
      format: "json",
      redactionMode: "self",
    });

    expect(csv).toContain("rec-1");
    expect(JSON.parse(json)).toHaveLength(2);
  });

  it("handles empty history", () => {
    expect(
      buildAddressHistoryExport([], { format: "csv", redactionMode: "self" })
    ).toBe("");
    expect(
      JSON.parse(
        buildAddressHistoryExport([], {
          format: "json",
          redactionMode: "self",
        })
      )
    ).toEqual([]);
  });
});
