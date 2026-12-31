import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from "react";
import { createRoot } from "react-dom/client";
import QRCode from "qrcode";
import {
  ArrowRight, BadgeCheck, Check, ChevronRight, CircleHelp, Clock3, Cloud, CreditCard,
  LayoutGrid, LockKeyhole, Package, PanelLeft, Receipt, RefreshCw, Search,
  Server, Shield, Users, X,
} from "lucide-react";
import "./styles.css";

type Plan = { id: string; product: string; name: string; price: number; specs: { ramGb: number | null; cores: number | null }; needs: string[] };
type Order = { id: string; amount: number; status: string; createdAt: string; qr: string | null; expiresAt: string | null; instructions?: { title: string; steps: string[] } | null; canRetry?: boolean; canRefresh?: boolean };

const rp = (n: number) => "Rp" + n.toLocaleString("id-ID");
const slug = (s: string) => s.toLowerCase().replace(/\W+/g, "-");
const icon = (g: string) => g.includes("VPS") ? Cloud : g.startsWith("Admin") ? Shield : g.startsWith("Reseller") ? Users : Server;
const spec = ({ specs: { ramGb, cores } }: Plan) => cores ? `${cores} vCPU, ${ramGb} GB, Singapore` : ramGb === 0 ? "Sesuai permintaan, fair use" : ramGb ? `${ramGb} GB RAM` : "Akses panel";
const fields: Record<string, string> = { username: "Username tujuan", hostname: "Hostname VPS" };
const states: Record<string, string> = { pending: "Menunggu pembayaran tes", paid: "Tes berhasil · menunggu proses manual", expired: "Kedaluwarsa", failed: "Gagal", cancelled: "Dibatalkan" };

function spot(e: PointerEvent<HTMLElement>) {
  if (e.pointerType === "touch") return;
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty("--pointer-x", `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty("--pointer-y", `${e.clientY - r.top}px`);
}

type CheckoutIntent = { requestKey: string; accessToken: string; createdAt: number; values: Record<string, string> };

function Checkout({ plan, close }: { plan: Plan; close: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const storageKey = `yopanaja-checkout:${plan.id}`;
  const intent = useRef<CheckoutIntent | null>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null") as CheckoutIntent | null;
      if (!saved || !/^[0-9a-f-]{36}$/i.test(saved.requestKey) || !/^[A-Za-z0-9_-]{40,64}$/.test(saved.accessToken) ||
          !saved.values || typeof saved.values !== "object" || Array.isArray(saved.values) ||
          !Number.isFinite(saved.createdAt) || Date.now() - saved.createdAt > 30 * 60 * 1000 ||
          Object.values(saved.values).some((value) => typeof value !== "string")) {
        sessionStorage.removeItem(storageKey);
        return;
      }
      intent.current = saved;
      const form = formRef.current;
      if (form) {
        for (const [field, value] of Object.entries(saved.values)) {
          const control = form.elements.namedItem(field);
          if (control instanceof HTMLInputElement) control.value = value;
        }
      }
      setRestored(true);
    } catch {
      try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be disabled. */ }
    }
  }, [storageKey]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const values = Object.fromEntries(new FormData(e.currentTarget).entries()) as Record<string, string>;
    const { name, email, phone, ...inputs } = values;
    if (!intent.current) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      intent.current = {
        requestKey: crypto.randomUUID(),
        accessToken: Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(""),
        createdAt: Date.now(),
        values,
      };
    } else {
      intent.current.values = values;
      intent.current.createdAt = Date.now();
    }
    try { sessionStorage.setItem(storageKey, JSON.stringify(intent.current)); } catch { /* Retry is still possible in this tab. */ }
    try {
      const r = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": intent.current.requestKey,
          "X-Order-Token": intent.current.accessToken,
        },
        body: JSON.stringify({ planId: plan.id, name, email, phone, inputs }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? "Pesanan belum bisa dibuat");
      localStorage.setItem("order", JSON.stringify({ id: d.orderId, token: d.token }));
      try { sessionStorage.removeItem(storageKey); } catch { /* Ignore cleanup failures. */ }
      intent.current = null;
      close();
      location.hash = "pesanan";
    } catch (err) {
      setError(err instanceof Error ? err.message : "Pesanan gagal dibuat");
      setBusy(false);
    }
  }

  return (
    <dialog className="checkout-sheet" aria-labelledby="checkout-title" ref={(d) => { if (d && !d.open) d.showModal(); }} onClose={close}>
      <div className="sheet-grabber" aria-hidden="true" />
      <div className="sheet-heading">
        <div>
          <p className="eyebrow">CHECKOUT · SANDBOX</p>
          <h2 id="checkout-title">Detail pesanan</h2>
        </div>
        <button className="icon-button" type="button" onClick={close} aria-label="Tutup checkout"><X /></button>
      </div>
      <div className="checkout-summary">
        <div className="summary-icon"><Package /></div>
        <div className="summary-copy"><strong>{plan.product} · {plan.name}</strong><span>{spec(plan)}</span></div>
        <strong className="summary-price">{rp(plan.price)}</strong>
      </div>
      <div className="sandbox-callout"><LockKeyhole /><span>Pembayaran simulasi. QRIS Sandbox tidak memindahkan uang sungguhan.</span></div>
      <form ref={formRef} onSubmit={submit} onChange={(event) => {
        const currentValues = Object.fromEntries(new FormData(event.currentTarget).entries()) as Record<string, string>;
        if (intent.current && JSON.stringify(currentValues) !== JSON.stringify(intent.current.values)) {
          intent.current = null;
          try { sessionStorage.removeItem(storageKey); } catch { /* Ignore storage errors. */ }
          setRestored(false);
        }
      }}>
        {restored && <p className="inline-notice" role="status"><RefreshCw /> Draft dipulihkan. Kirim ulang detail yang sama untuk melanjutkan.</p>}
        <div className="form-section-title"><span>Informasi pembeli</span><small>Wajib diisi</small></div>
        <label>Nama lengkap<input name="name" required minLength={2} autoComplete="name" placeholder="Nama penerima" /></label>
        <label>Email<input name="email" type="email" required autoComplete="email" placeholder="nama@email.com" /></label>
        <label><span className="label-title">Nomor telepon <small className="optional">Opsional</small></span><input name="phone" type="tel" autoComplete="tel" placeholder="08xxxxxxxxxx" /></label>
        {plan.needs.length > 0 && <div className="form-section-title"><span>Informasi layanan</span><small>Untuk proses pesanan</small></div>}
        {plan.needs.map((f) => <label key={f}>{fields[f] ?? f}<input name={f} required pattern="[A-Za-z0-9._\-]{3,32}" placeholder={`Masukkan ${fields[f]?.toLowerCase() ?? f}`} /></label>)}
        {error && <p role="alert" className="form-error">{error}</p>}
        <button className="primary-button full-button" disabled={busy}>{busy ? <><RefreshCw className="spin" /> Membuat QRIS tes…</> : <>Lanjut ke QRIS Sandbox <ArrowRight /></>}</button>
        <p className="form-footnote"><LockKeyhole /> Data digunakan untuk membuat pesanan ini.</p>
      </form>
    </dialog>
  );
}

function OrderView() {
  const [order, setOrder] = useState<Order | null>(null);
  const [message, setMessage] = useState("Memuat pesanan…");
  const [image, setImage] = useState("");
  const [now, setNow] = useState(Date.now());
  const [retrying, setRetrying] = useState(false);
  const [retryMessage, setRetryMessage] = useState("");

  async function retryPayment() {
    if (retrying) return;
    let saved: { id: string; token: string } | null = null;
    try { saved = JSON.parse(localStorage.getItem("order") || "null"); }
    catch { setRetryMessage("Data pesanan di perangkat ini tidak valid."); return; }
    if (!saved) { setRetryMessage("Data pesanan tidak ditemukan di perangkat ini."); return; }
    setRetrying(true);
    setRetryMessage("");
    try {
      const response = await fetch("/api/orders/payment", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Order-Token": saved.token },
        body: JSON.stringify({ orderId: saved.id }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Pembayaran belum bisa dibuat");
      setOrder((current) => current ? { ...current, status: "pending", qr: data.qr ?? null, expiresAt: data.expiresAt ?? null, instructions: data.instructions ?? null, canRetry: false } : current);
      setRetryMessage(data.qr ? "QRIS Sandbox baru berhasil dibuat." : "Permintaan diterima, tetapi QR belum tersedia. Periksa status kembali.");
    } catch (error) {
      setRetryMessage(error instanceof Error ? error.message : "Pembayaran belum bisa diulang.");
    } finally { setRetrying(false); }
  }

  useEffect(() => {
    let saved: { id: string; token: string } | null = null;
    try { saved = JSON.parse(localStorage.getItem("order") || "null"); } catch { /* Invalid local order token. */ }
    if (!saved) { setMessage("Belum ada pesanan di perangkat ini."); return; }
    const { id, token } = saved;
    let timer: number;
    let stopped = false;
    async function load() {
      let wait = 8000;
      try {
        const r = await fetch(`/api/orders?id=${encodeURIComponent(id)}`, { headers: { "x-order-token": token } });
        if (!r.ok) throw new Error();
        const d: Order = await r.json();
        setOrder(d);
        setMessage("");
        wait = d.status === "pending" ? 5000 : 30000;
        if (["paid", "failed", "expired", "cancelled"].includes(d.status)) return;
      } catch { setMessage("Status belum bisa dimuat. Mencoba lagi…"); }
      if (!stopped) timer = window.setTimeout(load, wait);
    }
    load();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { stopped = true; clearTimeout(timer); clearInterval(tick); };
  }, []);

  useEffect(() => {
    if (!order?.qr) { setImage(""); return; }
    let active = true;
    QRCode.toDataURL(order.qr, { margin: 2, width: 320, errorCorrectionLevel: "M" })
      .then((url) => { if (active) setImage(url); })
      .catch(() => { if (active) setImage(""); });
    return () => { active = false; };
  }, [order?.qr]);

  const left = order?.expiresAt ? Math.max(0, Math.floor((Date.parse(order.expiresAt) - now) / 1000)) : 0;
  const canRetry = order && order.status !== "paid" && order.status !== "cancelled" && (order.canRefresh || order.canRetry || (order.status === "pending" && left === 0));
  return (
    <div className="order-page">
      <header className="page-header compact-header">
        <div><p className="eyebrow">ACCOUNT · ORDER</p><h1>Pesanan</h1><p className="page-description">Pantau status dan detail transaksi tes kamu.</p></div>
      </header>
      <div className="sandbox-banner"><span className="sandbox-dot" /><div><strong>Mode Sandbox aktif</strong><p>Transaksi ini hanya untuk pengujian. Tidak ada uang sungguhan yang berpindah.</p></div><LockKeyhole /></div>
      {message && <div className="empty-state"><Receipt /><p role="status">{message}</p><a className="text-link" href="#">Kembali ke katalog <ArrowRight /></a></div>}
      {order && <div className="order-layout">
        <section className="order-main-panel">
          <div className="order-status-heading">
            <div><p className="eyebrow">STATUS PESANAN</p><span className={`status-pill ${order.status}`}><i />{states[order.status] ?? order.status}</span></div>
            {order.status === "paid" ? <div className="status-emblem success"><Check /></div> : <div className="status-emblem"><Clock3 /></div>}
          </div>
          <ol className="order-steps">
            <li className="done"><span><Check /></span><div><strong>Pesanan dibuat</strong><small>Data pesanan tersimpan</small></div></li>
            <li className={order.status === "pending" ? "current" : order.status === "paid" ? "done" : ""}><span>{order.status === "paid" ? <Check /> : <CreditCard />}</span><div><strong>QRIS Sandbox</strong><small>{order.status === "paid" ? "Simulasi dikonfirmasi webhook" : "Menunggu hasil simulasi"}</small></div></li>
            <li className={order.status === "paid" ? "done" : ""}><span>{order.status === "paid" ? <Check /> : <Package />}</span><div><strong>Proses layanan</strong><small>{order.status === "paid" ? "Menunggu pemrosesan manual" : "Dimulai setelah tes berhasil"}</small></div></li>
          </ol>
          {order.status === "pending" && left > 0 && image ? <div className="qr-panel">
            <div className="qr-heading"><div><p className="eyebrow">QR CODE</p><h2>QRIS untuk pengujian</h2></div><span className="status-pill pending"><i />Aktif</span></div>
            <div className="qr-code-frame"><img src={image} alt="QRIS Sandbox test transaction" width={280} height={280} /></div>
            <div className="countdown"><Clock3 /><span>Berlaku <strong>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</strong></span></div>
            <p className="qr-disclaimer">QR ini sengaja tidak dapat dibayar menggunakan aplikasi bank atau e-wallet sungguhan.</p>
            {order.instructions && <div className="instructions"><b>{order.instructions.title}</b><ol>{order.instructions.steps.map((step, index) => <li key={index}>{step}</li>)}</ol></div>}
          </div> : order.status === "pending" ? <div className="qr-unavailable"><CreditCard /><div><strong>QR tidak tersedia atau kedaluwarsa</strong><p>Buat percobaan pembayaran Sandbox yang baru untuk melanjutkan pengujian.</p></div></div> : null}
          {canRetry && <button className="primary-button retry-button" disabled={retrying} onClick={retryPayment}>{retrying ? <><RefreshCw className="spin" /> Menyiapkan QRIS…</> : <><RefreshCw /> {order.canRefresh ? "Muat ulang QRIS" : "Coba pembayaran lagi"}</>}</button>}
          {retryMessage && <p className="inline-notice" role="status">{retryMessage}</p>}
          {order.status === "paid" && <div className="manual-note"><InfoIcon />Pembayaran tes berhasil. Layanan masih menunggu pemrosesan manual; ini bukan bukti uang diterima.</div>}
        </section>
        <aside className="order-detail-panel">
          <p className="eyebrow">RINGKASAN</p>
          <h2>Detail transaksi</h2>
          <dl className="order-details"><dt>ID Pesanan</dt><dd className="mono">{order.id}</dd><dt>Total</dt><dd className="order-total">{rp(order.amount)}</dd><dt>Dibuat</dt><dd>{new Date(order.createdAt).toLocaleString("id-ID")}</dd><dt>Lingkungan</dt><dd><span className="environment-chip">SANDBOX</span></dd></dl>
          <div className="detail-help"><CircleHelp /><p>Simpan ID pesanan ini untuk referensi jika diperlukan.</p></div>
        </aside>
      </div>}
    </div>
  );
}

function InfoIcon() { return <BadgeCheck aria-hidden="true" />; }

function App() {
  const [plans, setPlans] = useState<Plan[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(true);
  const [hash, setHash] = useState(location.hash);
  const [pick, setPick] = useState<Plan | null>(null);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const load = () => {
    setFailed(false);
    fetch("/api/plans").then((r) => r.ok ? r.json() : Promise.reject()).then(setPlans).catch(() => setFailed(true));
  };
  useEffect(() => {
    const change = () => setHash(location.hash);
    const key = (e: KeyboardEvent) => { if (e.key === "/" && !(e.target as HTMLElement).closest("input,textarea,dialog")) { e.preventDefault(); search.current?.focus(); } };
    addEventListener("hashchange", change);
    addEventListener("keydown", key);
    load();
    return () => { removeEventListener("hashchange", change); removeEventListener("keydown", key); };
  }, []);
  useEffect(() => { const el = document.getElementById(hash.slice(1)); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); else if (!hash) scrollTo({ top: 0, behavior: "smooth" }); }, [hash, plans]);

  const view = hash === "#pesanan" ? "order" : "catalog";
  const groups = [...new Set(plans?.map((p) => p.product))];
  const q = query.trim().toLowerCase();
  const match = (p: Plan) => `${p.product} ${p.name} ${spec(p)}`.toLowerCase().includes(q);
  const featured = groups.filter((g) => /^Panel|VPS/.test(g)).map((g) => plans!.find((p) => p.product === g)!).filter(Boolean);
  const active = (on: boolean) => on ? "page" as const : undefined;

  return (
    <div className={`app-shell ${open ? "sidebar-open" : "sidebar-closed"}`}>
      <nav className="sidebar" aria-label="Navigasi utama">
        <a href="#" className="brand-lockup" aria-label="Yopanaja, kembali ke katalog"><img src="/favicon.svg" alt="" /><span>yopanaja</span><small>Digital services</small></a>
        <div className="nav-caption">WORKSPACE</div>
        <a className="nav-link" href="#" title="Katalog" aria-current={active(view === "catalog" && !hash.slice(1))}><LayoutGrid /><span>Katalog</span><kbd>⌘ 1</kbd></a>
        <a className="nav-link" href="#pesanan" title="Pesanan" aria-current={active(view === "order")}><Receipt /><span>Pesanan</span><kbd>⌘ 2</kbd></a>
        <div className="nav-caption category-caption">KATEGORI</div>
        <div className="category-nav">{groups.map((g) => {
          const Icon = icon(g);
          return <a key={g} className="nav-link category-link" href={`#${slug(g)}`} title={g} aria-current={active(hash === `#${slug(g)}`)}><Icon /><span>{g}</span></a>;
        })}</div>
        <div className="sidebar-bottom">
          <div className="sidebar-sandbox"><span className="sandbox-dot" /><div><strong>Sandbox mode</strong><small>Test environment only</small></div><LockKeyhole /></div>
          <button className="collapse-sidebar" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={open ? "Lipat navigasi" : "Buka navigasi"}><PanelLeft /><span> {open ? "Collapse sidebar" : "Expand sidebar"}</span></button>
        </div>
      </nav>

      <main className="main-content" key={view}>
        {view === "order" ? <OrderView /> : <>
          <header className="page-header catalog-header">
            <div><p className="eyebrow">YOPANAJA / DIGITAL SERVICES</p><h1>Temukan layanan<br className="mobile-break" /> yang kamu butuhkan.</h1><p className="page-description">Paket panel, VPS, dan akses Pterodactyl dalam satu tempat.</p></div>
            <label className="search-field"><Search /><input ref={search} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cari layanan atau paket" aria-label="Cari layanan atau paket" /><kbd>/</kbd></label>
          </header>
          <div className="sandbox-banner catalog-banner"><span className="sandbox-dot" /><div><strong>Checkout dalam mode Sandbox</strong><p>Uji alur pesanan dan QRIS tanpa pembayaran sungguhan.</p></div><span className="sandbox-label">TEST ONLY</span></div>
          {!plans && (failed
            ? <div className="empty-state"><Package /><h2>Katalog belum tersedia</h2><p>Terjadi kendala saat memuat layanan.</p><button className="secondary-button" onClick={load}><RefreshCw /> Coba lagi</button></div>
            : <div className="loading-state" role="status" aria-label="Memuat katalog"><div className="loading-line wide" /><div className="loading-line" /><div className="loading-grid"><i /><i /></div><p>Menyiapkan katalog…</p></div>)}
          {plans && !q && featured.length > 0 && <section className="featured-section">
            <div className="section-heading"><div><p className="eyebrow">QUICK ACCESS</p><h2>Paket unggulan</h2></div><span className="section-count">{featured.length} kategori</span></div>
            <div className="featured-grid">{featured.map((p, index) => {
              const Icon = icon(p.product);
              return <button key={p.id} className={`featured-card featured-${index % 2}`} onPointerMove={spot} onClick={() => setPick(p)}>
                <div className="featured-card-top"><span className="featured-icon"><Icon /></span><span className="featured-arrow"><ArrowRight /></span></div>
                <div className="featured-card-copy"><span className="featured-category">{p.product}</span><strong>{p.name}</strong><p>{spec(p)}</p></div>
                <div className="featured-card-bottom"><span>Mulai dari</span><b>{rp(p.price)}</b></div>
              </button>;
            })}</div>
          </section>}
          {plans && groups.map((g) => {
            const rows = plans.filter((p) => p.product === g && match(p));
            if (!rows.length) return null;
            const Icon = icon(g);
            return <section className="product-section" key={g} id={slug(g)}>
              <div className="section-heading product-heading"><div className="product-heading-title"><span className="category-icon"><Icon /></span><div><p className="eyebrow">PRODUCT CATEGORY</p><h2>{g}</h2></div></div><span className="section-count">{rows.length} paket</span></div>
              <div className="product-list">{rows.map((p) => <button key={p.id} className="product-row" onClick={() => setPick(p)}>
                <div className="product-row-main"><strong>{p.name}</strong><span>{spec(p)}</span></div><div className="product-row-price"><strong>{rp(p.price)}</strong><small>Sandbox checkout</small></div><ChevronRight className="row-chevron" />
              </button>)}</div>
            </section>;
          })}
          {plans && !plans.some(match) && <div className="empty-state search-empty"><Search /><h2>Tidak ada hasil</h2><p>Coba kata kunci lain atau periksa ejaan pencarian.</p><button className="text-link" onClick={() => setQuery("")}>Hapus pencarian <X /></button></div>}
          <footer className="site-footer"><div className="footer-brand"><img src="/favicon.svg" alt="" /> yopanaja</div><span>Digital services platform</span><span className="footer-environment"><i /> Sandbox only</span></footer>
        </>}
      </main>

      <nav className="mobile-tabbar" aria-label="Navigasi mobile">
        <a href="#" aria-current={active(view === "catalog")}><LayoutGrid /><span>Katalog</span></a>
        <a href="#pesanan" aria-current={active(view === "order")}><Receipt /><span>Pesanan</span></a>
      </nav>
      {pick && <Checkout plan={pick} close={() => setPick(null)} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
