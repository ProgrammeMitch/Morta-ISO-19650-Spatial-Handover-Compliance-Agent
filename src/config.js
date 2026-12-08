import dotenv from 'dotenv';

dotenv.config();

export function loadConfig(env = process.env) {
  return {
    port: Number(env.PORT || 4500),
    nodeEnv: env.NODE_ENV || 'development',
    mortaApiBaseUrl: (env.MORTA_API_BASE_URL || 'https://api.morta.io/v1').replace(/\/+$/, ''),
    mortaApiKey: env.MORTA_API_KEY || '',
    webhookSecret: env.MORTA_WEBHOOK_SECRET || '',
    webhookMaxAgeSeconds: Number(env.WEBHOOK_MAX_AGE_SECONDS || 300),
    skipSignatureVerification: String(env.SKIP_SIGNATURE_VERIFICATION || 'false').toLowerCase() === 'true',
    tables: {
      assetsId: env.TABLE_ASSETS_ID || '',
      zonesId: env.TABLE_ZONES_ID || '',
      rulesId: env.TABLE_RULES_ID || '',
      findingsId: env.TABLE_FINDINGS_ID || '',
    },
    simulateContextFailure: String(env.SIMULATE_CONTEXT_FAILURE || 'false').toLowerCase() === 'true',
  };
}

export function validateLiveConfig(config) {
  const missing = [];
  if (!config.mortaApiKey) missing.push('MORTA_API_KEY');
  if (!config.skipSignatureVerification && !config.webhookSecret) missing.push('MORTA_WEBHOOK_SECRET');
  if (!config.tables.assetsId) missing.push('TABLE_ASSETS_ID');
  if (!config.tables.zonesId) missing.push('TABLE_ZONES_ID');
  if (!config.tables.rulesId) missing.push('TABLE_RULES_ID');
  if (!config.tables.findingsId) missing.push('TABLE_FINDINGS_ID');
  return missing;
}
