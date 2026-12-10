# ISO 19650 Spatial Handover Compliance Agent (Morta)

An event-driven construction handover compliance agent built on **Morta**, combining a 4-table **Morta Hub**, a native 2D SVG **Morta Custom View** (`Spatial Status Map`), and a deterministic **Node.js / Express Webhook Agent** hosted on **Render** that audits asset register edits against ISO 19650-2 (UK National Annex) handover gates in real time.

---

## 1. Problem, Intended User & Expected Benefit

### The Problem
During building handover on UK construction projects, asset commissioning schedules frequently drift out of sync with Common Data Environment (CDE) information containers. Subcontractors mark equipment as `Commissioned` in handover trackers while O&M manuals are still in Work-in-Progress (`S0` / `P01.01`), carry invalid ISO 19650-2 container naming, or sit inside plant rooms with unresolved physical snags.

### Intended User
* **Primary User:** **Information Manager / BIM Manager** responsible for verifying ISO 19650-2 information container gates and spatial zone readiness prior to client handover.
* **Secondary Stakeholders:** **Commissioning Manager** and **Lead Discipline Reviewers** (`MEP`, `Fire`, `Architectural`) who resolve flagged snags and evidence holds.

### Expected Benefit
* **Zero Manual Cross-Checking:** Replaces manual cross-referencing across asset registers, floorplans, and BIM Execution Plan (BEP) rulebooks with sub-second automated compliance audits on every register edit.
* **Spatial-First Triage:** Groups discipline bottlenecks directly onto a live 2D SVG floorplan so Information Managers immediately see which blockers prevent an entire room from turning handover-ready.
* **Auditable Human-in-the-Loop Governance:** Logs deterministic, rule-traced recommendations into Morta without silently overwriting contractor commissioning records, requiring explicit human sign-off (`Approve`, `Reject`, or `Mark Resolved`).

---

## 2. Architecture Overview & Key Design Decisions

```text
Edit in Table 1 (ISO 19650 Asset Handover Register)
        │
        ▼  Morta Webhook (POST /webhook + HMAC-SHA256 Morta-Signature)
Node.js / Express Handover Agent (Render Persistent HTTPS)
        │  1. Captures raw UTF-8 body & verifies HMAC-SHA256 + 300s replay window
        │  2. Drops Table 4 echo events immediately via [LoopGuard]
        │  3. Fetches live context across Tables 1–4 concurrently (Promise.all)
        │  4. Evaluates 7-gate deterministic ISO 19650-2 UK National Annex rules
        │  5. Deduplicates retries/unchanged states via SHA-256 Trigger Event Key
        ▼
Table 4 (Agent Handover Findings) populated automatically
        │
        ▼  Human-in-the-Loop Review
Morta Custom View ("Spatial Status Map" hosted on Table 4)
        │  • Renders live 2D SVG floorplan dynamically from Table 2
        │  • Surfaces findings, rulebook trace, and red failure alerts
        │  • Persists Approve / Reject / Mark Resolved decisions + notes to Table 4
```

### Key Design Decisions
1. **Morta as the Single Source of Truth:** The Express backend holds zero external database state. Business data, spatial geometry, discipline rules, deduplication keys (`Trigger Event Key`), human sign-off decisions, and visible API failure states (`Failed - Retry Needed`) all live inside Morta tables.
2. **Deterministic Rule Engine over an LLM:** ISO 19650-2 handover gates (7-field container syntax, allowed Form codes, Suitability `CR`, contractual Revision `Cxx`) are binary contractual pass/fail criteria. A deterministic engine guarantees 100% reproducible, auditable verdicts in `<50ms` with zero hallucinated codes or external LLM latency.
3. **Table 2 as a Derived Spatial Index:** Rather than hardcoding SVG coordinates in the Custom View, `Spatial Floorplan Zones` stores extracted 2D room boundary paths (`IfcSpace` / Revit room polygons) and architectural linework (`ARCH-SHELL`). Onboarding a new floor or baseline revision requires only updating Table 2 rows.
4. **Defense-in-Depth Reliability:**
   * **HMAC-SHA256 Verification (`src/security/verifySignature.js`):** Verifies raw UTF-8 payload bytes against `Morta-Signature: t=<epoch>,v1=<hex>` using `crypto.timingSafeEqual()` and a 300-second replay window.
   * **Loop Prevention (`src/agent/handoverAgent.js`):** Writes exclusively to Table 4 and immediately ignores any webhook originating from Table 4 (`ignored_loop_guard`) or non-asset tables.
   * **Two-Layer Idempotency (`buildTriggerEventKey`):** Hashes canonicalized auditable asset fields (`AssetTag:<sha256>`) and checks both Table 4's persisted `Trigger Event Key` column and an in-memory `inFlightKeys` `Set` before writing.
   * **Visible Failure & Recovery (`recordVisibleFailure`):** Upstream API timeouts (`10s` `AbortController`) or errors log an `Agent Error` row (`Review Status: "Failed - Retry Needed"`) into Table 4 so failures surface visibly inside the Custom View instead of failing silently.

---

## 3. Setup Instructions, Dependencies & Environment Variables

### Dependencies
* **Runtime:** Node.js `>=18.0.0` (uses native global `fetch`, `AbortController`, `node:crypto`, and `node:test`)
* **Production Packages (`package.json`):** `express` (`^4.21.2`) and `dotenv` (`^16.4.7`) — intentionally minimal dependency footprint.

### Local Installation
```bash
git clone <repository-url>
cd morta-iso19650-handover-agent
npm install
cp .env.example .env
```

### Required Environment Variables
Populate `.env` locally (never commit `.env` to Git) or configure these keys in your cloud host's environment settings (e.g., Render):

| Variable | Required | Default | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | No | `4500` | HTTP port bound by Express (injected automatically by Render). |
| `NODE_ENV` | No | `development` | Set to `production` when deployed. |
| `MORTA_API_BASE_URL` | No | `https://api.morta.io/v1` | Morta REST API v1 base endpoint. |
| `MORTA_API_KEY` | **Yes** | — | Morta API key (`Bearer` token) with read/write access to the 4 Hub tables. |
| `MORTA_WEBHOOK_SECRET` | **Yes** | — | Morta Hub webhook signing secret for `Morta-Signature` HMAC verification. |
| `WEBHOOK_MAX_AGE_SECONDS` | No | `300` | Maximum allowed timestamp skew (seconds) for replay protection. |
| `SKIP_SIGNATURE_VERIFICATION` | No | `false` | Keep `false` in production; bypasses HMAC checks only if debugging locally. |
| `TABLE_ASSETS_ID` | **Yes** | — | Table UUID for **Table 1** (`ISO 19650 Asset Handover Register`). |
| `TABLE_ZONES_ID` | **Yes** | — | Table UUID for **Table 2** (`Spatial Floorplan Zones`). |
| `TABLE_RULES_ID` | **Yes** | — | Table UUID for **Table 3** (`ISO 19650 Evidence Requirements`). |
| `TABLE_FINDINGS_ID` | **Yes** | — | Table UUID for **Table 4** (`Agent Handover Findings`). |
| `SIMULATE_CONTEXT_FAILURE` | No | `false` | Set to `true` temporarily to demonstrate visible API error logging in Table 4. |

*(Tip: Copy only the Table UUID from each Morta table URL before `/view/...`.)*

### Running & Hosting
* **Local Development:** Run `npm start` and expose port `4500` via `ngrok http 4500` if testing locally.
* **Cloud Deployment (Render):** Deployed as a Node Web Service (`Build Command: npm install`, `Start Command: npm start`, `Health Check Path: /health`). When using Render's free tier, configure a 10–14 minute HTTP monitor on `GET https://<your-service>.onrender.com/health` (via Cron-job.org or UptimeRobot) during active review to prevent 15-minute idle spin-downs.

---

## 4. Morta Hub Configuration (Tables, Webhook & Custom View)

### A. Four-Table Morta Hub Schema
1. **`ISO 19650 Asset Handover Register` (Table 1 — Trigger Source, 12 sample assets):**
   * Columns: `Asset Tag (COBie)`, `Spatial Code`, `Room Name`, `Uniclass 2015`, `Originator`, `Discipline`, `Physical Status` (`Not Started`, `In Progress`, `Snagged`, `Commissioned`), `Evidence Container ID`, `Suitability`, `Revision`, `Action / Note`.
2. **`Spatial Floorplan Zones` (Table 2 — Spatial Geometry Baseline, 6 rooms + `ARCH-SHELL`):**
   * Columns: `Plan Container ID`, `Level`, `Spatial Code`, `Room Name`, `ViewBox`, `SVG Path (d)`, `Label X`, `Label Y`.
3. **`ISO 19650 Evidence Requirements` (Table 3 — Discipline Rulebook, 4 disciplines):**
   * Columns: `Discipline`, `Required Form Codes`, `Minimum Handover Suitability`, `Required Revision Prefix`, `Mandatory Evidence Summary`, `Lead Reviewer Role`.
4. **`Agent Handover Findings` (Table 4 — Agent Output & Custom View Host):**
   * Columns: `Finding ID`, `Trigger Event Key`, `Asset Tag (COBie)`, `Spatial Code`, `Issue Type`, `Severity`, `Agent Recommendation`, `Supporting Evidence`, `Review Status` (`Pending Review`, `Approved`, `Rejected`, `Resolved`, `Failed - Retry Needed`), `Reviewer Decision Note`, `Evaluated At`.

### B. Webhook Configuration
1. Open **Morta Hub -> Settings -> Webhooks** and create a webhook (`Asset Handover Manager`).
2. Set **Target URL** to `https://<your-render-service>.onrender.com/webhook`.
3. Copy the Hub signing secret into `MORTA_WEBHOOK_SECRET`.
4. Subscribe to table row update/create events on `ISO 19650 Asset Handover Register` (Table 1). *(Even if Hub-wide table events are enabled, `[LoopGuard]` safely discards Table 4 echo events.)*

### C. Custom View Setup (`Spatial Status Map`)
1. Open **Table 4 (`Agent Handover Findings`)** in Morta and open the **`Spatial Status Map`** Custom View tab.
2. Connect the view to all four Hub tables (`Zones`, `Assets`, `Rules`, `Findings`).
3. The view dynamically renders the `ViewBox` and `SVG Path (d)` polygons from Table 2, colors rooms by worst-case compliance risk from Tables 1 and 4, displays rulebook `Supporting Evidence` in the inspector drawer, and writes `Approve`, `Reject`, or `Mark Resolved` actions plus `Reviewer Decision Note` back to Table 4.

---

## 5. Running Tests & Reproducing the Demonstration

### Running the Automated Test Suite
```bash
npm test
```
Runs 12 zero-dependency tests using Node's native test runner (`node --test`):
* **`test/iso19650Evaluator.test.js` (8 tests):** Verifies 7-field ISO 19650-2 container regex parsing, `Premature Sign-Off`, `Invalid Naming`, `Active Snag` with site notes, `Orphaned Zone` detection, missing/invalid status resilience, `Compliant` auto-resolution, and deterministic SHA-256 `Trigger Event Key` generation.
* **`test/webhookHandler.test.js` (4 tests):** Verifies `Morta-Signature` HMAC validation (valid, tampered body, expired timestamp), Table 4 `[LoopGuard]` suppression, duplicate webhook skipping, and visible `Failed - Retry Needed` logging on upstream API failure.

### Step-by-Step Demonstration Walkthrough
1. **Verify Live Service Health:** Open `GET https://morta-iso19650-handover-agent.onrender.com/health` and confirm `"status": "ok"` and `"configured": true`.
2. **Baseline Spatial Command View:** Open `Spatial Status Map` on Table 4 (`Agent Handover Findings`). Show the live KPI strip (`12` assets, `58%` compliant, `3 / 6` zones ready) and inspect `00-Z02` (Plant Room) to see `AHU-00-01` (`Premature Sign-Off` at `S0`/`P01.01`) and `FDB-00-02` (`Active Snag`) holding up handover.
3. **Live Webhook Compliance Trigger:** In Table 1 (`ISO 19650 Asset Handover Register`), update `AHU-00-01` to `Suitability = CR` and `Revision = C01` (or introduce a new `Premature Sign-Off` on a `Commissioned` asset). Within seconds, Morta fires `POST /webhook`, the agent evaluates the change, and a new finding appears in Table 4 without manual execution.
4. **Human-in-the-Loop Action & Loop Guard:** Click **Refresh Data** in `Spatial Status Map`, select an open finding (e.g., `FND-004` or `FND-008`), add a `Reviewer Decision Note`, and click **Approve** or **Reject**. Confirm the decision persists in Table 4 while Render logs show `[LoopGuard] Ignoring event from Agent Findings table`.
5. **Idempotency & Visible Failure Recovery:**
   * Re-saving an unchanged row logs `[Idempotency] Skipping duplicate Trigger Event Key` with zero duplicate rows added to Table 4.
   * Setting `SIMULATE_CONTEXT_FAILURE=true` and editing an asset writes a `Critical` / `Agent Error` / `Failed - Retry Needed` row into Table 4; resetting the flag to `false` and re-saving recovers cleanly.

---

## 6. Known Limitations, Time Spent & Next Steps

### Known Limitations
* **Full-Register Lookup Fallback on Unmapped Row IDs:** `extractWebhookEventMeta()` inspects common Morta `rowId` keys and falls back to scanning Table 1 rows idempotently via `Trigger Event Key` when a bulk edit or unrecognized payload shape omits `rowId`. While fast on a 12-row register, large registers (`1,000+` rows) should map directly to a single row ID.
* **Single-Instance Concurrency Lock:** `inFlightKeys` deduplicates simultaneous bursts in memory within a single Node process, backed by Table 4's persisted `Trigger Event Key`. Running multiple horizontal replicas would require a shared distributed lock (e.g., Redis).
* **Static Snapshot of Rule Text in Historical Findings:** `Supporting Evidence` captures the exact Table 3 thresholds in text at evaluation time, but stores human-readable business keys (`Asset Tag`, `Spatial Code`) rather than native Morta linked-record UUIDs.

### Time Spent
* **~6.5 hours total** across problem modeling and ISO 19650-2 BEP schema design (`~1.5 hrs`), Node.js/Express agent, HMAC security, and deterministic evaluator (`~2.0 hrs`), 2D SVG `Spatial Status Map` Custom View (`~1.5 hrs`), and Render cloud deployment, end-to-end webhook testing, automated test suite, and documentation (`~1.5 hrs`).

### What I Would Do Next (Production Roadmap)
1. **Automated CDE-to-Morta Ingestion:** Connect Autodesk Construction Cloud (ACC) webhooks via `IfcOpenShell` / pyRevit to extract closed `IfcSpace` room boundaries into Table 2 whenever architectural floorplans reach Shared (`S3`/`S4`) or Published (`CR`), and sync asset registers automatically.
2. **Single-Row Payload Mapping & Pagination:** Pin `extractWebhookEventMeta()` to Morta's exact nested row UUID path and add cursor/page pagination in `MortaClient.getTableRows()` for `5,000+` asset registers.
3. **Structured Log Aggregation & Queue Decoupling:** Replace console logs with structured JSON logging (`pino` + Datadog/Better Stack) and decouple webhook ingestion (`202 Accepted`) from worker execution via Redis/BullMQ for burst resilience.

## Reliability & Security Patterns Implemented
* **HMAC-SHA256 Webhook Verification (src/security/verifySignature.js): Captures the exact raw UTF-8 request body, parses Morta-Signature: `t=<timestamp>`,`v1=<hex>`, validates the replay tolerance window, and verifies the digest using crypto.timingSafeEqual.
* **Duplicate-Event Idempotency (buildTriggerEventKey): Hashes the canonical auditable asset fields into `AssetTag:<sha256>` and checks the Asset Handover Finding's Trigger Event Key column (plus an in-flight Set) before writing, ensuring webhook retries or unrelated edits never create duplicate findings.
* **Infinite Loop Prevention (HandoverAgent): The agent writes exclusively to Table 4 (Agent Handover Findings) and immediately ignores any incoming webhook originating from Table 4 `([LoopGuard])` or any non-asset table.
*  **Missing & Invalid Data Resilience: Validates required fields (`Asset Tag (COBie)`, `Spatial Code`, `Discipline`, `Physical Status`) and cross-checks Spatial Code against `Spatial Floorplan Zones (Orphaned Zone)` without crashing.
*  **Visible Failure State & Recovery: Upstream API errors with a Review Status: `"Failed - Retry Needed" (Issue Type: "Agent Error")` row into Agent Handover Findings, triggering a high-visibility red alert banner in the Custom View. Recovery is as simple as re-saving the asset row once connectivity is restored.
