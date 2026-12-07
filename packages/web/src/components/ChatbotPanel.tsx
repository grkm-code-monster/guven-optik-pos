import axios from 'axios'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { useAuthStore } from '../store/auth.store'

interface Mesaj {
  role: 'user' | 'assistant'
  content: string
  mesajId?: string
  puan?: 1 | -1
}

/** 05.12.2026 — açık ekrana göre hazır sorular */
function hizliSorularFor(yol: string): string[] {
  if (yol.startsWith('/sales/new')) return ['Org / stok camı nasıl bulurum?', 'Satışı adım adım nasıl yaparım?', 'İki farklı ödeme nasıl alınır?', 'SGK hakkı nasıl girilir?']
  if (yol.startsWith('/sales')) return ['Yarım kalan satışa nasıl devam ederim?', 'Satış nasıl iptal edilir?', 'Reçete hatası nasıl düzeltilir?']
  if (yol.startsWith('/transferler') || yol.startsWith('/admin/depo')) return ['Transfer nasıl gönderilir?', 'Gelen transferi nasıl kabul ederim?', 'Ürün eksik geldi, ne yapmalıyım?']
  if (yol.startsWith('/acik-hesap')) return ['Açık hesap tahsilatı nasıl girilir?', 'Toplu ödeme nasıl girilir?']
  if (yol.startsWith('/teslimat')) return ['Gözlüğü nasıl teslim ederim?', 'Laboratuvara nasıl gönderirim?', 'Kargo nasıl taranır?']
  if (yol.startsWith('/garanti')) return ['Garanti kaydı nasıl açılır?', 'Başka optikten alınan ürün için kayıt']
  if (yol.startsWith('/masraflar')) return ['Masraf nasıl girilir?', 'Kasa bakiyesi nasıl düzeltilir?']
  if (yol.startsWith('/stok-sorgula')) return ['Bir ürün hangi şubede var?', 'Lot veya karekodla nasıl ararım?']
  return ['Satış nasıl yapılır?', 'Transfer nasıl kabul edilir?', 'Vardiya nasıl açılır?', 'Açık hesap tahsilatı nasıl girilir?']
}

/** **kalın** yazıları kalın göster (basit markdown) */
function Bicimli({ metin }: { metin: string }) {
  const parcalar = metin.split(/(\*\*[^*]+\*\*)/g)
  return (
    <>
      {parcalar.map((p, i) =>
        p.startsWith('**') && p.endsWith('**') && p.length > 4 ? <strong key={i}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>,
      )}
    </>
  )
}

function chatApi() {
  // 07.12.2026 — Yönetim Paneli'nde (/admin) yönetici oturumu kullanılır. Önceden mağaza (POS)
  // oturumu öncelikliydi; aynı tarayıcıda süresi dolmuş bir POS oturumu kalınca 401 → "Bağlantı hatası".
  const adminSayfasi = window.location.pathname.startsWith('/admin')
  const posToken = useAuthStore.getState().token
  const adminToken = localStorage.getItem('admin-token')
  const token = adminSayfasi ? adminToken || posToken : posToken || adminToken
  return axios.create({
    baseURL: '/api',
    timeout: 58000,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
}

export default function ChatbotPanel({ onKapat }: { onKapat: () => void }) {
  const location = useLocation()
  const sayfa = `${location.pathname}${location.search ?? ''}`
  const [mesajlar, setMesajlar] = useState<Mesaj[]>([
    {
      role: 'assistant',
      content:
        'Merhaba! Ben Güven Asistan. Sistem kullanımı hakkında sana adım adım yardımcı olabilirim. Ne yapmak istiyorsun?',
    },
  ])
  const [input, setInput] = useState('')
  const [yukluyor, setYukluyor] = useState(false)
  const [kalanHak, setKalanHak] = useState<number | null>(null)
  const altRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    chatApi()
      .get('/chatbot/durum')
      .then((r) => setKalanHak(r.data.kalanHak))
      .catch(() => setKalanHak(null))
  }, [])

  useEffect(() => {
    altRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [mesajlar])

  const gonder = async () => {
    if (!input.trim() || yukluyor) return

    const yeniMesaj: Mesaj = { role: 'user', content: input.trim() }
    const guncellenmis = [...mesajlar, yeniMesaj]
    setMesajlar(guncellenmis)
    setInput('')
    setYukluyor(true)

    try {
      const { data } = await chatApi().post('/chatbot/mesaj', {
        mesaj: yeniMesaj.content,
        gecmisMesajlar: guncellenmis.slice(1, -1).slice(-10).map(({ role, content }) => ({ role, content })),
        sayfa,
      })

      if (data.basarili) {
        setMesajlar((m) => [...m, { role: 'assistant', content: data.yanit, mesajId: data.mesajId }])
        setKalanHak(data.kalanHak)
      } else {
        setMesajlar((m) => [...m, { role: 'assistant', content: `⚠️ ${data.hata}` }])
      }
    } catch (e: unknown) {
      const gec = axios.isAxiosError(e) && (e.code === 'ECONNABORTED' || e.response?.status === 504)
      const oturum = axios.isAxiosError(e) && e.response?.status === 401
      setMesajlar((m) => [
        ...m,
        {
          role: 'assistant',
          content: oturum
            ? '⚠️ Oturumunuzun süresi dolmuş. Çıkış yapıp yeniden giriş yapın, sonra tekrar sorun.'
            : gec
            ? '⚠️ Asistan çok geç cevap verdi (yapay zekâ servisi yoğun). Birazdan tekrar sorun.'
            : '⚠️ Bağlantı hatası, tekrar dene.',
        },
      ])
    } finally {
      setYukluyor(false)
    }
  }

  const hizliSorular = hizliSorularFor(location.pathname)

  const puanla = (i: number, puan: 1 | -1) => {
    const m = mesajlar[i]
    if (!m?.mesajId || m.puan) return
    setMesajlar((list) => list.map((x, j) => (j === i ? { ...x, puan } : x)))
    void chatApi().post('/chatbot/geri-bildirim', { mesajId: m.mesajId, puan }).catch(() => {})
  }

  // Bazı sayfalarda (örn. Admin paneli) bir üst elemanın CSS yapısı (transform/
  // overflow/z-index) fixed konumlandırmayı bozup paneli sayfa akışına
  // "kaçırabiliyordu" — panel tam ekran genişliğinde, okunamaz halde dağılıyordu
  // (15.10.2026 şikayeti). document.body'ye portal ile bağlayarak paneli hangi
  // sayfada açılırsa açılsın gerçek viewport'a göre sabitliyoruz.
  return createPortal(
    <div className="fixed bottom-4 right-4 w-96 h-[600px] bg-white rounded-xl shadow-2xl flex flex-col border border-gray-200 z-50">
      <div className="flex items-center justify-between px-4 py-3 bg-blue-600 rounded-t-xl">
        <div className="flex items-center gap-2">
          <span className="text-white text-lg">🤖</span>
          <div>
            <div className="text-white font-semibold text-sm">Güven Asistan</div>
            {kalanHak !== null && (
              <div className="text-blue-200 text-xs">Bugün {kalanHak} mesaj hakkın kaldı</div>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={onKapat}
          className="text-white hover:text-blue-200 text-xl leading-none"
        >
          ×
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-3">
        {mesajlar.map((m, i) => (
          <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div
              className={`max-w-[80%] px-3 py-2 rounded-lg text-sm whitespace-pre-wrap ${
                m.role === 'user'
                  ? 'bg-blue-600 text-white rounded-br-none'
                  : 'bg-gray-100 text-gray-800 rounded-bl-none'
              }`}
            >
              {m.role === 'assistant' ? <Bicimli metin={m.content} /> : m.content}
              {m.role === 'assistant' && m.mesajId ? (
                <div className="mt-1 flex items-center gap-2 text-xs text-gray-400">
                  {m.puan ? (
                    <span>{m.puan === 1 ? 'Teşekkürler 👍' : 'Not aldık, geliştireceğiz.'}</span>
                  ) : (
                    <>
                      <span>İşe yaradı mı?</span>
                      <button type="button" onClick={() => puanla(i, 1)} className="hover:scale-110" title="İşe yaradı">👍</button>
                      <button type="button" onClick={() => puanla(i, -1)} className="hover:scale-110" title="İşe yaramadı">👎</button>
                    </>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        ))}
        {yukluyor && (
          <div className="flex justify-start">
            <div className="bg-gray-100 px-3 py-2 rounded-lg text-sm text-gray-500 rounded-bl-none">
              Yazıyor...
            </div>
          </div>
        )}
        <div ref={altRef} />
      </div>

      {mesajlar.length === 1 && (
        <div className="px-3 pb-2 flex flex-wrap gap-1">
          {hizliSorular.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setInput(s)}

              className="text-xs bg-blue-50 text-blue-700 border border-blue-200 rounded-full px-2 py-1 hover:bg-blue-100"
            >
              {s}
            </button>
          ))}
        </div>
      )}

      <div className="px-3 pb-3 flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && gonder()}
          placeholder="Nasıl yardımcı olabilirim?"
          disabled={yukluyor || kalanHak === 0}
          className="flex-1 border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50"
        />
        <button
          type="button"
          onClick={gonder}
          disabled={yukluyor || !input.trim() || kalanHak === 0}
          className="bg-blue-600 text-white px-3 py-2 rounded-lg text-sm hover:bg-blue-700 disabled:opacity-50"
        >
          Gönder
        </button>
      </div>
    </div>,
    document.body,
  )
}

export function ChatbotButon() {
  const [acik, setAcik] = useState(false)
  const token = useAuthStore((s) => s.token)
  const adminToken = typeof window !== 'undefined' ? localStorage.getItem('admin-token') : null

  if (!token && !adminToken) return null

  return (
    <>
      {createPortal(
        <button
          type="button"
          onClick={() => setAcik((a) => !a)}
          className="fixed bottom-4 right-4 w-12 h-12 bg-blue-600 text-white rounded-full shadow-lg hover:bg-blue-700 text-xl font-bold z-40 flex items-center justify-center"
          title="Yardım"
        >
          ?
        </button>,
        document.body,
      )}
      {acik && <ChatbotPanel onKapat={() => setAcik(false)} />}
    </>
  )
}
