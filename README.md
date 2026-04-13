# 🔍 Lead Enricher

**B2B domain enrichment + lead scoring + CSV export for sales teams.**

Paste a list of domains (or upload a CSV), and get back a scored, enriched list with company name, industry, tech stack, estimated size, contact emails, and a lead quality score — all ready to export to your CRM.

---

## The Problem

Sales teams receive raw lists of company domains (from scraped lists, conference attendees, LinkedIn exports) with no context. Manually researching each company is slow and inconsistent. Clearbit costs $800+/month. Hunter.io charges per lookup. There's no self-hosted, open enrichment tool that sales teams can run themselves.

## Features

- **Auto-scraping** — visits each domain and extracts: company name, description, LinkedIn, contact emails
- **Tech Stack Detection** — identifies 15+ technologies (Stripe, HubSpot, Salesforce, React, etc.)
- **Industry Classification** — auto-classifies into 10 industry categories
- **Company Size Estimation** — estimates headcount range from on-page signals
- **Lead Scoring** — scores each lead 0–100 based on ICP fit (B2B tech, industry, size)
- **CSV Upload** — upload a CSV with a "domain" column, get enriched CSV back
- **Background Processing** — enrichment runs in background, poll for status
- **Export to CSV** — download enriched results sorted by lead score
- **Hunter.io integration** — optional API key for professional email discovery
- **Rate-limited scraping** — configurable concurrency, respects server limits
- **Web Dashboard** — track all enrichment jobs, download results

## Tech Stack

- **Runtime:** Node.js 18+
- **Framework:** Express.js
- **Scraping:** Axios + Cheerio
- **Database:** SQLite
- **CSV:** csv-parse + csv-stringify

## Installation

```bash
git clone https://github.com/Everaldtah/lead-enricher.git
cd lead-enricher

npm install

cp .env.example .env
# Optionally add HUNTER_API_KEY for email discovery
```

## Usage

```bash
npm start
open http://localhost:3001
```

### Enrich via API

```bash
# Enrich a single domain
curl http://localhost:3001/api/enrich/stripe.com

# Enrich multiple domains (returns job ID)
curl -X POST http://localhost:3001/api/enrich/text \
  -H "Content-Type: application/json" \
  -d '{"domains": "stripe.com\nnotion.so\nlinear.app", "job_name": "My Leads"}'

# Upload CSV
curl -X POST http://localhost:3001/api/enrich/csv \
  -F "file=@leads.csv" \
  -F "job_name=Conference Leads"

# Check job status
curl http://localhost:3001/api/jobs/1/status

# Download enriched CSV
curl http://localhost:3001/api/jobs/1/export -o enriched_leads.csv

# View JSON results
curl http://localhost:3001/api/jobs/1/results
```

### Sample CSV Input Format

```csv
domain,source
stripe.com,LinkedIn
notion.so,Conference
linear.app,Referral
```

### Sample Enriched Output

| domain | company_name | industry | estimated_size | technologies | lead_score |
|---|---|---|---|---|---|
| stripe.com | Stripe | Finance/FinTech | 500+ | React, Stripe | 85 |
| notion.so | Notion | SaaS/Software | 201-500 | React, Segment | 80 |
| linear.app | Linear | SaaS/Software | 11-50 | React, Intercom | 75 |

## Lead Score Formula

| Signal | Weight |
|---|---|
| B2B tech detected (Stripe, HubSpot, Salesforce…) | Up to 25 pts |
| Target industry (SaaS, FinTech, Healthcare…) | Up to 20 pts |
| Company size (mid-market preferred) | Up to 25 pts |
| Has description / real website | 15 pts |
| Has LinkedIn | 10 pts |
| Contact email found | 5 pts |

## Environment Variables

| Variable | Description |
|---|---|
| `PORT` | Server port (default 3001) |
| `CONCURRENCY` | Parallel domain requests (default 3) |
| `HUNTER_API_KEY` | Hunter.io key for email enrichment |
| `REQUEST_TIMEOUT` | HTTP timeout per domain in ms |

## Monetization Model

- **Free:** 20 domains/month, basic enrichment
- **Starter** $29/mo — 500 domains/month, email discovery, CSV export
- **Growth** $79/mo — 5,000 domains/month, CRM push (HubSpot, Salesforce), team seats
- **Agency** $199/mo — 50,000 domains/month, white-label, API access

## Roadmap

- [ ] HubSpot / Salesforce direct push
- [ ] Email verification
- [ ] LinkedIn Sales Navigator data
- [ ] ICP filter builder (auto-filter leads by your ideal customer profile)
- [ ] Browser extension for enriching domains on the fly
