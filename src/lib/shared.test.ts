import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../db/db';
import type { SharedAudit, SharedDeposit, SharedGoal, SharedMember, SharedSpace } from '../db/types';
import {
  addSharedDeposit,
  clearSharedConfig,
  computeWeeklyStreak,
  deleteSharedDeposit,
  estimateGoalCompletion,
  formatAuditLine,
  setSharedConfig,
} from './shared';

function audit(overrides: Partial<SharedAudit>): SharedAudit {
  return {
    id: 'a1',
    space_id: 's1',
    goal_id: 'g1',
    member_id: 'A',
    action: 'create',
    entity: 'deposit',
    entity_id: 'd1',
    summary: 'menambahkan Rp 500.000 untuk "jalan-jalan bareng"',
    created_at: '2026-12-23T10:00:00.000Z',
    ...overrides,
  };
}

function deposit(overrides: Partial<SharedDeposit>): SharedDeposit {
  return {
    id: overrides.id ?? 'd1',
    space_id: 's1',
    goal_id: 'g1',
    member_id: 'A',
    amount: 100000,
    date: '2026-12-07', // Monday
    note: null,
    created_at: '2026-12-07T10:00:00.000Z',
    updated_at: '2026-12-07T10:00:00.000Z',
    deleted_at: null,
    ...overrides,
  };
}

describe('computeWeeklyStreak', () => {
  it('returns 0 when one member has not deposited', () => {
    const rows = [deposit({ id: '1', member_id: 'A', date: '2026-12-07' })];
    expect(computeWeeklyStreak(rows, ['A', 'B'], '2026-12-09')).toBe(0);
  });

  it('counts consecutive weeks where both members deposit', () => {
    const rows = [
      deposit({ id: '1', member_id: 'A', date: '2026-11-23' }),
      deposit({ id: '2', member_id: 'B', date: '2026-11-27' }),
      deposit({ id: '3', member_id: 'A', date: '2026-11-30' }),
      deposit({ id: '4', member_id: 'B', date: '2026-12-03' }),
      deposit({ id: '5', member_id: 'A', date: '2026-12-07' }),
      deposit({ id: '6', member_id: 'B', date: '2026-12-08' }),
    ];
    expect(computeWeeklyStreak(rows, ['A', 'B'], '2026-12-09')).toBe(3);
  });

  it('ignores deleted deposits', () => {
    const rows = [
      deposit({ id: '1', member_id: 'A', date: '2026-12-07' }),
      deposit({ id: '2', member_id: 'B', date: '2026-12-08', deleted_at: '2026-12-09T00:00:00.000Z' }),
    ];
    expect(computeWeeklyStreak(rows, ['A', 'B'], '2026-12-09')).toBe(0);
  });
});

describe('estimateGoalCompletion', () => {
  it('reports done when target reached', () => {
    const result = estimateGoalCompletion(500000, 500000, [], '2026-12-09');
    expect(result.estimatedLabel).toContain('sudah tercapai');
  });

  it('reports no estimate without deposits', () => {
    const result = estimateGoalCompletion(500000, 0, [], '2026-12-09');
    expect(result.estimatedDate).toBeNull();
  });

  it('estimates completion date from average weekly savings', () => {
    const rows = [
      deposit({ id: '1', member_id: 'A', date: '2026-11-25', amount: 100000 }),
      deposit({ id: '2', member_id: 'B', date: '2026-12-02', amount: 100000 }),
    ];
    const result = estimateGoalCompletion(500000, 200000, rows, '2026-12-09');
    expect(result.estimatedDate).not.toBeNull();
    expect(result.estimatedLabel).toContain('Perkiraan tercapai');
  });
});

describe('formatAuditLine', () => {
  it('uses "Anda" for the current phone member', () => {
    expect(formatAuditLine(audit({ member_id: 'A' }), 'A')).toBe(
      'Anda menambahkan Rp 500.000 untuk "jalan-jalan bareng"',
    );
  });

  it('uses "Pasangan Anda" for the other member', () => {
    expect(formatAuditLine(audit({ member_id: 'B' }), 'A')).toBe(
      'Pasangan Anda menambahkan Rp 500.000 untuk "jalan-jalan bareng"',
    );
  });

  it('normalizes legacy audit summaries', () => {
    expect(
      formatAuditLine(
        audit({ member_id: 'B', summary: 'Menambah setoran Rp 500.000 untuk "jalan-jalan bareng"' }),
        'A',
      ),
    ).toBe('Pasangan Anda menambahkan Rp 500.000 untuk "jalan-jalan bareng"');
    expect(
      formatAuditLine(audit({ member_id: 'A', summary: 'Menghapus setoran Rp 100.000 dari "liburan"' }), 'A'),
    ).toBe('Anda menghapus Rp 100.000 dari "liburan"');
  });
});

describe('setoran bersama memotong saldo pribadi', () => {
  const space: SharedSpace = { id: 's1', code: 'ABC123', name: 'Kita', created_at: '2026-12-01T00:00:00.000Z' };
  const me: SharedMember = { id: 'm1', space_id: 's1', name: 'Aku', role: 'owner', created_at: '2026-12-01T00:00:00.000Z' };
  const goal: SharedGoal = {
    id: 'g1',
    space_id: 's1',
    name: 'Jalan-jalan bareng',
    target_amount: 1500000,
    note: null,
    cadence: 'weekly',
    created_by: 'm1',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    deleted_at: null,
  };

  beforeEach(async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
      removeItem: (key: string) => store.delete(key),
    });
    await db.open();
    await Promise.all([
      db.categories.clear(),
      db.transactions.clear(),
      db.sharedSpaces.clear(),
      db.sharedMembers.clear(),
      db.sharedGoals.clear(),
      db.sharedDeposits.clear(),
      db.sharedAudit.clear(),
      db.sharedOutbox.clear(),
    ]);
    await Promise.all([
      db.sharedSpaces.put(space),
      db.sharedMembers.put(me),
      db.sharedGoals.put(goal),
    ]);
    setSharedConfig({
      spaceId: 's1',
      spaceCode: 'ABC123',
      spaceName: 'Kita',
      memberId: 'm1',
      memberName: 'Aku',
    });
  });

  it('membuat pengeluaran pribadi dan tidak mengirim tautan lokal ke antrean sinkron', async () => {
    const depositId = await addSharedDeposit({
      goal_id: 'g1',
      amount: 500000,
      date: '2026-12-23',
      note: null,
    });

    const transactions = await db.transactions.toArray();
    expect(transactions).toHaveLength(1);
    expect(transactions[0]).toMatchObject({ type: 'expense', amount: 500000, date: '2026-12-23' });
    const category = await db.categories.get(transactions[0].category_id!);
    expect(category?.name).toBe('Tabungan Bersama');

    const cached = await db.sharedDeposits.get(depositId);
    expect(cached?.local_transaction_id).toBe(transactions[0].id);

    const queued = await db.sharedOutbox.where('kind').equals('deposit_upsert').toArray();
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).not.toContain('local_transaction_id');
  });

  it('menghapus transaksi pribadi saat setoran dihapus', async () => {
    const depositId = await addSharedDeposit({
      goal_id: 'g1',
      amount: 250000,
      date: '2026-12-23',
      note: null,
    });
    const before = await db.transactions.toArray();
    expect(before).toHaveLength(1);

    await deleteSharedDeposit(depositId);

    expect(await db.transactions.count()).toBe(0);
    const cached = await db.sharedDeposits.get(depositId);
    expect(cached?.local_transaction_id).toBeNull();
    expect(cached?.deleted_at).not.toBeNull();
    clearSharedConfig();
  });
});
