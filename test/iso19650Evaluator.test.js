import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateAssetCompliance,
  buildTriggerEventKey,
  parseContainerId,
} from '../src/agent/iso19650Evaluator.js';

const SAMPLE_ZONES = [
  { 'Plan Container ID': 'MHQ-ARC-ZZ-00-DR-A-0001', Level: '00', 'Spatial Code': '00-Z01', 'Room Name': 'Main Reception' },
  { 'Plan Container ID': 'MHQ-ARC-ZZ-00-DR-A-0001', Level: '00', 'Spatial Code': '00-Z02', 'Room Name': 'Plant Room' },
  { 'Plan Container ID': 'MHQ-ARC-ZZ-00-DR-A-0001', Level: '00', 'Spatial Code': '00-Z05', 'Room Name': 'Core & Risers' },
  { 'Plan Container ID': 'MHQ-ARC-ZZ-00-DR-A-0001', Level: '00', 'Spatial Code': 'ARCH-SHELL', 'Room Name': 'Shell' },
];

const SAMPLE_RULES = [
  {
    Discipline: 'M - Mechanical',
    'Required Form Codes': 'RP, SP',
    'Minimum Handover Suitability': 'CR',
    'Required Revision Prefix': 'C',
    'Mandatory Evidence Summary': 'Witnessed commissioning report and O&M manual',
    'Lead Reviewer Role': 'MEP Commissioning Manager',
  },
  {
    Discipline: 'Y - Fire Safety',
    'Required Form Codes': 'RP',
    'Minimum Handover Suitability': 'CR',
    'Required Revision Prefix': 'C',
    'Mandatory Evidence Summary': 'Third-party fire damper / pressure test certificate',
    'Lead Reviewer Role': 'Fire Safety Information Lead',
  },
];

test('parseContainerId validates ISO 19650-2 UK National Annex 7-part syntax', () => {
  const good = parseContainerId('MHQ-MEP-ZZ-00-SP-M-0001');
  assert.equal(good.valid, true);
  assert.equal(good.form, 'SP');

  const bad = parseContainerId('MHQ-FIR-00-BADNAME');
  assert.equal(bad.present, true);
  assert.equal(bad.valid, false);
});

test('flags Premature Sign-Off when Commissioned asset has S0 suitability and P01.01 revision', () => {
  const ahu = {
    'Asset Tag (COBie)': 'AHU-00-01',
    'Spatial Code': '00-Z02',
    'Room Name': 'Plant Room',
    Originator: 'MEP',
    Discipline: 'M - Mechanical',
    'Physical Status': 'Commissioned',
    'Evidence Container ID': 'MHQ-MEP-ZZ-00-SP-M-0001',
    Suitability: 'S0',
    Revision: 'P01.01',
  };

  const result = evaluateAssetCompliance({
    assetFields: ahu,
    allAssets: [ahu],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
    nowIso: '2026-12-08T18:00:00.000Z',
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Premature Sign-Off');
  assert.equal(result.finding.Severity, 'Critical');
  assert.equal(result.finding['Review Status'], 'Pending Review');
  assert.match(result.finding['Agent Recommendation'], /MEP Commissioning Manager/);
  assert.match(result.finding['Supporting Evidence'], /Suitability is "S0"/);
});

test('flags Invalid Naming for malformed ISO 19650 container IDs', () => {
  const dryRiser = {
    'Asset Tag (COBie)': 'DRY-00-01',
    'Spatial Code': '00-Z05',
    Originator: 'FIR',
    Discipline: 'Y - Fire Safety',
    'Physical Status': 'Commissioned',
    'Evidence Container ID': 'MHQ-FIR-00-BADNAME',
    Suitability: 'S4',
    Revision: 'P01',
  };

  const result = evaluateAssetCompliance({
    assetFields: dryRiser,
    allAssets: [dryRiser],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Invalid Naming');
  assert.equal(result.finding.Severity, 'Critical');
});

test('flags Active Snag and reports zone handover impact', () => {
  const damper = {
    'Asset Tag (COBie)': 'FDB-00-02',
    'Spatial Code': '00-Z02',
    Originator: 'FIR',
    Discipline: 'Y - Fire Safety',
    'Physical Status': 'Snagged',
    'Evidence Container ID': '',
    Suitability: 'Missing',
    Revision: '',
    'Action / Note': 'Access hatch blocked',
  };

  const result = evaluateAssetCompliance({
    assetFields: damper,
    allAssets: [damper],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Active Snag');
  assert.match(result.finding['Supporting Evidence'], /Access hatch blocked/);
  assert.match(result.finding['Agent Recommendation'], /Fire Safety Information Lead/);
});

test('flags Orphaned Zone when Spatial Code does not exist in Table 2 baseline', () => {
  const orphan = {
    'Asset Tag (COBie)': 'FCU-99-01',
    'Spatial Code': '99-Z99',
    Originator: 'MEP',
    Discipline: 'M - Mechanical',
    'Physical Status': 'In Progress',
  };

  const result = evaluateAssetCompliance({
    assetFields: orphan,
    allAssets: [orphan],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Orphaned Zone');
  assert.equal(result.finding.Severity, 'High');
});

test('handles missing/invalid data safely without crashing', () => {
  const broken = {
    'Asset Tag (COBie)': '',
    'Spatial Code': '00-Z01',
    Discipline: 'M - Mechanical',
    'Physical Status': 'Doneish',
  };

  const result = evaluateAssetCompliance({
    assetFields: broken,
    allAssets: [broken],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Missing Evidence');
  assert.match(result.finding['Supporting Evidence'], /Asset Tag/);
  assert.match(result.finding['Supporting Evidence'], /Valid Physical Status/);
});

test('marks fully compliant asset as Compliant / Resolved', () => {
  const compliant = {
    'Asset Tag (COBie)': 'WH-00-01',
    'Spatial Code': '00-Z02',
    Originator: 'MEP',
    Discipline: 'M - Mechanical',
    'Physical Status': 'Commissioned',
    'Evidence Container ID': 'MHQ-MEP-ZZ-00-RP-M-0011',
    Suitability: 'CR',
    Revision: 'C01',
  };

  const result = evaluateAssetCompliance({
    assetFields: compliant,
    allAssets: [compliant],
    zones: SAMPLE_ZONES,
    rules: SAMPLE_RULES,
  });

  assert.equal(result.shouldRecordFinding, true);
  assert.equal(result.finding['Issue Type'], 'Compliant');
  assert.equal(result.finding['Review Status'], 'Resolved');
});

test('buildTriggerEventKey is deterministic for identical inputs and changes on status edit', () => {
  const base = {
    'Asset Tag (COBie)': 'AHU-00-01',
    'Spatial Code': '00-Z02',
    Discipline: 'M - Mechanical',
    'Physical Status': 'Commissioned',
    'Evidence Container ID': 'MHQ-MEP-ZZ-00-SP-M-0001',
    Suitability: 'S0',
    Revision: 'P01.01',
  };
  const key1 = buildTriggerEventKey(base);
  const key2 = buildTriggerEventKey({ ...base });
  const key3 = buildTriggerEventKey({ ...base, Suitability: 'CR', Revision: 'C01' });

  assert.equal(key1, key2);
  assert.notEqual(key1, key3);
});
