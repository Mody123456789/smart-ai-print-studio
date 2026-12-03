export interface ObjectManifestEntry {
  id: string;
  name: string;
  triangle_start: number;
  triangle_count: number;
}

export interface FindingBounds {
  min_x: number; max_x: number;
  min_y: number; max_y: number;
  min_z: number; max_z: number;
}

export interface PrintFinding {
  id: string;
  code: string;
  source: 'geometry' | 'toolpath';
  severity: 'error' | 'warning' | 'info';
  title: string;
  explanation: string;
  suggested_action: string;
  object_id: string | null;
  object_name: string | null;
  component_id: string | null;
  evidence: Array<{name: string; value: number | string; unit: string}>;
  bounds?: FindingBounds;
  affected_layers?: {start: number; end: number};
  source_line?: number;
}

export interface FindingReport {
  status: 'ready' | 'unknown' | 'error';
  plate_id: number | null;
  scene_revision: number | null;
  mesh_sha256: string | null;
  config_sha256: string;
  findings: PrintFinding[];
  reasons: string[];
  coverage: {geometry: boolean; toolpath: boolean};
  summary: {errors: number; warnings: number; infos: number};
}

export type FindingDisplayStatus = FindingReport['status'] | 'stale';

export interface FindingLocation {
  plateId: number | null;
  objectId?: string | null;
  bounds?: FindingBounds;
  layer?: number;
  sourceLine?: number;
}
