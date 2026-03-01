import { NextResponse } from "next/server";
import Groq from "groq-sdk";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import fs from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
export const runtime = "nodejs";

// =====================
// Types
// =====================
type AIMode =
  | "rewrite"
  | "chat"
  | "analyze_project"
  | "pdf_analyze"
  | "svg_image"
  | "generate_pdf";

type AnalyzeProjectData = {
  budget?: number;
  targetMarket?: string;
  competitors?: string[];
  technologyStack?: string[];
};

type PdfAnalyzeData = {
  reportType?: string;
  focus?: "summary" | "recommendations" | "risks" | "kpis" | "all";
  language?: "ar" | "en";
};

type SvgImageData = {
  width?: number;
  height?: number;
  style?: "flat" | "outline" | "minimal" | "illustration";
  background?: "transparent" | "white";
  primaryColor?: string;
  secondaryColor?: string;
};

type GeneratePdfData = {
  title?: string;
  subtitle?: string;
  company?: string;   // e.g. "SWA"
  author?: string;    // e.g. "Admin Team"
  filename?: string;  // e.g. "report.pdf"
  language?: "ar" | "en";
};

type AIRequest =
  | { mode: "rewrite"; input: string }
  | { mode: "chat"; input: string }
  | { mode: "analyze_project"; input: string; data?: AnalyzeProjectData }
  | { mode: "pdf_analyze"; input?: string; data?: PdfAnalyzeData }
  | { mode: "svg_image"; input: string; data?: SvgImageData }
  | { mode: "generate_pdf"; input: string; data?: GeneratePdfData 

    
  };

function isAIMode(value: unknown): value is AIMode {
  return (
    value === "rewrite" ||
    value === "chat" ||
    value === "analyze_project" ||
    value === "pdf_analyze" ||
    value === "svg_image" ||
    value === "generate_pdf"
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function safeString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function clampText(text: string, maxChars: number): { text: string; truncated: boolean } {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return { text: trimmed, truncated: false };
  return { text: trimmed.slice(0, maxChars), truncated: true };
}

// =====================
// PDF Analyze text extraction (pdfjs-dist) — optional
// =====================
type PDFTextItem = { str?: string };

async function extractTextFromPdf(buffer: Buffer): Promise<{ text: string; pages: number }> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");

  // ✅ Point workerSrc to the actual worker file shipped with pdfjs-dist
  (pdfjs as unknown as { GlobalWorkerOptions: { workerSrc: string } }).GlobalWorkerOptions.workerSrc =
    new URL("pdfjs-dist/legacy/build/pdf.worker.mjs", import.meta.url).toString();

  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    // خليها false طالما workerSrc اتحدد صح
    disableWorker: false,
  });

  const doc = await loadingTask.promise;

  let fullText = "";
  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const content = await page.getTextContent();

    const items = content.items as unknown as PDFTextItem[];
    const pageText = items.map((it) => it.str ?? "").join(" ");

    fullText += `\n\n--- Page ${pageNum} ---\n${pageText}`;
  }

  return { text: fullText.trim(), pages: doc.numPages };
}

// =====================
// Official PDF Template (pdf-lib)
// =====================
type FontPack = {
  regular: any; // PDFFont
  bold: any;    // PDFFont
  supportsArabic: boolean;
};

async function loadFonts(pdfDoc: PDFDocument): Promise<FontPack> {
  // Try Arabic fonts in public/fonts (recommended)
  // If not found, fallback to Helvetica (Arabic may not render properly)
  try {
    const regularPath = path.join(process.cwd(), "public", "fonts", "Cairo-Regular.ttf");
    const boldPath = path.join(process.cwd(), "public", "fonts", "Cairo-Bold.ttf");

    const [regularBytes, boldBytes] = await Promise.all([
      fs.readFile(regularPath),
      fs.readFile(boldPath),
    ]);

const regular = await pdfDoc.embedFont(regularBytes, { subset: true });
const bold = await pdfDoc.embedFont(boldBytes, { subset: true });


    return { regular, bold, supportsArabic: true };
  } catch {
    console.log("⚠️ Cairo fonts not found, fallback to Helvetica");
    const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    return { regular, bold, supportsArabic: false };
  }
}

function nowDate(): string {
  // YYYY-MM-DD
  return new Date().toISOString().slice(0, 10);
}

type PageCtx = {
  pdfDoc: PDFDocument;
  font: FontPack;
  page: any; // PDFPage
  width: number;
  height: number;
  margin: number;
  cursorY: number;
  primary: { r: number; g: number; b: number };
  gray: { r: number; g: number; b: number };
};

function rgb01(c: { r: number; g: number; b: number }) {
  return rgb(c.r, c.g, c.b);
}

function measureWidth(font: any, text: string, size: number): number {
  try {
    return font.widthOfTextAtSize(text, size);
  } catch {
    // fallback rough estimate
    return text.length * (size * 0.5);
  }
}

function wrapByWidth(font: any, text: string, fontSize: number, maxWidth: number): string[] {
  const words = text.replace(/\r/g, "").split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";

  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (measureWidth(font, test, fontSize) <= maxWidth) {
      line = test;
    } else {
      if (line) lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

function addNewPage(ctx: PageCtx, headerTitle: string, footerText: string): PageCtx {
  const pageSize: [number, number] = [595.28, 841.89]; // A4
  const page = ctx.pdfDoc.addPage(pageSize);
  const { width, height } = page.getSize();

  const margin = ctx.margin;
  let cursorY = height - margin;

  // Header bar
  page.drawRectangle({
    x: 0,
    y: height - 52,
    width,
    height: 52,
    color: rgb01(ctx.primary),
  });

  // Header text
  page.drawText(headerTitle, {
    x: margin,
    y: height - 36,
    size: 12,
    font: ctx.font.bold,
    color: rgb(1, 1, 1),
  });

  // Footer
  page.drawLine({
    start: { x: margin, y: 44 },
    end: { x: width - margin, y: 44 },
    thickness: 1,
    color: rgb01(ctx.gray),
  });

  page.drawText(footerText, {
    x: margin,
    y: 28,
    size: 9,
    font: ctx.font.regular,
    color: rgb01(ctx.gray),
  });

  cursorY = height - margin - 24; // leave some space under header

  return { ...ctx, page, width, height, cursorY };
}

function drawSectionTitle(ctx: PageCtx, title: string) {
  const x = ctx.margin;
  const y = ctx.cursorY;

  ctx.page.drawText(title, {
    x,
    y,
    size: 13,
    font: ctx.font.bold,
    color: rgb01(ctx.primary),
  });

  ctx.cursorY -= 18;

  // small divider
  ctx.page.drawLine({
    start: { x, y: ctx.cursorY + 6 },
    end: { x: ctx.width - ctx.margin, y: ctx.cursorY + 6 },
    thickness: 1,
    color: rgb01(ctx.gray),
  });

  ctx.cursorY -= 12;
}

function drawParagraph(ctx: PageCtx, text: string, options?: { fontSize?: number; bullet?: boolean }) {
  const fontSize = options?.fontSize ?? 11;
  const lineHeight = Math.round(fontSize * 1.35);
  const maxWidth = ctx.width - ctx.margin * 2;

  const bullet = options?.bullet ?? false;
  const bulletIndent = bullet ? 14 : 0;
  const textX = ctx.margin + bulletIndent;

  const lines = wrapByWidth(ctx.font.regular, text, fontSize, maxWidth - bulletIndent);

  for (let i = 0; i < lines.length; i++) {
    if (ctx.cursorY < 70) {
      // new page when near bottom
      ctx = addNewPage(ctx, "AI Report", "Confidential • Generated by AI Workspace");
    }

    if (bullet && i === 0) {
      ctx.page.drawText("•", {
        x: ctx.margin,
        y: ctx.cursorY,
        size: fontSize,
        font: ctx.font.bold,
        color: rgb01(ctx.primary),
      });
    }

    ctx.page.drawText(lines[i], {
      x: textX,
      y: ctx.cursorY,
      size: fontSize,
      font: ctx.font.regular,
      color: rgb(0, 0, 0),
    });

    ctx.cursorY -= lineHeight;
  }

  ctx.cursorY -= 6;
  return ctx;
}

function splitToStructuredSections(body: string): {
  title?: string;
  sections: Array<{ heading: string; lines: string[] }>;
} {
  // Try to detect headings from common patterns; fallback to single section
  const rawLines = body.replace(/\r/g, "").split("\n").map((l) => l.trim());
  const lines = rawLines.filter((l) => l.length > 0);

  const headingRegex =
    /^(Executive Summary|Summary|Key KPIs|KPIs|Risks|Issues|Recommendations|Conclusion|ملخص|ملخص تنفيذي|مؤشرات|المؤشرات|مخاطر|مشاكل|توصيات|الخلاصة)\b[:：]?\s*$/i;

  const sections: Array<{ heading: string; lines: string[] }> = [];
  let current = { heading: "Content", lines: [] as string[] };

  for (const l of lines) {
    if (headingRegex.test(l)) {
      if (current.lines.length) sections.push(current);
      current = { heading: l.replace(/[:：]\s*$/, ""), lines: [] };
      continue;
    }
    current.lines.push(l);
  }
  if (current.lines.length) sections.push(current);

  if (sections.length === 0) {
    return { sections: [{ heading: "Content", lines }] };
  }

  return { sections };
}

async function buildOfficialPdf(opts: {
  title: string;
  subtitle?: string;
  company?: string;
  author?: string;
  body: string;
  language: "ar" | "en";
}) {
 const pdfDoc = await PDFDocument.create();
pdfDoc.registerFontkit(fontkit);
const font = await loadFonts(pdfDoc);

  // Colors
  const primary = { r: 0.10, g: 0.22, b: 0.50 }; // deep blue
  const gray = { r: 0.55, g: 0.55, b: 0.55 };

  // Cover page
  const cover = pdfDoc.addPage([595.28, 841.89]);
  const { width, height } = cover.getSize();
  const margin = 56;

  // Cover background band
  cover.drawRectangle({
    x: 0,
    y: height - 220,
    width,
    height: 220,
    color: rgb01(primary),
  });

  // Company
  const company = opts.company?.trim() || "AI Workspace";
  cover.drawText(company, {
    x: margin,
    y: height - 70,
    size: 14,
    font: font.bold,
    color: rgb(1, 1, 1),
  });

  // Title
  cover.drawText(opts.title || "Report", {
    x: margin,
    y: height - 130,
    size: 28,
    font: font.bold,
    color: rgb(1, 1, 1),
  });

  // Subtitle
  if (opts.subtitle?.trim()) {
    cover.drawText(opts.subtitle.trim(), {
      x: margin,
      y: height - 165,
      size: 12,
      font: font.regular,
      color: rgb(1, 1, 1),
    });
  }

  // Meta block
  const metaY = height - 320;
  cover.drawText(`Date: ${nowDate()}`, {
    x: margin,
    y: metaY,
    size: 11,
    font: font.regular,
    color: rgb(0, 0, 0),
  });

  if (opts.author?.trim()) {
    cover.drawText(`Prepared by: ${opts.author.trim()}`, {
      x: margin,
      y: metaY - 18,
      size: 11,
      font: font.regular,
      color: rgb(0, 0, 0),
    });
  }

  // Arabic font warning (optional note)
  if (opts.language === "ar" && !font.supportsArabic) {
    cover.drawText(
      "Note: Arabic font not found. Add public/fonts/Cairo-Regular.ttf and Cairo-Bold.ttf for proper Arabic rendering.",
      { x: margin, y: 70, size: 9, font: font.regular, color: rgb01(gray) }
    );
  }

  // Content pages
  let ctx: PageCtx = {
    pdfDoc,
    font,
    page: cover, // will be replaced
    width,
    height,
    margin: 56,
    cursorY: 0,
    primary,
    gray,
  };

  ctx = addNewPage(ctx, opts.title || "AI Report", "Confidential • Generated by AI Workspace");

  // Overview paragraph
  drawSectionTitle(ctx, opts.language === "ar" ? "نظرة عامة" : "Overview");
  ctx = drawParagraph(
    ctx,
    opts.language === "ar"
      ? "هذا التقرير تم توليده تلقائيًا بناءً على مخرجات النظام/المستخدم. يرجى مراجعة النتائج قبل اتخاذ أي قرار."
      : "This report was automatically generated based on system/user output. Please review before making decisions.",
    { fontSize: 11 }
  );

  // Structured sections from body
  const structured = splitToStructuredSections(opts.body);
  for (const sec of structured.sections) {
    const heading = sec.heading;
    drawSectionTitle(ctx, heading);

    for (const line of sec.lines) {
      const isBullet =
        line.startsWith("•") ||
        line.startsWith("-") ||
        line.startsWith("–") ||
        /^\d+[\).\ -]/.test(line);

      const clean = line.replace(/^[-–•]\s*/, "");
      ctx = drawParagraph(ctx, clean, { bullet: isBullet, fontSize: 11 });
    }
  }

  const bytes = await pdfDoc.save();
  return bytes;
}

// =====================
// Handler
// =====================
export async function POST(req: Request) {
  try {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      return NextResponse.json(
        { error: "Missing GROQ_API_KEY in environment variables (.env.local)." },
        { status: 500 }
      );
    }

    const groq = new Groq({ apiKey });
    const contentType = req.headers.get("content-type") || "";

    // ==========================================================
    // 1) PDF Analyze (multipart/form-data)
    // ==========================================================
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();

      const modeRaw = formData.get("mode");
      const mode = typeof modeRaw === "string" ? modeRaw : "pdf_analyze";

      if (mode !== "pdf_analyze") {
        return NextResponse.json({ error: "For file upload, mode must be pdf_analyze." }, { status: 400 });
      }

      const file = formData.get("file");
      const extraInput = formData.get("input");
      const dataRaw = formData.get("data");

      if (!file || !(file instanceof File)) {
        return NextResponse.json({ error: "No PDF uploaded. Use form-data field name: file" }, { status: 400 });
      }
      if (file.type !== "application/pdf") {
        return NextResponse.json({ error: "Uploaded file must be a PDF (application/pdf)." }, { status: 400 });
      }

      // Parse optional data JSON
      let pdfData: PdfAnalyzeData | undefined;
      if (typeof dataRaw === "string" && dataRaw.trim()) {
        try {
          const parsed = JSON.parse(dataRaw) as unknown;
          if (isPlainObject(parsed)) {
            const reportType = safeString(parsed.reportType);
            const focus = parsed.focus;
            const language = parsed.language;

            pdfData = {
              reportType,
              focus:
                focus === "summary" || focus === "recommendations" || focus === "risks" || focus === "kpis" || focus === "all"
                  ? focus
                  : undefined,
              language: language === "ar" || language === "en" ? language : undefined,
            };
          }
        } catch {}
      }

      const arrayBuffer = await file.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      const { text: extractedText, pages } = await extractTextFromPdf(buffer);
      if (!extractedText) {
        return NextResponse.json({ error: "No extractable text found. PDF may be scanned images (needs OCR)." }, { status: 400 });
      }

      const MAX_CHARS = 60_000;
      const { text: clippedText, truncated } = clampText(extractedText, MAX_CHARS);

      const userHint = typeof extraInput === "string" ? extraInput.trim() : "";
      const lang = pdfData?.language ?? "ar";
      const focus = pdfData?.focus ?? "all";
      const reportType = pdfData?.reportType ?? "general";

      const systemPrompt =
        lang === "en"
          ? `
You are a professional report analyst.
Task:
1) Executive summary (5-10 bullet points).
2) Key KPIs/metrics mentioned (if present).
3) Issues, risks, anomalies inferred ONLY from report evidence.
4) Actionable recommendations prioritized (High/Medium/Low).
5) Follow-up questions if data is missing.

Rules:
- Do NOT invent numbers not in the report.
- If something is unclear, state it clearly.
- Keep it structured and concise.

Focus: ${focus}
Report type: ${reportType}
`.trim()
          : `
أنت محلل تقارير محترف.
المطلوب:
1) ملخص تنفيذي (5-10 نقاط).
2) أهم الأرقام/المؤشرات المذكورة (إن وجدت).
3) ملاحظات/مشاكل/مخاطر ظهرت من التقرير (بناءً على النص فقط).
4) توصيات عملية واضحة (مرتبة بالأولوية: عالي/متوسط/منخفض).
5) أسئلة متابعة لازمة لو البيانات ناقصة.

قواعد:
- ممنوع اختراع أرقام أو حقائق غير موجودة في التقرير.
- لو فيه غموض، اذكره بوضوح.
- خلي الرد منظم وواضح.

التركيز: ${focus}
نوع التقرير: ${reportType}
`.trim();

      const userMessage = [
        userHint ? `ملاحظات/طلب المستخدم:\n${userHint}\n` : "",
        `نص التقرير المستخرج من PDF:\n\n${clippedText}`,
      ].filter(Boolean).join("\n");

      const completion = await groq.chat.completions.create({
        model: "openai/gpt-oss-20b",
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userMessage },
        ],
        temperature: 0.2,
      });

      const content = completion.choices?.[0]?.message?.content ?? "";

      return NextResponse.json({
        mode: "pdf_analyze",
        pages,
        extractedChars: clippedText.length,
        truncated,
        result: content,
      });
    }

    // ==========================================================
    // 2) JSON modes
    // ==========================================================
    const raw = (await req.json()) as unknown;
    if (!isPlainObject(raw)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const mode = raw.mode;
    const input = raw.input;
    const data = raw.data;
console.log("✅ USING NEW ROUTE.TS /api/ai - MODE =", mode);
    if (!isAIMode(mode)) {
      return NextResponse.json({ error: "Invalid mode." }, { status: 400 });
    }

    if (mode === "pdf_analyze") {
      return NextResponse.json(
        { error: "pdf_analyze requires multipart/form-data with PDF file field name 'file'." },
        { status: 400 }
      );
    }

    if (typeof input !== "string" || input.trim().length === 0) {
      return NextResponse.json({ error: "input must be a non-empty string." }, { status: 400 });
    }

    // ✅ generate_pdf (Official Template)
    if (mode === "generate_pdf") {
      const d = isPlainObject(data) ? data : {};

      const title = (typeof d.title === "string" && d.title.trim()) ? d.title.trim() : "AI Report";
      const subtitle = (typeof d.subtitle === "string" && d.subtitle.trim()) ? d.subtitle.trim() : undefined;
      const company = (typeof d.company === "string" && d.company.trim()) ? d.company.trim() : "AI Workspace";
      const author = (typeof d.author === "string" && d.author.trim()) ? d.author.trim() : undefined;
      const filename = (typeof d.filename === "string" && d.filename.trim()) ? d.filename.trim() : "report.pdf";
      const language: "ar" | "en" = d.language === "en" ? "en" : "ar";

      const pdfBytes = await buildOfficialPdf({
        title,
        subtitle,
        company,
        author,
        body: input,
        language,
      });

      return new NextResponse(pdfBytes, {
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    // Remaining modes typed
    const body: AIRequest =
      mode === "analyze_project"
        ? {
            mode,
            input,
            data: isPlainObject(data)
              ? {
                  budget: typeof data.budget === "number" ? data.budget : undefined,
                  targetMarket: safeString(data.targetMarket),
                  competitors: Array.isArray(data.competitors)
                    ? data.competitors.filter((x): x is string => typeof x === "string")
                    : undefined,
                  technologyStack: Array.isArray(data.technologyStack)
                    ? data.technologyStack.filter((x): x is string => typeof x === "string")
                    : undefined,
                }
              : undefined,
          }
        : mode === "svg_image"
        ? {
            mode,
            input,
            data: isPlainObject(data)
              ? {
                  width: typeof data.width === "number" ? data.width : undefined,
                  height: typeof data.height === "number" ? data.height : undefined,
                  style:
                    data.style === "flat" ||
                    data.style === "outline" ||
                    data.style === "minimal" ||
                    data.style === "illustration"
                      ? data.style
                      : undefined,
                  background:
                    data.background === "transparent" || data.background === "white"
                      ? data.background
                      : undefined,
                  primaryColor: safeString(data.primaryColor),
                  secondaryColor: safeString(data.secondaryColor),
                }
              : undefined,
          }
        : { mode, input };

    let systemPrompt = "";

    if (body.mode === "rewrite") {
      systemPrompt = `
You are a professional Arabic and English editor.
Correct grammar, spelling, punctuation.
Rewrite politely and professionally.
Keep the meaning unchanged.
Return only the improved version.
`.trim();
    }

    if (body.mode === "chat") {
      systemPrompt = `
You are a helpful intelligent assistant.
Respond clearly and concisely.
`.trim();
    }

    if (body.mode === "analyze_project") {
      systemPrompt = `
You are a startup investment analyst.
Evaluate the project based on:
- Innovation (0-10)
- Market potential (0-10)
- Technical feasibility (0-10)
- Scalability (0-10)
- Competitive advantage (0-10)

Then calculate overall score from 100.
Return JSON in this format:
{
  "innovation": number,
  "market": number,
  "technical": number,
  "scalability": number,
  "competitive_advantage": number,
  "overall_score": number,
  "summary": "short professional explanation"
}
`.trim();
    }

    if (body.mode === "svg_image") {
      const d = body.data;
      const width = d?.width ?? 1024;
      const height = d?.height ?? 1024;
      const style = d?.style ?? "minimal";
      const bg = d?.background ?? "transparent";
      const primary = d?.primaryColor ?? "#2563eb";
      const secondary = d?.secondaryColor ?? "#111827";

      systemPrompt = `
You are an expert SVG designer.
Generate a SINGLE valid SVG image that matches the user's description.

Constraints:
- Output ONLY the SVG markup. No explanations, no markdown fences.
- Must start with <svg ...> and end with </svg>.
- Include width="${width}" height="${height}" and a proper viewBox.
- Style: ${style}
- Background: ${bg} (if transparent, no background rect; if white, include a white rect)
- Use primary color: ${primary} and secondary color: ${secondary}
- Avoid external images, scripts, or foreignObject.
`.trim();
    }

    const userContent =
      body.mode === "analyze_project" && "data" in body && body.data
        ? `${body.input}\n\nAdditional data (JSON):\n${JSON.stringify(body.data)}`
        : body.input;

    const completion = await groq.chat.completions.create({
      model: "openai/gpt-oss-20b",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      temperature:
        body.mode === "analyze_project"
          ? 0.3
          : body.mode === "svg_image"
          ? 0.4
          : 0.7,
      response_format:
        body.mode === "analyze_project" ? { type: "json_object" } : undefined,
    });

    const result = completion.choices?.[0]?.message?.content ?? "";

    if (body.mode === "svg_image") {
      const trimmed = result.trim();
      if (!trimmed.startsWith("<svg") || !trimmed.endsWith("</svg>")) {
        return NextResponse.json(
          { error: "Model did not return valid SVG. Try again with a clearer prompt." },
          { status: 500 }
        );
      }
      return NextResponse.json({ mode: body.mode, result: trimmed, format: "svg" });
    }

    return NextResponse.json({ mode: body.mode, result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}