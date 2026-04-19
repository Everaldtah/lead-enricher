/**
 * Domain enrichment engine.
 * Uses free signals (DNS, HTTP headers, meta tags, LinkedIn lookup, Wappalyzer-style tech detection)
 * and optional paid API fallbacks (Hunter.io, Clearbit, Apollo).
 */
const axios = require("axios");
const cheerio = require("cheerio");

const HUNTER_API_KEY = process.env.HUNTER_API_KEY || "";
const CLEARBIT_API_KEY = process.env.CLEARBIT_API_KEY || "";
const REQUEST_TIMEOUT = parseInt(process.env.REQUEST_TIMEOUT || "8000");

// Technology fingerprints (subset of Wappalyzer patterns)
const TECH_PATTERNS = {
  "React":        [/react(?:\.min)?\.js/, /__react/i],
  "Vue.js":       [/vue(?:\.min)?\.js/, /__vue/i],
  "Next.js":      [/__NEXT_DATA__/],
  "WordPress":    [/wp-content\//i, /wordpress/i],
  "Shopify":      [/cdn\.shopify\.com/, /shopify/i],
  "Stripe":       [/js\.stripe\.com/],
  "Intercom":     [/widget\.intercom\.io/, /intercom/i],
  "HubSpot":      [/js\.hs-scripts\.com/, /hubspot/i],
  "Segment":      [/cdn\.segment\.com/],
  "Google Analytics": [/google-analytics\.com/, /gtag\(/],
  "Salesforce":   [/salesforce\.com/, /force\.com/],
  "Zendesk":      [/zendesk\.com/],
  "Cloudflare":   [],  // checked via headers
  "AWS":          [],  // checked via headers/DNS
};

const INDUSTRY_KEYWORDS = {
  "SaaS / Software": ["software", "saas", "platform", "api", "developer", "cloud", "tech"],
  "E-commerce": ["shop", "store", "buy", "cart", "products", "marketplace"],
  "Finance / FinTech": ["bank", "finance", "payment", "invest", "crypto", "loan", "insurance"],
  "Healthcare": ["health", "medical", "clinic", "hospital", "patient", "pharma", "wellness"],
  "Marketing": ["marketing", "ads", "seo", "agency", "creative", "brand", "campaign"],
  "Education": ["learn", "course", "school", "university", "training", "education"],
  "Legal": ["law", "legal", "attorney", "compliance", "contract"],
  "Real Estate": ["real estate", "property", "realty", "mortgage", "rental"],
  "HR / Recruiting": ["hiring", "recruit", "hr", "talent", "workforce", "payroll"],
  "Logistics": ["shipping", "logistics", "delivery", "freight", "supply chain"],
};

const SIZE_SIGNALS = {
  "1-10":     ["startup", "solo", "founder", "indie", "bootstrapped"],
  "11-50":    ["small team", "growing team", "series a"],
  "51-200":   ["mid-size", "series b"],
  "201-500":  ["enterprise", "series c", "scale"],
  "500+":     ["global", "fortune", "enterprise", "corporate", "worldwide"],
};

/**
 * Scrape the homepage of a domain and extract signals.
 */
async function scrapeHomepage(domain) {
  const urls = [`https://${domain}`, `https://${domain}`];

  for (const url of urls) {
    try {
      const response = await axios.get(url, {
        timeout: REQUEST_TIMEOUT,
        maxRedirects: 5,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; LeadEnricher/1.0; +https://github.com/Everaldtah/lead-enricher)",
          "Accept": "text/html",
        },
        validateStatus: (s) => s < 500,
      });

      const html = response.data || "";
      const headers = response.headers || {};

      return { html, headers, finalUrl: response.request?.res?.responseUrl || url, ok: true };
    } catch (e) {
      continue;
    }
  }
  return { html: "", headers: {}, finalUrl: null, ok: false };
}

/**
 * Extract company information from scraped HTML.
 */
function extractFromHtml(html, headers, domain) {
  const $ = cheerio.load(html || "");
  const text = ($("body").text() || "").toLowerCase().replace(/\s+/g, " ").trim();
  const title = $("title").first().text().trim();
  const description = (
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    ""
  ).trim();
  const ogSiteName = $('meta[property="og:site_name"]').attr("content") || "";

  // Company name from title or og:site_name
  const company_name = ogSiteName ||
    title.split(/[|\-–•]/)[0].trim() ||
    domain.split(".")[0].replace(/-/g, " ");

  // LinkedIn URL
  const linkedinMatch = html?.match(/(?:linkedin\.com\/company\/)([\w-]+)/);
  const linkedin_url = linkedinMatch ? `https://linkedin.com/company/${linkedinMatch[1]}` : null;

  // Technology detection
  const technologies = [];
  const htmlStr = html || "";
  for (const [tech, patterns] of Object.entries(TECH_PATTERNS)) {
    if (patterns.some(p => p.test(htmlStr))) {
      technologies.push(tech);
    }
  }

  // Cloudflare via headers
  if (headers["cf-ray"] || headers["cf-cache-status"]) technologies.push("Cloudflare");
  // AWS via headers
  if (headers["x-amz-cf-id"] || headers["x-amzn-requestid"]) technologies.push("AWS");

  // Industry detection
  let industry = "Unknown";
  let maxMatches = 0;
  for (const [ind, keywords] of Object.entries(INDUSTRY_KEYWORDS)) {
    const matches = keywords.filter(k => text.includes(k)).length;
    if (matches > maxMatches) {
      maxMatches = matches;
      industry = ind;
    }
  }

  // Company size estimation
  let estimated_size = "Unknown";
  for (const [size, keywords] of Object.entries(SIZE_SIGNALS)) {
    if (keywords.some(k => text.includes(k))) {
      estimated_size = size;
    }
  }

  // Country detection (basic)
  let country = "Unknown";
  const countryMap = {
    "United States": ["usa", "united states", "san francisco", "new york", ".com"],
    "United Kingdom": ["uk", "united kingdom", "london", "england", ".co.uk"],
    "Germany": ["germany", "berlin", "munich", "deutschland", ".de"],
    "Canada": ["canada", "toronto", "vancouver", ".ca"],
    "Australia": ["australia", "sydney", "melbourne", ".au"],
    "India": ["india", "bangalore", "delhi", ".in"],
  };

  const fullText = text + " " + domain;
  for (const [c, signals] of Object.entries(countryMap)) {
    if (signals.some(s => fullText.includes(s))) {
      country = c;
      break;
    }
  }

  // Email extraction (from mailto links)
  const emails = new Set();
  $("a[href^='mailto:']").each((_, el) => {
    const href = $(el).attr("href") || "";
    const email = href.replace("mailto:", "").split("?")[0].trim();
    if (email && email.includes("@")) emails.add(email);
  });

  return {
    company_name,
    description: description.slice(0, 300),
    linkedin_url,
    technologies,
    industry,
    estimated_size,
    country,
    emails: [...emails].slice(0, 5),
  };
}

/**
 * Score a lead based on enriched data (0–100).
 */
function scoreLead(data) {
  let score = 0;
  const breakdown = {};

  // Has description (real website)
  breakdown.has_description = data.description?.length > 20 ? 15 : 0;
  score += breakdown.has_description;

  // Tech stack signals (using B2B-friendly tech = higher quality lead)
  const b2bTech = ["Segment", "HubSpot", "Salesforce", "Intercom", "Stripe"];
  const b2bTechCount = (data.technologies || []).filter(t => b2bTech.includes(t)).length;
  breakdown.b2b_tech = Math.min(25, b2bTechCount * 10);
  score += breakdown.b2b_tech;

  // Industry quality
  const highValueIndustries = ["SaaS / Software", "Finance / FinTech", "Healthcare", "HR / Recruiting"];
  breakdown.industry_value = highValueIndustries.includes(data.industry) ? 20 : 5;
  score += breakdown.industry_value;

  // Company size (prefer mid-market)
  const sizeScore = { "11-50": 20, "51-200": 25, "201-500": 20, "500+": 15, "1-10": 10, "Unknown": 0 };
  breakdown.company_size = sizeScore[data.estimated_size] || 0;
  score += breakdown.company_size;

  // Has LinkedIn (professional presence)
  breakdown.has_linkedin = data.linkedin_url ? 10 : 0;
  score += breakdown.has_linkedin;

  // Has contact email
  breakdown.has_email = (data.emails || []).length > 0 ? 5 : 0;
  score += breakdown.has_email;

  return { score: Math.min(100, score), score_breakdown: breakdown };
}

/**
 * Optional: Enrich with Hunter.io domain search.
 */
async function enrichWithHunter(domain) {
  if (!HUNTER_API_KEY) return { emails: [] };
  try {
    const r = await axios.get("https://api.hunter.io/v2/domain-search", {
      params: { domain, api_key: HUNTER_API_KEY, limit: 5 },
      timeout: REQUEST_TIMEOUT,
    });
    const d = r.data?.data || {};
    return {
      emails: (d.emails || []).map(e => e.value),
      organization: d.organization,
      industry: d.industry,
      company_size: d.company?.size,
    };
  } catch (e) {
    return { emails: [] };
  }
}

/**
 * Main enrichment function.
 */
async function enrichDomain(domain) {
  domain = domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase().trim();

  const [scraped, hunterData] = await Promise.all([
    scrapeHomepage(domain),
    enrichWithHunter(domain),
  ]);

  const extracted = extractFromHtml(scraped.html, scraped.headers, domain);

  // Merge Hunter data
  if (hunterData.emails?.length) {
    extracted.emails = [...new Set([...extracted.emails, ...hunterData.emails])].slice(0, 5);
  }
  if (hunterData.organization) extracted.company_name = hunterData.organization;
  if (hunterData.industry) extracted.industry = hunterData.industry;

  const { score, score_breakdown } = scoreLead(extracted);

  return {
    domain,
    ...extracted,
    score,
    score_breakdown,
    enriched_at: new Date().toISOString(),
  };
}

module.exports = { enrichDomain };
