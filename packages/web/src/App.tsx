import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { useAuthStore } from './store/auth.store'
import AuthSessionHandler from './components/AuthSessionHandler'
import AppLayout from './components/layout/AppLayout'
import DashboardPage from './pages/DashboardPage'
import LoginPage from './pages/LoginPage'
import NewSalePage from './pages/NewSalePage'
import ReportsPage from './pages/ReportsPage'
import TransferlerPage from './pages/TransferlerPage'
import SettingsPage from './pages/SettingsPage'
import ShiftOpenPage from './pages/ShiftOpenPage'
import MasraflarPage from './pages/MasraflarPage'
import AcikHesapPage from './pages/AcikHesapPage'
import StokSorgulaPage from './pages/StokSorgulaPage'
import TeslimatPage from './pages/TeslimatPage'
import EticaretPage from './pages/EticaretPage'
import AtolyePage from './pages/AtolyePage'
import GarantiPage from './pages/GarantiPage'
import SaleDetailPage from './pages/SaleDetailPage'
import AdminLoginPage from './pages/admin/AdminLoginPage'
import AdminLayout from './pages/admin/AdminLayout'
import TanimlamalarPage from './pages/admin/TanimlamalarPage'
import KampanyalarPage from './pages/admin/KampanyalarPage'
import DepoPage from './pages/admin/DepoPage'
import MuhasebePage from './pages/admin/MuhasebePage'
import IKPage from './pages/admin/IKPage'
import FinansPage from './pages/admin/FinansPage'
import PatronPage from './pages/admin/PatronPage'
import RaporMatrisPage from './pages/admin/RaporMatrisPage'
import HazirRaporlarPage from './pages/admin/HazirRaporlarPage'
import GarantiYonetimPage from './pages/admin/GarantiYonetimPage'
import UrunYapilandirmaPage from './pages/admin/UrunYapilandirmaPage'
import StokYonetimiPage from './pages/admin/StokYonetimiPage'
import SiparisYonetimiPage from './pages/admin/SiparisYonetimiPage'
import EtiketMerkeziPage from './pages/admin/EtiketMerkeziPage'
import DeployPage from './pages/admin/DeployPage'
import UtsYonetimiPage from './pages/admin/UtsYonetimiPage'
import SatisYonetimPage from './pages/admin/SatisYonetimPage'
import BelgeYuklePage from './pages/BelgeYuklePage'
import SatislarPage from './pages/SatislarPage'
import MusterilerPage from './pages/MusterilerPage'
import MusteriSatisDetaylariPage from './pages/MusteriSatisDetaylariPage'
import RaporlarimPage from './pages/RaporlarimPage'
import { canAccessAtolye } from './utils/atolyeAccess'
import { canSeeAdminMenuItem, type AdminUserLite } from './constants/ekYetki'

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token)
  return token ? <>{children}</> : <Navigate to="/login" replace />
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  return user?.role === 'ADMIN' ? <>{children}</> : <Navigate to="/" replace />
}

function AtolyeRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  return canAccessAtolye(user) ? <>{children}</> : <Navigate to="/" replace />
}

function EticaretRoute({ children }: { children: React.ReactNode }) {
  const user = useAuthStore((s) => s.user)
  const yetkili = user?.role === 'STORE_MANAGER' || user?.role === 'ADMIN'
  return yetkili ? <>{children}</> : <Navigate to="/" replace />
}

function AdminYetkiRoute({ to, children }: { to: string; children: React.ReactNode }) {
  const adminUser = (() => {
    try {
      const raw = localStorage.getItem('admin-user')
      return raw ? (JSON.parse(raw) as AdminUserLite) : null
    } catch {
      return null
    }
  })()
  return adminUser && canSeeAdminMenuItem(adminUser, to) ? (
    <>{children}</>
  ) : (
    <Navigate to="/admin/tanimlamalar" replace />
  )
}

/** Giriş sonrası yönlendirme sırası — kullanıcının erişebildiği ilk sayfaya düşer */
const ADMIN_DASHBOARD_CANDIDATES = [
  '/admin/tanimlamalar',
  '/admin/kampanyalar',
  '/admin/depo',
  '/admin/stok-yonetimi',
  '/admin/etiket-merkezi',
  '/admin/urun-yapilandirma',
  '/admin/garanti',
  '/admin/uts',
  '/admin/muhasebe',
  '/admin/finans',
  '/admin/ik',
  '/admin/patron',
  '/admin/rapor-matris',
  '/admin/hazir-raporlar',
  '/admin/deploy',
]

function AdminDashboardRedirect() {
  const adminUser = (() => {
    try {
      const raw = localStorage.getItem('admin-user')
      return raw ? (JSON.parse(raw) as AdminUserLite) : null
    } catch {
      return null
    }
  })()
  const target = adminUser
    ? ADMIN_DASHBOARD_CANDIDATES.find((to) => canSeeAdminMenuItem(adminUser, to))
    : null
  return <Navigate to={target ?? '/admin/tanimlamalar'} replace />
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthSessionHandler />
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/belge-yukle/:personelId" element={<BelgeYuklePage />} />
        <Route path="/admin/login" element={<AdminLoginPage />} />
        <Route path="/admin" element={<AdminLayout />}>
          <Route path="dashboard" element={<AdminDashboardRedirect />} />
          <Route path="tanimlamalar" element={<TanimlamalarPage />} />
          <Route path="komisyon" element={<Navigate to="/admin/tanimlamalar" replace />} />
          <Route path="kullanicilar" element={<Navigate to="/admin/tanimlamalar" replace />} />
          <Route path="subeler" element={<Navigate to="/admin/tanimlamalar" replace />} />
          <Route path="kampanyalar" element={<KampanyalarPage />} />
          <Route path="depo" element={<DepoPage />} />
          <Route path="stok-yonetimi" element={<StokYonetimiPage />} />
          <Route path="siparis-yonetimi" element={<AdminYetkiRoute to="/admin/siparis-yonetimi"><SiparisYonetimiPage /></AdminYetkiRoute>} />
          <Route path="etiket-tasarimci" element={<Navigate to="/admin/etiket-merkezi" replace />} />
          <Route path="etiket-merkezi" element={<AdminYetkiRoute to="/admin/etiket-merkezi"><EtiketMerkeziPage /></AdminYetkiRoute>} />
          <Route path="etiket-sablon-duzenleyici" element={<Navigate to="/admin/etiket-merkezi?sekme=sablonlar" replace />} />
          <Route path="urun-yapilandirma" element={<UrunYapilandirmaPage />} />
          <Route path="garanti" element={<GarantiYonetimPage />} />
          <Route path="uts" element={<UtsYonetimiPage />} />
          <Route path="satis-yonetimi" element={<SatisYonetimPage />} />
          <Route path="muhasebe" element={<MuhasebePage />} />
          <Route path="ik" element={<IKPage />} />
          <Route path="finans" element={<FinansPage />} />
          <Route
            path="patron"
            element={
              <AdminYetkiRoute to="/admin/patron">
                <PatronPage />
              </AdminYetkiRoute>
            }
          />
          <Route path="rapor-matris" element={<RaporMatrisPage />} />
          <Route path="hazir-raporlar" element={<HazirRaporlarPage />} />
          <Route path="deploy" element={<DeployPage />} />
        </Route>
        <Route
          path="/shift/open"
          element={
            <PrivateRoute>
              <ShiftOpenPage />
            </PrivateRoute>
          }
        />
        <Route
          path="/"
          element={
            <PrivateRoute>
              <AppLayout />
            </PrivateRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="musteriler" element={<MusterilerPage />} />
          <Route path="musteri-satis-detaylari" element={<MusteriSatisDetaylariPage />} />
          <Route path="sales" element={<SatislarPage />} />
          <Route path="sales/new" element={<NewSalePage />} />
          <Route path="sales/:id" element={<SaleDetailPage />} />
          <Route path="reports" element={<ReportsPage />} />
          <Route path="raporlarim" element={<RaporlarimPage />} />
          <Route path="transferler" element={<TransferlerPage />} />
          <Route path="masraflar" element={<MasraflarPage />} />
          <Route path="acik-hesap" element={<AcikHesapPage />} />
          <Route path="teslimat" element={<TeslimatPage />} />
          <Route
            path="eticaret"
            element={
              <EticaretRoute>
                <EticaretPage />
              </EticaretRoute>
            }
          />
          <Route
            path="atolye"
            element={
              <AtolyeRoute>
                <AtolyePage />
              </AtolyeRoute>
            }
          />
          <Route path="garanti" element={<GarantiPage />} />
          <Route path="stok-sorgula" element={<StokSorgulaPage />} />
          <Route
            path="settings"
            element={
              <AdminRoute>
                <SettingsPage />
              </AdminRoute>
            }
          />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
