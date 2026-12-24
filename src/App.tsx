import { lazy, Suspense } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { FeedbackProvider } from './context/Feedback';
import { LoadingState } from './components/States';
import { BerandaPage } from './pages/BerandaPage';
import { AnggaranPage } from './pages/AnggaranPage';
import { PengaturanPage } from './pages/PengaturanPage';
import { TransaksiPage } from './pages/TransaksiPage';
import { WishlistPage } from './pages/WishlistPage';

const BersamaPage = lazy(() =>
  import('./pages/BersamaPage').then((module) => ({ default: module.BersamaPage })),
);

export function App() {
  return (
    <FeedbackProvider>
      <HashRouter>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/" element={<BerandaPage />} />
            <Route path="/transaksi" element={<TransaksiPage />} />
            <Route path="/anggaran" element={<AnggaranPage />} />
            <Route path="/wishlist" element={<WishlistPage />} />
            <Route
              path="/bersama"
              element={
                <Suspense fallback={<LoadingState label="Memuat Tabungan Bersama..." />}>
                  <BersamaPage />
                </Suspense>
              }
            />
            <Route path="/pengaturan" element={<PengaturanPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </FeedbackProvider>
  );
}
