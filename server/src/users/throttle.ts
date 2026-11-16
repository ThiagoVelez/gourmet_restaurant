export const USER_MAX_FAILURES = 5;
export const IP_MAX_FAILURES = 20;
export const LOCK_MS = 5 * 60 * 1000;

/**
 * In-memory login throttling: a waiter's PIN login is locked for 5 minutes after 5 consecutive failures,
 * and any IP is blocked after 20 failures within 5 minutes. Lost on restart (accepted).
 */
export class LoginThrottle {
  private users = new Map<number, { failures: number; lockedUntil: number }>();
  private ips = new Map<string, number[]>();

  constructor(private readonly now: () => Date) {}

  private recentIpFailures(ip: string, t: number): number[] {
    const list = (this.ips.get(ip) ?? []).filter((at) => t - at < LOCK_MS);
    if (list.length) this.ips.set(ip, list);
    else this.ips.delete(ip);
    return list;
  }

  /** True when this attempt must be refused without checking the secret. */
  blocked(ip: string, userId?: number): boolean {
    const t = this.now().getTime();
    if (this.recentIpFailures(ip, t).length >= IP_MAX_FAILURES) return true;
    if (userId === undefined) return false;
    const u = this.users.get(userId);
    return !!u && u.lockedUntil > t;
  }

  failure(ip: string, userId?: number): void {
    const t = this.now().getTime();
    this.ips.set(ip, [...this.recentIpFailures(ip, t), t]);
    if (userId === undefined) return;
    const u = this.users.get(userId) ?? { failures: 0, lockedUntil: 0 };
    u.failures += 1;
    if (u.failures >= USER_MAX_FAILURES) {
      u.failures = 0;
      u.lockedUntil = t + LOCK_MS;
    }
    this.users.set(userId, u);
  }

  success(userId: number): void {
    this.users.delete(userId);
  }
}
