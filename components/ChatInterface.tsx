'use client';

import { useState, useRef, useEffect, useCallback } from 'react';
import Papa from 'papaparse';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer,
} from 'recharts';

// ─── Types ────────────────────────────────────────────────────────────────────

type Message = { role: 'user' | 'assistant'; content: string };

type CsvInfo = {
  headers: string[];
  rows: string[][];
  filename: string;
  text: string;
};

type SavedCsv = CsvInfo & { id: string; uploadedAt: number };

type Session = {
  id: string;
  title: string;
  messages: Message[];
  csv: CsvInfo | null;
  suggestions: string[];
  createdAt: number;
};

type ChartConfig = {
  type: 'bar' | 'line' | 'pie';
  title?: string;
  data: Record<string, string | number>[];
  xKey?: string;
  yKeys?: { key: string; label: string; color?: string }[];
};

// ─── Constants ────────────────────────────────────────────────────────────────

const CHART_COLORS = ['#3b82f6', '#60a5fa', '#2563eb', '#93c5fd', '#1d4ed8', '#bfdbfe'];
const LS_SESSIONS = 'daten-chatbot-sessions';
const LS_ACTIVE   = 'daten-chatbot-active-id';
const LS_API_KEY  = 'daten-chatbot-api-key';
const LS_LIBRARY  = 'daten-chatbot-library';

const DEFAULT_SUGGESTIONS = [
  'Welches Produkt hat den höchsten Umsatz?',
  'Zeige mir einen Monatsvergleich als Grafik',
  'Gibt es Ausreißer in den Daten?',
  'Erstelle ein Balkendiagramm der Top 5',
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function newSession(): Session {
  return {
    id: crypto.randomUUID(),
    title: 'Neues Gespräch',
    messages: [],
    csv: null,
    suggestions: DEFAULT_SUGGESTIONS,
    createdAt: Date.now(),
  };
}

const ID_PATTERN = /\b(id|nr|num|nummer|index|key|code|code)\b/i;
const DATE_PATTERN = /\b(datum|date|zeit|time|timestamp|monat|jahr|year|month|day|tag)\b/i;

function generateSuggestions(headers: string[], rows: string[][]): string[] {
  const isNumeric = (h: string) => {
    const idx = headers.indexOf(h);
    const samples = rows.slice(0, 10).map((r) => r[idx]).filter(Boolean);
    return samples.length > 0 && samples.every((v) => !isNaN(parseFloat(v)));
  };

  const numericCols = headers.filter((h) => !DATE_PATTERN.test(h) && !ID_PATTERN.test(h) && isNumeric(h));
  const categoryCols = headers.filter((h) => !ID_PATTERN.test(h) && !DATE_PATTERN.test(h) && !numericCols.includes(h));
  const dateCols = headers.filter((h) => DATE_PATTERN.test(h));

  const s: string[] = [];

  if (categoryCols[0] && numericCols[0])
    s.push(`Welche ${categoryCols[0]} hat den höchsten ${numericCols[0]}?`);

  if (categoryCols[0] && numericCols[0])
    s.push(`Erstelle ein Balkendiagramm: ${categoryCols[0]} vs. ${numericCols[0]}`);

  if (dateCols[0] && numericCols[0])
    s.push(`Zeige den Verlauf von ${numericCols[0]} über ${dateCols[0]} als Liniendiagramm`);
  else if (numericCols[1])
    s.push(`Vergleiche ${numericCols[0]} und ${numericCols[1]} als Liniendiagramm`);
  else if (categoryCols[0])
    s.push(`Zeige die Verteilung von ${categoryCols[0]} als Tortendiagramm`);

  s.push('Fasse die wichtigsten Erkenntnisse zusammen');

  if (s.length < 4) s.push('Gibt es Ausreißer oder auffällige Werte?');

  return s.slice(0, 4);
}

function downloadChart(containerRef: React.RefObject<HTMLDivElement | null>, title: string) {
  const svgEl = containerRef.current?.querySelector('svg');
  if (!svgEl) return;
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('width', '100%'); bg.setAttribute('height', '100%'); bg.setAttribute('fill', '#0f1219');
  clone.insertBefore(bg, clone.firstChild);
  const { width, height } = svgEl.getBoundingClientRect();
  clone.setAttribute('width', String(width)); clone.setAttribute('height', String(height));
  const encoded = btoa(unescape(encodeURIComponent(new XMLSerializer().serializeToString(clone))));
  const canvas = document.createElement('canvas');
  canvas.width = width * 2; canvas.height = height * 2;
  const ctx = canvas.getContext('2d')!; ctx.scale(2, 2);
  const img = new Image();
  img.onload = () => {
    ctx.drawImage(img, 0, 0);
    const a = document.createElement('a');
    a.download = `${title || 'chart'}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
  };
  img.src = `data:image/svg+xml;base64,${encoded}`;
}

function exportAsMarkdown(session: Session) {
  const date = new Date(session.createdAt).toLocaleString('de-DE');
  const lines = [
    `# ${session.title}`,
    `*Exportiert: ${date}*`,
    session.csv ? `*Datei: ${session.csv.filename}*` : '',
    '', '---', '',
    ...session.messages.map((m) => {
      const label = m.role === 'user' ? '**Du**' : '**KI**';
      const content = m.content.replace(/```chart[\s\S]*?```/g, '*[Grafik]*');
      return `${label}: ${content}\n`;
    }),
    '---', '*Exportiert mit Daten-Analyst KI*',
  ];
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${session.title.replace(/[^\w\s-]/g, '')}.md`;
  a.click();
  URL.revokeObjectURL(a.href);
}

function formatTokens(chars: number) {
  const t = Math.round(chars / 4);
  return t >= 1000 ? `${(t / 1000).toFixed(1)}k` : String(t);
}

// ─── ChartBlock ───────────────────────────────────────────────────────────────

function ChartBlock({ json }: { json: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [localType, setLocalType] = useState<'bar' | 'line' | 'pie' | null>(null);

  let config: ChartConfig;
  try { config = JSON.parse(json); }
  catch { return <pre className="text-xs text-red-400 whitespace-pre-wrap font-mono">{json}</pre>; }

  const displayType = localType ?? config.type;
  const xKey = config.xKey ?? 'name';
  const yKeys = config.yKeys ?? [{ key: 'value', label: 'Wert', color: CHART_COLORS[0] }];

  const tooltipStyle = {
    backgroundColor: '#141c28', border: '1px solid #1e2d45',
    borderRadius: '6px', color: '#e2e8f0', fontSize: '12px',
  };

  return (
    <div ref={containerRef} className="my-3 rounded-lg border border-[#1e2d45] bg-[#0f1219] p-4">
      <div className="flex items-center justify-between mb-3">
        {/* Type switcher */}
        <div className="flex gap-1">
          {(['bar', 'line', 'pie'] as const).map((t) => (
            <button key={t} onClick={() => setLocalType(t)}
              className={`text-[10px] px-2 py-0.5 rounded transition-colors font-medium ${
                displayType === t ? 'bg-[#3b82f6] text-white' : 'text-[#334155] hover:text-[#64748b]'
              }`}>
              {t === 'bar' ? 'Balken' : t === 'line' ? 'Linie' : 'Torte'}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          {config.title && (
            <p className="text-[10px] font-semibold text-[#64748b] uppercase tracking-widest">
              {config.title}
            </p>
          )}
          <button onClick={() => downloadChart(containerRef, config.title ?? 'chart')}
            className="text-[#334155] hover:text-[#e2e8f0] transition-colors flex items-center gap-1 text-xs">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M8 2v9M4 8l4 4 4-4M2 14h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            PNG
          </button>
        </div>
      </div>

      <ResponsiveContainer width="100%" height={displayType === 'pie' ? 280 : 240}>
        {displayType === 'pie' ? (
          <PieChart>
            <Pie data={config.data} dataKey="value" nameKey="name" cx="50%" cy="46%" outerRadius={85} innerRadius={32}>
              {config.data.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
            </Pie>
            <Tooltip contentStyle={tooltipStyle}
              formatter={(value, name) => {
                const total = config.data.reduce((s, d) => s + Number(d.value ?? 0), 0);
                const pct = total > 0 ? ((Number(value) / total) * 100).toFixed(1) : '0';
                return [`${value} (${pct}%)`, name];
              }}
            />
            <Legend wrapperStyle={{ fontSize: '12px', paddingTop: '8px' }}
              formatter={(value) => {
                const total = config.data.reduce((s, d) => s + Number(d.value ?? 0), 0);
                const row = config.data.find((d) => d.name === value);
                const pct = row && total > 0 ? ((Number(row.value) / total) * 100).toFixed(1) : '0';
                return <span style={{ color: '#94a3b8' }}>{value} — {pct}%</span>;
              }}
            />
          </PieChart>
        ) : displayType === 'line' ? (
          <LineChart data={config.data}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e2d45" />
            <XAxis dataKey={xKey} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={{ stroke: '#1e2d45' }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} />
            <Legend wrapperStyle={{ fontSize: '12px', color: '#64748b' }} />
            {yKeys.map((y, i) => (
              <Line key={y.key} type="monotone" dataKey={y.key} name={y.label}
                stroke={y.color ?? CHART_COLORS[i % CHART_COLORS.length]} strokeWidth={2} dot={false} />
            ))}
          </LineChart>
        ) : (
          <BarChart data={config.data}>
            <CartesianGrid strokeDasharray="3 3" stroke="#1e2d45" vertical={false} />
            <XAxis dataKey={xKey} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={{ stroke: '#1e2d45' }} tickLine={false} />
            <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
            <Tooltip contentStyle={tooltipStyle} cursor={{ fill: '#1e2d45' }} />
            <Legend wrapperStyle={{ fontSize: '12px', color: '#64748b' }} />
            {yKeys.map((y, i) => (
              <Bar key={y.key} dataKey={y.key} name={y.label}
                fill={y.color ?? CHART_COLORS[i % CHART_COLORS.length]} radius={[3, 3, 0, 0]} />
            ))}
          </BarChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

// ─── Markdown components ──────────────────────────────────────────────────────

const mdComponents = {
  p:      ({ children }: { children?: React.ReactNode }) => <p className="mb-2 last:mb-0 text-[#e2e8f0]">{children}</p>,
  strong: ({ children }: { children?: React.ReactNode }) => <strong className="text-[#60a5fa] font-semibold">{children}</strong>,
  ul:     ({ children }: { children?: React.ReactNode }) => <ul className="list-disc list-inside mb-2 space-y-1 text-[#e2e8f0]">{children}</ul>,
  ol:     ({ children }: { children?: React.ReactNode }) => <ol className="list-decimal list-inside mb-2 space-y-1 text-[#e2e8f0]">{children}</ol>,
  li:     ({ children }: { children?: React.ReactNode }) => <li>{children}</li>,
  table:  ({ children }: { children?: React.ReactNode }) => (
    <div className="overflow-x-auto my-2"><table className="border-collapse text-xs w-full">{children}</table></div>
  ),
  th: ({ children }: { children?: React.ReactNode }) => (
    <th className="border border-[#1e2d45] px-3 py-1.5 bg-[#141c28] text-[#64748b] text-left font-semibold uppercase tracking-wider text-[10px]">{children}</th>
  ),
  td: ({ children }: { children?: React.ReactNode }) => (
    <td className="border border-[#1e2d45] px-3 py-1.5 text-[#e2e8f0]">{children}</td>
  ),
  code: ({ children }: { children?: React.ReactNode }) => (
    <code className="bg-[#141c28] border border-[#1e2d45] px-1.5 py-0.5 rounded text-[#60a5fa] text-xs font-mono">{children}</code>
  ),
};

function renderContent(content: string, isStreaming = false) {
  const openIdx = content.lastIndexOf('```chart');
  const hasOpenBlock = openIdx !== -1 && !content.slice(openIdx + 7).includes('```');
  const renderText = hasOpenBlock ? content.slice(0, openIdx) : content;

  const elements = renderText.split(/(```chart[\s\S]*?```)/g).map((part, i) => {
    const match = part.match(/^```chart\n?([\s\S]*?)```$/);
    if (match) return <ChartBlock key={i} json={match[1].trim()} />;
    if (!part.trim()) return null;
    return <ReactMarkdown key={i} remarkPlugins={[remarkGfm]} components={mdComponents}>{part}</ReactMarkdown>;
  });

  if (hasOpenBlock && isStreaming) {
    elements.push(
      <div key="chart-loading" className="my-3 rounded-lg border border-[#1e2d45] bg-[#0f1219] p-4 h-16 flex items-center justify-center gap-1.5">
        {[0, 150, 300].map((d) => (
          <span key={d} className="w-1 h-1 bg-[#3b82f6] rounded-full animate-bounce" style={{ animationDelay: `${d}ms` }} />
        ))}
      </div>
    );
  }
  return elements;
}

// ─── Settings Modal ────────────────────────────────────────────────────────────

function SettingsModal({ apiKey, onSave, onClose }: {
  apiKey: string;
  onSave: (key: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(apiKey);
  return (
    <div className="fixed inset-0 bg-black/70 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-[#0f1219] border border-[#1e2d45] rounded-xl p-6 w-full max-w-md" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-sm font-semibold text-[#e2e8f0] mb-1">Einstellungen</h2>
        <p className="text-xs text-[#64748b] mb-5">Der API Key wird nur lokal im Browser gespeichert.</p>

        <label className="text-[10px] font-semibold tracking-widest text-[#64748b] uppercase block mb-2">
          Anthropic API Key
        </label>
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="sk-ant-..."
          className="w-full bg-[#1a2540] border border-[#2d3f5e] rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-[#475569] outline-none focus:border-[#3b82f6] font-mono mb-5"
        />

        <div className="flex gap-2 justify-end">
          <button onClick={onClose}
            className="text-xs text-[#64748b] hover:text-[#e2e8f0] border border-[#1e2d45] rounded-lg px-3 py-2 transition-colors">
            Abbrechen
          </button>
          <button onClick={() => onSave(draft)}
            className="text-xs bg-[#3b82f6] hover:bg-[#2563eb] text-white rounded-lg px-4 py-2 font-semibold transition-colors">
            Speichern
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Main Component ────────────────────────────────────────────────────────────

export default function ChatInterface() {
  const [sessions, setSessions]       = useState<Session[]>([]);
  const [activeId, setActiveId]       = useState<string>('');
  const [csvLibrary, setCsvLibrary]   = useState<SavedCsv[]>([]);
  const [apiKey, setApiKey]           = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [input, setInput]             = useState('');
  const [loading, setLoading]         = useState(false);
  const [csvLoading, setCsvLoading]   = useState(false);
  const [dragOver, setDragOver]       = useState(false);
  const [showWarning, setShowWarning] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);

  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef    = useRef<HTMLTextAreaElement>(null);
  const fileInputRef   = useRef<HTMLInputElement>(null);
  const initialized    = useRef(false);
  const abortRef       = useRef<AbortController | null>(null);

  const active = sessions.find((s) => s.id === activeId);

  // ── Persistence: load ──────────────────────────────────────────────────────

  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;
    try {
      const savedKey = localStorage.getItem(LS_API_KEY);
      if (savedKey) setApiKey(savedKey);

      const savedLib = localStorage.getItem(LS_LIBRARY);
      if (savedLib) setCsvLibrary(JSON.parse(savedLib));

      const saved = localStorage.getItem(LS_SESSIONS);
      const savedActiveId = localStorage.getItem(LS_ACTIVE);
      if (saved) {
        const parsed: Session[] = JSON.parse(saved);
        if (parsed.length > 0) {
          setSessions(parsed);
          setActiveId(parsed.find((s) => s.id === savedActiveId) ? savedActiveId! : parsed[0].id);
          return;
        }
      }
    } catch { /* ignore */ }
    const initial = newSession();
    setSessions([initial]);
    setActiveId(initial.id);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(LS_LIBRARY, JSON.stringify(csvLibrary)); } catch { /* ignore */ }
  }, [csvLibrary]);

  // ── Persistence: save ──────────────────────────────────────────────────────

  useEffect(() => {
    if (!initialized.current || sessions.length === 0) return;
    try {
      localStorage.setItem(LS_SESSIONS, JSON.stringify(sessions));
      localStorage.setItem(LS_ACTIVE, activeId);
    } catch { /* quota exceeded */ }
  }, [sessions, activeId]);

  // ── Scroll ─────────────────────────────────────────────────────────────────

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [active?.messages]);

  // ── Helpers ────────────────────────────────────────────────────────────────

  function updateSession(id: string, updates: Partial<Session>) {
    setSessions((prev) => prev.map((s) => (s.id === id ? { ...s, ...updates } : s)));
  }

  function createNewSession() {
    const s = newSession();
    setSessions((prev) => [s, ...prev]);
    setActiveId(s.id);
    setSidebarOpen(false);
  }

  function deleteSession(id: string) {
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (remaining.length === 0) {
        const fresh = newSession();
        setActiveId(fresh.id);
        return [fresh];
      }
      if (activeId === id) setActiveId(remaining[0].id);
      return remaining;
    });
  }

  function loadFromLibrary(saved: SavedCsv) {
    if (!active) return;
    const csv: CsvInfo = { headers: saved.headers, rows: saved.rows, filename: saved.filename, text: saved.text };
    const suggestions = generateSuggestions(saved.headers, saved.rows);
    const welcomeMsg: Message = {
      role: 'assistant',
      content: `**${saved.filename}** geladen. Was möchtest du wissen?`,
    };
    const title = active.title === 'Neues Gespräch' ? saved.filename.replace(/\.csv$/i, '') : active.title;
    updateSession(active.id, { csv, suggestions, messages: [welcomeMsg], title });
    setSidebarOpen(false);
  }

  function saveApiKey(key: string) {
    setApiKey(key);
    try { localStorage.setItem(LS_API_KEY, key); } catch { /* ignore */ }
    setSettingsOpen(false);
  }

  const copyMessage = useCallback((content: string, index: number) => {
    navigator.clipboard.writeText(content).then(() => {
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2000);
    });
  }, []);

  function handleFile(file: File) {
    if (!file.name.endsWith('.csv')) return;
    if (!active) return;
    setCsvLoading(true);
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = e.target?.result as string;
      const result = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true });
      const headers = result.meta.fields ?? [];
      const rows = result.data.map((row) => headers.map((h) => row[h] ?? ''));
      const csv: CsvInfo = { headers, rows, filename: file.name, text };
      const suggestions = generateSuggestions(headers, rows);
      const welcomeMsg: Message = {
        role: 'assistant',
        content: `**${file.name}** geladen. Was möchtest du wissen?`,
      };
      const title = active.title === 'Neues Gespräch' ? file.name.replace(/\.csv$/i, '') : active.title;
      updateSession(active.id, { csv, suggestions, messages: [welcomeMsg], title });
      // Save to library (replace existing entry with same filename)
      setCsvLibrary((prev) => {
        const filtered = prev.filter((f) => f.filename !== file.name);
        return [{ ...csv, id: crypto.randomUUID(), uploadedAt: Date.now() }, ...filtered];
      });
      setSidebarOpen(false);
      setCsvLoading(false);
    };
    reader.onerror = () => setCsvLoading(false);
    reader.readAsText(file, 'UTF-8');
  }

  function resizeTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  async function sendMessage(overrideText?: string) {
    const text = (overrideText ?? input).trim();
    if (!text || !active) return;
    if (!active.csv) { setShowWarning(true); setTimeout(() => setShowWarning(false), 3000); return; }

    const sessionId = active.id;
    const userMsg: Message = { role: 'user', content: text };
    const history = [...active.messages, userMsg];
    const newMessages = [...history, { role: 'assistant' as const, content: '' }];

    updateSession(sessionId, { messages: newMessages });
    setInput('');
    if (textareaRef.current) textareaRef.current.style.height = 'auto';
    setLoading(true);

    try {
      const controller = new AbortController();
      abortRef.current = controller;
      const res = await fetch('/api/chat', {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { 'x-api-key': apiKey } : {}),
        },
        body: JSON.stringify({
          messages: history.map((m) => ({ role: m.role, content: m.content })),
          csvText: active.csv.text,
          filename: active.csv.filename,
        }),
      });
      if (!res.ok || !res.body) {
        if (res.status === 401) throw new Error('auth');
        if (res.status === 429) throw new Error('rate_limit');
        throw new Error('server');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let accumulated = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        accumulated += decoder.decode(value, { stream: true });
        setSessions((prev) => prev.map((s) => {
          if (s.id !== sessionId) return s;
          const msgs = [...s.messages];
          msgs[msgs.length - 1] = { role: 'assistant', content: accumulated };
          return { ...s, messages: msgs };
        }));
      }

      // Generate title after first message
      if (active.title === 'Neues Gespräch') {
        fetch('/api/title', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}) },
          body: JSON.stringify({ userMessage: text, filename: active.csv?.filename }),
        })
          .then((r) => r.json())
          .then(({ title }) => {
            if (!title) return;
            setSessions((prev) => {
              const isDupe = prev.some((s) => s.id !== sessionId && s.title === title);
              const finalTitle = isDupe
                ? `${title} (${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })})`
                : title;
              return prev.map((s) => s.id === sessionId ? { ...s, title: finalTitle } : s);
            });
          })
          .catch(() => {});
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setSessions((prev) => prev.map((s) => {
          if (s.id !== sessionId) return s;
          const msgs = [...s.messages];
          if (msgs[msgs.length - 1]?.content === '') msgs.pop();
          return { ...s, messages: msgs };
        }));
        setLoading(false);
        return;
      }
      const code = err instanceof Error ? err.message : '';
      const errorText =
        code === 'auth'       ? 'API Key ungültig oder nicht gesetzt. Bitte unter "API Key fehlt" eintragen.' :
        code === 'rate_limit' ? 'Anfrage-Limit erreicht. Bitte kurz warten und erneut versuchen.' :
        code === 'server'     ? 'Serverfehler. Bitte später erneut versuchen.' :
                                'Verbindungsfehler. Bitte Internetverbindung prüfen.';
      setSessions((prev) => prev.map((s) => {
        if (s.id !== sessionId) return s;
        const msgs = [...s.messages];
        msgs[msgs.length - 1] = { role: 'assistant', content: errorText };
        return { ...s, messages: msgs };
      }));
    } finally {
      setLoading(false);
    }
  }

  // ── Context estimate ────────────────────────────────────────────────────────

  const contextChars = (active?.messages.reduce((s, m) => s + m.content.length, 0) ?? 0)
    + (active?.csv?.text.length ?? 0);
  const contextWarning = contextChars / 4 > 150_000;

  // ─── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="h-screen flex flex-col bg-[#0a0c10] text-[#e2e8f0] overflow-hidden">

      {/* Settings modal */}
      {settingsOpen && <SettingsModal apiKey={apiKey} onSave={saveApiKey} onClose={() => setSettingsOpen(false)} />}

      {/* Header */}
      <header className="flex items-center justify-between px-5 py-3 border-b border-[#1e2d45] bg-[#0f1219] shrink-0">
        <div className="flex items-center gap-3">
          <button onClick={() => setSidebarOpen((o) => !o)}
            className="md:hidden text-[#64748b] hover:text-[#e2e8f0] transition-colors p-1">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
          </button>
          <div className="w-2 h-2 rounded-full bg-[#3b82f6]" />
          <span className="text-sm font-semibold text-[#e2e8f0]">Daten-Analyst</span>
          {active && active.title !== 'Neues Gespräch' && (
            <span className="text-xs text-[#334155] hidden sm:block truncate max-w-[200px]">— {active.title}</span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {active && active.messages.length > 0 && (
            <button onClick={() => exportAsMarkdown(active)}
              className="flex items-center gap-1.5 text-xs text-[#64748b] hover:text-[#e2e8f0] border border-[#1e2d45] hover:border-[#2d3f5e] bg-[#141c28] rounded-md px-3 py-1.5 transition-all font-medium">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M8 2v9M4 8l4 4 4-4M2 14h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Export
            </button>
          )}
          {active && active.messages.length > 0 && (
            <button onClick={() => updateSession(active.id, { messages: [] })}
              className="flex items-center gap-1.5 text-xs text-[#94a3b8] hover:text-red-400 bg-[#141c28] border border-[#2d3f5e] hover:border-red-900 rounded-md px-3 py-1.5 transition-all font-medium">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M2 4h12M5 4V2.5A1.5 1.5 0 0 1 6.5 1h3A1.5 1.5 0 0 1 11 2.5V4M6 7v5M10 7v5M3 4l1 9.5A1 1 0 0 0 5 14.5h6a1 1 0 0 0 1-1L13 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
              Chat leeren
            </button>
          )}
          <button onClick={() => setSettingsOpen(true)}
            className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md border transition-all ${
              apiKey
                ? 'text-emerald-400 border-emerald-900 bg-emerald-950 hover:border-emerald-700'
                : 'text-amber-400 border-amber-900 bg-amber-950 hover:border-amber-600 animate-pulse'
            }`}
            title={apiKey ? 'API Key hinterlegt' : 'Kein API Key — hier klicken'}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none">
              <circle cx="8" cy="15" r="5" stroke="currentColor" strokeWidth="1.5"/>
              <path d="M13 10l7-7M17 3l2 2M14.5 5.5l2 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
            {apiKey ? 'API Key' : 'API Key fehlt'}
          </button>
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden relative">

        {/* Mobile overlay */}
        {sidebarOpen && (
          <div className="md:hidden fixed inset-0 bg-black/60 z-10" onClick={() => setSidebarOpen(false)} />
        )}

        {/* Sidebar */}
        <aside className={`
          ${sidebarOpen ? 'flex' : 'hidden'} md:flex
          w-60 shrink-0 border-r border-[#1e2d45] bg-[#0f1219] flex-col p-3 gap-4 overflow-y-auto
          fixed md:relative inset-y-0 left-0 z-20 md:z-auto
        `}>

          {/* New chat */}
          <button onClick={createNewSession}
            className="flex items-center gap-2 text-xs font-medium text-[#64748b] hover:text-[#e2e8f0] border border-[#1e2d45] hover:border-[#3b82f6] rounded-lg px-3 py-2 transition-all w-full">
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
              <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
            </svg>
            Neues Gespräch
          </button>

          {/* Session list */}
          <div className="flex flex-col gap-0.5">
            <p className="text-[10px] font-semibold tracking-widest text-[#334155] uppercase px-1 mb-1">Gespräche</p>
            {sessions.map((s) => (
              <div key={s.id} onClick={() => { setActiveId(s.id); setSidebarOpen(false); }}
                className={`group flex items-center gap-2 px-2.5 py-2 rounded-lg cursor-pointer transition-colors ${
                  s.id === activeId ? 'bg-[#141c28] text-[#e2e8f0]' : 'text-[#64748b] hover:bg-[#141c28] hover:text-[#94a3b8]'
                }`}>
                <div className="flex-1 min-w-0">
                  <p className="text-xs truncate">{s.title}</p>
                  <p className="text-[10px] text-[#334155]">
                    {new Date(s.createdAt).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' })}
                  </p>
                </div>
                {deleteConfirm === s.id ? (
                  <div className="flex gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                    <button onClick={() => { deleteSession(s.id); setDeleteConfirm(null); }}
                      className="text-[10px] text-red-400 hover:text-red-300 font-semibold transition-colors">
                      Löschen
                    </button>
                    <span className="text-[#334155] text-[10px]">·</span>
                    <button onClick={() => setDeleteConfirm(null)}
                      className="text-[10px] text-[#64748b] hover:text-[#e2e8f0] transition-colors">
                      Nein
                    </button>
                  </div>
                ) : (
                  <button onClick={(e) => { e.stopPropagation(); setDeleteConfirm(s.id); }}
                    className="opacity-0 group-hover:opacity-100 text-[#334155] hover:text-red-400 transition-all shrink-0">
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                      <path d="M2 2l12 12M14 2L2 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                    </svg>
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Divider */}
          <div className="border-t border-[#1e2d45]" />

          {/* File upload */}
          <div className="flex flex-col gap-2">
            <p className="text-[10px] font-semibold tracking-widest text-[#334155] uppercase">Datei</p>
            <div
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
              onClick={() => fileInputRef.current?.click()}
              className={`border border-dashed rounded-lg p-4 text-center cursor-pointer transition-colors ${
                dragOver ? 'border-[#3b82f6] bg-[#141c28]' : 'border-[#1e2d45] hover:border-[#3b82f6] hover:bg-[#141c28]'
              }`}>
              {csvLoading ? (
                <div className="flex items-center justify-center gap-2 py-1">
                  {[0, 150, 300].map((d) => (
                    <span key={d} className="w-1 h-1 bg-[#3b82f6] rounded-full animate-bounce" style={{ animationDelay: `${d}ms` }} />
                  ))}
                  <span className="text-xs text-[#64748b] ml-1">Wird geladen…</span>
                </div>
              ) : (
                <>
                  <p className="text-xs font-medium text-[#e2e8f0]">CSV hochladen</p>
                  <p className="text-[10px] text-[#334155] mt-0.5">Klicken oder reinziehen</p>
                </>
              )}
              <input ref={fileInputRef} type="file" accept=".csv" className="hidden"
                onChange={(e) => { if (e.target.files?.[0]) handleFile(e.target.files[0]); }} />
            </div>
          </div>

          {/* CSV Library */}
          {csvLibrary.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[10px] font-semibold tracking-widest text-[#334155] uppercase">Gespeicherte Dateien</p>
              {csvLibrary.map((saved) => (
                <div key={saved.id}
                  className="group flex items-center gap-2 px-2.5 py-2 rounded-lg border border-[#1e2d45] hover:border-[#3b82f6] hover:bg-[#141c28] cursor-pointer transition-all"
                  onClick={() => loadFromLibrary(saved)}
                  title="In aktuellem Gespräch laden"
                >
                  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" className="text-[#3b82f6] shrink-0">
                    <rect x="1" y="3" width="14" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.5"/>
                    <path d="M1 7h14" stroke="currentColor" strokeWidth="1.5"/>
                    <path d="M5 3V1M11 3V1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                  </svg>
                  <div className="flex-1 min-w-0">
                    <p className="text-[11px] text-[#94a3b8] group-hover:text-[#e2e8f0] truncate transition-colors">{saved.filename}</p>
                  </div>
                  <button
                    onClick={(e) => { e.stopPropagation(); setCsvLibrary((prev) => prev.filter((f) => f.id !== saved.id)); }}
                    className="opacity-0 group-hover:opacity-100 text-[#334155] hover:text-red-400 transition-all shrink-0"
                    title="Aus Bibliothek entfernen"
                  >
                    <svg width="11" height="11" viewBox="0 0 16 16" fill="none">
                      <path d="M2 2l12 12M14 2L2 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                    </svg>
                  </button>
                </div>
              ))}
            </div>
          )}


          {/* Column overview */}
          {active?.csv && (
            <div className="flex flex-col gap-1.5">
              <p className="text-[10px] font-semibold tracking-widest text-[#334155] uppercase">Spalten</p>
              <div className="flex flex-wrap gap-1">
                {active.csv.headers.map((h) => (
                  <span key={h} className="text-[10px] bg-[#141c28] border border-[#1e2d45] rounded px-1.5 py-0.5 text-[#64748b] truncate max-w-full">{h}</span>
                ))}
              </div>
            </div>
          )}

        </aside>

        {/* Chat */}
        <div className="flex-1 flex flex-col overflow-hidden bg-[#0a0c10] min-w-0">

          <div className="flex-1 overflow-y-auto px-4 md:px-6 py-6 flex flex-col gap-6">
            {!active || active.messages.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center gap-6 text-center px-4">
                {!active?.csv ? (
                  <>
                    <div className="flex flex-col gap-2">
                      <h2 className="text-lg font-semibold text-[#e2e8f0]">CSV-Datei hochladen</h2>
                      <p className="text-sm text-[#64748b] max-w-sm leading-relaxed">
                        Lade eine CSV-Datei hoch und stelle Fragen zu deinen Daten — oder lass dir Grafiken erstellen.
                      </p>
                    </div>
                    <div
                      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                      onDragLeave={() => setDragOver(false)}
                      onDrop={(e) => { e.preventDefault(); setDragOver(false); const f = e.dataTransfer.files[0]; if (f) handleFile(f); }}
                      onClick={() => fileInputRef.current?.click()}
                      className={`border-2 border-dashed rounded-2xl px-16 py-10 cursor-pointer transition-colors flex flex-col items-center gap-3 ${
                        dragOver ? 'border-[#3b82f6] bg-[#141c28]' : 'border-[#1e2d45] hover:border-[#3b82f6] hover:bg-[#0f1219]'
                      }`}>
                      <svg width="32" height="32" viewBox="0 0 24 24" fill="none" className="text-[#3b82f6]">
                        <path d="M12 16V8M12 8l-3 3M12 8l3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                        <path d="M3 15v3a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
                      </svg>
                      <div>
                        <p className="text-sm font-medium text-[#e2e8f0]">CSV hierher ziehen</p>
                        <p className="text-xs text-[#334155] mt-0.5">oder klicken zum Auswählen</p>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex flex-col gap-1.5">
                      <h2 className="text-base font-semibold text-[#e2e8f0]">{active.csv.filename} geladen</h2>
                      <p className="text-sm text-[#334155]">Was möchtest du wissen?</p>
                    </div>
                    <div className="flex flex-wrap gap-2 justify-center max-w-lg">
                      {(active.suggestions ?? DEFAULT_SUGGESTIONS).map((s) => (
                        <button key={s} onClick={() => { setInput(s); textareaRef.current?.focus(); }}
                          className="bg-[#0f1219] border border-[#1e2d45] rounded-lg px-3 py-2 text-xs text-[#64748b] cursor-pointer hover:border-[#3b82f6] hover:text-[#e2e8f0] transition-all text-left">
                          {s}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ) : (
              active.messages.map((m, i) => (
                <div key={i} className={`flex gap-3 group ${m.role === 'user' ? 'flex-row-reverse' : ''}`}>
                  <div className={`w-7 h-7 rounded-md flex items-center justify-center text-[10px] shrink-0 font-semibold ${
                    m.role === 'assistant' ? 'bg-[#141c28] border border-[#1e2d45] text-[#3b82f6]' : 'bg-[#1e2d45] text-[#64748b]'
                  }`}>
                    {m.role === 'assistant' ? 'KI' : 'Du'}
                  </div>

                  <div className={`max-w-[74%] min-w-0 ${m.role === 'user' ? 'flex flex-col items-end' : ''}`}>
                    <div className={`px-4 py-3 rounded-xl text-sm leading-relaxed ${
                      m.role === 'assistant'
                        ? 'bg-[#0f1219] border border-[#1e2d45] rounded-tl-sm'
                        : 'bg-[#141c28] border border-[#1e2d45] rounded-tr-sm text-[#94a3b8]'
                    }`}>
                      {m.role === 'assistant' && m.content === '' && loading ? (
                        <div className="flex gap-1 items-center py-1">
                          {[0, 150, 300].map((d) => (
                            <span key={d} className="w-1 h-1 bg-[#3b82f6] rounded-full animate-bounce" style={{ animationDelay: `${d}ms` }} />
                          ))}
                        </div>
                      ) : m.role === 'assistant' ? (
                        renderContent(m.content, loading && i === active.messages.length - 1)
                      ) : m.content}
                    </div>

                    {m.role === 'assistant' && m.content && (
                      <button onClick={() => copyMessage(m.content, i)}
                        className="mt-1.5 flex items-center gap-1 text-[10px] text-[#334155] hover:text-[#64748b] transition-colors opacity-0 group-hover:opacity-100">
                        {copiedIndex === i ? (
                          <><svg width="11" height="11" viewBox="0 0 16 16" fill="none"><path d="M2 8l4 4 8-8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>Kopiert</>
                        ) : (
                          <><svg width="11" height="11" viewBox="0 0 16 16" fill="none"><rect x="5" y="5" width="9" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>Kopieren</>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
            <div ref={messagesEndRef} />
          </div>

          {showWarning && (
            <div className="mx-6 mb-2 px-3 py-2 bg-[#0f1219] border border-red-900 rounded-lg text-xs text-red-400 text-center">
              Bitte zuerst eine CSV-Datei hochladen
            </div>
          )}

          {/* Input */}
          <div className="px-4 md:px-6 pb-5 pt-4 border-t border-[#1e2d45] bg-[#0f1219] shrink-0">
            <div className="flex gap-2.5 items-end">
              <textarea
                ref={textareaRef}
                value={input}
                onChange={(e) => { setInput(e.target.value); resizeTextarea(); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
                placeholder="Frag mich etwas — oder bitte um eine Grafik..."
                rows={1}
                disabled={loading}
                className="flex-1 bg-[#141c28] border border-[#1e2d45] rounded-xl px-4 py-3 text-sm text-[#e2e8f0] placeholder:text-[#334155] resize-none outline-none leading-relaxed transition-colors focus:border-[#3b82f6] disabled:opacity-50"
                style={{ minHeight: '48px', maxHeight: '120px' }}
              />
              {loading ? (
                <button onClick={() => abortRef.current?.abort()}
                  className="bg-red-600 hover:bg-red-700 h-12 px-4 rounded-xl flex items-center gap-2 text-white text-sm font-semibold transition-all shrink-0">
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                    <rect x="3" y="3" width="10" height="10" rx="1.5" fill="currentColor"/>
                  </svg>
                  Stopp
                </button>
              ) : (
                <button onClick={() => sendMessage()} disabled={!input.trim()}
                  className="bg-[#3b82f6] hover:bg-[#2563eb] hover:scale-105 disabled:opacity-30 disabled:cursor-not-allowed h-12 px-4 rounded-xl flex items-center gap-2 text-white text-sm font-semibold transition-all shrink-0">
                  <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
                    <path d="M2 8h12M8 2l6 6-6 6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                  Senden
                </button>
              )}
            </div>
            {/* Quick suggestion chips */}
            {active?.csv && !input && (
              <div className="flex gap-2 flex-wrap mt-3">
                {(active.suggestions ?? DEFAULT_SUGGESTIONS).map((s) => (
                  <button key={s} onClick={() => { setInput(s); textareaRef.current?.focus(); }}
                    className="text-xs text-[#94a3b8] hover:text-white bg-[#141c28] border border-[#3b82f6]/40 hover:border-[#3b82f6] hover:bg-[#1a2d4a] rounded-lg px-3 py-1.5 transition-all font-medium">
                    {s}
                  </button>
                ))}
              </div>
            )}
            <p className={`text-[10px] mt-2 flex justify-between ${contextWarning ? 'text-amber-600' : 'text-[#334155]'}`}>
              <span>Enter zum Senden · Shift+Enter für neue Zeile</span>
              {contextChars > 0 && (
                <span title="Geschätzte Tokenmenge im Kontext">
                  {contextWarning && '⚠ '}~{formatTokens(contextChars)} Tokens
                </span>
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
