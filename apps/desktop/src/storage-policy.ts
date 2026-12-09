// Whether the room store may persist host credentials (ADR-0008). Kept free of
// Electron imports so the rule is unit-testable.
//
// Defence in depth on Linux: with no keyring (no libsecret / KWallet, e.g. a
// bare window manager or a headless box) Chromium selects the `basic_text`
// backend, which "encrypts" with a hard-coded key — plaintext in all but name.
// Electron 33 reports that as unavailable (verified on the packaged Linux
// build), but whether it does has varied across Electron/Chromium versions and
// flags, so we never rely on it: `basic_text` and `unknown` count as no
// encryption, and the store falls back to session-only rooms.

/** Linux backends that are backed by a real OS secret store. */
const LINUX_KEYRING_BACKENDS: ReadonlySet<string> = new Set([
  "gnome_libsecret",
  "kwallet",
  "kwallet5",
  "kwallet6",
]);

export function canEncryptAtRest(input: {
  platform: NodeJS.Platform;
  encryptionAvailable: boolean;
  /** `safeStorage.getSelectedStorageBackend()`; only meaningful on Linux. */
  linuxBackend?: string;
}): boolean {
  if (!input.encryptionAvailable) return false;
  if (input.platform === "linux") {
    return (
      input.linuxBackend !== undefined && LINUX_KEYRING_BACKENDS.has(input.linuxBackend)
    );
  }
  return true;
}
