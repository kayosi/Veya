import type { ServerEvent } from "@veya/shared";

/** The only thing the hub needs from a WebSocket. Tests use a fake. */
export interface Conn {
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export const MAX_CONNECTIONS_PER_USER = 5;

/**
 * In-memory realtime hub: which sockets belong to which user, and fan-out of server events.
 * Deliberately simple (ADR 0013): one API instance. Running several instances needs a pub/sub
 * (Postgres LISTEN/NOTIFY or Redis) behind this same interface; nothing else changes.
 *
 * It carries notifications only. Everything that matters is stored by the API first, so a person who
 * was offline catches up by reading history, never from a lost event.
 */
export class Hub {
  private readonly conns = new Map<string, Set<Conn>>();
  /** Listeners told when a user's last connection is gone / first connection arrives (calls use it). */
  private readonly offlineListeners: ((userId: string) => void)[] = [];
  private readonly onlineListeners: ((userId: string) => void)[] = [];

  register(userId: string, conn: Conn): () => void {
    let set = this.conns.get(userId);
    if (!set) {
      set = new Set();
      this.conns.set(userId, set);
    }
    // A runaway client (or a leaked tab loop) cannot hold unlimited sockets: the oldest one is closed.
    while (set.size >= MAX_CONNECTIONS_PER_USER) {
      const oldest = set.values().next().value as Conn;
      set.delete(oldest);
      try {
        oldest.close(4008, "too many connections");
      } catch {
        /* already closed */
      }
    }
    const first = set.size === 0;
    set.add(conn);
    if (first) for (const l of this.onlineListeners) l(userId);
    return () => {
      const s = this.conns.get(userId);
      if (!s?.delete(conn)) return;
      if (s.size === 0) {
        this.conns.delete(userId);
        for (const l of this.offlineListeners) l(userId);
      }
    };
  }

  isOnline(userId: string): boolean {
    return (this.conns.get(userId)?.size ?? 0) > 0;
  }
  connectionCount(userId?: string): number {
    if (userId) return this.conns.get(userId)?.size ?? 0;
    let n = 0;
    for (const s of this.conns.values()) n += s.size;
    return n;
  }
  onOffline(fn: (userId: string) => void) {
    this.offlineListeners.push(fn);
  }
  onOnline(fn: (userId: string) => void) {
    this.onlineListeners.push(fn);
  }

  /** Returns how many sockets the event was handed to (0 = the person is offline). */
  send(userId: string, event: ServerEvent): number {
    const set = this.conns.get(userId);
    if (!set) return 0;
    const data = JSON.stringify(event);
    let n = 0;
    for (const c of [...set]) {
      try {
        c.send(data);
        n++;
      } catch {
        set.delete(c);
      }
    }
    return n;
  }
  sendMany(userIds: Iterable<string>, event: ServerEvent): void {
    for (const id of userIds) this.send(id, event);
  }
  /** Close every socket of a user (e.g. after sign-out everywhere or account deletion). */
  disconnectUser(userId: string, code = 4001, reason = "signed out") {
    for (const c of [...(this.conns.get(userId) ?? [])]) {
      try {
        c.close(code, reason);
      } catch {
        /* already closed */
      }
    }
  }
  closeAll() {
    for (const set of this.conns.values())
      for (const c of set) {
        try {
          c.close(1001, "server shutting down");
        } catch {
          /* already closed */
        }
      }
  }
}
