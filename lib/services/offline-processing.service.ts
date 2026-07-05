import { createHash } from "crypto";
import { readFile } from "fs/promises";
import path from "path";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { pdfParserService } from "@/lib/services/pdf-parser.service";
import type { RequestPrincipal } from "@/lib/auth/permissions";

export type OfflineStageStatus = "waiting" | "running" | "completed" | "failed";
export type OfflineLogLevel = "success" | "warning" | "error" | "info";

export interface OfflineProgressEvent {
  type: "stage" | "log" | "summary" | "document" | "done" | "error";
  stage?: string;
  status?: OfflineStageStatus;
  progress?: number;
  message?: string;
  level?: OfflineLogLevel;
  summary?: OfflineSummary;
  document?: OfflineDocumentInfo;
}

export interface OfflineDocumentInfo {
  fileName: string;
  fileSize: number;
  sha256: string;
  uploadTime: string;
  totalPages: number;
  estimatedProcessingTime: string;
}

export interface OfflineSummary {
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

interface OfflineRules {
  departments: Record<string, string[]>;
  priority: Record<"critical" | "high" | "medium" | "low", string[]>;
  frequencies: string[];
  evidence: string[];
  obligationStarts: string[];
}

interface OfflineObligation {
  clause: string;
  text: string;
  department: string;
  priority: "critical" | "high" | "medium" | "low";
  frequency: string;
  evidence: string[];
  dueDate: string;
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

const RULES_PATH = path.join(process.cwd(), "data", "offline-processing-rules.json");

function nowIso(): string {
  return new Date().toISOString();
}

function dueDateForFrequency(frequency: string): string {
  const due = new Date();
  const f = frequency.toLowerCase();
  if (f.includes("24 hours")) due.setDate(due.getDate() + 1);
  else if (f.includes("7 days") || f === "weekly") due.setDate(due.getDate() + 7);
  else if (f.includes("30 days") || f === "monthly") due.setDate(due.getDate() + 30);
  else if (f === "quarterly") due.setDate(due.getDate() + 90);
  else if (f === "annually") due.setDate(due.getDate() + 365);
  else due.setDate(due.getDate() + 90);
  return due.toISOString().split("T")[0];
}

function includesAny(text: string, keywords: string[]): boolean {
  const normalized = text.toLowerCase();
  return keywords.some((keyword) => normalized.includes(keyword.toLowerCase()));
}

function scoreKeywords(text: string, keywords: string[]): number {
  const normalized = text.toLowerCase();
  return keywords.reduce((score, keyword) => score + (normalized.includes(keyword.toLowerCase()) ? 1 : 0), 0);
}

function classifyDepartment(text: string, rules: OfflineRules): string {
  let best = "Compliance";
  let bestScore = -1;
  for (const [department, keywords] of Object.entries(rules.departments)) {
    const score = scoreKeywords(text, keywords);
    if (score > bestScore) {
      best = department;
      bestScore = score;
    }
  }
  return best;
}

function classifyPriority(text: string, rules: OfflineRules): OfflineObligation["priority"] {
  for (const priority of ["critical", "high", "medium", "low"] as const) {
    if (includesAny(text, rules.priority[priority])) return priority;
  }
  return "medium";
}

function detectFrequency(text: string, rules: OfflineRules): string {
  const found = rules.frequencies.find((frequency) => text.toLowerCase().includes(frequency.toLowerCase()));
  return found ?? "quarterly";
}

function detectEvidence(text: string, rules: OfflineRules): string[] {
  const found = rules.evidence.filter((phrase) => text.toLowerCase().includes(phrase.toLowerCase()));
  if (found.length > 0) return found;
  if (text.toLowerCase().includes("audit")) return ["Audit log"];
  if (text.toLowerCase().includes("policy")) return ["Policy document"];
  if (text.toLowerCase().includes("risk")) return ["Risk assessment"];
  if (text.toLowerCase().includes("training")) return ["Training record"];
  return ["Maintain report"];
}

function detectChapters(text: string): string[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.filter((line) =>
    /^(chapter|section)\s+\d+/i.test(line) ||
    /^\d+\.\s+[A-Z][A-Za-z0-9 ,/&()-]{6,}$/.test(line) ||
    /^[A-Z][A-Z0-9 ,/&()-]{8,}$/.test(line)
  );
}

function detectClauses(text: string): { clause: string; text: string }[] {
  const normalized = text.replace(/\r/g, "\n");
  const clauseRegex = /(?:^|\n)\s*((?:[1-9]|[1-9][0-9])\.(?:[1-9]|[1-9][0-9]))\s+([\s\S]*?)(?=\n\s*(?:[1-9]|[1-9][0-9])\.(?:[1-9]|[1-9][0-9])\s+|\n\s*(?:Chapter|Section)\s+\d+|\s*$)/gi;
  const clauses: { clause: string; text: string }[] = [];
  let match: RegExpExecArray | null;
  while ((match = clauseRegex.exec(normalized)) !== null) {
    const body = match[2].replace(/\s+/g, " ").trim();
    if (body.length > 10) clauses.push({ clause: match[1], text: body });
  }
  return clauses;
}

function extractObligations(clauses: { clause: string; text: string }[], rules: OfflineRules): OfflineObligation[] {
  const obligationStart = new RegExp(
    `\\b(${rules.obligationStarts.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`,
    "i"
  );

  return clauses
    .filter((clause) => obligationStart.test(clause.text))
    .map((clause) => {
      const department = classifyDepartment(clause.text, rules);
      const priority = classifyPriority(clause.text, rules);
      const frequency = detectFrequency(clause.text, rules);
      return {
        clause: clause.clause,
        text: clause.text,
        department,
        priority,
        frequency,
        evidence: detectEvidence(clause.text, rules),
        dueDate: dueDateForFrequency(frequency),
      };
    });
}

function uniqueObligations(obligations: OfflineObligation[]): { obligations: OfflineObligation[]; duplicates: number } {
  const seen = new Set<string>();
  const unique: OfflineObligation[] = [];
  let duplicates = 0;
  for (const obligation of obligations) {
    const key = obligation.text.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    unique.push(obligation);
  }
  return { obligations: unique, duplicates };
}

async function loadRules(): Promise<OfflineRules> {
  const raw = await readFile(RULES_PATH, "utf8");
  return JSON.parse(raw) as OfflineRules;
}

function shortTitle(text: string): string {
  return text.length > 120 ? `${text.slice(0, 117).trimEnd()}...` : text;
}

function referenceFor(hash: string, clause: string, index: number): string {
  return `OFF-${hash.slice(0, 12).toUpperCase()}-${clause.replace(".", "-")}-${index + 1}`;
}

function buildSummary(
  pages: number,
  characters: number,
  clauses: number,
  obligations: OfflineObligation[],
  duplicateClauses: number,
  processingTimeMs: number,
  databaseRecordsCreated: number
): OfflineSummary {
  return {
    pages,
    characters,
    clauses,
    obligations: obligations.length,
    compliance: obligations.filter((o) => o.department === "Compliance").length,
    operations: obligations.filter((o) => o.department === "Operations").length,
    risk: obligations.filter((o) => o.department === "Risk Management").length,
    it: obligations.filter((o) => o.department === "IT").length,
    security: obligations.filter((o) => o.department === "Security").length,
    duplicateClauses,
    processingTimeMs,
    databaseRecordsCreated,
  };
}

async function saveAuditLog(
  principal: RequestPrincipal,
  documentId: string | null,
  fileName: string,
  logs: { time: string; level: OfflineLogLevel; message: string }[],
  summary: OfflineSummary,
) {
  const supabase = getSupabaseServerClient();
  await supabase.from("audit_trail").insert({
    action: "document_processed",
    actor: principal.email,
    actor_role: principal.role,
    target: fileName,
    target_id: documentId,
    details: "Offline PDF processing completed with deterministic local rules.",
    severity: summary.databaseRecordsCreated > 0 ? "info" : "warning",
    metadata: {
      mode: "offline_upload",
      no_ai_models: true,
      no_cloud_ai: true,
      logs,
      summary,
    },
    ...(principal.organizationId && { organization_id: principal.organizationId }),
    ...(principal.userId && { actor_user_id: principal.userId }),
  });
}

export async function processOfflinePdf(
  params: {
    fileName: string;
    mimeType: string;
    buffer: Buffer;
    principal: RequestPrincipal;
    signal?: AbortSignal;
  },
  emit: (event: OfflineProgressEvent) => void
): Promise<void> {
  const started = Date.now();
  const logs: { time: string; level: OfflineLogLevel; message: string }[] = [];
  const supabase = getSupabaseServerClient();

  const assertNotCancelled = () => {
    if (params.signal?.aborted) throw new Error("Offline processing cancelled");
  };
  const stage = (name: string, status: OfflineStageStatus, progress: number, message?: string) => {
    emit({ type: "stage", stage: name, status, progress, message });
  };
  const log = (message: string, level: OfflineLogLevel = "info") => {
    const time = new Date().toLocaleTimeString("en-IN", { hour12: false, timeZone: "Asia/Kolkata" });
    logs.push({ time, level, message });
    emit({ type: "log", level, message });
  };

  try {
    for (const name of PIPELINE) stage(name, "waiting", 0);
    stage("Upload", "running", 5);
    log("PDF uploaded");
    if (!params.fileName.toLowerCase().endsWith(".pdf") && params.mimeType !== "application/pdf") {
      throw new Error("Offline Upload accepts PDF files only.");
    }
    stage("Upload", "completed", 100);

    assertNotCancelled();
    stage("Checksum", "running", 15);
    const sha256 = createHash("sha256").update(params.buffer).digest("hex");
    log("SHA256 generated");
    stage("Checksum", "completed", 100);

    const uploadTime = nowIso();
    const docInfo: OfflineDocumentInfo = {
      fileName: params.fileName,
      fileSize: params.buffer.length,
      sha256,
      uploadTime,
      totalPages: 0,
      estimatedProcessingTime: "Calculating",
    };
    emit({ type: "document", document: docInfo });

    assertNotCancelled();
    stage("Duplicate Detection", "running", 20);
    let duplicateQuery = supabase
      .from("documents")
      .select("id, name, metadata, obligations_extracted")
      .eq("checksum_sha256", sha256)
      .eq("status", "processed")
      .contains("metadata", { mode: "offline_upload" })
      .limit(1);
    duplicateQuery = params.principal.organizationId
      ? duplicateQuery.eq("organization_id", params.principal.organizationId)
      : duplicateQuery.is("organization_id", null);
    const { data: duplicateRows } = await duplicateQuery;
    const duplicate = duplicateRows?.[0] as { id: string; obligations_extracted?: number | null; metadata?: Record<string, unknown> } | undefined;

    if (duplicate) {
      log("Duplicate PDF detected", "warning");
      log("Skipping extraction", "warning");
      log("Loading existing obligations", "info");
      stage("Duplicate Detection", "completed", 100);
      for (const name of PIPELINE.slice(3, -1)) stage(name, "completed", 100, "Reused existing offline results");
      stage("Completed", "completed", 100);
      const metadataSummary = duplicate.metadata?.offline_summary as OfflineSummary | undefined;
      const summary = metadataSummary ?? buildSummary(0, 0, 0, [], 0, Date.now() - started, 0);
      await saveAuditLog(params.principal, duplicate.id, params.fileName, logs, summary);
      emit({ type: "summary", summary });
      emit({ type: "done", message: "Duplicate PDF detected. Existing offline results reused." });
      return;
    }
    log("Duplicate check passed", "success");
    stage("Duplicate Detection", "completed", 100);

    assertNotCancelled();
    stage("PDF Parsing", "running", 30);
    const parsed = await pdfParserService.parse(params.buffer);
    docInfo.totalPages = parsed.numPages;
    docInfo.estimatedProcessingTime = `${Math.max(5, Math.ceil(parsed.numPages * 0.8))} seconds`;
    emit({ type: "document", document: docInfo });
    log(`Reading ${parsed.numPages} pages`);
    stage("PDF Parsing", "completed", 100);

    assertNotCancelled();
    stage("Text Extraction", "running", 38);
    const text = parsed.text;
    if (!text || text.length < 20) {
      throw new Error("No extractable text found. OCR is required, but no local OCR engine is configured.");
    }
    log(`Extracted ${text.length.toLocaleString("en-IN")} characters`, "success");
    stage("Text Extraction", "completed", 100);

    assertNotCancelled();
    stage("Document Classification", "running", 45);
    const rules = await loadRules();
    const regulationName =
      typeof parsed.info?.Title === "string" && parsed.info.Title.trim()
        ? parsed.info.Title.trim()
        : params.fileName.replace(/\.pdf$/i, "");
    stage("Document Classification", "completed", 100, regulationName);

    assertNotCancelled();
    stage("Chapter Detection", "running", 52);
    const chapters = detectChapters(text);
    log(`Detected ${chapters.length} chapters`);
    stage("Chapter Detection", "completed", 100);

    assertNotCancelled();
    stage("Clause Detection", "running", 58);
    const clauses = detectClauses(text);
    log(`Detected ${clauses.length} numbered clauses`);
    stage("Clause Detection", "completed", 100);

    assertNotCancelled();
    stage("Obligation Extraction", "running", 66);
    const extracted = extractObligations(clauses, rules);
    const deduped = uniqueObligations(extracted);
    log(`Compliance obligations: ${deduped.obligations.filter((o) => o.department === "Compliance").length}`);
    log(`Operations obligations: ${deduped.obligations.filter((o) => o.department === "Operations").length}`);
    log(`Risk obligations: ${deduped.obligations.filter((o) => o.department === "Risk Management").length}`);
    log(`IT obligations: ${deduped.obligations.filter((o) => o.department === "IT").length}`);
    log(`Security obligations: ${deduped.obligations.filter((o) => o.department === "Security").length}`);
    stage("Obligation Extraction", "completed", 100);

    stage("Department Mapping", "completed", 100);
    log("Assigning departments");
    stage("Priority Assignment", "completed", 100);
    stage("Frequency Detection", "completed", 100);
    stage("Evidence Detection", "completed", 100);

    assertNotCancelled();
    stage("MAP Generation", "running", 78);
    log("Generating MAP records");
    const mapTemplates = deduped.obligations.map((obligation) => ({
      control: shortTitle(obligation.text),
      owner: `${obligation.department} Team`,
      evidence: obligation.evidence,
      review_frequency: obligation.frequency,
      due_date: obligation.dueDate,
      status: "pending_approval",
    }));
    stage("MAP Generation", "completed", 100);

    assertNotCancelled();
    stage("Database Save", "running", 88);
    log("Writing obligations to database");
    const storagePath = `offline://${sha256}/${params.fileName}`;
    const { data: docRow, error: docError } = await supabase
      .from("documents")
      .insert({
        name: params.fileName,
        size: params.buffer.length,
        mime_type: params.mimeType || "application/pdf",
        storage_path: storagePath,
        status: "processing",
        obligations_extracted: 0,
        confidence_score: 100,
        uploaded_by: params.principal.email,
        checksum_sha256: sha256,
        classification: "offline",
        regulation_name: regulationName,
        summary: "Offline deterministic extraction. No AI summary generated.",
        metadata: {
          mode: "offline_upload",
          no_ai_models: true,
          no_cloud_ai: true,
          parser: "pdf-parse",
          chapters: chapters.slice(0, 50),
          map_templates: mapTemplates,
          upload_time: uploadTime,
        },
        ...(params.principal.organizationId && { organization_id: params.principal.organizationId }),
        ...(params.principal.userId && { created_by: params.principal.userId }),
      })
      .select("id")
      .single();
    if (docError || !docRow) throw new Error(docError?.message ?? "Failed to save document");

    const documentId = (docRow as { id: string }).id;
    const obligationRows = deduped.obligations.map((obligation, index) => ({
      reference: referenceFor(sha256, obligation.clause, index),
      title: shortTitle(obligation.text),
      description: obligation.text,
      regulation: regulationName,
      jurisdiction: "India",
      department: obligation.department,
      owner: `${obligation.department} Team`,
      status: obligation.priority === "critical" ? "at_risk" : "pending_review",
      priority: obligation.priority,
      due_date: obligation.dueDate,
      confidence_score: 100,
      evidence_count: obligation.evidence.length,
      tags: [obligation.clause, obligation.frequency, "offline", ...obligation.evidence],
      document_id: documentId,
      review_status: "pending",
      source_quote: obligation.text.slice(0, 1000),
      source_page: null,
      extraction_reason: `Offline deterministic rule match for clause ${obligation.clause}.`,
      ai_explanation: "No AI used. Extracted by offline regex and keyword rules.",
      obligation_fingerprint: createHash("sha256").update(`${params.principal.organizationId ?? "global"}|${sha256}|${obligation.text}`).digest("hex"),
      ...(params.principal.organizationId && { organization_id: params.principal.organizationId }),
      ...(params.principal.userId && { created_by: params.principal.userId }),
    }));

    const insertedObligations = obligationRows.length > 0
      ? await supabase
          .from("obligations")
          .insert(obligationRows)
          .select("id, department, priority")
      : { data: [], error: null };
    if (insertedObligations.error) throw new Error(insertedObligations.error.message);

    const obligationIds = ((insertedObligations.data ?? []) as { id: string; department: string; priority: string }[]).map((row) => row.id);
    const mapRows = obligationIds.map((obligationId, index) => {
      const obligation = deduped.obligations[index];
      return {
        title: shortTitle(`Control: ${obligation.text}`),
        description: `Owner: ${obligation.department} Team\nEvidence: ${obligation.evidence.join(", ")}\nReview Frequency: ${obligation.frequency}`,
        obligation_id: obligationId,
        owner: `${obligation.department} Team`,
        department: obligation.department,
        due_date: obligation.dueDate,
        status: "pending_approval",
        priority: obligation.priority,
        escalated: obligation.priority === "critical",
        generated_by: "offline",
        tags: ["offline", obligation.frequency, ...obligation.evidence],
        ...(params.principal.organizationId && { organization_id: params.principal.organizationId }),
      };
    });
    const { error: mapError } = mapRows.length > 0
      ? await supabase.from("map_cards").insert(mapRows)
      : { error: null };
    if (mapError) throw new Error(mapError.message);

    const evidenceRows = obligationIds.flatMap((obligationId, index) =>
      deduped.obligations[index].evidence.map((evidence) => ({
        obligation_id: obligationId,
        document_id: documentId,
        title: evidence,
        description: `Offline evidence template for clause ${deduped.obligations[index].clause}.`,
        completed: false,
        approval_status: "pending",
        checksum_sha256: sha256,
        ...(params.principal.organizationId && { organization_id: params.principal.organizationId }),
        ...(params.principal.userId && { created_by: params.principal.userId }),
      }))
    );
    const { error: evidenceError } = evidenceRows.length > 0
      ? await supabase.from("evidence").insert(evidenceRows)
      : { error: null };
    if (evidenceError) throw new Error(evidenceError.message);

    const processingTimeMs = Date.now() - started;
    const recordsCreated = 1 + obligationIds.length + mapRows.length + evidenceRows.length;
    const summary = buildSummary(parsed.numPages, text.length, clauses.length, deduped.obligations, deduped.duplicates, processingTimeMs, recordsCreated);
    await supabase
      .from("documents")
      .update({
        status: "processed",
        obligations_extracted: obligationIds.length,
        processed_at: nowIso(),
        metadata: {
          mode: "offline_upload",
          no_ai_models: true,
          no_cloud_ai: true,
          parser: "pdf-parse",
          chapters: chapters.slice(0, 50),
          map_templates: mapTemplates,
          upload_time: uploadTime,
          offline_summary: summary,
          logs,
        },
      })
      .eq("id", documentId);
    await saveAuditLog(params.principal, documentId, params.fileName, logs, summary);

    log("Offline processing completed", "success");
    stage("Database Save", "completed", 100);
    stage("Completed", "completed", 100);
    emit({ type: "summary", summary });
    emit({ type: "done", message: "Offline processing completed" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Offline processing failed";
    log(message, "error");
    emit({ type: "error", level: "error", message });
  }
}
