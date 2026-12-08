import { evaluateAssetCompliance, buildTriggerEventKey } from './iso19650Evaluator.js';

/**
 * Extracts tableId, rowId, and optional inline rowData from Morta webhook payloads
 * (defensively handles multiple Morta event payload shapes).
 */
export function extractWebhookEventMeta(payload) {
  const eventType = payload?.event || payload?.eventType || payload?.type || 'table.row.updated';
  const data = payload?.data || payload?.payload || payload || {};

  const tableId =
    data.tableId ||
    data.table_id ||
    data.table?.publicId ||
    data.table?.id ||
    payload?.tableId ||
    null;

  const rowId =
    data.rowId ||
    data.row_id ||
    data.row?.publicId ||
    data.row?.id ||
    data.publicId ||
    null;

  const assetTagHint =
    data.rowData?.['Asset Tag (COBie)'] ||
    data.row?.rowData?.['Asset Tag (COBie)'] ||
    data.fields?.['Asset Tag (COBie)'] ||
    null;

  return { eventType, tableId, rowId, assetTagHint };
}

export class HandoverAgent {
  constructor({ mortaClient, config, logger = console }) {
    this.mortaClient = mortaClient;
    this.config = config;
    this.logger = logger;
    // Short-lived in-memory guard to coalesce simultaneous bursts before Table 4 write settles
    this.inFlightKeys = new Set();
  }

  async nextFindingId(existingFindings) {
    let maxNum = 0;
    for (const row of existingFindings) {
      const idVal = row.fields['Finding ID'] || '';
      const match = /^FND-(\d+)$/i.exec(idVal.trim());
      if (match) {
        const n = Number(match[1]);
        if (n > maxNum) maxNum = n;
      }
    }
    return `FND-${String(maxNum + 1).padStart(3, '0')}`;
  }

  async handleWebhookEvent(payload) {
    const { eventType, tableId, rowId, assetTagHint } = extractWebhookEventMeta(payload);
    const { assetsId, zonesId, rulesId, findingsId } = this.config.tables;

    // 1. LOOP PREVENTION: Ignore events originating from Table 4 (Agent Handover Findings)
    //    or any table other than Table 1 (ISO 19650 Asset Handover Register).
    if (tableId && findingsId && tableId === findingsId) {
      this.logger.info?.(`[LoopGuard] Ignoring event from Agent Findings table (${tableId}).`);
      return { status: 'ignored_loop_guard', reason: 'Event originated from Agent Handover Findings table.' };
    }

    if (tableId && assetsId && tableId !== assetsId) {
      this.logger.info?.(`[Filter] Ignoring event from non-trigger table (${tableId}).`);
      return { status: 'ignored_other_table', tableId };
    }

    // 2. Fetch Hub context from Tables 1, 2, 3, and 4
    let assetRows, zoneRows, ruleRows, findingRows;
    try {
      if (this.config.simulateContextFailure || payload?.simulateFailure === true) {
        throw new Error('Simulated Morta context API failure (503 Service Unavailable).');
      }

      [assetRows, zoneRows, ruleRows, findingRows] = await Promise.all([
        this.mortaClient.getTableRows(assetsId),
        this.mortaClient.getTableRows(zonesId),
        this.mortaClient.getTableRows(rulesId),
        this.mortaClient.getTableRows(findingsId),
      ]);
    } catch (err) {
      this.logger.error?.(`[AgentError] Failed fetching Hub context: ${err.message}`);
      return this.recordVisibleFailure({
        findingsId,
        assetTag: assetTagHint || rowId || 'UNKNOWN-ASSET',
        spatialCode: 'SYSTEM',
        errorMessage: err.message,
        eventType,
      });
    }

    // 3. Identify target asset row(s) to evaluate
    let targets = [];
    if (rowId) {
      const matched = assetRows.find((r) => r.id === rowId);
      if (matched) targets = [matched];
    }
    if (targets.length === 0 && assetTagHint) {
      const matched = assetRows.find(
        (r) => (r.fields['Asset Tag (COBie)'] || '').trim().toUpperCase() === assetTagHint.trim().toUpperCase()
      );
      if (matched) targets = [matched];
    }
    // Fallback if webhook payload omits specific rowId (e.g., bulk edit): evaluate all rows idempotently
    if (targets.length === 0) {
      targets = assetRows;
    }

    const allAssetFields = assetRows.map((r) => r.fields);
    const zoneFields = zoneRows.map((r) => r.fields);
    const ruleFields = ruleRows.map((r) => r.fields);
    const existingKeys = new Set(
      findingRows.map((r) => (r.fields['Trigger Event Key'] || '').trim()).filter(Boolean)
    );

    const results = [];

    for (const target of targets) {
      const triggerKey = buildTriggerEventKey(target.fields);

      // 4. IDEMPOTENCY: Skip duplicate webhook deliveries or unchanged states
      if (existingKeys.has(triggerKey) || this.inFlightKeys.has(triggerKey)) {
        this.logger.info?.(`[Idempotency] Skipping duplicate Trigger Event Key: ${triggerKey}`);
        results.push({
          assetTag: target.fields['Asset Tag (COBie)'] || target.id,
          status: 'duplicate_skipped',
          triggerEventKey: triggerKey,
        });
        continue;
      }

      this.inFlightKeys.add(triggerKey);
      try {
        const evaluation = evaluateAssetCompliance({
          assetFields: target.fields,
          allAssets: allAssetFields,
          zones: zoneFields,
          rules: ruleFields,
        });

        if (!evaluation.shouldRecordFinding) {
          results.push({
            assetTag: target.fields['Asset Tag (COBie)'] || target.id,
            status: 'no_action_needed',
            reason: evaluation.reason,
          });
          continue;
        }

        const findingId = await this.nextFindingId(findingRows);
        const rowData = {
          'Finding ID': findingId,
          ...evaluation.finding,
        };

        await this.mortaClient.createTableRow(findingsId, rowData);

        existingKeys.add(triggerKey);
        findingRows.push({ id: findingId, fields: rowData });

        results.push({
          assetTag: rowData['Asset Tag (COBie)'],
          findingId,
          issueType: rowData['Issue Type'],
          severity: rowData['Severity'],
          status: 'finding_created',
          triggerEventKey: triggerKey,
        });
      } catch (err) {
        this.logger.error?.(`[WriteError] Failed persisting finding: ${err.message}`);
        const failureRecord = await this.recordVisibleFailure({
          findingsId,
          assetTag: target.fields['Asset Tag (COBie)'] || target.id || 'UNKNOWN-ASSET',
          spatialCode: target.fields['Spatial Code'] || 'UNASSIGNED',
          errorMessage: err.message,
          eventType,
        });
        results.push(failureRecord);
      } finally {
        this.inFlightKeys.delete(triggerKey);
      }
    }

    return {
      status: 'processed',
      eventType,
      evaluatedCount: targets.length,
      results,
    };
  }

  /**
   * Surfaces a visible failure state inside Table 4 ("Failed - Retry Needed") so
   * the red failure banner renders inside the Custom View, with clean recovery notes.
   */
  async recordVisibleFailure({ findingsId, assetTag, spatialCode, errorMessage, eventType }) {
    const nowIso = new Date().toISOString();
    const errorKey = `ERR:${assetTag}:${nowIso.slice(0, 16)}`;
    const failureRow = {
      'Finding ID': `ERR-${Date.now().toString().slice(-4)}`,
      'Trigger Event Key': errorKey,
      'Asset Tag (COBie)': assetTag,
      'Spatial Code': spatialCode,
      'Issue Type': 'Agent Error',
      Severity: 'Critical',
      'Agent Recommendation':
        'Automated ISO 19650 audit failed due to an upstream API error. Verify Morta API connectivity/table IDs and re-save the asset row (or replay the webhook) to re-run compliance checks.',
      'Supporting Evidence': `Event "${eventType}" failed with error: ${errorMessage}`,
      'Review Status': 'Failed - Retry Needed',
      'Reviewer Decision Note': '',
      'Evaluated At': nowIso,
    };

    try {
      if (findingsId) {
        await this.mortaClient.createTableRow(findingsId, failureRow);
        return {
          status: 'failure_logged_to_morta',
          assetTag,
          errorMessage,
          findingId: failureRow['Finding ID'],
        };
      }
    } catch (secondaryErr) {
      this.logger.error?.(
        `[CriticalFallback] Could not write failure state to Morta (${secondaryErr.message}). Original error: ${errorMessage}`
      );
    }

    return {
      status: 'failure_logged_locally',
      assetTag,
      errorMessage,
    };
  }
}
