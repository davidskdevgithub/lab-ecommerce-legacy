// Non-blocking RUM batch transport (sendBeacon on unload, keepalive fetch otherwise).

const FLUSH_INTERVAL_MS = 3000;
const MAX_QUEUE_SIZE = 25;
const MAX_BATCH_SIZE = 40;

export interface RumTransportOptions {
  endpoint?: string;
  onBeforeFlush?: (isUnloading: boolean) => void;
}

export interface RumTransport<T = unknown> {
  enqueue: (item: T) => void;
  flush: (isUnloading?: boolean) => void;
  start: () => void;
}

export function createRumTransport<T = unknown>(
  options: RumTransportOptions = {}
): RumTransport<T> {
  const { endpoint = "/api/rum", onBeforeFlush } = options;
  const queue: T[] = [];
  let timerId: number | null = null;
  let isFlushing = false;

  function enqueue(item: T): void {
    queue.push(item);
    if (!isFlushing && queue.length >= MAX_QUEUE_SIZE) {
      flush(false);
    }
  }

  function flush(isUnloading = false): void {
    if (typeof window === "undefined" || isFlushing) return;
    isFlushing = true;
    try {
      if (onBeforeFlush) {
        onBeforeFlush(isUnloading);
      }
      if (queue.length === 0) return;

      const batch = queue.splice(0, MAX_BATCH_SIZE);
      const payload = JSON.stringify({ items: batch });

      if (
        isUnloading &&
        typeof navigator !== "undefined" &&
        typeof navigator.sendBeacon === "function"
      ) {
        const blob = new Blob([payload], { type: "application/json" });
        if (navigator.sendBeacon(endpoint, blob)) {
          return;
        }
      }
      fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    } catch {
      // Observability must never surface errors to users or browser console
    } finally {
      isFlushing = false;
    }
  }

  function start(): void {
    if (typeof window === "undefined" || timerId !== null) return;
    timerId = window.setInterval(() => flush(false), FLUSH_INTERVAL_MS);

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        flush(true);
      }
    });
    window.addEventListener("pagehide", () => flush(true));
  }

  return { enqueue, flush, start };
}
