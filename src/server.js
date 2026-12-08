import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import { loadConfig, validateLiveConfig } from './config.js';
import { verifyMortaSignature } from './security/verifySignature.js';
import { MortaClient } from './services/mortaClient.js';
import { HandoverAgent } from './agent/handoverAgent.js';

export function createApp({ config = loadConfig(), mortaClient, logger = console } = {}) {
  const app = express();

  // Capture raw UTF-8 body so HMAC-SHA256 verification uses the exact bytes Morta signed
  app.use(
    express.json({
      verify: (req, _res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    })
  );

  const client =
    mortaClient ||
    new MortaClient({
      baseUrl: config.mortaApiBaseUrl,
      apiKey: config.mortaApiKey,
    });

  const agent = new HandoverAgent({ mortaClient: client, config, logger });

  app.get('/health', (_req, res) => {
    const missingEnv = validateLiveConfig(config);
    res.json({
      status: 'ok',
      service: 'morta-iso19650-handover-agent',
      mode: 'deterministic-iso19650-v2',
      configured: missingEnv.length === 0,
      missingEnv,
    });
  });

  app.post('/webhook', async (req, res) => {
    if (!config.skipSignatureVerification) {
      const sigHeader = req.header('Morta-Signature');
      const verification = verifyMortaSignature({
        headerValue: sigHeader,
        rawBody: req.rawBody || '',
        secret: config.webhookSecret,
        maxAgeSeconds: config.webhookMaxAgeSeconds,
      });

      if (!verification.valid) {
        logger.warn?.(`[Auth] Rejected webhook: ${verification.reason}`);
        return res.status(401).json({
          error: 'Invalid Morta-Signature',
          reason: verification.reason,
        });
      }
    }

    try {
      const outcome = await agent.handleWebhookEvent(req.body || {});
      return res.status(200).json(outcome);
    } catch (err) {
      logger.error?.(`[UnhandledWebhookError] ${err.message}`);
      return res.status(500).json({ error: 'Internal agent error', detail: err.message });
    }
  });

  return app;
}

// Start server only when executed directly (not when imported by unit tests)
const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  const config = loadConfig();
  const missing = validateLiveConfig(config);
  if (missing.length > 0) {
    console.warn(`[Startup Warning] Missing env vars in .env: ${missing.join(', ')}`);
  }
  const app = createApp({ config });
  app.listen(config.port, () => {
    console.log(`ISO 19650 Handover Compliance Agent listening on http://localhost:${config.port}`);
    console.log(`Webhook endpoint: POST http://localhost:${config.port}/webhook`);
  });
}
