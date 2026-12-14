import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import api from '../api/client';

/**
 * Offline retry queue (AsyncStorage) for the three actions the report says must survive a weak
 * connection: dose confirmation, wellness check-in and SOS.
 *
 * Every action carries a client-generated UUID + device timestamp. The UUID is sent as
 * `X-Client-Uuid` (SOS also in the body) so the server can de-duplicate replays — an action
 * that reached the server but whose response was lost is therefore safe to retry.
 */

export type QueuedKind = 'dose_confirm' | 'checkin' | 'sos';

export interface QueuedAction {
  clientUuid: string;
  kind: QueuedKind;
  url: string;
  body: Record<string, unknown>;
  deviceTimestamp: string;
  userId: string | null;
  attempts: number;
  nextAttemptAt: number; // epoch ms
}

export type SendResult<T = unknown> =
  | { queued: false; clientUuid: string; data: T }
  | { queued: true; clientUuid: string };

type QueueEvent =
  | { type: 'changed'; pending: number }
  | { type: 'delivered'; clientUuid: string; kind: QueuedKind }
  | { type: 'dropped'; clientUuid: string; kind: QueuedKind };

const STORAGE_KEY = 'offline_queue_v1';
const FLUSH_INTERVAL_MS = 15_000;

let currentUserId: string | null = null;
let flushing = false;
const listeners = new Set<(e: QueueEvent) => void>();

export function newClientUuid(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function subscribeQueue(fn: (e: QueueEvent) => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
const emit = (e: QueueEvent) => listeners.forEach((l) => l(e));

async function load(): Promise<QueuedAction[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as QueuedAction[]) : [];
  } catch {
    return [];
  }
}

async function save(items: QueuedAction[]) {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  emit({ type: 'changed', pending: items.length });
}

// Serialise queue mutations so concurrent enqueue/flush never clobber each other.
let chain: Promise<unknown> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => undefined);
  return run;
}

export async function pendingCount(userId: string | null = currentUserId): Promise<number> {
  return (await load()).filter((i) => i.userId === userId).length;
}

export async function isPending(clientUuid: string): Promise<boolean> {
  return (await load()).some((i) => i.clientUuid === clientUuid);
}

/** Returns the clientUuid of an unsent queued SOS for this user (survives app restarts). */
export async function getPendingSosUuid(userId: string | null = currentUserId): Promise<string | null> {
  const item = (await load()).find((i) => i.kind === 'sos' && i.userId === userId);
  return item?.clientUuid ?? null;
}

/** Remove a specific queued action (e.g., when a user explicitly dismisses an unsent SOS). */
export async function cancelQueuedAction(clientUuid: string): Promise<boolean> {
  return withLock(async () => {
    const items = await load();
    const next = items.filter((i) => i.clientUuid !== clientUuid);
    if (next.length === items.length) return false;
    await save(next);
    return true;
  });
}

/** True when the failure means "couldn't reach the server / try again later" rather than "request rejected". */
function isRetryable(err: unknown): boolean {
  const e = err as { response?: { status?: number }; code?: string };
  if (!e?.response) return true; // network error / timeout
  const s = e.response.status ?? 0;
  return s >= 500 || s === 408 || s === 429;
}

function backoffMs(kind: QueuedKind, attempts: number): number {
  if (kind === 'sos') return Math.min(5_000, 1_000 * (attempts + 1)); // keep hammering for SOS
  return Math.min(60_000, 2_000 * 2 ** attempts);
}

/**
 * Try to send now; if the server can't be reached, persist for automatic retry.
 * Permanent (4xx) rejections are thrown so the UI can show the real error.
 */
export async function sendOrQueue<T = unknown>(
  kind: QueuedKind,
  url: string,
  body: Record<string, unknown>,
  userId: string | null = currentUserId,
): Promise<SendResult<T>> {
  const clientUuid = newClientUuid();
  const deviceTimestamp = new Date().toISOString();
  const payload = kind === 'sos' ? { ...body, clientUuid, deviceTimestamp } : body;

  try {
    const res = await api.post<T>(url, payload, {
      headers: { 'X-Client-Uuid': clientUuid },
      timeout: kind === 'sos' ? 8_000 : 15_000,
    });
    return { queued: false, clientUuid, data: res.data };
  } catch (err) {
    if (!isRetryable(err)) throw err;
    await withLock(async () => {
      const items = await load();
      items.push({ clientUuid, kind, url, body: payload, deviceTimestamp, userId, attempts: 1, nextAttemptAt: Date.now() + backoffMs(kind, 1) });
      await save(items);
    });
    return { queued: true, clientUuid };
  }
}

/** Replay due items for the current user. SOS goes first. Stops at the first connectivity failure. */
export async function flushQueue(force = false): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    const net = await NetInfo.fetch();
    if (net.isConnected === false) return;

    const snapshot = await load();
    const due = snapshot
      .filter((i) => i.userId === currentUserId && (force || i.nextAttemptAt <= Date.now()))
      .sort((a, b) => (a.kind === 'sos' ? -1 : 0) - (b.kind === 'sos' ? -1 : 0) || a.deviceTimestamp.localeCompare(b.deviceTimestamp));

    for (const item of due) {
      try {
        await api.post(item.url, item.body, {
          headers: { 'X-Client-Uuid': item.clientUuid },
          timeout: item.kind === 'sos' ? 8_000 : 15_000,
        });
        await withLock(async () => { await save((await load()).filter((i) => i.clientUuid !== item.clientUuid)); });
        emit({ type: 'delivered', clientUuid: item.clientUuid, kind: item.kind });
      } catch (err) {
        const status = (err as { response?: { status?: number } })?.response?.status;
        if (status === 401) {
          // Auth expired — pause flushing until the user signs back in instead of dropping queued SOS/doses.
          break;
        }
        if (!isRetryable(err)) {
          // Server rejected it for good (validation / forbidden / conflict): retrying can never succeed.
          await withLock(async () => { await save((await load()).filter((i) => i.clientUuid !== item.clientUuid)); });
          emit({ type: 'dropped', clientUuid: item.clientUuid, kind: item.kind });
          continue;
        }
        await withLock(async () => {
          const items = await load();
          const it = items.find((i) => i.clientUuid === item.clientUuid);
          if (it) { it.attempts += 1; it.nextAttemptAt = Date.now() + backoffMs(it.kind, it.attempts); }
          await save(items);
        });
        break; // still offline — don't burn through the rest
      }
    }
  } finally {
    flushing = false;
  }
}

/** Bind the queue to the logged-in user and start automatic flushing. Returns a cleanup function. */
export function startQueue(userId: string | null): () => void {
  currentUserId = userId;
  if (!userId) return () => undefined;

  void flushQueue(true);
  const timer = setInterval(() => { void flushQueue(); }, FLUSH_INTERVAL_MS);
  const unsubNet = NetInfo.addEventListener((s) => { if (s.isConnected) void flushQueue(true); });
  const appSub = AppState.addEventListener('change', (st) => { if (st === 'active') void flushQueue(true); });
  void pendingCount(userId).then((pending) => emit({ type: 'changed', pending }));

  return () => {
    clearInterval(timer);
    unsubNet();
    appSub.remove();
    if (currentUserId === userId) currentUserId = null;
  };
}
