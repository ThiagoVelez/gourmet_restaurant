import { useCallback, useSyncExternalStore } from 'react';
import type { DraftLine, SendRequest } from '@resto/shared';
import type { ApiError } from '../api';
import { onOutboxRejected } from '../outbox';
import { refreshShift } from './session';

export const NOTICES_KEY = 'order.notices';

/** `<accountId>` for `?cuenta=`, `new:<name>` for `?nueva=`, otherwise `main`. */
export function accountKeyOf(a: { accountId?: number; accountName?: string }): string {
  if (a.accountId !== undefined) return String(a.accountId);
  if (a.accountName !== undefined) return `new:${a.accountName}`;
  return 'main';
}

export function draftKey(tableId: number, accountKey: string): string {
  return `draft:${tableId}:${accountKey}`;
}

/** crypto.randomUUID only exists in secure contexts; phones reach the server over plain HTTP. */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ---------- line helpers ----------

const sortedIds = (ids: number[]) => [...ids].sort((a, b) => a - b);

export function sameLine(a: DraftLine, b: DraftLine): boolean {
  if (a.productId !== b.productId || a.note !== b.note || a.modifierIds.length !== b.modifierIds.length) return false;
  const x = sortedIds(a.modifierIds);
  const y = sortedIds(b.modifierIds);
  return x.every((id, i) => id === y[i]);
}

/** Adds `extra` to `base`; identical lines (product + note + modifiers) add their quantities. */
export function mergeLines(base: DraftLine[], extra: DraftLine[]): DraftLine[] {
  const out = base.map((l) => ({ ...l }));
  for (const l of extra) {
    const hit = out.find((o) => sameLine(o, l));
    if (hit) hit.qty += l.qty;
    else out.push({ ...l, modifierIds: sortedIds(l.modifierIds) });
  }
  return out;
}

/** A tap on a product: +1 on its plain line (no note, no modifiers). */
export function addProduct(lines: DraftLine[], productId: number): DraftLine[] {
  return mergeLines(lines, [{ productId, qty: 1, note: '', modifierIds: [] }]);
}

/** Replaces line `index` (null removes it) and merges it into an identical line if one exists. */
export function replaceLine(lines: DraftLine[], index: number, next: DraftLine | null): DraftLine[] {
  const rest = lines.filter((_, i) => i !== index);
  if (!next || next.qty < 1) return rest;
  const clean = { ...next, note: next.note.trim(), modifierIds: sortedIds(next.modifierIds) };
  const dup = rest.findIndex((l) => sameLine(l, clean));
  if (dup >= 0) return rest.map((l, i) => (i === dup ? { ...l, qty: l.qty + clean.qty } : l));
  const out = [...rest];
  out.splice(Math.min(index, out.length), 0, clean);
  return out;
}

// ---------- persisted stores (localStorage, with in-memory fallback) ----------

const listeners = new Set<() => void>();
const notify = () => {
  for (const l of [...listeners]) l();
};
function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}

/** Parsed values cached by raw string so snapshots stay referentially stable. */
const parsed = new Map<string, { raw: string | null; value: unknown }>();
/** Values that could not be persisted (storage full/blocked) live here instead. */
const memory = new Map<string, unknown>();

function readJson<T>(key: string, valid: (v: unknown) => v is T, empty: T): T {
  if (memory.has(key)) return memory.get(key) as T;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
  } catch {
    /* unreadable: treat as empty */
  }
  const hit = parsed.get(key);
  if (hit && hit.raw === raw) return hit.value as T;
  let value: T = empty;
  if (raw) {
    try {
      const v: unknown = JSON.parse(raw);
      if (valid(v)) value = v;
    } catch {
      /* corrupt: empty */
    }
  }
  parsed.set(key, { raw, value });
  return value;
}

function writeJson(key: string, value: unknown, isEmpty: boolean): void {
  const raw = isEmpty ? null : JSON.stringify(value);
  try {
    if (raw === null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    memory.delete(key);
    parsed.set(key, { raw, value });
  } catch {
    memory.set(key, value);
  }
  notify();
}

const isLines = (v: unknown): v is DraftLine[] => Array.isArray(v);
const NO_LINES: DraftLine[] = [];

export function readDraft(key: string): DraftLine[] {
  return readJson(key, isLines, NO_LINES);
}

export function writeDraft(key: string, lines: DraftLine[]): void {
  writeJson(key, lines, lines.length === 0);
}

export function useDraft(key: string): [DraftLine[], (update: (lines: DraftLine[]) => DraftLine[]) => void] {
  const lines = useSyncExternalStore(subscribe, () => readDraft(key));
  const update = useCallback((fn: (l: DraftLine[]) => DraftLine[]) => writeDraft(key, fn(readDraft(key))), [key]);
  return [lines, update];
}

// ---------- notices about refused orders ----------

export interface Notice {
  id: string;
  tableId: number;
  tableName: string;
  message: string;
  /** Where the restored lines are, e.g. "Pedido devuelto a Barra · Pedro". */
  where?: string;
  /** Order-screen URL that shows the restored draft. */
  path?: string;
}
const isNotices = (v: unknown): v is Notice[] => Array.isArray(v);
const NO_NOTICES: Notice[] = [];

export function readNotices(): Notice[] {
  return readJson(NOTICES_KEY, isNotices, NO_NOTICES);
}
function writeNotices(list: Notice[]): void {
  writeJson(NOTICES_KEY, list, list.length === 0);
}
export function addNotice(n: Notice): void {
  writeNotices([...readNotices().filter((x) => x.id !== n.id), n]);
}
export function dismissNotice(id: string): void {
  writeNotices(readNotices().filter((n) => n.id !== id));
}
export function clearNotices(tableId: number): void {
  const list = readNotices();
  if (list.some((n) => n.tableId === tableId)) writeNotices(list.filter((n) => n.tableId !== tableId));
}
export function useNotices(): Notice[] {
  return useSyncExternalStore(subscribe, readNotices);
}

/** Names of `?nueva=` drafts with lines for this table (e.g. orders restored from a closed account). */
export function newAccountDrafts(tableId: number): string[] {
  const prefix = draftKey(tableId, 'new:');
  const keys = new Set<string>(memory.keys());
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) keys.add(k);
    }
  } catch {
    /* unreadable storage: memory only */
  }
  return [...keys]
    .filter((k) => k.startsWith(prefix) && readDraft(k).length > 0)
    .map((k) => k.slice(prefix.length))
    .sort((x, y) => x.localeCompare(y, 'es'));
}

// ---------- outbox rejections ----------

/** What the order screen knew at send time; travels in the outbox with the request (the server ignores it). */
export interface RestoreInfo {
  multiple: boolean;
  accountName: string | null;
}
export type QueuedRequest = SendRequest & { restore?: RestoreInfo };

export const RECOVERED_ACCOUNT_NAME = 'Cuenta recuperada';
const ACCOUNT_GONE = new Set(['CUENTA_CERRADA', 'CUENTA_NO_ENCONTRADA']);

export function rejectionMessage(err: ApiError): string {
  if (err.code === 'AGOTADO') {
    const names = Array.isArray(err.details.products) ? (err.details.products as unknown[]).map(String) : [];
    return names.length ? `Agotado: ${names.join(', ')}` : 'Agotado';
  }
  if (err.code === 'TURNO_CERRADO') return 'Turno cerrado';
  if (err.code === 'CUENTA_CERRADA') return 'Cuenta cerrada';
  return `Pedido rechazado (${err.code})`;
}

/** The draft a refused order goes back to: always one the waiter can reach from the floor plan. */
function restoreTarget(req: QueuedRequest, err: ApiError): { accountKey: string; label: string | null; path: string } {
  const base = `/mesas/${req.tableId}`;
  const nueva = (name: string) => ({
    accountKey: `new:${name}`,
    label: name,
    path: `${base}?nueva=${encodeURIComponent(name)}`,
  });
  const main = { accountKey: 'main', label: null, path: base };
  if (req.accountId !== undefined && !ACCOUNT_GONE.has(err.code)) {
    return { accountKey: String(req.accountId), label: req.restore?.accountName ?? null, path: `${base}?cuenta=${req.accountId}` };
  }
  if (req.accountName !== undefined) return nueva(req.accountName);
  if (req.accountId !== undefined) {
    // The account is closed: a normal table starts a new one; a multiple table re-creates it by name.
    if (req.restore && !req.restore.multiple) return main;
    return nueva(req.restore?.accountName?.trim() || RECOVERED_ACCOUNT_NAME);
  }
  return main;
}

/** Every refused order goes back into a reachable draft (merged with what is there) with a notice. */
export function handleRejection(req: QueuedRequest, err: ApiError): void {
  const target = restoreTarget(req, err);
  const key = draftKey(req.tableId, target.accountKey);
  writeDraft(key, mergeLines(readDraft(key), req.lines));
  addNotice({
    id: req.requestId,
    tableId: req.tableId,
    tableName: req.tableName,
    message: rejectionMessage(err),
    where: `Pedido devuelto a ${req.tableName}${target.label ? ` · ${target.label}` : ''}`,
    path: target.path,
  });
  if (err.code === 'TURNO_CERRADO') void refreshShift();
}

let installed = false;
/** Called once at boot (main.tsx). */
export function installRejectionHandler(): void {
  if (installed) return;
  installed = true;
  onOutboxRejected(handleRejection);
}
