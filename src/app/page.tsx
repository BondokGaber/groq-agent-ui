"use client";

import { useMemo, useState } from "react";

type Mode = "rewrite" | "chat" | "analyze_project" | "pdf_analyze" | "svg_image";

type ApiOk =
  | { mode: "rewrite" | "chat" | "analyze_project"; result: string }
  | { mode: "pdf_analyze"; result: string; pages?: number; extractedChars?: number; truncated?: boolean }
  | { mode: "svg_image"; result: string; format: "svg" };

type ApiErr = { error: string };

function isApiErr(v: unknown): v is ApiErr {
  return typeof v === "object" && v !== null && "error" in v;
}

export default function Home() {
  const [mode, setMode] = useState<Mode>("rewrite");
  const [input, setInput] = useState<string>("");
  const [outputText, setOutputText] = useState<string>("");
  const [svg, setSvg] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);

  const [pdfFile, setPdfFile] = useState<File | null>(null);

  const showSvg = mode === "svg_image" && svg.trim().length > 0;

  const downloadSvgHref = useMemo(() => {
    if (!showSvg) return "";
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    return URL.createObjectURL(blob);
  }, [showSvg, svg]);

  async function handleSubmit() {
    setLoading(true);
    setOutputText("");
    setSvg("");

    try {
      if (mode === "pdf_analyze") {
        if (!pdfFile) {
          setOutputText("من فضلك اختر ملف PDF أولاً.");
          return;
        }

        const fd = new FormData();
        fd.append("mode", "pdf_analyze");
        fd.append("file", pdfFile);
        if (input.trim()) fd.append("input", input.trim());

        fd.append("data", JSON.stringify({ focus: "all", language: "ar", reportType: "general" }));

        const res = await fetch("/api/ai", { method: "POST", body: fd });
        const data: unknown = await res.json();

        if (!res.ok || isApiErr(data)) {
          setOutputText(`Error: ${(data as ApiErr)?.error ?? "Unknown error"}`);
          return;
        }

        const ok = data as ApiOk;
        if (ok.mode !== "pdf_analyze") {
          setOutputText("Unexpected response.");
          return;
        }

        const meta = `Pages: ${ok.pages ?? "-"} | Extracted chars: ${ok.extractedChars ?? "-"}${ok.truncated ? " (truncated)" : ""}\n\n`;
        setOutputText(meta + (ok.result ?? ""));
        return;
      }

      // JSON modes
      const payload =
        mode === "svg_image"
          ? {
              mode,
              input,
              data: {
                width: 1024,
                height: 1024,
                style: "minimal",
                background: "transparent",
                primaryColor: "#2563eb",
                secondaryColor: "#111827",
              },
            }
          : { mode, input };

      const res = await fetch("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data: unknown = await res.json();

      if (!res.ok || isApiErr(data)) {
        setOutputText(`Error: ${(data as ApiErr)?.error ?? "Unknown error"}`);
        return;
      }

      const ok = data as ApiOk;

      if (ok.mode === "svg_image") {
        setSvg(ok.result ?? "");
        return;
      }

      setOutputText(ok.result ?? "");
    } finally {
      setLoading(false);
    }
  }

  async function copySvg() {
    if (!showSvg) return;
    await navigator.clipboard.writeText(svg);
  }

  function downloadSvg() {
    if (!showSvg) return;
    const a = document.createElement("a");
    a.href = downloadSvgHref;
    a.download = "image.svg";
    a.click();
  }

  return (
    <main style={{ maxWidth: 900, margin: "auto", padding: 20, fontFamily: "system-ui" }}>
      <h1>AI Workspace</h1>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
          <option value="rewrite">✍️ Rewrite & Proofread</option>
          <option value="chat">💬 Chatbot</option>
          <option value="analyze_project">📊 Project Analysis</option>
          <option value="pdf_analyze">📄 PDF Report Analysis</option>
          <option value="svg_image">🖼️ SVG Image (Groq)</option>
        </select>

        <button onClick={handleSubmit} disabled={loading} style={{ padding: "8px 14px" }}>
          {loading ? "Processing..." : "Submit"}
        </button>

        {showSvg && (
          <>
            <button onClick={copySvg} style={{ padding: "8px 14px" }}>
              Copy SVG
            </button>
            <button onClick={downloadSvg} style={{ padding: "8px 14px" }}>
              Download .svg
            </button>
          </>
        )}
      </div>

      {mode === "pdf_analyze" ? (
        <div style={{ marginTop: 12 }}>
          <input
            type="file"
            accept="application/pdf"
            onChange={(e) => setPdfFile(e.target.files?.[0] ?? null)}
          />

          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="اختياري: اكتب طلبك (مثلاً: لخص التقرير واديني توصيات وأي مخاطر واضحة)"
            style={{ width: "100%", height: 140, marginTop: 10 }}
          />

          {pdfFile && (
            <div style={{ marginTop: 6, fontSize: 12, opacity: 0.8 }}>
              Selected: {pdfFile.name} ({Math.round(pdfFile.size / 1024)} KB)
            </div>
          )}
        </div>
      ) : (
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            mode === "svg_image"
              ? "اكتب وصف الصورة (مثال: أيقونة شحن لطيفة داخل دائرة، أسلوب minimal، بدون خلفية)"
              : "Enter your text or project details..."
          }
          style={{ width: "100%", height: mode === "svg_image" ? 140 : 200, marginTop: 10 }}
        />
      )}

      {/* Output */}
      <div style={{ marginTop: 16 }}>
        {showSvg ? (
          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12 }}>
            <div style={{ marginBottom: 10, fontSize: 12, opacity: 0.8 }}>
              SVG Preview
            </div>

            <div
              style={{
                width: "100%",
                maxWidth: 520,
                border: "1px solid #f0f0f0",
                borderRadius: 12,
                padding: 12,
                background: "#fff",
              }}
              // SVG comes from model — in real production consider sanitization
              dangerouslySetInnerHTML={{ __html: svg }}
            />

            <details style={{ marginTop: 12 }}>
              <summary style={{ cursor: "pointer" }}>Show SVG markup</summary>
              <pre style={{ whiteSpace: "pre-wrap", marginTop: 10 }}>{svg}</pre>
            </details>
          </div>
        ) : (
          <div style={{ border: "1px solid #eee", borderRadius: 12, padding: 12, whiteSpace: "pre-wrap" }}>
            {outputText}
          </div>
        )}
      </div>
    </main>
  );
}