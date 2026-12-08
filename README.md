# ISO 19650 Spatial Handover Compliance Agent (Morta)

Event-driven construction handover agent built with **Node.js / Express**, **Morta Webhooks**, and a 4-table **Morta Custom View** (`Spatial Handover Command`).

## Quick Start

1. Install dependencies (Node.js 18+ required):
   ```bash
   npm install
   ```
2. Copy `.env.example` to `.env` and fill in your Morta API Key, Webhook Signing Secret, and four Table UUIDs:
   ```bash
   cp .env.example .env
   ```
3. Run unit tests:
   ```bash
   npm test
   ```
4. Start the webhook service:
   ```bash
   npm start
   ```
5. Expose `http://localhost:4500` via a dev tunnel (e.g. `ngrok http 4500`) and register `https://<your-tunnel>/webhook` in **Morta -> Hub -> Settings -> Webhooks**.

## Why Deterministic ISO 19650 Rules?
ISO 19650-2 UK National Annex compliance gates (7-field Container ID syntax, Form codes, Suitability `CR`, contractual Revision `Cxx`, and spatial zone reconciliation) are contractual pass/fail criteria. Implementing the evaluator deterministically guarantees:
- **100% reproducible, auditable verdicts** with zero hallucinated codes or token costs.
- **Sub-50ms evaluation** across all four Hub tables.
- **Clear human-in-the-loop boundaries**: the agent writes traceable recommendations to `Agent Handover Findings` (`Pending Review`), while the Information Manager approves, rejects, or resolves them inside the Custom View.

## Reliability Patterns Implemented
- **HMAC-SHA256 Webhook Verification:** Validates `Morta-Signature` (`t=<ts>,v1=<hex>`) against exact raw request bytes with constant-time digest comparison and replay-window validation.
- **Duplicate Webhook Idempotency:** Computes a SHA-256 `Trigger Event Key` (`AssetTag:hash`) over auditable fields and skips already-logged keys.
- **Infinite Loop Prevention:** Agent writes exclusively to Table 4 (`Agent Handover Findings`) and ignores any webhook originating from Table 4 or non-asset tables.
- **Missing/Invalid Data Handling:** Validates mandatory fields and checks `Spatial Code` against Table 2 (`Orphaned Zone`) without crashing.
- **Visible Failure State & Recovery:** API/context errors write a `Failed - Retry Needed` (`Agent Error`) record to Table 4, triggering the red alert banner inside the Custom View. Recovery is simply re-saving the asset row or replaying the webhook once connectivity is restored.
