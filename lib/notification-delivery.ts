import type { Notification } from '@/types/database';

export type NotificationCursor = Pick<Notification, 'id' | 'created_at'>;
export type NotificationBaseline = Pick<Notification, 'id' | 'user_id' | 'created_at'>;
export const NOTIFICATION_DELIVERY_PAGE_SIZE = 100;
export type NotificationPageReader = (
  since: string | null, after: NotificationCursor | null,
) => Promise<Notification[]>;

/** Same-origin application navigation only; never turn a notification into an open redirect. */
export function safeNotificationPath(value: string | null | undefined): string | null {
  if (!value?.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    const parsed = new URL(value, 'https://notification.local');
    if (parsed.origin !== 'https://notification.local' || parsed.pathname.startsWith('//') || /^\/(?:%2f|%5c)/i.test(parsed.pathname)) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch { return null; }
}

/** One recipient's mount/session. Realtime and fallback scans share the same claims. */
export function createNotificationDelivery(userId: string, deliver: (row: Notification) => void) {
  const seen = new Set<string>();
  const buffered = new Map<string, Notification>();
  let ready = false;
  let disposed = false;
  let watermark: string | null = null;
  let inFlight: Promise<void> | null = null;

  const claim = (row: Notification) => {
    if (disposed || row.user_id !== userId || seen.has(row.id)) return;
    seen.add(row.id);
    deliver(row);
  };
  return {
    get initialized() { return ready; },
    get watermark() { return watermark; },
    initialize(rows: NotificationBaseline[]) {
      if (disposed || ready) return;
      const own = rows.filter(row => row.user_id === userId);
      watermark = own[0]?.created_at ?? null;
      for (const row of own) if (!buffered.has(row.id)) seen.add(row.id);
      ready = true;
      buffered.forEach(claim);
      buffered.clear();
    },
    receive(event: 'INSERT' | 'UPDATE', row: Notification) {
      if (disposed || row.user_id !== userId || event !== 'INSERT') return;
      if (!ready) buffered.set(row.id, row);
      else claim(row);
    },
    catchUp(readPage: NotificationPageReader): Promise<void> {
      if (disposed || !ready) return Promise.resolve();
      if (inFlight) return inFlight;
      const since = watermark;
      inFlight = (async () => {
        const rows: Notification[] = [];
        let after: NotificationCursor | null = null;
        while (!disposed) {
          const page = await readPage(since, after);
          if (disposed) return;
          rows.push(...page);
          if (page.length < NOTIFICATION_DELIVERY_PAGE_SIZE) break;
          const last = page[page.length - 1];
          after = { id: last.id, created_at: last.created_at };
        }
        // A failed page leaves the watermark and unclaimed rows untouched.
        if (disposed) return;
        for (const row of rows) claim(row);
        if (rows.length) watermark = rows[rows.length - 1].created_at;
      })().finally(() => { inFlight = null; });
      return inFlight;
    },
    dispose() { disposed = true; buffered.clear(); seen.clear(); },
  };
}
