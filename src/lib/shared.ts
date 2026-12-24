import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { db } from '../db/db';
import { createTransaction, deleteTransaction } from '../db/repositories';
import type {
  SharedAudit,
  SharedConfig,
  SharedDeposit,
  SharedGoal,
  SharedGoalView,
  SharedMember,
  SharedOutboxItem,
  SharedSpace,
} from '../db/types';
import { isValidDateKey, isoNow, toDateKey } from './dates';

const CONFIG_KEY = 'cuanku_shared_config';
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

let client: SupabaseClient | null = null;

/** Mode pratinjau lokal: hanya aktif di dev dengan kredensial contoh, tidak pernah di build produksi. */
const PREVIEW = import.meta.env.DEV && SUPABASE_ANON_KEY === 'pratinjau-lokal';

export function isPreviewMode(): boolean {
  return PREVIEW;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
}

export function getSupabase(codeOverride?: string): SupabaseClient {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error('Supabase belum dikonfigurasi. Isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY.');
  }
  // Kode ruang dikirim sebagai header supaya RLS Supabase bisa membatasi akses
  // hanya ke ruang yang kodenya dimiliki pengguna.
  const code = codeOverride ?? getSharedConfig()?.spaceCode ?? '';
  const current = client as (SupabaseClient & { cuankuCode?: string }) | null;
  if (!current || current.cuankuCode !== code) {
    client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { 'x-cuanku-space-code': code } },
    });
    (client as SupabaseClient & { cuankuCode?: string }).cuankuCode = code;
  }
  return client!;
}

export function getSharedConfig(): SharedConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SharedConfig>;
    if (
      typeof parsed.spaceId === 'string' &&
      typeof parsed.spaceCode === 'string' &&
      typeof parsed.spaceName === 'string' &&
      typeof parsed.memberId === 'string' &&
      typeof parsed.memberName === 'string' &&
      parsed.spaceId &&
      parsed.memberId
    ) {
      return parsed as SharedConfig;
    }
    return null;
  } catch {
    return null;
  }
}

export function setSharedConfig(config: SharedConfig): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
}

export function clearSharedConfig(): void {
  localStorage.removeItem(CONFIG_KEY);
}

function cleanName(value: string, maxLength: number): string {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) throw new Error('Nama tidak boleh kosong.');
  return trimmed.slice(0, maxLength);
}

function cleanAmount(value: number): number {
  if (!Number.isFinite(value)) throw new Error('Nominal tidak valid.');
  const rounded = Math.round(value);
  if (rounded <= 0) throw new Error('Nominal harus lebih dari nol.');
  return rounded;
}

function cleanNote(value: string | null | undefined, maxLength = 300): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLength) : null;
}

function cleanDate(value: string): string {
  if (!isValidDateKey(value)) throw new Error('Tanggal tidak valid.');
  return value;
}

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

function makeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

async function enqueue(item: Omit<SharedOutboxItem, 'id' | 'created_at'>): Promise<void> {
  await db.sharedOutbox.add({ ...item, created_at: isoNow() });
}

export async function getOutboxCount(): Promise<number> {
  return db.sharedOutbox.count();
}

async function cacheSpace(space: SharedSpace): Promise<void> {
  await db.sharedSpaces.put(space);
}
async function cacheMember(member: SharedMember): Promise<void> {
  await db.sharedMembers.put(member);
}
async function cacheGoal(goal: SharedGoal): Promise<void> {
  await db.sharedGoals.put(goal);
}
async function cacheDeposit(deposit: SharedDeposit): Promise<void> {
  const existing = await db.sharedDeposits.get(deposit.id);
  // Saat pull dari Supabase, field lokal ini tidak ada → pertahankan tautan transaksi pribadi.
  const local_transaction_id =
    deposit.local_transaction_id === undefined
      ? existing?.local_transaction_id ?? null
      : deposit.local_transaction_id;
  await db.sharedDeposits.put({ ...deposit, local_transaction_id });
}

const SHARED_CATEGORY_NAME = 'Tabungan Bersama';

async function ensureSharedCategory(): Promise<number> {
  const rows = await db.categories.where('name').equals(SHARED_CATEGORY_NAME).toArray();
  const found = rows.find((row) => row.type === 'expense');
  if (found?.id !== undefined) return found.id;
  return db.categories.add({
    name: SHARED_CATEGORY_NAME,
    type: 'expense',
    color: '#ffc2e2',
    is_default: 1,
    created_at: isoNow(),
  });
}

/** Field lokal tidak boleh ikut naik ke Supabase. */
function toSyncDepositPayload(deposit: SharedDeposit): Record<string, unknown> {
  const { local_transaction_id: _local, ...rest } = deposit;
  return rest as unknown as Record<string, unknown>;
}
async function cacheAudit(audit: SharedAudit): Promise<void> {
  await db.sharedAudit.put(audit);
}

export async function createSharedSpace(input: {
  spaceName: string;
  memberName: string;
}): Promise<SharedConfig> {
  const spaceName = cleanName(input.spaceName, 60);
  const memberName = cleanName(input.memberName, 40);
  const now = isoNow();
  const space: SharedSpace = { id: makeId(), code: makeCode(), name: spaceName, created_at: now };
  const member: SharedMember = {
    id: makeId(),
    space_id: space.id,
    name: memberName,
    role: 'owner',
    created_at: now,
  };

  if (PREVIEW) {
    await cacheSpace(space);
    await cacheMember(member);
    await seedPreviewContent(space, member);
    const previewConfig: SharedConfig = {
      spaceId: space.id,
      spaceCode: space.code,
      spaceName: space.name,
      memberId: member.id,
      memberName: member.name,
    };
    setSharedConfig(previewConfig);
    return previewConfig;
  }

  const supabase = getSupabase(space.code);
  const { error: spaceError } = await supabase.from('shared_spaces').insert(space);
  if (spaceError) throw new Error(`Gagal membuat ruang: ${spaceError.message}`);
  const { error: memberError } = await supabase.from('shared_members').insert(member);
  if (memberError) throw new Error(`Gagal menyimpan anggota: ${memberError.message}`);

  await cacheSpace(space);
  await cacheMember(member);
  const config: SharedConfig = {
    spaceId: space.id,
    spaceCode: space.code,
    spaceName: space.name,
    memberId: member.id,
    memberName: member.name,
  };
  setSharedConfig(config);
  return config;
}

/** Contoh isi ruang untuk mode pratinjau lokal (tanpa Supabase). */
async function seedPreviewContent(space: SharedSpace, owner: SharedMember): Promise<void> {
  const now = isoNow();
  const partner: SharedMember = {
    id: makeId(),
    space_id: space.id,
    name: 'Pasangan (contoh)',
    role: 'member',
    created_at: now,
  };
  const monday = startOfWeekKey(toDateKey());
  const goal: SharedGoal = {
    id: makeId(),
    space_id: space.id,
    name: 'Jalan-jalan bareng',
    target_amount: 1500000,
    note: 'Data contoh mode pratinjau — hanya tersimpan di HP ini.',
    cadence: 'weekly',
    created_by: owner.id,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  const specs = [
    { member: owner, amount: 200000, date: addDays(monday, -7), summary: 'menambahkan Rp 200.000 untuk "jalan-jalan bareng"' },
    { member: partner, amount: 150000, date: addDays(monday, -6), summary: 'menambahkan Rp 150.000 untuk "jalan-jalan bareng"' },
    { member: owner, amount: 150000, date: monday, summary: 'menambahkan Rp 150.000 untuk "jalan-jalan bareng"' },
    { member: partner, amount: 100000, date: addDays(monday, 1), summary: 'menambahkan Rp 100.000 untuk "jalan-jalan bareng"' },
  ];
  const audits: SharedAudit[] = [
    {
      id: makeId(),
      space_id: space.id,
      goal_id: goal.id,
      member_id: owner.id,
      action: 'create',
      entity: 'goal',
      entity_id: goal.id,
      summary: 'membuat target "jalan-jalan bareng" (Rp 1.500.000)',
      created_at: now,
    },
  ];
  await cacheMember(partner);
  await cacheGoal(goal);
  for (const spec of specs) {
    const created = spec.date <= toDateKey() ? `${spec.date}T10:00:00.000Z` : now;
    const deposit: SharedDeposit = {
      id: makeId(),
      space_id: space.id,
      goal_id: goal.id,
      member_id: spec.member.id,
      amount: spec.amount,
      date: spec.date,
      note: null,
      created_at: created,
      updated_at: created,
      deleted_at: null,
    };
    await cacheDeposit(deposit);
    audits.push({
      id: makeId(),
      space_id: space.id,
      goal_id: goal.id,
      member_id: spec.member.id,
      action: 'create',
      entity: 'deposit',
      entity_id: deposit.id,
      summary: spec.summary,
      created_at: created,
    });
  }
  for (const audit of audits.reverse()) await cacheAudit(audit);
}

export async function joinSharedSpace(input: {
  code: string;
  memberName: string;
}): Promise<SharedConfig> {
  const code = input.code.trim().toUpperCase();
  const memberName = cleanName(input.memberName, 40);
  if (!code) throw new Error('Kode ruang tidak boleh kosong.');

  if (PREVIEW) {
    let space = await db.sharedSpaces.where('code').equals(code).first();
    let owner: SharedMember | undefined;
    if (!space) {
      // Setelah "Keluar" cache dibersihkan; di pratinjau cukup buat ruang lokal dengan kode itu.
      const now = isoNow();
      space = { id: makeId(), code, name: 'Ruang Bersama (pratinjau)', created_at: now };
      owner = { id: makeId(), space_id: space.id, name: 'Pasangan (contoh)', role: 'owner', created_at: now };
      await cacheSpace(space);
      await cacheMember(owner);
      await seedPreviewContent(space, owner);
    } else {
      owner = (await db.sharedMembers.where('space_id').equals(space.id).toArray())[0];
    }
    const member: SharedMember = {
      id: makeId(),
      space_id: space.id,
      name: memberName,
      role: 'member',
      created_at: isoNow(),
    };
    await cacheMember(member);
    if (!owner) await seedPreviewContent(space, member);
    const previewConfig: SharedConfig = {
      spaceId: space.id,
      spaceCode: space.code,
      spaceName: space.name,
      memberId: member.id,
      memberName: member.name,
    };
    setSharedConfig(previewConfig);
    return previewConfig;
  }

  const supabase = getSupabase(code);

  const { data: space, error } = await supabase
    .from('shared_spaces')
    .select('*')
    .eq('code', code)
    .maybeSingle();
  if (error) throw new Error(`Gagal mencari ruang: ${error.message}`);
  if (!space) throw new Error('Kode ruang tidak ditemukan. Cek lagi ya.');

  const member: SharedMember = {
    id: makeId(),
    space_id: (space as SharedSpace).id,
    name: memberName,
    role: 'member',
    created_at: isoNow(),
  };
  const { error: memberError } = await supabase.from('shared_members').insert(member);
  if (memberError) throw new Error(`Gagal bergabung: ${memberError.message}`);

  await cacheSpace(space as SharedSpace);
  await cacheMember(member);
  // cache existing members
  await pullSharedData((space as SharedSpace).id).catch(() => undefined);

  const config: SharedConfig = {
    spaceId: (space as SharedSpace).id,
    spaceCode: (space as SharedSpace).code,
    spaceName: (space as SharedSpace).name,
    memberId: member.id,
    memberName: member.name,
  };
  setSharedConfig(config);
  return config;
}

export async function leaveSharedSpace(): Promise<void> {
  clearSharedConfig();
  await db.transaction(
    'rw',
    [db.sharedSpaces, db.sharedMembers, db.sharedGoals, db.sharedDeposits, db.sharedAudit, db.sharedOutbox],
    async () => {
      await Promise.all([
        db.sharedSpaces.clear(),
        db.sharedMembers.clear(),
        db.sharedGoals.clear(),
        db.sharedDeposits.clear(),
        db.sharedAudit.clear(),
        db.sharedOutbox.clear(),
      ]);
    },
  );
}

export async function pullSharedData(spaceId: string): Promise<void> {
  if (PREVIEW) return;
  const supabase = getSupabase();
  const [spaces, members, goals, deposits, audits] = await Promise.all([
    supabase.from('shared_spaces').select('*').eq('id', spaceId),
    supabase.from('shared_members').select('*').eq('space_id', spaceId),
    supabase.from('shared_goals').select('*').eq('space_id', spaceId),
    supabase.from('shared_deposits').select('*').eq('space_id', spaceId),
    supabase.from('shared_audit').select('*').eq('space_id', spaceId).order('created_at', { ascending: false }).limit(200),
  ]);
  const err = spaces.error || members.error || goals.error || deposits.error || audits.error;
  if (err) throw new Error(`Gagal mengambil data bersama: ${err.message}`);

  await db.transaction(
    'rw',
    [db.sharedSpaces, db.sharedMembers, db.sharedGoals, db.sharedDeposits, db.sharedAudit],
    async () => {
      for (const row of (spaces.data ?? []) as SharedSpace[]) await cacheSpace(row);
      for (const row of (members.data ?? []) as SharedMember[]) await cacheMember(row);
      for (const row of (goals.data ?? []) as SharedGoal[]) await cacheGoal(row);
      for (const row of (deposits.data ?? []) as SharedDeposit[]) await cacheDeposit(row);
      for (const row of (audits.data ?? []) as SharedAudit[]) await cacheAudit(row);
    },
  );
}

export async function flushOutbox(): Promise<{ flushed: number; remaining: number }> {
  if (PREVIEW) {
    const flushed = await getOutboxCount();
    await db.sharedOutbox.clear();
    return { flushed, remaining: 0 };
  }
  const config = getSharedConfig();
  if (!config || !isSupabaseConfigured() || !navigator.onLine) {
    return { flushed: 0, remaining: await getOutboxCount() };
  }
  const supabase = getSupabase();
  const items = await db.sharedOutbox.orderBy('id').toArray();
  let flushed = 0;
  for (const item of items) {
    try {
      await applyOutboxItem(supabase, item);
      if (item.id !== undefined) await db.sharedOutbox.delete(item.id);
      flushed += 1;
    } catch {
      // stop on first failure to preserve order
      break;
    }
  }
  if (flushed > 0) {
    await notifySpace(config.spaceCode);
  }
  return { flushed, remaining: await getOutboxCount() };
}

async function applyOutboxItem(supabase: SupabaseClient, item: SharedOutboxItem): Promise<void> {
  const payload = JSON.parse(item.payload) as Record<string, unknown>;
  if (item.kind === 'goal_upsert') {
    const { error } = await supabase.from('shared_goals').upsert(payload, { onConflict: 'id' });
    if (error) throw error;
  } else if (item.kind === 'deposit_upsert') {
    const { error } = await supabase.from('shared_deposits').upsert(payload, { onConflict: 'id' });
    if (error) throw error;
  } else if (item.kind === 'deposit_delete') {
    const { error } = await supabase
      .from('shared_deposits')
      .update({ deleted_at: payload.deleted_at, updated_at: payload.updated_at })
      .eq('id', payload.id as string);
    if (error) throw error;
  } else if (item.kind === 'audit_insert') {
    const { error } = await supabase.from('shared_audit').upsert(payload, { onConflict: 'id' });
    if (error) throw error;
  }
}

async function syncOrQueue(
  kind: SharedOutboxItem['kind'],
  payload: Record<string, unknown>,
): Promise<void> {
  await enqueue({ kind, payload: JSON.stringify(payload) });
  await flushOutbox().catch(() => undefined);
}

export async function listSharedMembers(spaceId: string): Promise<SharedMember[]> {
  return db.sharedMembers.where('space_id').equals(spaceId).toArray();
}

export async function listSharedAudits(spaceId: string, limit = 50): Promise<SharedAudit[]> {
  const rows = await db.sharedAudit.where('space_id').equals(spaceId).toArray();
  return rows.sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
}

export async function createSharedGoal(input: {
  name: string;
  target_amount: number;
  note: string | null;
}): Promise<string> {
  const config = getSharedConfig();
  if (!config) throw new Error('Ruang bersama belum diatur.');
  const now = isoNow();
  const goal: SharedGoal = {
    id: makeId(),
    space_id: config.spaceId,
    name: cleanName(input.name, 120),
    target_amount: cleanAmount(input.target_amount),
    note: cleanNote(input.note, 500),
    cadence: 'weekly',
    created_by: config.memberId,
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  await cacheGoal(goal);
  await syncOrQueue('goal_upsert', goal as unknown as Record<string, unknown>);
  await addAudit({
    space_id: config.spaceId,
    goal_id: goal.id,
    member_id: config.memberId,
    action: 'create',
    entity: 'goal',
    entity_id: goal.id,
    summary: `membuat target "${goal.name}" (${formatRpPlain(goal.target_amount)})`,
  });
  return goal.id;
}

export async function updateSharedGoal(
  goalId: string,
  input: { name: string; target_amount: number; note: string | null },
): Promise<void> {
  const config = getSharedConfig();
  if (!config) throw new Error('Ruang bersama belum diatur.');
  const existing = await db.sharedGoals.get(goalId);
  if (!existing) throw new Error('Target tidak ditemukan.');
  const next: SharedGoal = {
    ...existing,
    name: cleanName(input.name, 120),
    target_amount: cleanAmount(input.target_amount),
    note: cleanNote(input.note, 500),
    updated_at: isoNow(),
  };
  await cacheGoal(next);
  await syncOrQueue('goal_upsert', next as unknown as Record<string, unknown>);
  await addAudit({
    space_id: config.spaceId,
    goal_id: next.id,
    member_id: config.memberId,
    action: 'update',
    entity: 'goal',
    entity_id: next.id,
    summary: `mengubah target "${next.name}"`,
  });
}

export async function deleteSharedGoal(goalId: string): Promise<void> {
  const config = getSharedConfig();
  if (!config) throw new Error('Ruang bersama belum diatur.');
  const existing = await db.sharedGoals.get(goalId);
  if (!existing) return;
  const next: SharedGoal = { ...existing, deleted_at: isoNow(), updated_at: isoNow() };
  await cacheGoal(next);
  await syncOrQueue('goal_upsert', next as unknown as Record<string, unknown>);
  await addAudit({
    space_id: config.spaceId,
    goal_id: next.id,
    member_id: config.memberId,
    action: 'delete',
    entity: 'goal',
    entity_id: next.id,
    summary: `menghapus target "${existing.name}"`,
  });
}

export async function addSharedDeposit(input: {
  goal_id: string;
  amount: number;
  date: string;
  note: string | null;
}): Promise<string> {
  const config = getSharedConfig();
  if (!config) throw new Error('Ruang bersama belum diatur.');
  const goal = await db.sharedGoals.get(input.goal_id);
  if (!goal || goal.deleted_at) throw new Error('Target tidak ditemukan.');
  const now = isoNow();
  const deposit: SharedDeposit = {
    id: makeId(),
    space_id: config.spaceId,
    goal_id: input.goal_id,
    member_id: config.memberId,
    amount: cleanAmount(input.amount),
    date: cleanDate(input.date),
    note: cleanNote(input.note, 300),
    created_at: now,
    updated_at: now,
    deleted_at: null,
  };
  // Setoran sendiri otomatis memotong saldo pribadi lewat kategori "Tabungan Bersama".
  // Di mode pratinjau, data pribadi sengaja tidak diubah.
  if (!PREVIEW) {
    const categoryId = await ensureSharedCategory();
    const transactionId = await createTransaction(db, {
      type: 'expense',
      amount: deposit.amount,
      category_id: categoryId,
      date: deposit.date,
      note: `Setoran bersama — ${goal.name}`,
    });
    await cacheDeposit({ ...deposit, local_transaction_id: transactionId });
  } else {
    await cacheDeposit(deposit);
  }
  await syncOrQueue('deposit_upsert', toSyncDepositPayload(deposit));
  await addAudit({
    space_id: config.spaceId,
    goal_id: goal.id,
    member_id: config.memberId,
    action: 'create',
    entity: 'deposit',
    entity_id: deposit.id,
    summary: `menambahkan ${formatRpPlain(deposit.amount)} untuk "${goal.name}"`,
  });
  return deposit.id;
}

export async function deleteSharedDeposit(depositId: string): Promise<void> {
  const config = getSharedConfig();
  if (!config) throw new Error('Ruang bersama belum diatur.');
  const existing = await db.sharedDeposits.get(depositId);
  if (!existing) return;
  const next: SharedDeposit = { ...existing, deleted_at: isoNow(), updated_at: isoNow(), local_transaction_id: null };
  if (existing.local_transaction_id != null) {
    await deleteTransaction(db, existing.local_transaction_id);
  }
  await cacheDeposit(next);
  await syncOrQueue('deposit_upsert', toSyncDepositPayload(next));
  const goal = await db.sharedGoals.get(existing.goal_id);
  await addAudit({
    space_id: config.spaceId,
    goal_id: existing.goal_id,
    member_id: config.memberId,
    action: 'delete',
    entity: 'deposit',
    entity_id: existing.id,
    summary: `menghapus ${formatRpPlain(existing.amount)}${goal ? ` dari "${goal.name}"` : ''}`,
  });
}

async function addAudit(input: Omit<SharedAudit, 'id' | 'created_at'>): Promise<void> {
  const audit: SharedAudit = { ...input, id: makeId(), created_at: isoNow() };
  await cacheAudit(audit);
  await syncOrQueue('audit_insert', audit as unknown as Record<string, unknown>);
}

function formatRpPlain(amount: number): string {
  return `Rp ${Math.round(amount).toLocaleString('id-ID')}`;
}

/** Merapikan teks audit lama agar ringkas & diawali huruf kecil. */
const LEGACY_AUDIT_PREFIXES: Array<[RegExp, string]> = [
  [/^Menambah setoran\s+/i, 'menambahkan '],
  [/^Menghapus setoran\s+/i, 'menghapus '],
  [/^Membuat target\s+/i, 'membuat target '],
  [/^Mengubah target\s+/i, 'mengubah target '],
  [/^Menghapus target\s+/i, 'menghapus target '],
];

/** Kalimat riwayat mengikuti sudut pandang HP yang sedang membuka. */
export function formatAuditLine(audit: SharedAudit, myMemberId: string): string {
  const actor = audit.member_id === myMemberId ? 'Anda' : 'Pasangan Anda';
  let summary = audit.summary.trim();
  for (const [pattern, replacement] of LEGACY_AUDIT_PREFIXES) {
    if (pattern.test(summary)) {
      summary = summary.replace(pattern, replacement);
      break;
    }
  }
  if (summary && /^[A-Z]/.test(summary)) {
    summary = summary[0].toLowerCase() + summary.slice(1);
  }
  return `${actor} ${summary}`;
}

export function formatAuditTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('id-ID', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function startOfWeekKey(dateKey: string): string {
  // week starts Monday
  const d = new Date(`${dateKey}T00:00:00`);
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return toDateKey(d);
}

function addDays(dateKey: string, days: number): string {
  const d = new Date(`${dateKey}T00:00:00`);
  d.setDate(d.getDate() + days);
  return toDateKey(d);
}

export function computeWeeklyStreak(
  deposits: SharedDeposit[],
  memberIds: string[],
  nowKey = toDateKey(),
): number {
  if (memberIds.length < 2) return 0;
  const active = deposits.filter((d) => !d.deleted_at);
  if (active.length === 0) return 0;
  // map weekStart -> set(memberId)
  const byWeek = new Map<string, Set<string>>();
  for (const dep of active) {
    const wk = startOfWeekKey(dep.date);
    const set = byWeek.get(wk) ?? new Set<string>();
    set.add(dep.member_id);
    byWeek.set(wk, set);
  }
  const required = new Set(memberIds);
  const hasAll = (wk: string) => {
    const set = byWeek.get(wk);
    if (!set) return false;
    for (const id of required) if (!set.has(id)) return false;
    return true;
  };

  let cursor = startOfWeekKey(nowKey);
  // if current week not complete, allow streak from previous week
  if (!hasAll(cursor)) {
    const prev = addDays(cursor, -7);
    if (!hasAll(prev)) return 0;
    cursor = prev;
  }
  let streak = 0;
  while (hasAll(cursor)) {
    streak += 1;
    cursor = addDays(cursor, -7);
  }
  return streak;
}

export function estimateGoalCompletion(
  target: number,
  saved: number,
  deposits: SharedDeposit[],
  nowKey = toDateKey(),
): { estimatedDate: string | null; estimatedLabel: string } {
  const remaining = Math.max(0, target - saved);
  if (remaining === 0) return { estimatedDate: null, estimatedLabel: 'Target sudah tercapai.' };

  const active = deposits.filter((d) => !d.deleted_at).sort((a, b) => a.date.localeCompare(b.date));
  if (active.length === 0) {
    return { estimatedDate: null, estimatedLabel: 'Belum bisa diperkirakan. Mulai catat setoran dulu.' };
  }

  const firstDate = active[0].date;
  const start = new Date(`${firstDate}T00:00:00`);
  const end = new Date(`${nowKey}T00:00:00`);
  const days = Math.max(7, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);
  const weeks = Math.max(1, days / 7);
  const perWeek = saved / weeks;
  if (perWeek <= 0) {
    return { estimatedDate: null, estimatedLabel: 'Belum bisa diperkirakan.' };
  }
  const weeksNeeded = Math.ceil(remaining / perWeek);
  const est = new Date(`${nowKey}T00:00:00`);
  est.setDate(est.getDate() + weeksNeeded * 7);
  const estimatedDate = toDateKey(est);
  const label = est.toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  return {
    estimatedDate,
    estimatedLabel: `Perkiraan tercapai sekitar ${label} (${weeksNeeded} minggu lagi).`,
  };
}

export async function listSharedGoalViews(spaceId: string, myMemberId: string): Promise<SharedGoalView[]> {
  const [goals, deposits, members] = await Promise.all([
    db.sharedGoals.where('space_id').equals(spaceId).toArray(),
    db.sharedDeposits.where('space_id').equals(spaceId).toArray(),
    db.sharedMembers.where('space_id').equals(spaceId).toArray(),
  ]);
  const memberMap = new Map(members.map((m) => [m.id, m.name]));
  const memberIds = members.map((m) => m.id);

  return goals
    .filter((g) => !g.deleted_at)
    .map((goal) => {
      const goalDeposits = deposits
        .filter((d) => d.goal_id === goal.id && !d.deleted_at)
        .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))
        .map((d) => ({ ...d, member_name: memberMap.get(d.member_id) ?? 'Anggota' }));
      const saved = goalDeposits.reduce((sum, d) => sum + d.amount, 0);
      const mySaved = goalDeposits.filter((d) => d.member_id === myMemberId).reduce((s, d) => s + d.amount, 0);
      const partnerSaved = saved - mySaved;
      const streak = computeWeeklyStreak(goalDeposits, memberIds);
      const est = estimateGoalCompletion(goal.target_amount, saved, goalDeposits);
      return {
        ...goal,
        saved,
        remaining: Math.max(0, goal.target_amount - saved),
        percent: goal.target_amount > 0 ? Math.min(100, (saved / goal.target_amount) * 100) : 0,
        mySaved,
        partnerSaved,
        deposits: goalDeposits,
        streak,
        estimatedDate: est.estimatedDate,
        estimatedLabel: est.estimatedLabel,
      };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function notifySpace(spaceCode: string): Promise<void> {
  if (PREVIEW || !isSupabaseConfigured()) return;
  const supabase = getSupabase(spaceCode);
  const channel = supabase.channel(`cuanku-space-${spaceCode}`, { config: { private: false } });
  await channel.send({ type: 'broadcast', event: 'refresh', payload: { at: isoNow() } });
  await supabase.removeChannel(channel);
}

export function subscribeSharedSpace(
  spaceId: string,
  spaceCode: string,
  onChange: () => void,
): () => void {
  if (PREVIEW || !isSupabaseConfigured()) return () => undefined;
  const supabase = getSupabase(spaceCode);
  const channel = supabase
    .channel(`cuanku-space-${spaceCode}`, { config: { private: false } })
    .on('broadcast', { event: 'refresh' }, () => {
      void pullSharedData(spaceId).then(onChange).catch(() => undefined);
    })
    .subscribe();

  // Fallback periodik kalau event broadcast terlewat (misalnya HP sempat sleep).
  const interval = window.setInterval(() => {
    if (!navigator.onLine) return;
    void pullSharedData(spaceId).then(onChange).catch(() => undefined);
  }, 20000);

  return () => {
    window.clearInterval(interval);
    void supabase.removeChannel(channel);
  };
}
