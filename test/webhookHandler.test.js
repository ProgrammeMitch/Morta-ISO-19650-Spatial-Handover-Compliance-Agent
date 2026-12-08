import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMortaSignature,
  verifyMortaSignature,
} from '../src/security/verifySignature.js';
import { HandoverAgent } from '../src/agent/handoverAgent.js';

function createMockMortaClient({ failOnTable = null } = {}) {
  const db = {
    'tbl-assets': [
      {
        id: 'row-ahu-1',
        fields: {
          'Asset Tag (COBie)': 'AHU-00-01',
          'Spatial Code': '00-Z02',
          'Room Name': 'Plant Room',
          Originator: 'MEP',
          Discipline: 'M - Mechanical',
          'Physical Status': 'Commissioned',
          'Evidence Container ID': 'MHQ-MEP-ZZ-00-SP-M-0001',
          Suitability: 'S0',
          Revision: 'P01.01',
          'Action / Note': 'O&M still in WIP',
        },
      },
    ],
    'tbl-zones': [
      {
        id: 'zone-2',
        fields: {
          'Plan Container ID': 'MHQ-ARC-ZZ-00-DR-A-0001',
          Level: '00',
          'Spatial Code': '00-Z02',
          'Room Name': 'Plant Room',
        },
      },
    ],
    'tbl-rules': [
      {
        id: 'rule-mep',
        fields: {
          Discipline: 'M - Mechanical',
          'Required Form Codes': 'RP, SP',
          'Minimum Handover Suitability': 'CR',
          'Required Revision Prefix': 'C',
          'Mandatory Evidence Summary': 'Witnessed commissioning report and O&M manual',
          'Lead Reviewer Role': 'MEP Commissioning Manager',
        },
      },
    ],
    'tbl-findings': [],
  };

  return {
    db,
    async getTableRows(tableId) {
      if (failOnTable && tableId === failOnTable) {
        throw new Error(`Simulated upstream timeout reading ${tableId}`);
      }
      return [...(db[tableId] || [])];
    },
    async createTableRow(tableId, rowData) {
      const id = `created-${db[tableId].length + 1}`;
      db[tableId].push({ id, fields: rowData });
      return { id, rowData };
    },
  };
}

const TEST_CONFIG = {
  tables: {
    assetsId: 'tbl-assets',
    zonesId: 'tbl-zones',
    rulesId: 'tbl-rules',
    findingsId: 'tbl-findings',
  },
  simulateContextFailure: false,
};

test('verifyMortaSignature accepts valid Morta HMAC-SHA256 header and rejects tampering', () => {
  const secret = 'super-secret-signing-key';
  const rawBody = JSON.stringify({ event: 'table.row.updated', data: { rowId: 'row-1' } });
  const now = 1765219200;
  const sig = computeMortaSignature(String(now), rawBody, secret);

  const ok = verifyMortaSignature({
    headerValue: `t=${now},v1=${sig}`,
    rawBody,
    secret,
    nowEpochSeconds: now + 10,
  });
  assert.equal(ok.valid, true);

  const tampered = verifyMortaSignature({
    headerValue: `t=${now},v1=${sig}`,
    rawBody: rawBody + ' ',
    secret,
    nowEpochSeconds: now + 10,
  });
  assert.equal(tampered.valid, false);

  const expired = verifyMortaSignature({
    headerValue: `t=${now},v1=${sig}`,
    rawBody,
    secret,
    maxAgeSeconds: 60,
    nowEpochSeconds: now + 600,
  });
  assert.equal(expired.valid, false);
});

test('prevents infinite trigger loops by ignoring Table 4 events', async () => {
  const client = createMockMortaClient();
  const agent = new HandoverAgent({ mortaClient: client, config: TEST_CONFIG, logger: {} });

  const outcome = await agent.handleWebhookEvent({
    event: 'table.row.created',
    data: { tableId: 'tbl-findings', rowId: 'fnd-1' },
  });

  assert.equal(outcome.status, 'ignored_loop_guard');
  assert.equal(client.db['tbl-findings'].length, 0);
});

test('handles duplicate webhook deliveries without creating duplicate findings', async () => {
  const client = createMockMortaClient();
  const agent = new HandoverAgent({ mortaClient: client, config: TEST_CONFIG, logger: {} });

  const payload = {
    event: 'table.row.updated',
    data: { tableId: 'tbl-assets', rowId: 'row-ahu-1' },
  };

  const first = await agent.handleWebhookEvent(payload);
  assert.equal(first.status, 'processed');
  assert.equal(first.results[0].status, 'finding_created');
  assert.equal(client.db['tbl-findings'].length, 1);

  const duplicate = await agent.handleWebhookEvent(payload);
  assert.equal(duplicate.status, 'processed');
  assert.equal(duplicate.results[0].status, 'duplicate_skipped');
  assert.equal(client.db['tbl-findings'].length, 1);
});

test('logs a visible "Failed - Retry Needed" row to Table 4 when an upstream API call fails', async () => {
  const client = createMockMortaClient({ failOnTable: 'tbl-rules' });
  const agent = new HandoverAgent({ mortaClient: client, config: TEST_CONFIG, logger: {} });

  const outcome = await agent.handleWebhookEvent({
    event: 'table.row.updated',
    data: { tableId: 'tbl-assets', rowId: 'row-ahu-1', rowData: { 'Asset Tag (COBie)': 'AHU-00-01' } },
  });

  assert.equal(outcome.status, 'failure_logged_to_morta');
  assert.equal(client.db['tbl-findings'].length, 1);
  assert.equal(client.db['tbl-findings'][0].fields['Review Status'], 'Failed - Retry Needed');
  assert.equal(client.db['tbl-findings'][0].fields['Issue Type'], 'Agent Error');
});
