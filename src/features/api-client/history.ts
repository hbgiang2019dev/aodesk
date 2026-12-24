import { ApiRequest } from "./apiClient";

/** Requests sent from a workspace, newest first (kept on this computer, last 200). */
export interface HistoryEntry {
  id: string;
  at: number;
  reqId: string;
  name: string;
  method: string;
  /** URL actually called (variables filled in). */
  url: string;
  status?: number;
  timeMs?: number;
  error?: string;
  tests?: { pass: number; fail: number };
  /** The request as it was when sent. */
  request: ApiRequest;
}

const MAX = 200;
const key = (wsId: string) => `aodesk.api.history.${wsId}`;
export const HISTORY_EVENT = "aodesk-api-history";

export function loadHistory(wsId: string): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(key(wsId)) ?? "[]");
  } catch {
    return [];
  }
}

function store(wsId: string, list: HistoryEntry[]) {
  localStorage.setItem(key(wsId), JSON.stringify(list.slice(0, MAX)));
  window.dispatchEvent(new CustomEvent(HISTORY_EVENT));
}

export function addHistory(wsId: string, e: HistoryEntry) {
  store(wsId, [e, ...loadHistory(wsId)]);
}

export function removeHistory(wsId: string, id: string) {
  store(wsId, loadHistory(wsId).filter((e) => e.id !== id));
}

export function clearHistory(wsId: string) {
  store(wsId, []);
}
