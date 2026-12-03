import * as THREE from 'three';

export interface BuildVolume { x: number; y: number; z: number }
export interface BuildVolumeIssue { id: string; name: string; reason: string }

/** UI percentages use printer X/Y/Z; Three.js viewport uses X/Z/Y. */
export function applyPrinterScale(mesh: THREE.Mesh, scale: {x: number; y: number; z: number}) {
  mesh.scale.set(Math.max(.0001, scale.x / 100), Math.max(.0001, scale.z / 100), Math.max(.0001, scale.y / 100));
}

export function readPrinterScale(mesh: THREE.Mesh) {
  return { x: mesh.scale.x * 100, y: mesh.scale.z * 100, z: mesh.scale.y * 100 };
}

/** Exact printable vertex bounds in viewport coordinates (Y up), excluding UI children. */
export function getMeshWorldBounds(mesh: THREE.Mesh): THREE.Box3 {
  mesh.updateWorldMatrix(true, false);
  const box = new THREE.Box3();
  const position = mesh.geometry?.getAttribute('position');
  if (!position || !mesh.matrixWorld.elements.every(Number.isFinite)) return box;
  const vertex = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    vertex.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
    if (![vertex.x, vertex.y, vertex.z].every(Number.isFinite)) return new THREE.Box3();
    box.expandByPoint(vertex);
  }
  return box;
}

export function getMeshDimensions(mesh: THREE.Mesh) {
  const size = getMeshWorldBounds(mesh).getSize(new THREE.Vector3());
  return { width: size.x, depth: size.z, height: size.y };
}

export function getBuildVolumeIssues(meshes: THREE.Mesh[], bed: BuildVolume): BuildVolumeIssue[] {
  const validBed = [bed.x, bed.y, bed.z].every(n => Number.isFinite(n) && n > 0);
  return meshes.flatMap(mesh => {
    const bounds = getMeshWorldBounds(mesh);
    let reason = '';
    if (!validBed) reason = 'Configure valid build-volume dimensions before slicing.';
    else if (bounds.isEmpty()) reason = 'Model contains invalid or empty geometry/transforms.';
    else if (bounds.min.y < -.05) reason = 'Model extends below the build plate. Use Drop to bed.';
    else if (bounds.min.x < -.05 || bounds.min.z < -.05 || bounds.max.x > bed.x + .05 ||
             bounds.max.z > bed.y + .05 || bounds.max.y > bed.z + .05) {
      reason = `Model is outside the ${bed.x} × ${bed.y} × ${bed.z} mm build volume. Move, arrange, or scale it explicitly.`;
    }
    return reason ? [{ id: mesh.uuid, name: mesh.name || 'Model', reason }] : [];
  });
}
