"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Circle, FileUp, Loader2, Square, Terminal, XCircle } from "lucide-react";
import { PageHeader, GlassCard } from "@/components/ui/glass-card";
import { authFetch } from "@/lib/auth/client";
import { cn } from "@/lib/utils";

type StageStatus = "waiting" | "running" | "completed" | "failed";
type LogLevel = "success" | "warning" | "error" | "info";

interface OfflineDocumentInfo {
  fileName: string;
  fileSize: number;
  sha256: string;
  uploadTime: string;
  totalPages: number;
  estimatedProcessingTime: string;
}

interface OfflineSummary {
  pages: number;
  characters: number;
  clauses: number;
  obligations: number;
  compliance: number;
  operations: number;
  risk: number;
  it: number;
  security: number;
  duplicateClauses: number;
  processingTimeMs: number;
  databaseRecordsCreated: number;
}

interface OfflineEvent {
  type: "stage" | "log" | "summary" | "document" | "done" | "error";
  stage?: string;
  status?: StageStatus;
  progress?: number;
  message?: string;
  level?: LogLevel;
  summary?: OfflineSummary;
  document?: OfflineDocumentInfo;
}

interface LogEntry {
  time: string;
  message: string;
  level: LogLevel;
}

const PIPELINE = [
  "Upload",
  "Checksum",
  "Duplicate Detection",
  "PDF Parsing",
  "Text Extraction",
  "Document Classification",
  "Chapter Detection",
  "Clause Detection",
  "Obligation Extraction",
  "Department Mapping",
  "Priority Assignment",
  "Frequency Detection",
  "Evidence Detection",
  "MAP Generation",
  "Database Save",
  "Completed",
];

const makeInitialStages = () =>
  PIPELINE.map((name) => ({
    name,
    status: "waiting" as StageStatus,
    progress: 0,
    message: "",
  }));

function formatBytes(bytes: number): string {
  if (!bytes) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value?: string): string {
  if (!value) return "-";
  return new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" });
}

function statusClasses(status: StageStatus): string {
  if (status === "completed") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
  if (status === "running") return "border-[#b0c6ff]/40 bg-[#b0c6ff]/10 text-[#b0c6ff]";
  if (status === "failed") return "border-red-500/40 bg-red-500/10 text-red-300";
  return "border-[#424655]/30 bg-[#122131]/60 text-[#8c90a1]";
}

function logClasses(level: LogLevel): string {
  if (level === "success") return "text-emerald-300";
  if (level === "warning") return "text-amber-300";
  if (level === "error") return "text-red-300";
  return "text-[#d4e4fa]";
}

function StageIcon({ status }: { status: StageStatus }) {
  if (status === "completed") return <CheckCircle2 className="h-4 w-4" />;
  if (status === "running") return <Loader2 className="h-4 w-4 animate-spin" />;
  if (status === "failed") return <XCircle className="h-4 w-4" />;
  return <Circle className="h-4 w-4" />;
}

function SummaryGrid({ summary }: { summary: OfflineSummary | null }) {
  const items = [
    ["Pages", summary?.pages],
    ["Characters", summary?.characters?.toLocaleString("en-IN")],
    ["Clauses", summary?.clauses],
    ["Obligations", summary?.obligations],
    ["Compliance", summary?.compliance],
    ["Operations", summary?.operations],
    ["Risk", summary?.risk],
    ["IT", summary?.it],
    ["Security", summary?.security],
    ["Duplicate Clauses", summary?.duplicateClauses],
    ["Processing Time", summary ? `${(summary.processingTimeMs / 1000).toFixed(1)}s` : undefined],
    ["DB Records", summary?.databaseRecordsCreated],
  ];

  return (
    <GlassCard className="p-0 overflow-hidden" hover={false}>
      <div className="border-b border-white/[0.06] px-4 py-3">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c90a1]">Summary Card</h3>
      </div>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
        {items.map(([label, value]) => (
          <div key={label} className="border-b border-r border-white/[0.04] p-3">
            <p className="text-[10px] uppercase tracking-[0.05em] text-[#8c90a1]">{label}</p>
            <p className="mt-1 text-lg font-semibold tabular-nums text-[#d4e4fa]">{value ?? "-"}</p>
          </div>
        ))}
      </div>
    </GlassCard>
  );
}

export default function OfflineUploadPage() {
  const [isDragging, setIsDragging] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [stages, setStages] = useState(makeInitialStages);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [documentInfo, setDocumentInfo] = useState<OfflineDocumentInfo | null>(null);
  const [summary, setSummary] = useState<OfflineSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const overallProgress = useMemo(() => {
    const completed = stages.filter((stage) => stage.status === "completed").length;
    const running = stages.find((stage) => stage.status === "running")?.progress ?? 0;
    return Math.min(100, Math.round(((completed + running / 100) / stages.length) * 100));
  }, [stages]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" });
  }, [logs]);

  const appendLog = (message: string, level: LogLevel = "info") => {
    setLogs((current) => [
      ...current,
      {
        time: new Date().toLocaleTimeString("en-IN", { hour12: false, timeZone: "Asia/Kolkata" }),
        message,
        level,
      },
    ]);
  };

  const applyEvent = (event: OfflineEvent) => {
    if (event.type === "stage" && event.stage && event.status) {
      setStages((current) =>
        current.map((stage) =>
          stage.name === event.stage
            ? { ...stage, status: event.status ?? stage.status, progress: event.progress ?? stage.progress, message: event.message ?? "" }
            : stage
        )
      );
    }
    if (event.type === "log" && event.message) appendLog(event.message, event.level ?? "info");
    if (event.type === "document" && event.document) setDocumentInfo(event.document);
    if (event.type === "summary" && event.summary) setSummary(event.summary);
    if (event.type === "error") {
      setError(event.message ?? "Offline processing failed");
      setStages((current) => current.map((stage) => (stage.status === "running" ? { ...stage, status: "failed" } : stage)));
    }
  };

  const processFile = useCallback(
    async (file: File) => {
      if (isProcessing) return;
      setStages(makeInitialStages());
      setLogs([]);
      setDocumentInfo(null);
      setSummary(null);
      setError(null);

      if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
        setError("Offline Upload accepts PDF files only.");
        return;
      }

      setIsProcessing(true);
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const form = new FormData();
        form.append("file", file);
        const response = await authFetch("/api/offline-upload", {
          method: "POST",
          body: form,
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          const body = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
          throw new Error(body.error ?? "Offline processing request failed");
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) applyEvent(JSON.parse(line) as OfflineEvent);
          }
        }
        if (buffer.trim()) applyEvent(JSON.parse(buffer) as OfflineEvent);
      } catch (err) {
        if ((err as Error).name === "AbortError") {
          appendLog("Offline processing cancelled", "warning");
          setError("Processing cancelled.");
        } else {
          const message = err instanceof Error ? err.message : "Offline processing failed";
          appendLog(message, "error");
          setError(message);
        }
      } finally {
        setIsProcessing(false);
        abortRef.current = null;
      }
    },
    [isProcessing]
  );

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (file) void processFile(file);
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Offline Upload"
        description="Process PDFs with local parsing, checksum dedupe, regex rules, and deterministic MAP generation."
        actions={
          isProcessing ? (
            <button
              onClick={() => abortRef.current?.abort()}
              className="inline-flex items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-sm font-semibold text-red-300 transition-colors hover:bg-red-500/20"
            >
              <Square className="h-4 w-4" />
              Cancel
            </button>
          ) : null
        }
      />

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <div className="space-y-5 xl:col-span-5">
          <GlassCard className="p-0 overflow-hidden" hover={false}>
            <div
              onDragOver={(event) => {
                event.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node)) setIsDragging(false);
              }}
              onDrop={(event) => {
                event.preventDefault();
                setIsDragging(false);
                handleFiles(event.dataTransfer.files);
              }}
              onClick={() => inputRef.current?.click()}
              className={cn(
                "min-h-[320px] cursor-pointer border-2 border-dashed p-8 transition-colors",
                isDragging ? "border-[#b0c6ff]/70 bg-[#122131]/80" : "border-[#424655]/40 bg-[#051424]/30 hover:border-[#b0c6ff]/40"
              )}
            >
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="hidden"
                onChange={(event) => {
                  handleFiles(event.target.files);
                  event.target.value = "";
                }}
              />
              <div className="flex h-full min-h-[260px] flex-col items-center justify-center text-center">
                <div className="mb-5 flex h-16 w-16 items-center justify-center rounded-lg border border-[#b0c6ff]/20 bg-[#b0c6ff]/10">
                  <FileUp className="h-8 w-8 text-[#b0c6ff]" />
                </div>
                <h3 className="text-xl font-semibold text-[#d4e4fa]">Drag and Drop PDF</h3>
                <p className="mt-2 max-w-sm text-sm text-[#8c90a1]">
                  The selected PDF is processed by the local offline pipeline. No AI model is called.
                </p>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    inputRef.current?.click();
                  }}
                  className="mt-6 rounded-lg bg-[#b0c6ff] px-5 py-2.5 text-sm font-semibold text-[#002d6f] transition-colors hover:bg-[#568dff] hover:text-white"
                >
                  Browse File
                </button>
              </div>
            </div>
          </GlassCard>

          <GlassCard className="p-0 overflow-hidden" hover={false}>
            <div className="border-b border-white/[0.06] px-4 py-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c90a1]">Document Information</h3>
            </div>
            <div className="divide-y divide-white/[0.04]">
              {[
                ["File Name", documentInfo?.fileName],
                ["File Size", documentInfo ? formatBytes(documentInfo.fileSize) : undefined],
                ["SHA-256 Hash", documentInfo?.sha256],
                ["Upload Time", formatDate(documentInfo?.uploadTime)],
                ["Total Pages", documentInfo?.totalPages || undefined],
                ["Estimated Processing Time", documentInfo?.estimatedProcessingTime],
              ].map(([label, value]) => (
                <div key={label} className="grid grid-cols-[150px_minmax(0,1fr)] gap-3 px-4 py-3">
                  <span className="text-xs font-semibold uppercase tracking-[0.05em] text-[#8c90a1]">{label}</span>
                  <span className="break-words text-sm text-[#d4e4fa]">{value || "-"}</span>
                </div>
              ))}
            </div>
          </GlassCard>

          <SummaryGrid summary={summary} />
        </div>

        <div className="space-y-5 xl:col-span-7">
          <GlassCard className="p-0 overflow-hidden" hover={false}>
            <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c90a1]">Offline Processing Status</h3>
              <span className="text-sm font-semibold tabular-nums text-[#b0c6ff]">{overallProgress}%</span>
            </div>
            <div className="h-1 bg-[#273647]">
              <motion.div className="h-full bg-[#b0c6ff]" animate={{ width: `${overallProgress}%` }} transition={{ duration: 0.25 }} />
            </div>
            <div className="grid grid-cols-1 gap-2 p-4 md:grid-cols-2">
              {stages.map((stage, index) => (
                <div key={stage.name}>
                  <div className={cn("flex items-center gap-3 rounded-lg border px-3 py-2", statusClasses(stage.status))}>
                    <StageIcon status={stage.status} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold">{stage.name}</span>
                        <span className="text-[10px] uppercase tracking-[0.05em]">{stage.status}</span>
                      </div>
                      {stage.message ? <p className="mt-0.5 truncate text-xs opacity-80">{stage.message}</p> : null}
                    </div>
                  </div>
                  {index < stages.length - 1 ? <div className="ml-5 h-3 w-px bg-[#424655]/50 md:hidden" /> : null}
                </div>
              ))}
            </div>
          </GlassCard>

          <GlassCard className="p-0 overflow-hidden" hover={false}>
            <div className="flex items-center justify-between border-b border-white/[0.06] px-4 py-3">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-[#8c90a1]" />
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#8c90a1]">Live Logs</h3>
              </div>
              {error ? (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-red-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Attention
                </span>
              ) : null}
            </div>
            <div ref={logRef} className="h-[360px] overflow-y-auto bg-[#020812] p-4 font-mono text-sm leading-6">
              {logs.length === 0 ? (
                <p className="text-[#424655]">Waiting for PDF...</p>
              ) : (
                logs.map((log, index) => (
                  <div key={`${log.time}-${index}`} className={cn("grid grid-cols-[80px_minmax(0,1fr)] gap-3", logClasses(log.level))}>
                    <span className="text-[#8c90a1]">{log.time}</span>
                    <span className="break-words">{log.message}</span>
                  </div>
                ))
              )}
            </div>
          </GlassCard>
        </div>
      </div>
    </div>
  );
}
