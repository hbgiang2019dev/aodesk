import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/** Stored lock: PBKDF2-SHA256 of the master password. */
export interface LockConfig {
  salt: string;
  hash: string;
  iterations: number;
  /** Lock again after this many idle minutes (0: only at start-up and by hand). */
  idleMinutes: number;
}

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b))));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return b64(bits);
}

export const getLock = () => invoke<LockConfig | null>("app_lock_get");

export async function setLock(password: string | null, idleMinutes = 0): Promise<void> {
  if (!password) return invoke("app_lock_set", { lock: null });
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 210000;
  const lock: LockConfig = { salt: b64(salt), hash: await derive(password, salt, iterations), iterations, idleMinutes };
  await invoke("app_lock_set", { lock });
  window.dispatchEvent(new CustomEvent(LOCK_CHANGED));
}

export async function setIdleMinutes(idleMinutes: number) {
  const l = await getLock();
  if (l) {
    await invoke("app_lock_set", { lock: { ...l, idleMinutes } });
    window.dispatchEvent(new CustomEvent(LOCK_CHANGED));
  }
}

export async function checkPassword(lock: LockConfig, password: string): Promise<boolean> {
  const h = await derive(password, unb64(lock.salt), lock.iterations);
  // Constant-time compare.
  let diff = h.length ^ lock.hash.length;
  for (let i = 0; i < Math.min(h.length, lock.hash.length); i++) diff |= h.charCodeAt(i) ^ lock.hash.charCodeAt(i);
  return diff === 0;
}

export const LOCK_CHANGED = "aodesk-lock-changed";
export const LOCK_NOW = "aodesk-lock-now";

/** Current lock config (null: no master password). */
export function useLockConfig(): LockConfig | null | undefined {
  const [l, setL] = useState<LockConfig | null | undefined>(undefined);
  useEffect(() => {
    const load = () => getLock().then(setL, () => setL(null));
    load();
    window.addEventListener(LOCK_CHANGED, load);
    return () => window.removeEventListener(LOCK_CHANGED, load);
  }, []);
  return l;
}
