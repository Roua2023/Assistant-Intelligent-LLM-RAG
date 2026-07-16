import { useState, useRef, useEffect } from "react";

// ── Types ──────────────────────────────────────────────────────────────────
type ClassificationLevel = "TCL 3" | "TCL 2" | "TCL 1" | "Qualified" | "Not Qualified";

interface AnalysisResult {
  id: string;
  label: string;
  asil: ClassificationLevel;
  expertReviewRequired?: boolean;
  ragConfidence?: number | null;
}

interface Conversation {
  id: string;
  filename: string;
  status: "done" | "pending" | "error";
  timestamp: number;
  active?: boolean;
}

interface Message {
  id: string;
  role: "user" | "ai";
  text?: string;
  file?: { name: string; size: string };
  results?: AnalysisResult[];
  resultId?: string;
  time: string;
  duration?: string;
  isLoading?: boolean;
  loadingStep?: string;
  nbReviewRequired?: number;
}

// ── Helpers ────────────────────────────────────────────────────────────────
const ASIL_COLORS: Record<ClassificationLevel, { bg: string; text: string }> = {
  "TCL 3":         { bg: "#FCEBEB", text: "#A32D2D" },
  "TCL 2":         { bg: "#FFF0E0", text: "#9A5000" },
  "TCL 1":         { bg: "#FAEEDA", text: "#854F0B" },
  "Qualified":     { bg: "#E1F5EE", text: "#0F6E56" },
  "Not Qualified": { bg: "#F0F0F0", text: "#555555" },
};

function AsilBadge({ level, small }: { level: ClassificationLevel; small?: boolean }) {
  const c = ASIL_COLORS[level];
  return (
    <span style={{
      fontSize: small ? 10 : 11,
      padding: small ? "2px 6px" : "3px 9px",
      borderRadius: 8, fontWeight: 600,
      background: c.bg, color: c.text, whiteSpace: "nowrap",
    }}>
      {level}
    </span>
  );
}

// Badge "à valider" — affiché quand le fallback RAG a été utilisé
// (confiance de retrieval insuffisante pour ce cas précis).
function ReviewBadge({ confidence }: { confidence?: number | null }) {
  const title = confidence != null
    ? `Low RAG retrieval confidence (score: ${confidence.toFixed(2)}) — reasoning based on general ISO 26262 knowledge, please have an expert confirm.`
    : "Please have an expert confirm this result.";
  return (
    <span
      title={title}
      style={{
        fontSize: 10, padding: "2px 7px", borderRadius: 8, fontWeight: 600,
        background: "#FFF4E5", color: "#8A5A00", whiteSpace: "nowrap",
        border: "1px solid #F2D8A8", cursor: "help",
      }}
    >
      ⚠ To review
    </span>
  );
}

const CAP = {
  blue:  "#0070AD",
  light: "#00ADEF",
  dark:  "#005A8E",
  pale:  "#E6F4FB",
  pale2: "#CCE9F7",
};

const API_BASE = "http://localhost:8000";

// ── Étapes du pipeline, dans l'ordre — doivent correspondre aux clés
// envoyées par le backend (progress_callback dans Test_pipeline.py) ────────
const PIPELINE_STEPS: { key: string; label: string }[] = [
  { key: "loading_input",     label: "Reading input file" },
  { key: "loading_vector_db", label: "Connecting to knowledge base" },
  { key: "ti",                label: "Assessing Tool Impact (TI)" },
  { key: "measures",          label: "Generating prevention / detection measures" },
  { key: "td",                label: "Assessing Tool error Detection (TD)" },
  { key: "tcl",               label: "Computing TCL per error" },
  { key: "uc",                label: "Classifying use cases" },
  { key: "excel",             label: "Building Excel report" },
];

// ── Groupement sidebar par date ────────────────────────────────────────────
function groupConversationsByDate(conversations: Conversation[]) {
  const startOfToday  = new Date(new Date().setHours(0,0,0,0)).getTime();
  const sevenDaysAgo  = startOfToday - 7  * 24 * 60 * 60 * 1000;
  const thirtyDaysAgo = startOfToday - 30 * 24 * 60 * 60 * 1000;

  const today: Conversation[]     = [];
  const thisWeek: Conversation[]  = [];
  const thisMonth: Conversation[] = [];

  for (const c of conversations) {
    if (c.timestamp >= startOfToday)   today.push(c);
    else if (c.timestamp >= sevenDaysAgo)  thisWeek.push(c);
    else if (c.timestamp >= thirtyDaysAgo) thisMonth.push(c);
  }

  return [
    { label: "Today",      items: today },
    { label: "This week",  items: thisWeek },
    { label: "This month", items: thisMonth },
  ];
}

function formatDate(ts: number) {
  const d = new Date(ts);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("fr-FR");
}

// ── Logo de la société ──────────────────────────────────────────────────────
// Cherche /logo.png (à déposer dans le dossier /public de votre projet —
// utilisez la version recadrée fournie, sans marge blanche inutile).
// Si le fichier n'existe pas encore, affiche un repère visuel neutre à la
// place — remplacez simplement le fichier /public/logo.png par votre vrai
// logo, aucune autre modification n'est nécessaire.
//
// Badge rectangulaire arrondi (pas un cercle) : le logo Capgemini
// Engineering est un bandeau large (texte + icône), pas un pictogramme
// carré. Le forcer dans un cercle oblige à choisir entre "trop petit"
// (contain) ou "texte coupé" (cover + zoom) — un badge à la bonne
// proportion permet de l'afficher grand et entièrement lisible.
function CompanyLogo({ height = 40 }: { height?: number }) {
  const [imgFailed, setImgFailed] = useState(false);

  if (imgFailed) {
    return (
      <div style={{
        width: height, height, borderRadius: "50%", background: CAP.light,
        display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
      }}>
        <svg width={height * 0.5} height={height * 0.5} viewBox="0 0 24 24" fill="none"
             stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
          <polyline points="9 12 11 14 15 10"/>
        </svg>
      </div>
    );
  }

  return (
    <div style={{
      background: "#fff", borderRadius: 12, padding: "8px 14px",
      display: "inline-flex", alignItems: "center", flexShrink: 0,
      boxShadow: "0 1px 4px rgba(0,0,0,.2)",
    }}>
      <img
        src="/logo.png"
        alt="Company logo"
        onError={() => setImgFailed(true)}
        style={{ height, width: "auto", display: "block", objectFit: "contain" }}
      />
    </div>
  );
}

// ── Gros loader animé — occupe le centre de l'écran pendant l'analyse,
// plutôt qu'une simple liste discrète dans une bulle de chat.
function FunAnalysisLoader({ currentStepKey }: { currentStepKey?: string }) {
  const currentIndex = Math.max(0, PIPELINE_STEPS.findIndex((s) => s.key === currentStepKey));
  const progressPct  = ((currentIndex + 1) / PIPELINE_STEPS.length) * 100;

  return (
    <div style={{
      flex: 1, display: "flex", flexDirection: "column", alignItems: "center",
      justifyContent: "center", gap: 18, padding: "40px 20px",
    }}>
      <style>{`
        @keyframes capBounce { 0%,100% { transform: translateY(0) scale(1); } 50% { transform: translateY(-10px) scale(1.06); } }
        @keyframes capOrbit { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        @keyframes capFadeIn { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); } }
        @keyframes capDotPulse { 0%,100% { opacity: .25; transform: scale(.85); } 50% { opacity: 1; transform: scale(1); } }
      `}</style>

      {/* Icône centrale rebondissante + anneau orbital décoratif */}
      <div style={{ position: "relative", width: 92, height: 92 }}>
        <div style={{
          position: "absolute", inset: 0, borderRadius: "50%",
          border: `3px dashed ${CAP.pale2}`, animation: "capOrbit 6s linear infinite",
        }} />
        <div style={{
          position: "absolute", inset: 10, borderRadius: "50%",
          background: `linear-gradient(135deg, ${CAP.blue}, ${CAP.light})`,
          display: "flex", alignItems: "center", justifyContent: "center",
          animation: "capBounce 1.4s ease-in-out infinite",
          boxShadow: "0 8px 20px rgba(0,112,173,.3)",
        }}>
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
            <polyline points="9 12 11 14 15 10"/>
          </svg>
        </div>
      </div>

      {/* Message standard */}
      <div style={{ fontSize: 14.5, fontWeight: 600, color: CAP.dark, textAlign: "center" }}>
        Analysis in progress
      </div>
      <div style={{ fontSize: 12, color: "#9ca3af" }}>
        Please wait, this may take a few minutes…
      </div>

      {/* Barre de progression + petits points d'étapes */}
      <div style={{ width: 260 }}>
        <div style={{ height: 6, borderRadius: 3, background: CAP.pale2, overflow: "hidden" }}>
          <div style={{
            height: "100%", width: `${progressPct}%`, borderRadius: 3,
            background: `linear-gradient(90deg, ${CAP.blue}, ${CAP.light})`,
            transition: "width .6s ease",
          }} />
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: 8 }}>
          {PIPELINE_STEPS.map((step, i) => (
            <div key={step.key} title={step.label} style={{
              width: 7, height: 7, borderRadius: "50%",
              background: i <= currentIndex ? CAP.blue : "#E5E7EB",
              animation: i === currentIndex ? "capDotPulse 1.2s ease-in-out infinite" : undefined,
            }} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ── Component ──────────────────────────────────────────────────────────────
export default function ChatInterface() {
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [activeFileName, setActiveFileName] = useState<string | null>(null);
  const [loading, setLoading]           = useState(false);
  const [error, setError]               = useState("");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages]         = useState<Message[]>([]);
  const [isDragging, setIsDragging]     = useState(false);
  const [showDropZone, setShowDropZone] = useState(true);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  // ── Handlers ──────────────────────────────────────────────────────────────
  function handleFile(file: File) {
    const validExt = /\.(xlsx|xls)$/i.test(file.name);
    if (!validExt) { setError("Invalid format: only .xlsx or .xls files are accepted."); return; }
    if (file.size > 10 * 1024 * 1024) { setError("File too large (max 10 MB)."); return; }
    setError("");
    setUploadedFile(file);
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  function removeFile() {
    setUploadedFile(null);
  }

  // ── Polling du statut ─────────────────────────────────────────────────────
  async function pollJobStatus(jobId: string, messageId: string, conversationId: string | null) {
    try {
      const res = await fetch(`${API_BASE}/api/status/${jobId}`);
      if (!res.ok) throw new Error("Status check failed");
      const data = await res.json();

      if (data.status === "pending") {
        // Met à jour l'étape affichée par le loader animé, puis re-poll
        setMessages((prev) => prev.map((m) =>
          m.id === messageId ? { ...m, isLoading: true, loadingStep: data.step } : m
        ));
        setTimeout(() => pollJobStatus(jobId, messageId, conversationId), 2000);
        return;
      }

      if (data.status === "error") {
        const msg = data.message || "Analysis failed.";
        setError(msg);
        setMessages((prev) => prev.map((m) =>
          m.id === messageId ? { ...m, isLoading: false, text: msg } : m
        ));
        if (conversationId)
          setConversations((prev) => prev.map((c) => c.id === conversationId ? { ...c, status: "error" } : c));
        setLoading(false);
        // Rafraîchissement automatique après un échec — laisse le temps de
        // voir le message d'erreur, puis repart sur une interface propre.
        setTimeout(() => window.location.reload(), 2500);
        return;
      }

      // done
      setMessages((prev) => prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              isLoading: false,
              text: data.message,
              results: data.results,
              resultId: data.result_id,
              nbReviewRequired: data.nb_review_required,
            }
          : m
      ));
      if (conversationId)
        setConversations((prev) => prev.map((c) => c.id === conversationId ? { ...c, status: "done" } : c));
      setLoading(false);

    } catch {
      setError("Lost connection while checking analysis status.");
      setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, isLoading: false } : m));
      setLoading(false);
      setTimeout(() => window.location.reload(), 2500);
    }
  }

  // ── Envoi ─────────────────────────────────────────────────────────────────
  async function handleAnalyze() {
    if (!uploadedFile) return;

    setLoading(true);
    setError("");

    // Message utilisateur
    const userMessage: Message = {
      id:   crypto.randomUUID(),
      role: "user",
      file: uploadedFile ? { name: uploadedFile.name, size: `${Math.round(uploadedFile.size / 1024)} Ko` } : undefined,
      time: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    };
    setMessages((prev) => [...prev, userMessage]);

    // Bulle IA placeholder — loader animé au lieu d'un texte statique
    const aiMessageId = crypto.randomUUID();
    setMessages((prev) => [...prev, {
      id: aiMessageId, role: "ai",
      isLoading: true,
      loadingStep: "loading_input",
      time: new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }),
    }]);

    // Entrée sidebar
    const conversationId = uploadedFile ? aiMessageId : null;
    if (uploadedFile && conversationId) {
      setConversations((prev) => [
        { id: conversationId, filename: uploadedFile.name, status: "pending", timestamp: Date.now() },
        ...prev,
      ]);
    }

    setShowDropZone(false);
    if (uploadedFile) setActiveFileName(uploadedFile.name);
    setUploadedFile(null);

    try {
      const formData = new FormData();
      if (uploadedFile) formData.append("file", uploadedFile);

      const response = await fetch(`${API_BASE}/api/analyze`, { method: "POST", body: formData });
      if (!response.ok) throw new Error("Server Error");

      const { job_id } = await response.json();
      await pollJobStatus(job_id, aiMessageId, conversationId);

    } catch {
      setError("Unable to connect to the server. Please check that the backend is running.");
      setMessages((prev) => prev.map((m) => m.id === aiMessageId ? { ...m, isLoading: false, text: "Analysis failed to start." } : m));
      if (conversationId)
        setConversations((prev) => prev.map((c) => c.id === conversationId ? { ...c, status: "error" } : c));
      setLoading(false);
      setTimeout(() => window.location.reload(), 2500);
    }
  }

  // ── Summary TCL global ────────────────────────────────────────────────────
  const summary = messages
    .flatMap((m) => m.results ?? [])
    .reduce<Record<string, number>>((acc, r) => { acc[r.asil] = (acc[r.asil] ?? 0) + 1; return acc; }, {});

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <div style={{ display: "flex", height: "100vh", fontFamily: "'Segoe UI', system-ui, sans-serif", background: "#f0f2f5" }}>

      {/* ── SIDEBAR ── */}
      <aside style={{ width: 240, minWidth: 240, background: CAP.blue, display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "18px 14px 14px" }}>
          <div style={{ marginBottom: 12 }}>
            <CompanyLogo height={40} />
          </div>
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: "#fff", lineHeight: 1.3 }}>ISO 26262 Assistant</div>
            <div style={{ fontSize: 10, color: "rgba(255,255,255,.55)", letterSpacing: ".05em", textTransform: "uppercase", marginTop: 2 }}>
              Tool Classification
            </div>
          </div>
          <button
            onClick={() => { setShowDropZone(true); setUploadedFile(null); setActiveFileName(null); }}
            style={{
              width: "100%", padding: "8px 12px",
              border: "1px solid rgba(255,255,255,.3)", borderRadius: 8,
              background: "rgba(255,255,255,.1)", cursor: "pointer",
              fontSize: 13, color: "#fff", display: "flex", alignItems: "center", gap: 7,
            }}
          >
            <span style={{ fontSize: 18, lineHeight: 1 }}>+</span> New Analysis
          </button>
        </div>

        {/* Conversations groupées par date */}
        <div style={{ flex: 1, overflowY: "auto", padding: "8px", display: "flex", flexDirection: "column" }}>
          {conversations.length === 0 ? (
            <div style={{
              flex: 1, display: "flex", flexDirection: "column", alignItems: "center",
              justifyContent: "center", textAlign: "center", padding: "20px 16px", gap: 10,
            }}>
              <div style={{
                width: 40, height: 40, borderRadius: "50%", background: "rgba(255,255,255,.1)",
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="rgba(255,255,255,.6)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                </svg>
              </div>
              <div style={{ fontSize: 12, color: "rgba(255,255,255,.55)", lineHeight: 1.5 }}>
                No analyses yet.<br />Upload a file to get started.
              </div>
            </div>
          ) : (
            groupConversationsByDate(conversations).map(({ label, items }) =>
            items.length === 0 ? null : (
              <div key={label}>
                <div style={{ fontSize: 10, color: "rgba(255,255,255,.45)", padding: "10px 8px 4px", letterSpacing: ".06em", textTransform: "uppercase" }}>
                  {label}
                </div>
                {items.map((c) => (
                  <div key={c.id} style={{
                    padding: "9px 10px", borderRadius: 8, cursor: "pointer", marginBottom: 2,
                    background: c.active ? "rgba(255,255,255,.18)" : "transparent",
                    border: c.active ? "1px solid rgba(255,255,255,.25)" : "1px solid transparent",
                  }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {c.filename}
                    </div>
                    <div style={{ fontSize: 11, color: "rgba(255,255,255,.5)", marginTop: 3, display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{
                        fontSize: 10, padding: "1px 7px", borderRadius: 10, fontWeight: 500,
                        background: c.status === "done" ? "rgba(0,174,239,.25)" : c.status === "error" ? "rgba(226,75,74,.25)" : "rgba(255,200,80,.2)",
                        color:      c.status === "done" ? "#7FDBF7"             : c.status === "error" ? "#F09595"             : "#FFD97D",
                      }}>
                        {c.status === "done" ? "Completed" : c.status === "error" ? "Failed" : "Processing"}
                      </span>
                      {formatDate(c.timestamp)}
                    </div>
                  </div>
                ))}
              </div>
            )
            )
          )}
        </div>

        {/* User footer */}
        <div style={{ padding: "12px 14px", borderTop: "1px solid rgba(255,255,255,.12)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
            <div style={{ width: 32, height: 32, borderRadius: "50%", background: CAP.light, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 600, color: "#fff" }}>
              CU
            </div>
            <div>
              <div style={{ fontSize: 12, fontWeight: 500, color: "#fff" }}>Connected User</div>
              <div style={{ fontSize: 10, color: "rgba(255,255,255,.5)" }}>Safety Engineer · Capgemini</div>
            </div>
          </div>
        </div>
      </aside>

      {/* ── MAIN ── */}
      <main style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0, background: "#fff" }}>

        {/* Topbar */}
        <div style={{ padding: "0 20px", height: 56, borderBottom: "1px solid rgba(0,0,0,.08)", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 34, height: 34, borderRadius: 9, background: CAP.pale, display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={CAP.blue} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                <polyline points="14 2 14 8 20 8"/>
                <line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>
              </svg>
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: "#1a1a1a" }}>{uploadedFile?.name || activeFileName || "No File Selected"}</div>
              <div style={{ fontSize: 11, color: "#9ca3af" }}>ISO 26262 Safety Analysis</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {(["TCL 3", "TCL 2", "TCL 1"] as ClassificationLevel[]).map((lvl) =>
              summary[lvl] ? <AsilBadge key={lvl} level={lvl} small /> : null
            )}
          </div>
        </div>

        {/* Messages */}
        <div style={{ flex: 1, overflowY: "auto", padding: "20px", display: "flex", flexDirection: "column", gap: 16 }}>

          {/* Welcome banner */}
          <div style={{ background: CAP.pale, border: `1px solid ${CAP.pale2}`, borderRadius: 12, padding: "16px 18px", display: "flex", alignItems: "flex-start", gap: 14 }}>
            <div style={{ width: 42, height: 42, borderRadius: 10, background: CAP.blue, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="11" width="18" height="10" rx="2"/>
                <circle cx="12" cy="5" r="2"/><path d="M12 7v4"/>
              </svg>
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, color: CAP.dark }}>ISO 26262 Intelligent Assistant — Capgemini SafetyAI</div>
              <div style={{ fontSize: 12, color: CAP.blue, marginTop: 3, lineHeight: 1.5 }}>
                Import Excel File · Analyze and Classify According to ISO 26262 · Export Completed Excel Report
              </div>
              <div style={{ fontSize: 10, color: "#9ca3af", textTransform: "uppercase", letterSpacing: ".04em", marginTop: 10 }}>
                Possible classification outcomes
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                {(["TCL 3", "TCL 2", "TCL 1", "Qualified", "Not Qualified"] as ClassificationLevel[]).map((lvl) => (
                  <AsilBadge key={lvl} level={lvl} small />
                ))}
              </div>
            </div>
          </div>

          {/* État vide — bloc informatif (non cliquable), la zone de dépôt
              fonctionnelle reste en bas, séparée */}
          {messages.length === 0 && (
            <div style={{
              flex: 1, display: "flex", flexDirection: "column", alignItems: "center",
              justifyContent: "center", textAlign: "center", gap: 12, padding: "20px",
            }}>
              <div style={{
                width: 56, height: 56, borderRadius: "50%", background: CAP.pale,
                display: "flex", alignItems: "center", justifyContent: "center",
              }}>
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke={CAP.blue} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="16 16 12 12 8 16"/>
                  <line x1="12" y1="12" x2="12" y2="21"/>
                  <path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/>
                </svg>
              </div>
              <div style={{ fontSize: 13.5, fontWeight: 600, color: "#4b5563" }}>
                No analysis yet
              </div>
              <div style={{ fontSize: 12.5, color: "#9ca3af", maxWidth: 320, lineHeight: 1.6 }}>
                Upload an Excel file below to start your first ISO 26262 tool classification.
              </div>
            </div>
          )}

          {/* Message list */}
          {messages.map((msg) => {
            // Le message AI "en cours" n'est pas affiché comme une petite bulle
            // de chat : il laisse place au gros loader ludique ci-dessous,
            // bien plus visible et agréable à regarder pendant l'attente.
            if (msg.role === "ai" && msg.isLoading) return null;

            return (
            <div key={msg.id} style={{ display: "flex", gap: 10, flexDirection: msg.role === "user" ? "row-reverse" : "row", alignItems: "flex-start" }}>
              <div style={{
                width: 30, height: 30, borderRadius: "50%", flexShrink: 0,
                background: msg.role === "ai" ? CAP.blue : CAP.pale2,
                display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: 10, fontWeight: 600,
                color: msg.role === "ai" ? "#fff" : CAP.dark,
              }}>
                {msg.role === "ai" ? "AI" : "CU"}
              </div>

              <div style={{ flex: msg.role === "ai" ? 1 : undefined, maxWidth: msg.role === "user" ? "78%" : undefined }}>
                <div style={{
                  borderRadius: 12,
                  borderTopLeftRadius:  msg.role === "ai"   ? 4 : 12,
                  borderTopRightRadius: msg.role === "user" ? 4 : 12,
                  padding: "10px 14px", fontSize: 13, lineHeight: 1.55,
                  background: msg.role === "user" ? CAP.blue : "#f7f8fa",
                  color:      msg.role === "user" ? "#fff"   : "#1a1a1a",
                  border:     msg.role === "ai"   ? "1px solid rgba(0,0,0,.08)" : "none",
                }}>
                  {/* File chip */}
                  {msg.file && (
                    <div style={{ display: "flex", alignItems: "center", gap: 9, background: "rgba(0,174,239,.15)", border: "1px solid rgba(0,174,239,.35)", borderRadius: 8, padding: "7px 11px", marginBottom: 8 }}>
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#7FDBF7" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                        <polyline points="14 2 14 8 20 8"/>
                      </svg>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>{msg.file.name}</div>
                        <div style={{ fontSize: 10, color: "rgba(255,255,255,.6)" }}>{msg.file.size}</div>
                      </div>
                    </div>
                  )}

                  {msg.text}

                  {/* Results card */}
                  {msg.results && (
                    <div style={{ background: "#fff", border: "1px solid rgba(0,0,0,.08)", borderRadius: 8, overflow: "hidden", marginTop: 10 }}>
                      <div style={{ padding: "9px 14px", background: CAP.pale, borderBottom: `1px solid ${CAP.pale2}`, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: CAP.dark, display: "flex", alignItems: "center", gap: 6 }}>
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={CAP.blue} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
                            <polyline points="9 12 11 14 15 10"/>
                          </svg>
                          Classification Results
                        </div>
                        <span style={{ fontSize: 11, color: CAP.blue, fontWeight: 500 }}>{msg.results.length} processed</span>
                      </div>

                      {msg.results.map((r, i) => (
                        <div key={r.id} style={{
                          display: "flex", alignItems: "center", justifyContent: "space-between",
                          padding: "7px 14px", gap: 8,
                          borderBottom: i < msg.results!.length - 1 ? "1px solid rgba(0,0,0,.06)" : "none",
                          fontSize: 12.5,
                        }}>
                          <span style={{ color: "#6b7280", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {r.id} · {r.label}
                          </span>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            {r.expertReviewRequired && <ReviewBadge confidence={r.ragConfidence} />}
                            <AsilBadge level={r.asil} small />
                          </div>
                        </div>
                      ))}

                      {/* Summary bar — dynamique */}
                      <div style={{ display: "flex", borderTop: "1px solid rgba(0,0,0,.08)", background: "#f7f8fa" }}>
                        {(["TCL 1", "TCL 2", "TCL 3", "Not Qualified"] as ClassificationLevel[]).map((level, i, arr) => {
                          const count = msg.results!.filter((r) => r.asil === level).length;
                          return (
                            <div key={level} style={{ flex: 1, textAlign: "center", padding: "10px 8px", borderRight: i < arr.length - 1 ? "1px solid rgba(0,0,0,.08)" : "none" }}>
                              <div style={{ fontSize: 18, fontWeight: 600, color: ASIL_COLORS[level].text }}>{count}</div>
                              <div style={{ fontSize: 10, color: "#9ca3af", marginTop: 2 }}>{level}</div>
                            </div>
                          );
                        })}
                      </div>

                      {/* Bandeau cas à revoir par un expert */}
                      {!!msg.nbReviewRequired && (
                        <div style={{
                          padding: "8px 14px", fontSize: 11.5, color: "#8A5A00",
                          background: "#FFF9EF", borderTop: "1px solid #F2D8A8",
                          display: "flex", alignItems: "center", gap: 6,
                        }}>
                          ⚠ {msg.nbReviewRequired} case{msg.nbReviewRequired > 1 ? "s" : ""} flagged for expert review (low retrieval confidence)
                        </div>
                      )}
                    </div>
                  )}

                  {/* Download button — connecté à /api/download/{result_id} */}
                  {msg.results && msg.resultId && (
                    <a href={`${API_BASE}/api/download/${msg.resultId}`} download style={{ textDecoration: "none" }}>
                      <button style={{
                        fontSize: 12, padding: "6px 14px",
                        border: `1px solid ${CAP.blue}`, borderRadius: 8,
                        background: "transparent", cursor: "pointer",
                        color: CAP.blue, display: "inline-flex", alignItems: "center", gap: 5,
                        marginTop: 10, fontWeight: 500,
                      }}>
                        ↓ Download Report.xlsx
                      </button>
                    </a>
                  )}
                </div>

                <div style={{ fontSize: 10, color: "#9ca3af", marginTop: 4, textAlign: msg.role === "user" ? "right" : "left" }}>
                  {msg.time}{msg.duration ? ` · ${msg.duration}` : ""}
                </div>
              </div>
            </div>
            );
          })}

          {/* Gros loader ludique — visible et central pendant le traitement,
              à la place de la petite bulle IA */}
          {(() => {
            const loadingMessage = messages.find((m) => m.role === "ai" && m.isLoading);
            return loadingMessage
              ? <FunAnalysisLoader currentStepKey={loadingMessage.loadingStep} />
              : null;
          })()}

          <div ref={messagesEndRef} />
        </div>

        {/* Input zone */}
        <div style={{ padding: "12px 18px 16px", borderTop: "1px solid rgba(0,0,0,.08)" }}>

          {/* Erreur */}
          {error && (
            <div style={{ background: "#FCEBEB", border: "1px solid #F3C5C5", borderRadius: 8, padding: "8px 12px", marginBottom: 10, fontSize: 12, color: "#A32D2D" }}>
              {error}
            </div>
          )}

          {/* Drop zone — masquée après envoi, réapparaît sur "+ New Analysis" */}
          {showDropZone && !uploadedFile && (
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              style={{
                border: `1.5px dashed ${isDragging ? CAP.blue : CAP.pale2}`,
                borderRadius: 8, padding: "14px",
                display: "flex", alignItems: "center", gap: 14,
                marginBottom: 10, cursor: "pointer",
                background: isDragging ? CAP.pale : "transparent",
                transition: "background .15s",
              }}
            >
              <div style={{ width: 38, height: 38, borderRadius: 9, background: CAP.pale, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={CAP.blue} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="16 16 12 12 8 16"/>
                  <line x1="12" y1="12" x2="12" y2="21"/>
                  <path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/>
                </svg>
              </div>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: "#6b7280" }}>Drag and drop your Excel file here or click to browse</div>
                <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>Supported formats: .xlsx, .xls · Max size: 10 MB</div>
              </div>
              <input ref={fileInputRef} type="file" accept=".xlsx,.xls" style={{ display: "none" }} onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])} />
            </div>
          )}

          {/* File chip */}
          {uploadedFile && (
            <div style={{ border: `1px solid ${CAP.pale2}`, borderRadius: 8, padding: "8px 12px", display: "flex", alignItems: "center", gap: 9, marginBottom: 10, background: CAP.pale }}>
              <div style={{ width: 30, height: 30, borderRadius: 7, background: "#fff", display: "flex", alignItems: "center", justifyContent: "center" }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke={CAP.blue} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                  <polyline points="14 2 14 8 20 8"/>
                </svg>
              </div>
              <span style={{ flex: 1, fontSize: 12, fontWeight: 500, color: CAP.dark }}>{uploadedFile.name}</span>
              <span style={{ fontSize: 11, color: CAP.blue }}>{Math.round(uploadedFile.size / 1024)} KB</span>
              <button onClick={removeFile} style={{ background: "none", border: "none", cursor: "pointer", color: CAP.blue, fontSize: 16, lineHeight: 1, padding: 0 }}>×</button>
            </div>
          )}

          {/* Analyze — supprimé le champ texte "Ask a question", non fonctionnel
              pour le moment. Le bouton reste, actif seulement si un fichier a
              été sélectionné. */}
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              onClick={handleAnalyze} disabled={loading || !uploadedFile}
              style={{
                padding: "0 20px", height: 40, borderRadius: 8,
                background: (loading || !uploadedFile) ? "#9ca3af" : CAP.blue,
                color: "#fff", border: "none", fontSize: 13, fontWeight: 600,
                cursor: (loading || !uploadedFile) ? "not-allowed" : "pointer",
                display: "flex", alignItems: "center", gap: 7, whiteSpace: "nowrap",
              }}
            >
              {loading ? "Analyzing…" : "⚡ Analyze"}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}