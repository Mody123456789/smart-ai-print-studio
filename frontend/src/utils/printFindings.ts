import type {FindingReport, FindingDisplayStatus, ObjectManifestEntry, PrintFinding} from '../types/printFindings';

/** Mirrors the exact mesh filter and triangle traversal in exportMeshesAsStl. */
export function createObjectManifest(meshes: ReadonlyArray<any>): ObjectManifestEntry[] {
  let offset = 0;
  return meshes.flatMap(mesh => {
    const position = mesh.geometry?.getAttribute('position');
    if (!position) return [];
    const count = Math.floor((mesh.geometry.index?.count ?? position.count) / 3);
    if (count <= 0) return [];
    const entry = {id: mesh.uuid, name: mesh.name || 'Object', triangle_start: offset, triangle_count: count};
    offset += count;
    return [entry];
  });
}

function canonical(value: any): any {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

/** A local freshness identity, not a substitute for the backend's mesh/config hashes. */
export function stabilityInputKey(plateId: number, revision: number, config: any, filamentSlots: any): string {
  return JSON.stringify(canonical({plateId, revision, config, filamentSlots}));
}

const textOrNull = (value: unknown) => value === null || typeof value === 'string';
const integerOrNull = (value: unknown, minimum: number) => value === null ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum);

function validFinding(finding: any): finding is PrintFinding {
  if (!finding || typeof finding.id !== 'string' || !finding.id || typeof finding.code !== 'string' || !finding.code ||
    typeof finding.title !== 'string' || !['geometry', 'toolpath'].includes(finding.source) ||
    !['error', 'warning', 'info'].includes(finding.severity) || typeof finding.explanation !== 'string' ||
    typeof finding.suggested_action !== 'string' || !textOrNull(finding.object_id) ||
    !textOrNull(finding.object_name) || !textOrNull(finding.component_id) || !Array.isArray(finding.evidence) ||
    !finding.evidence.every((entry: any) => entry && typeof entry.name === 'string' && typeof entry.unit === 'string' &&
      (typeof entry.value === 'string' || (typeof entry.value === 'number' && Number.isFinite(entry.value))))) return false;
  if (finding.bounds !== undefined && (!finding.bounds || !['x','y','z'].every(axis => {
    const min = finding.bounds[`min_${axis}`], max = finding.bounds[`max_${axis}`];
    return typeof min === 'number' && typeof max === 'number' && Number.isFinite(min) && Number.isFinite(max) && min <= max;
  }))) return false;
  if (finding.affected_layers !== undefined && (!finding.affected_layers ||
    !Number.isSafeInteger(finding.affected_layers.start) || finding.affected_layers.start < 1 ||
    !Number.isSafeInteger(finding.affected_layers.end) || finding.affected_layers.end < finding.affected_layers.start)) return false;
  return finding.source_line === undefined ||
    (Number.isSafeInteger(finding.source_line) && finding.source_line >= 1);
}

export function normalizeFindingReport(value: any, expected?: {plateId: number; sceneRevision: number}): FindingReport {
  const unavailable = (reason = 'Print stability has not been checked for this data.'): FindingReport => ({status: 'unknown',
    plate_id: null, scene_revision: null, mesh_sha256: null, config_sha256: '', findings: [], reasons: [reason],
    coverage: {geometry: false, toolpath: false}, summary: {errors: 0, warnings: 0, infos: 0}});
  const valid = value && ['ready', 'unknown', 'error'].includes(value.status) &&
    Array.isArray(value.findings) && Array.isArray(value.reasons) && value.reasons.every((reason: unknown) => typeof reason === 'string') &&
    integerOrNull(value.plate_id, 1) && integerOrNull(value.scene_revision, 0) && textOrNull(value.mesh_sha256) &&
    typeof value.config_sha256 === 'string' && typeof value.coverage?.geometry === 'boolean' && typeof value.coverage?.toolpath === 'boolean';
  if (!valid) return unavailable();
  if (value.status === 'ready' && (!value.config_sha256.trim() || (!value.coverage.geometry && !value.coverage.toolpath)))
    return unavailable('The stability report lacks verified evidence coverage or configuration identity. Recheck the plate.');
  if (value.coverage.geometry && !(typeof value.mesh_sha256 === 'string' && value.mesh_sha256.trim()))
    return unavailable('The geometry report is missing its mesh identity. Recheck the plate.');
  if (expected && (value.plate_id !== expected.plateId || value.scene_revision !== expected.sceneRevision))
    return unavailable('The stability response describes a different plate or scene revision. Recheck the current plate.');
  const findings = value.findings.filter(validFinding);
  if (findings.length !== value.findings.length) return unavailable('The stability report contains unsupported findings. Recheck the plate.');
  return {...value, findings,
    summary: {errors: findings.filter((finding: PrintFinding) => finding.severity === 'error').length,
      warnings: findings.filter((finding: PrintFinding) => finding.severity === 'warning').length,
      infos: findings.filter((finding: PrintFinding) => finding.severity === 'info').length}};
}

export function stabilityDisplayStatus(report: FindingReport | null, checkedKey?: string | null, currentKey?: string | null): FindingDisplayStatus {
  if (!report) return 'unknown';
  if (checkedKey != null && currentKey != null && checkedKey !== currentKey) return 'stale';
  return report.status;
}
