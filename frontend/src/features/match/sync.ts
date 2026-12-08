/**
 * Getting matches to the server, and keeping them there.
 *
 * **Every save is the whole match.** The server replaces its copy with what
 * `toRows()` produces (see `backend/app/store.py`), so undo, corrections and the
 * end screen's placements need no special handling: they are just the next save.
 * A match is a few KB.
 *
 * **Saves coalesce.** Each match holds at most one pending save, and a newer
 * state replaces an unsent one, so ten hands recorded offline go up as one
 * request when the connection returns rather than ten.
 *
 * **The server holds the match up to the last completed hand**, not to the last
 * tap: `toRows` leaves out riichi declared in a hand that has not resolved, so
 * toggling a stick produces the same rows and sends nothing.
 *
 * **Nothing here can break the tracker.** The phone's own copy (IndexedDB, via
 * `persistence.ts`) is what the table plays from; a server that is missing,
 * down, locked or refusing only shows up in the status line.
 *
 * The queue itself is transport- and storage-agnostic so the retry, conflict and
 * coalescing rules are unit-tested (`sync.test.ts`) without a browser.
 */
import type { MatchState } from './matchState';
import { type MatchRows, toRows } from './rows';

/**
 * What a save sends besides the revision. Registered seats name players the
 * server already has -- they are created on the Players screen, never here.
 */
export interface SyncPayload {
  rows: MatchRows;
}

export const payloadOf = (state: MatchState): SyncPayload => ({ rows: toRows(state) });

type Pending =
  | { kind: 'put'; payload: SyncPayload; json: string }
  | { kind: 'delete' };

/** One match's sync bookkeeping, persisted so a reload does not lose a pending save. */
export interface SyncRecord {
  id: string;
  /** The server's revision as of our last accepted save; 0 if never saved. */
  revision: number;
  /** What the server last acknowledged, to tell a real change from a repeat. */
  sentJson: string | null;
  pending: Pending | null;
  /**
   * `conflict`: the match changed on another device since this phone last saved
   * it, and the server refused to overwrite that. `rejected`: the server says
   * the match itself is malformed. Either way the phone's copy is untouched and
   * nothing more is sent until someone decides.
   */
  problem: 'conflict' | 'rejected' | null;
  /** The revision the server reported with a conflict, for `keepThisPhone`. */
  serverRevision?: number;
  /** What the server said when it refused the match, when it said it in words. */
  detail?: string;
  /**
   * Dismissed from the panel: the match's last activity (`lastActivity`) when
   * it was. It stays quiet until a newer hand is played on this phone.
   */
  dismissedAt?: number;
}

/**
 * After this long without a hand played on this phone, a match that still
 * wants attention -- a conflict, a refusal, a save not yet sent -- goes quiet:
 * off the panel, the dot and the counts. Every case seen was a match carried
 * on and saved by another phone, so it was only ever a nuisance. A save still
 * goes up, silently, whenever the server takes it.
 */
export const QUIET_AFTER_MS = 48 * 60 * 60 * 1000;

/** When the match was last played: its latest hand, its end, or its start. */
export function lastActivity(rows: MatchRows): number {
  const times = [rows.match.startedAt, rows.match.endedAt, ...rows.hands.map((h) => h.recordedAt)]
    .filter((t): t is string => t !== null)
    .map((t) => Date.parse(t))
    .filter((t) => !Number.isNaN(t));
  return Math.max(0, ...times);
}

export interface Response { status: number; body: unknown }

/** Resolves with any HTTP response; rejects only when the server could not be reached. */
export type Transport = (method: string, path: string, body?: unknown) => Promise<Response>;

export interface RecordStore {
  all(): Promise<SyncRecord[]>;
  put(record: SyncRecord): Promise<void>;
  delete(id: string): Promise<void>;
}

export type SyncState =
  /** Everything the phone has is on the server. */
  | 'synced'
  | 'saving'
  /** Changes are waiting for the server: offline, or the server is down. */
  | 'waiting'
  /** The server wants the PIN before it takes anything. */
  | 'locked'
  /** A match needs a decision; see `SyncRecord.problem`. */
  | 'problem';

/** A match that needs a decision, with enough to recognise it by. */
export interface SyncProblem {
  id: string;
  problem: 'conflict' | 'rejected';
  name: string;
  startedAt: string | null;
  finished: boolean;
  /** Refused for seating a player the server does not have. */
  unknownPlayer: boolean;
}

export interface SyncStatus {
  state: SyncState;
  /** Matches with a save or delete still to send. */
  pending: number;
  problems: SyncProblem[];
}

const RETRY_MIN = 2_000;
const RETRY_MAX = 60_000;

export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class SyncQueue {
  private records = new Map<string, SyncRecord>();
  /**
   * Calls that arrive before `load` has read the stored records -- the match
   * screen saves as soon as it mounts -- wait for it, or they would build on
   * a blank record and then be overwritten by the stored one.
   */
  private loaded = false;
  private early: (() => void)[] = [];
  private ready = new Promise<void>((resolve) => { this.early.push(resolve); });
  private locked = false;
  private flushing = false;
  private again = false;
  private failures = 0;
  private retry: unknown = null;
  private status: SyncStatus = { state: 'synced', pending: 0, problems: [] };
  private listeners = new Set<() => void>();

  constructor(
    private readonly transport: Transport,
    private readonly store: RecordStore,
    private readonly timers: Timers = realTimers,
    private readonly now: () => number = Date.now,
  ) {}

  /** Expired or dismissed: see `QUIET_AFTER_MS`. A pending delete never is. */
  private quiet(record: SyncRecord): boolean {
    if (record.pending?.kind !== 'put') return false;
    const at = lastActivity(record.pending.payload.rows);
    if (record.dismissedAt !== undefined && at <= record.dismissedAt) return true;
    return this.now() - at > QUIET_AFTER_MS;
  }

  async load(): Promise<void> {
    for (const record of await this.store.all()) {
      // Written by the first version, which kept the rows at the top level.
      const old = record.pending as { kind: 'put'; rows?: MatchRows } | null;
      if (old?.kind === 'put' && old.rows) {
        record.pending = { kind: 'put', payload: { rows: old.rows }, json: '' };
      }
      this.records.set(record.id, record);
    }
    this.loaded = true;
    for (const run of this.early.splice(0)) run();
    this.publish();
  }

  private whenLoaded(run: () => void): boolean {
    if (this.loaded) return false;
    this.early.push(run);
    return true;
  }

  // --- what the app calls ---

  /** Queues the match's current state, if the server does not already have it. */
  enqueue(state: MatchState): void {
    if (this.whenLoaded(() => this.enqueue(state))) return;
    const payload = payloadOf(state);
    const json = JSON.stringify(payload);
    const record = this.records.get(state.id) ?? {
      id: state.id, revision: 0, sentJson: null, pending: null, problem: null,
    };
    const unsent = record.pending?.kind === 'put' ? record.pending.json : record.sentJson;
    if (unsent === json && record.pending?.kind !== 'delete') return;
    record.pending = { kind: 'put', payload, json };
    // A malformed match that has since changed may well be fine now.
    if (record.problem === 'rejected') record.problem = null;
    this.save(record);
    this.kick();
  }

  /** The match was thrown away at the table; take it off the server too. */
  discard(id: string): void {
    if (this.whenLoaded(() => this.discard(id))) return;
    const record = this.records.get(id);
    if (!record) return;
    if (record.revision === 0 && record.sentJson === null) {
      // The server never had it.
      this.records.delete(id);
      void this.store.delete(id);
      this.publish();
      return;
    }
    record.pending = { kind: 'delete' };
    record.problem = null;
    this.save(record);
    this.kick();
  }

  /**
   * Takes on a match fetched from the server -- resumed from another device --
   * as already saved at `revision`, so the next hand here builds on it.
   */
  adopt(state: MatchState, revision: number): void {
    if (this.whenLoaded(() => this.adopt(state, revision))) return;
    this.save({
      id: state.id, revision, sentJson: JSON.stringify(payloadOf(state)),
      pending: null, problem: null,
    });
  }

  /**
   * Resolves a conflict in this phone's favour: the next save overwrites what
   * the other device sent. The only resolution offered, because the tracker has
   * no way to merge two tables' worth of hands -- and the other copy stays
   * reachable on the device that made it.
   */
  keepThisPhone(id: string): void {
    if (this.whenLoaded(() => this.keepThisPhone(id))) return;
    const record = this.records.get(id);
    if (!record || record.problem !== 'conflict') return;
    record.revision = record.serverRevision ?? record.revision;
    record.problem = null;
    this.save(record);
    this.kick();
  }

  /**
   * Gives up on a match the server refused: this phone stops trying to send
   * it. The caller removes the phone's own copy (`removeRefusedMatch`), or the
   * next load would queue it again. Only for a refusal -- a conflict or a
   * pending save is never dropped this way. True if it was dropped.
   *
   * Written for matches from before the group's players were re-created,
   * which seat players the server no longer has and can never be saved.
   */
  forget(id: string): boolean {
    const record = this.records.get(id);
    if (!this.loaded || !record || record.problem !== 'rejected') return false;
    this.records.delete(id);
    void this.store.delete(id);
    this.publish();
    return true;
  }

  /**
   * Quiets what the panel is showing now: one match, or with no id every
   * match it lists. The same as expiring them (`QUIET_AFTER_MS`): nothing
   * is deleted, and a save still goes up when it can.
   */
  dismiss(id?: string): void {
    if (!this.loaded) return;
    for (const record of this.records.values()) {
      if ((id !== undefined && record.id !== id) || record.pending?.kind !== 'put' || this.quiet(record)) continue;
      record.dismissedAt = lastActivity(record.pending.payload.rows);
      this.save(record);
    }
    this.publish();
  }

  /**
   * Whether the phone's own match in progress is a leftover not to reopen:
   * nothing played on it here for `QUIET_AFTER_MS`, and the server already has
   * it -- every change sent, or another device's newer copy in its place. A
   * match still in progress there is offered back from the server instead.
   */
  async isStale(state: MatchState): Promise<boolean> {
    await this.ready;
    const record = this.records.get(state.id);
    if (!record || this.now() - lastActivity(toRows(state)) <= QUIET_AFTER_MS) return false;
    return record.revision > 0 && (record.pending === null || record.problem === 'conflict');
  }

  /** Returns null when unlocked, or what to tell the person otherwise. */
  async unlock(pin: string): Promise<string | null> {
    let response: Response;
    try {
      response = await this.transport('POST', '/session', { pin });
    } catch {
      return 'Could not reach the server.';
    }
    if (response.status === 204) {
      this.locked = false;
      this.failures = 0;
      this.publish();
      this.kick();
      return null;
    }
    if (response.status === 401) return 'That is not the PIN.';
    if (response.status === 429) return 'Too many wrong tries. Wait a few minutes.';
    if (response.status === 503) return 'The server has no PIN set up yet.';
    return `The server said ${response.status}.`;
  }

  /** Asks the server whether this browser still has its PIN cookie. */
  async checkSession(): Promise<void> {
    try {
      const response = await this.transport('GET', '/session');
      const body = response.body as { unlocked?: boolean } | null;
      if (response.status === 200 && body) {
        this.locked = !body.unlocked;
        this.publish();
      }
    } catch {
      // Offline; the next flush will find out.
    }
  }

  // --- status ---

  getStatus = (): SyncStatus => this.status;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private publish(): void {
    // What has gone quiet is not shown, nor counted (`QUIET_AFTER_MS`).
    const all = [...this.records.values()].filter((r) => !this.quiet(r));
    const problems = all
      .filter((r): r is SyncRecord & { problem: 'conflict' | 'rejected' } => r.problem !== null)
      .map((r) => {
        const match = r.pending?.kind === 'put' ? r.pending.payload.rows.match : null;
        return {
          id: r.id, problem: r.problem,
          name: match?.name ?? '', startedAt: match?.startedAt ?? null,
          finished: match?.status === 'finished',
          unknownPlayer: r.detail?.startsWith('unknown player') ?? false,
        };
      });
    const pending = all.filter((r) => r.pending !== null).length;
    const state: SyncState = problems.length > 0 ? 'problem'
      : this.locked && pending > 0 ? 'locked'
      : this.flushing && pending > 0 ? 'saving'
      : pending > 0 ? 'waiting'
      : 'synced';
    const next = { state, pending, problems };
    if (JSON.stringify(next) === JSON.stringify(this.status)) return;
    this.status = next;
    for (const listener of this.listeners) listener();
  }

  // --- sending ---

  private save(record: SyncRecord): void {
    this.records.set(record.id, record);
    void this.store.put(record);
    this.publish();
  }

  /** Flushes now, cancelling any backoff. For "the network is back". */
  kick(): void {
    if (this.retry !== null) {
      this.timers.clear(this.retry);
      this.retry = null;
    }
    void this.flush();
  }

  /** Sends everything pending, one match at a time. */
  async flush(): Promise<void> {
    if (this.flushing) {
      // Something was queued mid-flush; go round again once this pass ends.
      this.again = true;
      return;
    }
    if (this.locked || !this.loaded) return;
    this.flushing = true;
    this.publish();
    try {
      do {
        this.again = false;
        for (const record of [...this.records.values()]) {
          if (!record.pending || record.problem) continue;
          const outcome = await this.send(record);
          if (outcome === 'stop') return;
        }
      } while (this.again);
      this.failures = 0;
    } finally {
      this.flushing = false;
      this.publish();
    }
  }

  private async send(record: SyncRecord): Promise<'next' | 'stop'> {
    const pending = record.pending!;
    let response: Response;
    try {
      response = pending.kind === 'put'
        ? await this.transport('PUT', `/matches/${encodeURIComponent(record.id)}`,
          { baseRevision: record.revision, rows: pending.payload.rows })
        // Names the revision this phone last saved: the server deletes only
        // that, never a newer copy another device carried on (409 then).
        : await this.transport('DELETE',
          `/matches/${encodeURIComponent(record.id)}?revision=${record.revision}`);
    } catch {
      this.backOff();
      return 'stop';
    }

    if (response.status === 401) {
      this.locked = true;
      return 'stop';
    }
    if (response.status >= 500 || response.status === 404 && pending.kind === 'put') {
      // Down, or no API behind this address yet (a static preview): try later.
      this.backOff();
      return 'stop';
    }

    if (pending.kind === 'delete') {
      // Gone, or refused because another device has carried the match on:
      // either way it is off this phone, and any copy there stays there.
      this.records.delete(record.id);
      void this.store.delete(record.id);
      return 'next';
    }

    if (response.status === 200) {
      record.revision = (response.body as { revision: number }).revision;
      record.sentJson = pending.json;
      if (!this.records.has(record.id)) {
        // Discarded while its first save was in flight: it did land, so it has
        // to come off again.
        record.pending = { kind: 'delete' };
        this.again = true;
      } else if (record.pending === pending) {
        // Otherwise a newer state may have been queued meanwhile; that one stays.
        record.pending = null;
      }
    } else if (response.status === 409) {
      const body = response.body as { revision?: number } | null;
      record.problem = 'conflict';
      if (typeof body?.revision === 'number') record.serverRevision = body.revision;
    } else {
      // Includes a seat naming a player this server has never had -- say, one
      // created against a different database. Nothing to retry until it changes.
      record.problem = 'rejected';
      const detail = (response.body as { detail?: unknown } | null)?.detail;
      if (typeof detail === 'string') record.detail = detail;
      console.error('the server refused match', record.id, response.body);
    }
    this.save(record);
    return 'next';
  }

  private backOff(): void {
    const delay = Math.min(RETRY_MAX, RETRY_MIN * 2 ** this.failures);
    this.failures += 1;
    this.retry = this.timers.set(() => {
      this.retry = null;
      void this.flush();
    }, delay);
  }
}
