import {
  getDefaultApiBodyLimit,
  parseBodyLimit,
  parseBooleanEnv,
  parsePort,
  parsePositiveInteger,
} from "../../src/bootstrap/http-security";

describe("http-security utils", () => {
  describe("parsePort", () => {
    it("returns valid port for legal input", () => {
      expect(parsePort("3000")).toBe(3000);
    });

    it("returns null for invalid input", () => {
      expect(parsePort("0")).toBeNull();
      expect(parsePort("-1")).toBeNull();
      expect(parsePort("70000")).toBeNull();
      expect(parsePort("abc")).toBeNull();
      expect(parsePort(undefined)).toBeNull();
    });
  });

  describe("parsePositiveInteger", () => {
    it("parses valid positive integer", () => {
      expect(parsePositiveInteger("120")).toBe(120);
    });

    it("returns null for invalid value", () => {
      expect(parsePositiveInteger("0")).toBeNull();
      expect(parsePositiveInteger("-2")).toBeNull();
      expect(parsePositiveInteger("1.2")).toBeNull();
      expect(parsePositiveInteger("abc")).toBeNull();
      expect(parsePositiveInteger(undefined)).toBeNull();
    });
  });

  describe("parseBooleanEnv", () => {
    it("supports true values", () => {
      expect(parseBooleanEnv("true", false)).toBe(true);
      expect(parseBooleanEnv("1", false)).toBe(true);
      expect(parseBooleanEnv("yes", false)).toBe(true);
    });

    it("supports false values", () => {
      expect(parseBooleanEnv("false", true)).toBe(false);
      expect(parseBooleanEnv("0", true)).toBe(false);
      expect(parseBooleanEnv("no", true)).toBe(false);
    });

    it("falls back on unknown values", () => {
      expect(parseBooleanEnv("maybe", true)).toBe(true);
      expect(parseBooleanEnv(undefined, false)).toBe(false);
    });
  });

  describe("parseBodyLimit", () => {
    it("uses default when value is empty", () => {
      expect(parseBodyLimit("")).toBe(getDefaultApiBodyLimit());
      expect(parseBodyLimit(undefined)).toBe(getDefaultApiBodyLimit());
    });

    it("accepts valid body limit format", () => {
      expect(parseBodyLimit("2mb")).toBe("2mb");
      expect(parseBodyLimit("512kb")).toBe("512kb");
      expect(parseBodyLimit("2048")).toBe("2048");
    });

    it("falls back for invalid format", () => {
      expect(parseBodyLimit("2 mb")).toBe(getDefaultApiBodyLimit());
      expect(parseBodyLimit("a lot")).toBe(getDefaultApiBodyLimit());
    });
  });
});
