import { describe, expect, it } from "vitest";
import { canEncryptAtRest } from "../src/storage-policy.js";

// ADR-0008: never persist host credentials without real at-rest encryption.

describe("canEncryptAtRest", () => {
  it("refuses whenever the OS reports no encryption", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(canEncryptAtRest({ platform, encryptionAvailable: false })).toBe(false);
    }
  });

  it("trusts the macOS keychain and Windows DPAPI", () => {
    expect(canEncryptAtRest({ platform: "darwin", encryptionAvailable: true })).toBe(
      true,
    );
    expect(canEncryptAtRest({ platform: "win32", encryptionAvailable: true })).toBe(true);
  });

  it("on Linux, refuses basic_text (hard-coded key) even when 'available'", () => {
    for (const linuxBackend of ["basic_text", "unknown", undefined]) {
      expect(
        canEncryptAtRest({
          platform: "linux",
          encryptionAvailable: true,
          ...(linuxBackend ? { linuxBackend } : {}),
        }),
      ).toBe(false);
    }
  });

  it("on Linux, accepts a real keyring backend", () => {
    for (const linuxBackend of ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"]) {
      expect(
        canEncryptAtRest({ platform: "linux", encryptionAvailable: true, linuxBackend }),
      ).toBe(true);
    }
  });
});
