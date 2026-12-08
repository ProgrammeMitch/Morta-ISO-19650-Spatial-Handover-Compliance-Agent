import crypto from 'node:crypto';

/**
 * ISO 19650-2 (UK National Annex) Information Container ID format:
 *   Project-Originator-Functional-Spatial-Form-Discipline-Number
 *   Example: MHQ-MEP-ZZ-00-RP-M-0001
 */
export const ISO_CONTAINER_ID_REGEX =
  /^([A-Z0-9]{2,6})-([A-Z0-9]{2,6})-([A-Z0-9]{2})-([A-Z0-9]{2})-([A-Z]{2})-([A-Z])-([0-9]{4})$/;

const VALID_PHYSICAL_STATUSES = new Set([
  'Not Started',
  'In Progress',
  'Snagged',
  'Commissioned',
]);

/**
 * Computes a deterministic idempotency key for an asset's auditable state.
 * Identical webhook retries or unrelated edits produce the exact same key,
 * ensuring zero duplicate findings.
 */
export function buildTriggerEventKey(assetFields) {
  const canonical = {
    assetTag: (assetFields['Asset Tag (COBie)'] || '').trim().toUpperCase(),
    spatialCode: (assetFields['Spatial Code'] || '').trim().toUpperCase(),
    discipline: (assetFields['Discipline'] || '').trim(),
    physicalStatus: (assetFields['Physical Status'] || '').trim(),
    containerId: (assetFields['Evidence Container ID'] || '').trim().toUpperCase(),
    suitability: (assetFields['Suitability'] || '').trim().toUpperCase(),
    revision: (assetFields['Revision'] || '').trim().toUpperCase(),
    actionNote: (assetFields['Action / Note'] || '').trim(),
  };

  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonical))
    .digest('hex')
    .slice(0, 12);

  const tagPart = canonical.assetTag || 'UNKNOWN-ASSET';
  return `${tagPart}:${hash}`;
}

export function parseContainerId(containerId) {
  const clean = (containerId || '').trim().toUpperCase();
  if (!clean) return { present: false, valid: false };
  const match = ISO_CONTAINER_ID_REGEX.exec(clean);
  if (!match) return { present: true, valid: false, raw: clean };
  return {
    present: true,
    valid: true,
    raw: clean,
    project: match[1],
    originator: match[2],
    functional: match[3],
    spatial: match[4],
    form: match[5],
    disciplineCode: match[6],
    number: match[7],
  };
}

/**
 * Checks if a single asset meets strict ISO 19650 handover criteria
 * against its discipline rule from Table 3.
 */
export function isAssetHandoverCompliant(assetFields, rulesByDiscipline) {
  const status = (assetFields['Physical Status'] || '').trim();
  const discipline = (assetFields['Discipline'] || '').trim();
  const rule = rulesByDiscipline.get(discipline);
  const minSuitability = (rule?.['Minimum Handover Suitability'] || 'CR').trim().toUpperCase();
  const reqRevPrefix = (rule?.['Required Revision Prefix'] || 'C').trim().toUpperCase();
  const allowedForms = (rule?.['Required Form Codes'] || 'RP, SP')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);

  const parsedId = parseContainerId(assetFields['Evidence Container ID']);
  const suitability = (assetFields['Suitability'] || '').trim().toUpperCase();
  const revision = (assetFields['Revision'] || '').trim().toUpperCase();

  return (
    status === 'Commissioned' &&
    parsedId.valid &&
    allowedForms.includes(parsedId.form) &&
    suitability === minSuitability &&
    revision.startsWith(reqRevPrefix)
  );
}

/**
 * Purely deterministic ISO 19650-2 Handover Compliance Evaluator.
 * Evaluates a single changed asset row using full Hub context:
 *  - allAssets (Table 1) for sibling zone-impact calculation
 *  - zones (Table 2) for spatial baseline validation
 *  - rules (Table 3) for discipline-specific evidence requirements
 */
export function evaluateAssetCompliance({
  assetFields,
  allAssets = [],
  zones = [],
  rules = [],
  nowIso = new Date().toISOString(),
}) {
  const assetTag = (assetFields['Asset Tag (COBie)'] || '').trim();
  const spatialCode = (assetFields['Spatial Code'] || '').trim();
  const roomNameFromAsset = (assetFields['Room Name'] || '').trim();
  const discipline = (assetFields['Discipline'] || '').trim();
  const originator = (assetFields['Originator'] || '').trim() || 'Task Team';
  const physicalStatus = (assetFields['Physical Status'] || '').trim();
  const containerId = (assetFields['Evidence Container ID'] || '').trim();
  const suitability = (assetFields['Suitability'] || '').trim().toUpperCase();
  const revision = (assetFields['Revision'] || '').trim().toUpperCase();
  const actionNote = (assetFields['Action / Note'] || '').trim();

  const triggerEventKey = buildTriggerEventKey(assetFields);

  // Build lookups from Tables 2 & 3
  const zoneMap = new Map();
  for (const z of zones) {
    const code = (z['Spatial Code'] || '').trim();
    if (code && code !== 'ARCH-SHELL') {
      zoneMap.set(code, z);
    }
  }

  const rulesByDiscipline = new Map();
  for (const r of rules) {
    const disc = (r['Discipline'] || '').trim();
    if (disc) rulesByDiscipline.set(disc, r);
  }

  const matchedZone = zoneMap.get(spatialCode) || null;
  const resolvedRoomName = matchedZone?.['Room Name'] || roomNameFromAsset || 'Unmapped Room';
  const planContainerId = matchedZone?.['Plan Container ID'] || 'Unknown Baseline';
  const rule = rulesByDiscipline.get(discipline) || null;

  const minSuitability = (rule?.['Minimum Handover Suitability'] || 'CR').trim().toUpperCase();
  const reqRevPrefix = (rule?.['Required Revision Prefix'] || 'C').trim().toUpperCase();
  const allowedForms = (rule?.['Required Form Codes'] || 'RP, SP')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const leadReviewer = rule?.['Lead Reviewer Role'] || 'Information Manager';
  const mandatorySummary = rule?.['Mandatory Evidence Summary'] || 'ISO 19650 handover evidence';

  // Compute sibling zone readiness context
  const zoneAssets = allAssets.filter((a) => (a['Spatial Code'] || '').trim() === spatialCode);
  const totalInZone = zoneAssets.length || 1;
  const compliantInZone = zoneAssets.filter((a) =>
    isAssetHandoverCompliant(a, rulesByDiscipline)
  ).length;
  const zoneImpactSummary = `Zone ${spatialCode || 'N/A'} (${resolvedRoomName}) currently has ${compliantInZone}/${totalInZone} ISO 19650 compliant assets.`;

  // 1. Missing or invalid core fields check
  const missingCore = [];
  if (!assetTag) missingCore.push('Asset Tag (COBie)');
  if (!spatialCode) missingCore.push('Spatial Code');
  if (!discipline) missingCore.push('Discipline');
  if (!physicalStatus || !VALID_PHYSICAL_STATUSES.has(physicalStatus)) {
    missingCore.push('Valid Physical Status');
  }

  if (missingCore.length > 0) {
    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag || 'MISSING-TAG',
        'Spatial Code': spatialCode || 'UNASSIGNED',
        'Issue Type': 'Missing Evidence',
        Severity: 'High',
        'Agent Recommendation': `Complete mandatory register fields (${missingCore.join(', ')}) before handover evaluation can proceed; notify ${leadReviewer}.`,
        'Supporting Evidence': `Record failed schema validation: missing/invalid ${missingCore.join(', ')}. Allowed Physical Status values: ${[...VALID_PHYSICAL_STATUSES].join(', ')}.`,
        'Review Status': 'Pending Review',
        'Reviewer Decision Note': '',
        'Evaluated At': nowIso,
      },
    };
  }

  // 2. Orphaned Spatial Code check (against Table 2 baseline)
  if (zoneMap.size > 0 && !matchedZone) {
    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag,
        'Spatial Code': spatialCode,
        'Issue Type': 'Orphaned Zone',
        Severity: 'High',
        'Agent Recommendation': `Reconcile Spatial Code "${spatialCode}" for ${assetTag} against the approved floorplan baseline (valid codes: ${[...zoneMap.keys()].join(', ')}) and notify Lead Designer.`,
        'Supporting Evidence': `Asset ${assetTag} references Spatial Code "${spatialCode}", which does not exist in Table 2 (Spatial Floorplan Zones). Asset cannot be spatially bound or signed off until aligned with the BEP Spatial Breakdown Structure.`,
        'Review Status': 'Pending Review',
        'Reviewer Decision Note': '',
        'Evaluated At': nowIso,
      },
    };
  }

  // 3. Active Snag check
  if (physicalStatus === 'Snagged') {
    const parsedId = parseContainerId(containerId);
    const evidenceGap = !parsedId.present || suitability === 'MISSING'
      ? ` Handover evidence (${mandatorySummary}) is also missing.`
      : '';
    const noteClause = actionNote ? ` Logged site note: "${actionNote}".` : '';
    const severity = compliantInZone === totalInZone - 1 ? 'Critical' : 'High';

    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag,
        'Spatial Code': spatialCode,
        'Issue Type': 'Active Snag',
        Severity: severity,
        'Agent Recommendation': `Place handover hold on ${spatialCode} (${resolvedRoomName}); assign snag clearance for ${assetTag} to ${originator} and schedule re-inspection with ${leadReviewer}.${evidenceGap}`,
        'Supporting Evidence': `Asset ${assetTag} (${discipline}) is flagged "Snagged".${noteClause} Rulebook requires: ${mandatorySummary} (Suitability ${minSuitability}, Rev ${reqRevPrefix}xx). ${zoneImpactSummary} Baseline: ${planContainerId}.`,
        'Review Status': 'Pending Review',
        'Reviewer Decision Note': '',
        'Evaluated At': nowIso,
      },
    };
  }

  const parsedId = parseContainerId(containerId);

  // 4. ISO 19650-2 Container Naming validation (whenever an ID is supplied)
  if (parsedId.present && !parsedId.valid) {
    const isPremature = physicalStatus === 'Commissioned';
    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag,
        'Spatial Code': spatialCode,
        'Issue Type': 'Invalid Naming',
        Severity: isPremature ? 'Critical' : 'High',
        'Agent Recommendation': `Reject container "${parsedId.raw}" for ${assetTag}; instruct ${originator} to re-issue under ISO 19650-2 UK National Annex syntax (Project-Originator-Functional-Spatial-Form-Discipline-Number) with Form code ${allowedForms.join('/')} and Suitability ${minSuitability}, routed to ${leadReviewer}.`,
        'Supporting Evidence': `Evidence Container ID "${parsedId.raw}" violates ISO 19650-2 7-field naming convention (expected e.g. MHQ-${originator}-ZZ-00-${allowedForms[0] || 'RP'}-${discipline[0] || 'X'}-0001). Current Physical Status is "${physicalStatus}" (Suitability: ${suitability || 'Blank'}, Rev: ${revision || 'Blank'}). ${zoneImpactSummary}`,
        'Review Status': 'Pending Review',
        'Reviewer Decision Note': '',
        'Evaluated At': nowIso,
      },
    };
  }

  // 5. Premature Sign-Off check (Physical Status = Commissioned, but ISO 19650 evidence incomplete)
  if (physicalStatus === 'Commissioned') {
    const violations = [];
    if (!parsedId.present) {
      violations.push(`missing Evidence Container ID (${mandatorySummary})`);
    } else if (!allowedForms.includes(parsedId.form)) {
      violations.push(
        `Form code "${parsedId.form}" is not in allowed discipline codes [${allowedForms.join(', ')}]`
      );
    }

    if (suitability !== minSuitability) {
      violations.push(
        `Suitability is "${suitability || 'Blank'}" (minimum required for handover: "${minSuitability}")`
      );
    }

    if (!revision.startsWith(reqRevPrefix)) {
      violations.push(
        `Revision is "${revision || 'Blank'}" (must carry contractual prefix "${reqRevPrefix}xx")`
      );
    }

    if (violations.length > 0) {
      const onlyBlocker = compliantInZone === totalInZone - 1;
      return {
        shouldRecordFinding: true,
        finding: {
          'Trigger Event Key': triggerEventKey,
          'Asset Tag (COBie)': assetTag,
          'Spatial Code': spatialCode,
          'Issue Type': 'Premature Sign-Off',
          Severity: onlyBlocker ? 'Critical' : 'High',
          'Agent Recommendation': `Hold handover sign-off for ${spatialCode} (${resolvedRoomName}); instruct ${originator} to promote ${containerId || 'required handover container'} to Suitability ${minSuitability} / Rev ${reqRevPrefix}01 and submit to ${leadReviewer} for verification.`,
          'Supporting Evidence': `Asset ${assetTag} is marked "Commissioned" but fails ${discipline} rulebook gates: ${violations.join('; ')}. Required deliverable: ${mandatorySummary}. ${zoneImpactSummary} Baseline: ${planContainerId}.`,
          'Review Status': 'Pending Review',
          'Reviewer Decision Note': '',
          'Evaluated At': nowIso,
        },
      };
    }

    // Fully compliant!
    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag,
        'Spatial Code': spatialCode,
        'Issue Type': 'Compliant',
        Severity: 'Info',
        'Agent Recommendation': `No follow-up action required for ${assetTag}. Asset meets all ISO 19650-2 handover gates (${suitability} / ${revision}); ready for ${leadReviewer} final zone clearance.`,
        'Supporting Evidence': `Verified ${assetTag} (${discipline}) against Table 3 rulebook: Container "${parsedId.raw}" passes ISO 19650-2 naming with valid Form "${parsedId.form}", Suitability "${suitability}", and contractual Revision "${revision}". ${zoneImpactSummary} Baseline: ${planContainerId}.`,
        'Review Status': 'Resolved',
        'Reviewer Decision Note': 'Auto-verified compliant by deterministic ISO 19650 rule engine.',
        'Evaluated At': nowIso,
      },
    };
  }

  // 6. In Progress asset with missing evidence placeholder
  if (physicalStatus === 'In Progress' && (!parsedId.present || suitability === 'MISSING')) {
    return {
      shouldRecordFinding: true,
      finding: {
        'Trigger Event Key': triggerEventKey,
        'Asset Tag (COBie)': assetTag,
        'Spatial Code': spatialCode,
        'Issue Type': 'Missing Evidence',
        Severity: 'Medium',
        'Agent Recommendation': `Request ${originator} to register a WIP/Shared Information Container ID for ${assetTag} (${mandatorySummary}) ahead of commissioning completion; copy ${leadReviewer}.`,
        'Supporting Evidence': `Asset ${assetTag} (${discipline}) is "In Progress" without a registered Evidence Container ID in the CDE. ${zoneImpactSummary}`,
        'Review Status': 'Pending Review',
        'Reviewer Decision Note': '',
        'Evaluated At': nowIso,
      },
    };
  }

  // 7. In Progress with valid WIP/Shared container or Not Started -> low-noise skip
  return {
    shouldRecordFinding: false,
    reason: `Asset ${assetTag} is "${physicalStatus}" with no immediate ISO 19650 handover gate breach.`,
    triggerEventKey,
  };
}
