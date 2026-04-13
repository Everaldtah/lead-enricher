/**
 * lead-enricher — B2B domain enrichment + scored CSV export for sales teams
 * Run: npm start
 */
require("dotenv").config();
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const multer = require("multer");
const { parse } = require("csv-parse/sync");
const { stringify } = require("csv-stringify/sync");
const Database = require("better-sqlite3");
const { enrichDomain } = require("./enricher");

const app = express();
const PORT = process.env.PORT || 3001;
const DB_PATH = process.env.DB_PATH || "leads.db";
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json());

// ── Database ──────────────────────────────────────────────────────────────────
const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS enrichment_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT,
    status TEXT DEFAULT 'pending',
    total INTEGER DEFAULT 0,
    processed INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    completed_at TEXT
  );

  CREATE TABLE IF NOT EXISTS leads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER,
    domain TEXT NOT NULL,
    company_name TEXT,
    industry TEXT,
    estimated_size TEXT,
    country TEXT,
    technologies TEXT,
    linkedin_url TEXT,
    description TEXT,
    emails_found TEXT,
    score INTEGER DEFAULT 0,
    score_breakdown TEXT,
    raw_data TEXT,
    enriched_at TEXT DEFAULT CURRENT_TIMESTAMP,
    error TEXT,
    FOREIGN KEY (job_id) REFERENCES enrichment_jobs(id)
  );
`);

// ── Routes ────────────────────────────────────────────────────────────────────

// Dashboard
app.get("/", (req, res) => {
  const jobs = db.prepare("SELECT * FROM enrichment_jobs ORDER BY created_at DESC LIMIT 20").all();
  const jobRows = jobs.map(j => {
    const pct = j.total > 0 ? Math.round((j.processed / j.total) * 100) : 0;
    return `<tr>
      <td>${j.id}</td>
      <td>${j.name || "Unnamed"}</td>
      <td>${j.status}</td>
      <td>${j.processed}/${j.total} (${pct}%)</td>
      <td>${j.created_at}</td>
      <td>
        <a href="/api/jobs/${j.id}/results">JSON</a> |
        <a href="/api/jobs/${j.id}/export">CSV</a>
      </td>
    </tr>`;
  }).join("");

  res.send(`<!DOCTYPE html>
<html><head><title>Lead Enricher</title>
<style>
  body{font-family:sans-serif;max-width:1000px;margin:40px auto;padding:0 20px;color:#1f2937}
  h1{color:#0f766e}table{width:100%;border-collapse:collapse}
  th,td{padding:10px;border:1px solid #e5e7eb;text-align:left}th{background:#f9fafb}
  .upload-box{border:2px dashed #d1d5db;border-radius:8px;padding:32px;margin:16px 0;text-align:center}
  input[type=file],input[type=text]{padding:8px;margin:8px 0;border:1px solid #d1d5db;border-radius:6px}
  button{background:#0f766e;color:white;border:none;padding:10px 20px;border-radius:6px;cursor:pointer}
  button:hover{background:#0d6e66}a{color:#0f766e}
</style></head>
<body>
<h1>🔍 Lead Enricher</h1>
<p><a href="/docs">API Docs</a></p>

<h2>Enrich Domains</h2>

<h3>Option A — Paste domains (one per line)</h3>
<form action="/api/enrich/text" method="POST" enctype="application/x-www-form-urlencoded">
  <input type="text" name="job_name" placeholder="Job name (optional)" style="width:300px"><br>
  <textarea name="domains" rows="6" style="width:100%;padding:8px;border:1px solid #d1d5db;border-radius:6px"
    placeholder="stripe.com&#10;notion.so&#10;linear.app&#10;vercel.com"></textarea><br>
  <button type="submit">Enrich Domains →</button>
</form>

<h3>Option B — Upload CSV (with a "domain" column)</h3>
<form action="/api/enrich/csv" method="POST" enctype="multipart/form-data" class="upload-box">
  <input type="text" name="job_name" placeholder="Job name (optional)"><br>
  <input type="file" name="file" accept=".csv"><br>
  <button type="submit" style="margin-top:12px">Upload & Enrich →</button>
</form>

<h2>Recent Jobs</h2>
<table>
  <tr><th>ID</th><th>Name</th><th>Status</th><th>Progress</th><th>Created</th><th>Download</th></tr>
  ${jobRows || '<tr><td colspan="6">No jobs yet.</td></tr>'}
</table>
</body></html>`);
});

// Text input enrichment
app.post("/api/enrich/text", async (req, res) => {
  const { domains: rawDomains, job_name } = req.body;
  if (!rawDomains) return res.status(400).json({ error: "domains required" });

  const domains = rawDomains.split(/[\n,]+/)
    .map(d => d.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter(d => d.length > 3 && d.includes("."));

  if (!domains.length) return res.status(400).json({ error: "No valid domains found" });

  const job = db.prepare(
    "INSERT INTO enrichment_jobs (name, status, total) VALUES (?,?,?)"
  ).run(job_name || null, "running", domains.length);

  const jobId = job.lastInsertRowid;

  // Process in background
  processEnrichment(jobId, domains).catch(err => {
    console.error(`Job ${jobId} failed:`, err.message);
    db.prepare("UPDATE enrichment_jobs SET status = 'failed' WHERE id = ?").run(jobId);
  });

  if (req.get("Content-Type")?.includes("application/x-www-form-urlencoded")) {
    return res.redirect(`/api/jobs/${jobId}/status`);
  }
  res.status(202).json({ job_id: jobId, domains: domains.length, status: "running" });
});

// CSV upload enrichment
app.post("/api/enrich/csv", upload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "CSV file required" });

  let rows;
  try {
    rows = parse(req.file.buffer.toString(), { columns: true, skip_empty_lines: true, trim: true });
  } catch (e) {
    return res.status(400).json({ error: "Invalid CSV: " + e.message });
  }

  const domainCol = Object.keys(rows[0] || {}).find(k =>
    ["domain", "website", "url", "company_url", "Domain"].includes(k)
  );
  if (!domainCol) return res.status(400).json({ error: "CSV must have a 'domain' column" });

  const domains = rows
    .map(r => r[domainCol]?.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
    .filter(d => d && d.includes("."));

  const job = db.prepare(
    "INSERT INTO enrichment_jobs (name, status, total) VALUES (?,?,?)"
  ).run(req.body.job_name || req.file.originalname, "running", domains.length);

  processEnrichment(job.lastInsertRowid, domains).catch(console.error);

  if (req.get("Content-Type")?.includes("multipart/form-data")) {
    return res.redirect(`/api/jobs/${job.lastInsertRowid}/status`);
  }
  res.status(202).json({ job_id: job.lastInsertRowid, domains: domains.length });
});

// Enrich a single domain
app.get("/api/enrich/:domain", async (req, res) => {
  try {
    const result = await enrichDomain(req.params.domain);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Job status
app.get("/api/jobs/:id/status", (req, res) => {
  const job = db.prepare("SELECT * FROM enrichment_jobs WHERE id = ?").get(req.params.id);
  if (!job) return res.status(404).json({ error: "Job not found" });
  const pct = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;

  if (req.accepts("html")) {
    return res.send(`<!DOCTYPE html><html><head>
      <meta http-equiv="refresh" content="${job.status === 'running' ? '3' : '0'}">
      <title>Job ${job.id} Status</title>
      <style>body{font-family:sans-serif;max-width:600px;margin:40px auto;padding:0 20px}</style>
    </head><body>
      <h2>Job #${job.id}: ${job.name || "Enrichment"}</h2>
      <p>Status: <strong>${job.status}</strong></p>
      <p>Progress: ${job.processed}/${job.total} (${pct}%)</p>
      <progress value="${job.processed}" max="${job.total}" style="width:100%"></progress>
      ${job.status === "done" ? `<p><a href="/api/jobs/${job.id}/export">⬇ Download CSV</a> | <a href="/api/jobs/${job.id}/results">View JSON</a></p>` : ""}
      <p><a href="/">← Back to Dashboard</a></p>
    </body></html>`);
  }

  res.json({ ...job, progress_pct: pct });
});

// Job results JSON
app.get("/api/jobs/:id/results", (req, res) => {
  const leads = db.prepare(
    "SELECT * FROM leads WHERE job_id = ? ORDER BY score DESC"
  ).all(req.params.id);
  res.json(leads);
});

// Export as CSV
app.get("/api/jobs/:id/export", (req, res) => {
  const job = db.prepare("SELECT * FROM enrichment_jobs WHERE id = ?").get(req.params.id);
  const leads = db.prepare(
    "SELECT * FROM leads WHERE job_id = ? ORDER BY score DESC"
  ).all(req.params.id);

  const csv = stringify(leads.map(l => ({
    domain: l.domain,
    company_name: l.company_name || "",
    industry: l.industry || "",
    estimated_size: l.estimated_size || "",
    country: l.country || "",
    technologies: l.technologies || "",
    linkedin_url: l.linkedin_url || "",
    description: l.description || "",
    emails_found: l.emails_found || "",
    lead_score: l.score,
    error: l.error || "",
  })), { header: true });

  const filename = `leads-job-${req.params.id}-${new Date().toISOString().split("T")[0]}.csv`;
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(csv);
});

// ── Background enrichment ─────────────────────────────────────────────────────
async function processEnrichment(jobId, domains) {
  const CONCURRENCY = parseInt(process.env.CONCURRENCY || "3");
  const insertLead = db.prepare(`
    INSERT INTO leads (job_id, domain, company_name, industry, estimated_size, country,
      technologies, linkedin_url, description, emails_found, score, score_breakdown, raw_data, error)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `);
  const updateJob = db.prepare(
    "UPDATE enrichment_jobs SET processed = processed + 1 WHERE id = ?"
  );

  // Process domains with controlled concurrency
  const chunks = [];
  for (let i = 0; i < domains.length; i += CONCURRENCY) {
    chunks.push(domains.slice(i, i + CONCURRENCY));
  }

  for (const chunk of chunks) {
    await Promise.all(chunk.map(async (domain) => {
      try {
        const data = await enrichDomain(domain);
        insertLead.run(
          jobId, domain,
          data.company_name || null,
          data.industry || null,
          data.estimated_size || null,
          data.country || null,
          JSON.stringify(data.technologies || []),
          data.linkedin_url || null,
          data.description || null,
          JSON.stringify(data.emails || []),
          data.score || 0,
          JSON.stringify(data.score_breakdown || {}),
          JSON.stringify(data),
          null
        );
      } catch (err) {
        insertLead.run(jobId, domain, null, null, null, null, null, null, null, null, 0, null, null, err.message);
      }
      updateJob.run(jobId);
    }));
  }

  db.prepare(
    "UPDATE enrichment_jobs SET status = 'done', completed_at = CURRENT_TIMESTAMP WHERE id = ?"
  ).run(jobId);
  console.log(`✓ Job ${jobId} complete (${domains.length} domains)`);
}

app.listen(PORT, () => {
  console.log(`🔍 Lead Enricher running on http://localhost:${PORT}`);
});

module.exports = { app };
