import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Copy, Link2, LogOut, Plus, RefreshCw, Trash2, Users, Wifi, WifiOff } from 'lucide-react';
import { useLiveQuery } from '../hooks/useLiveQuery';
import { useFeedback } from '../context/Feedback';
import type { SharedConfig, SharedGoalView } from '../db/types';
import {
  addSharedDeposit,
  createSharedGoal,
  createSharedSpace,
  deleteSharedDeposit,
  deleteSharedGoal,
  flushOutbox,
  formatAuditLine,
  formatAuditTime,
  getOutboxCount,
  getSharedConfig,
  isPreviewMode,
  isSupabaseConfigured,
  joinSharedSpace,
  leaveSharedSpace,
  listSharedAudits,
  listSharedGoalViews,
  listSharedMembers,
  pullSharedData,
  subscribeSharedSpace,
} from '../lib/shared';
import { dateLabel, toDateKey } from '../lib/dates';
import { formatRupiah } from '../lib/money';
import { Button, IconButton } from '../components/ui/Button';
import { Card, Chip } from '../components/ui/Card';
import { Field, MoneyInput } from '../components/ui/Field';
import { Modal } from '../components/ui/Modal';
import { ProgressBar } from '../components/ProgressBar';
import { EmptyState, ErrorState, InlineEmpty, LoadingState } from '../components/States';

type GoalForm = { mode: 'create' } | { mode: 'deposit'; goal: SharedGoalView } | null;

export function BersamaPage() {
  const { confirm, toast } = useFeedback();
  const [config, setConfig] = useState<SharedConfig | null>(() => getSharedConfig());
  const [online, setOnline] = useState<boolean>(typeof navigator === 'undefined' ? true : navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [setupMode, setSetupMode] = useState<'create' | 'join'>('create');
  const [spaceName, setSpaceName] = useState('Tabungan Bersama');
  const [memberName, setMemberName] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [goalForm, setGoalForm] = useState<GoalForm>(null);
  const [goalName, setGoalName] = useState('');
  const [goalTarget, setGoalTarget] = useState('');
  const [goalNote, setGoalNote] = useState('');
  const [depositAmount, setDepositAmount] = useState('');
  const [depositDate, setDepositDate] = useState(toDateKey());
  const [depositNote, setDepositNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  const configured = isSupabaseConfigured();
  const preview = isPreviewMode();

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  useEffect(() => {
    if (!config || !configured) return;
    let active = true;
    const run = async () => {
      setSyncing(true);
      try {
        await flushOutbox();
        await pullSharedData(config.spaceId);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : 'Gagal sinkron.');
      } finally {
        if (active) setSyncing(false);
      }
    };
    void run();
    const unsub = subscribeSharedSpace(config.spaceId, config.spaceCode, () => {
      void flushOutbox().finally(() => undefined);
    });
    const onOnline = () => void run();
    window.addEventListener('online', onOnline);
    return () => {
      active = false;
      unsub();
      window.removeEventListener('online', onOnline);
    };
  }, [config, configured]);

  const membersQuery = useLiveQuery(async () => (config ? listSharedMembers(config.spaceId) : []), [config?.spaceId], []);
  const goalsQuery = useLiveQuery(async () => (config ? listSharedGoalViews(config.spaceId, config.memberId) : []), [config?.spaceId, config?.memberId], []);
  const auditsQuery = useLiveQuery(async () => (config ? listSharedAudits(config.spaceId, 30) : []), [config?.spaceId], []);
  const outboxQuery = useLiveQuery(async () => getOutboxCount(), [], 0);

  const goals = goalsQuery.data;
  const members = membersQuery.data;
  const audits = auditsQuery.data;
  const outboxCount = outboxQuery.data;

  const totalSaved = useMemo(() => goals.reduce((s, g) => s + g.saved, 0), [goals]);
  const totalTarget = useMemo(() => goals.reduce((s, g) => s + g.target_amount, 0), [goals]);

  const handleCreateSpace = async () => {
    setError(null);
    try {
      const next = await createSharedSpace({ spaceName, memberName });
      setConfig(next);
      toast('Ruang bersama dibuat. Bagikan kode ke pasanganmu.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Gagal membuat ruang.');
    }
  };

  const handleJoinSpace = async () => {
    setError(null);
    try {
      const next = await joinSharedSpace({ code: joinCode, memberName });
      setConfig(next);
      toast('Berhasil bergabung ke ruang bersama.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Gagal bergabung.');
    }
  };

  const handleLeave = async () => {
    const ok = await confirm({
      title: 'Keluar dari ruang bersama?',
      message: 'Data cache lokal ruang ini akan dihapus dari perangkat ini. Data di Supabase tetap aman.',
      confirmLabel: 'Keluar',
      danger: true,
    });
    if (!ok) return;
    await leaveSharedSpace();
    setConfig(null);
    toast('Kamu keluar dari ruang bersama.');
  };

  const handleManualSync = async () => {
    if (!config) return;
    if (preview) {
      toast('Mode pratinjau: data tersimpan lokal di HP ini.');
      return;
    }
    setSyncing(true);
    setError(null);
    try {
      await flushOutbox();
      await pullSharedData(config.spaceId);
      toast('Data bersama sudah disinkronkan.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Gagal sinkron.');
    } finally {
      setSyncing(false);
    }
  };

  const handleCreateGoal = async () => {
    setError(null);
    try {
      const amount = Number(goalTarget.replace(/[^0-9]/g, ''));
      await createSharedGoal({ name: goalName, target_amount: amount, note: goalNote || null });
      setGoalForm(null);
      setGoalName('');
      setGoalTarget('');
      setGoalNote('');
      toast('Target tabungan bersama dibuat.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Gagal membuat target.');
    }
  };

  const handleAddDeposit = async () => {
    if (!goalForm || goalForm.mode !== 'deposit') return;
    setError(null);
    try {
      const amount = Number(depositAmount.replace(/[^0-9]/g, ''));
      await addSharedDeposit({
        goal_id: goalForm.goal.id,
        amount,
        date: depositDate,
        note: depositNote || null,
      });
      setGoalForm(null);
      setDepositAmount('');
      setDepositNote('');
      setDepositDate(toDateKey());
      toast('Setoran dicatat.');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Gagal mencatat setoran.');
    }
  };

  const handleDeleteDeposit = async (id: string) => {
    const ok = await confirm({
      title: 'Hapus setoran ini?',
      message: 'Riwayat tetap mencatat bahwa setoran ini dihapus.',
      confirmLabel: 'Hapus setoran',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteSharedDeposit(id);
      toast('Setoran dihapus.');
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'Gagal menghapus setoran.', 'error');
    }
  };

  const handleDeleteGoal = async (goal: SharedGoalView) => {
    const ok = await confirm({
      title: `Hapus target "${goal.name}"?`,
      message: 'Target akan dihapus dari ruang bersama (riwayat audit tetap ada).',
      confirmLabel: 'Hapus target',
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteSharedGoal(goal.id);
      toast('Target dihapus.');
    } catch (caught) {
      toast(caught instanceof Error ? caught.message : 'Gagal menghapus target.', 'error');
    }
  };

  const copyCode = async () => {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(config.spaceCode);
      toast('Kode ruang disalin.');
    } catch {
      toast('Gagal menyalin kode.', 'error');
    }
  };

  if (!configured) {
    return (
      <div className="stack">
        <header className="page-head">
          <div>
            <span className="eyebrow"><Users aria-hidden="true" /> Tabungan bersama</span>
            <h1 className="page-title">Bersama</h1>
            <p className="page-subtitle">Nabung bareng pacar, sinkron real-time saat online.</p>
          </div>
        </header>
        <Card>
          <EmptyState
            title="Supabase belum dikonfigurasi"
            message="Untuk fitur Tabungan Bersama, isi VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY di file .env, lalu jalankan ulang aplikasi. Lihat README bagian Supabase untuk langkahnya."
          />
        </Card>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="stack">
        <header className="page-head">
          <div>
            <span className="eyebrow"><Users aria-hidden="true" /> Tabungan bersama</span>
            <h1 className="page-title">Bersama</h1>
            <p className="page-subtitle">Buat ruang bersama atau gabung pakai kode undangan.</p>
          </div>
        </header>

        {preview ? (
          <div className="error-box" role="status">
            <span aria-hidden="true">👀</span>
            <div>
              <strong>Mode pratinjau lokal</strong>
              <p className="tiny muted" style={{ marginTop: 4 }}>
                Ruang, target, dan setoran contoh hanya tersimpan di HP ini (belum tersinkron ke HP lain).
                Ini untuk cek tampilan & alur sebelum Supabase dipasang.
              </p>
            </div>
          </div>
        ) : null}

        <Card className="stack">
          <div className="row row--wrap" style={{ gap: 8 }}>
            <Button variant={setupMode === 'create' ? 'primary' : 'paper'} onClick={() => setSetupMode('create')}>Buat ruang</Button>
            <Button variant={setupMode === 'join' ? 'primary' : 'paper'} onClick={() => setSetupMode('join')}>Gabung pakai kode</Button>
          </div>

          {error ? <ErrorState message={error} /> : null}

          <Field label="Nama kamu">
            <input className="input" value={memberName} onChange={(e) => setMemberName(e.target.value)} placeholder="Contoh: Aku" maxLength={40} />
          </Field>

          {setupMode === 'create' ? (
            <>
              <Field label="Nama ruang">
                <input className="input" value={spaceName} onChange={(e) => setSpaceName(e.target.value)} placeholder="Contoh: Tabungan Kita" maxLength={60} />
              </Field>
              <Button variant="primary" icon={<Users />} onClick={() => void handleCreateSpace()}>Buat ruang bersama</Button>
            </>
          ) : (
            <>
              <Field label="Kode ruang">
                <input className="input" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} placeholder="Contoh: A7K2Q9" maxLength={12} />
              </Field>
              <Button variant="primary" icon={<Link2 />} onClick={() => void handleJoinSpace()}>Gabung ruang</Button>
            </>
          )}
        </Card>
      </div>
    );
  }

  return (
    <div className="stack">
      <header className="page-head">
        <div>
          <span className="eyebrow"><Users aria-hidden="true" /> Tabungan bersama</span>
          <h1 className="page-title">{config.spaceName}</h1>
          <p className="page-subtitle">Ruang: <strong>{config.spaceCode}</strong> • Kamu: <strong>{config.memberName}</strong></p>
        </div>
        <div className="row row--wrap" style={{ gap: 8 }}>
          <Button size="sm" icon={<RefreshCw />} onClick={() => void handleManualSync()} disabled={syncing}>{syncing ? 'Sinkron...' : 'Sinkron'}</Button>
          <Button size="sm" icon={<Copy />} onClick={() => void copyCode()}>Salin kode</Button>
          <Button size="sm" variant="pink" icon={<LogOut />} onClick={() => void handleLeave()}>Keluar</Button>
        </div>
      </header>

      {error ? <ErrorState message={error} /> : null}

      <Card className="savings-summary">
        <div>
          <span className="eyebrow">{online ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" />} Status</span>
          <p className="hero__balance" style={{ marginTop: 6 }}>{formatRupiah(totalSaved)}</p>
          <p className="small muted">Total terkumpul dari target {formatRupiah(totalTarget)}.</p>
          <div className="row row--wrap" style={{ marginTop: 10 }}>
            <Chip tone={online ? 'lime' : 'yellow'}>{online ? 'Online' : 'Offline'}</Chip>
            <Chip tone={preview ? 'toska' : outboxCount > 0 ? 'yellow' : 'paper'}>
              {preview ? 'Pratinjau lokal' : outboxCount > 0 ? `${outboxCount} menunggu sinkron` : 'Tersinkron'}
            </Chip>
            <Chip tone="paper">{members.length} anggota</Chip>
          </div>
          <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setGoalForm({ mode: 'create' })} style={{ marginTop: 12 }}>
            Tambah target bersama
          </Button>
        </div>
        <div className="savings-summary__target">
          <span>Anggota ruang</span>
          <strong>{members.map((m) => m.name).join(' & ') || '-'}</strong>
          <p className="tiny muted">Streak mingguan lanjut kalau dua-duanya nyetor minimal 1x per minggu.</p>
        </div>
      </Card>

      {goalsQuery.error ? <ErrorState message={goalsQuery.error} /> : null}

      {goalsQuery.loading ? (
        <Card><LoadingState label="Memuat tabungan bersama..." /></Card>
      ) : goals.length === 0 ? (
        <EmptyState
          title="Belum ada target bersama"
          message="Buat target nabung bareng, lalu catat setoran masing-masing. Saat online data otomatis sinkron."
          actionLabel="Buat target pertama"
          onAction={() => setGoalForm({ mode: 'create' })}
        />
      ) : (
        <div className="savings-grid">
          {goals.map((goal) => (
            <article className="savings-card" key={goal.id}>
              <div className="savings-card__head">
                <div className="savings-card__title">
                  <span className="savings-card__icon" aria-hidden="true"><Users /></span>
                  <h3>{goal.name}</h3>
                </div>
              </div>

              <div className={`streak-box ${goal.streak > 0 ? 'streak-box--active' : ''}`}>
                <span className="streak-box__flame" aria-hidden="true">🔥</span>
                <div className="streak-box__body">
                  <span className="streak-box__label">Streak mingguan</span>
                  <strong className="streak-box__value">
                    {goal.streak} <span>minggu</span>
                  </strong>
                  <span className="streak-box__hint">
                    {goal.streak > 0
                      ? 'Kalian berdua nyetor tiap minggu — lanjutkan!'
                      : 'Nyetor berdua dalam seminggu untuk mulai streak.'}
                  </span>
                </div>
              </div>

              <div className="savings-card__numbers">
                <div><span>Terkumpul</span><strong>{formatRupiah(goal.saved)}</strong></div>
                <div><span>Target</span><strong>{formatRupiah(goal.target_amount)}</strong></div>
              </div>

              <ProgressBar percent={goal.percent} done={goal.saved >= goal.target_amount} label={`Kemajuan ${goal.name}`} />
              <div className="progress__meta">
                <span>{Math.round(goal.percent)}%</span>
                <span>{goal.saved >= goal.target_amount ? 'Target tercapai 🎉' : `Sisa ${formatRupiah(goal.remaining)}`}</span>
              </div>

              <p className="tiny muted" style={{ marginTop: 8 }}>
                Kamu: <strong>{formatRupiah(goal.mySaved)}</strong> • Pasangan: <strong>{formatRupiah(goal.partnerSaved)}</strong>
              </p>
              <p className="tiny muted">{goal.estimatedLabel}</p>
              {goal.note ? <p className="tiny muted savings-card__note">{goal.note}</p> : null}

              <div className="savings-card__actions">
                <Button size="sm" variant="mint" icon={<Plus />} onClick={() => { setGoalForm({ mode: 'deposit', goal }); setDepositDate(toDateKey()); }}>Catat setoran</Button>
                <IconButton label={`Hapus ${goal.name}`} size="sm" variant="pink" onClick={() => void handleDeleteGoal(goal)}><Trash2 /></IconButton>
              </div>

              <div className="deposit-history" style={{ marginTop: 10 }}>
                {goal.deposits.length === 0 ? (
                  <InlineEmpty>Belum ada setoran.</InlineEmpty>
                ) : (
                  goal.deposits.slice(0, 6).map((dep) => (
                    <div
                      className={`deposit-history__row ${dep.member_id === config.memberId ? 'deposit-history__row--mine' : 'deposit-history__row--partner'}`}
                      key={dep.id}
                    >
                      <div className="deposit-history__info">
                        <strong>{formatRupiah(dep.amount)}</strong>
                        <span className="tiny muted">
                          <CalendarDays size={12} aria-hidden="true" /> {dateLabel(dep.date)} •{' '}
                          {dep.member_id === config.memberId ? 'Anda' : 'Pasangan Anda'}
                          {dep.note ? ` • ${dep.note}` : ''}
                        </span>
                      </div>
                      <IconButton label="Hapus setoran" size="sm" variant="pink" onClick={() => void handleDeleteDeposit(dep.id)}>
                        <Trash2 />
                      </IconButton>
                    </div>
                  ))
                )}
              </div>
            </article>
          ))}
        </div>
      )}

      <Card>
        <div className="wishlist-section-head">
          <h2>Riwayat transparan</h2>
          <span className="small muted">{audits.length} aktivitas</span>
        </div>
        {audits.length === 0 ? (
          <InlineEmpty>Belum ada aktivitas.</InlineEmpty>
        ) : (
          <div className="deposit-history">
            {audits.map((a) => (
              <div
                className={`deposit-history__row ${a.member_id === config.memberId ? 'deposit-history__row--mine' : 'deposit-history__row--partner'}`}
                key={a.id}
              >
                <div className="deposit-history__info">
                  <strong>{formatAuditLine(a, config.memberId)}</strong>
                  <span className="tiny muted">{formatAuditTime(a.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal
        open={goalForm?.mode === 'create'}
        onClose={() => setGoalForm(null)}
        title="Target tabungan bersama"
        subtitle="Buat target baru untuk ditabung bareng."
        footer={<Button variant="primary" block onClick={() => void handleCreateGoal()}>Simpan target</Button>}
      >
        <div className="stack">
          <Field label="Nama target">
            <input className="input" value={goalName} onChange={(e) => setGoalName(e.target.value)} placeholder="Contoh: Jalan-jalan" maxLength={120} />
          </Field>
          <Field label="Target nominal (Rp)">
            <MoneyInput value={goalTarget} onValueChange={setGoalTarget} placeholder="0" />
          </Field>
          <Field label="Catatan (opsional)">
            <input className="input" value={goalNote} onChange={(e) => setGoalNote(e.target.value)} placeholder="Contoh: akhir tahun" maxLength={500} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={goalForm?.mode === 'deposit'}
        onClose={() => setGoalForm(null)}
        title={goalForm?.mode === 'deposit' ? `Setoran — ${goalForm.goal.name}` : 'Setoran'}
        subtitle="Catat setoranmu. Pasangan akan melihatnya saat sinkron."
        footer={<Button variant="primary" block onClick={() => void handleAddDeposit()}>Simpan setoran</Button>}
      >
        <div className="stack">
          <Field label="Nominal setoran (Rp)">
            <MoneyInput value={depositAmount} onValueChange={setDepositAmount} placeholder="0" />
          </Field>
          <Field label="Tanggal">
            <input className="input" type="date" value={depositDate} onChange={(e) => setDepositDate(e.target.value)} />
          </Field>
          <Field label="Catatan (opsional)">
            <input className="input" value={depositNote} onChange={(e) => setDepositNote(e.target.value)} placeholder="Contoh: gajian" maxLength={300} />
          </Field>
          {!preview ? (
            <p className="tiny muted">
              Nominal ini otomatis dicatat sebagai pengeluaran kategori Tabungan Bersama di data pribadimu.
            </p>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
