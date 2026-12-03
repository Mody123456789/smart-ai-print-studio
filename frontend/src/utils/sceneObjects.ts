import * as THREE from 'three';

/** Orca/Prusa split shells along shared triangle edges, not merely touching vertices. */
export function splitConnectedGeometry(geometry: THREE.BufferGeometry): THREE.BufferGeometry[] {
  const source = geometry.index ? geometry.toNonIndexed() : geometry;
  const position = source.getAttribute('position');
  if (!position || position.count < 3) return [];
  const count = Math.floor(position.count / 3);
  const parent = Array.from({ length: count }, (_, i) => i);
  const root = (n: number): number => {
    while (parent[n] !== n) { parent[n] = parent[parent[n]]; n = parent[n]; }
    return n;
  };
  const edges = new Map<string, number>();
  const pointKey = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)]
    .map((value) => Math.round(value * 1e6)).join(',');
  for (let triangle = 0; triangle < count; triangle++) {
    const points = [0, 1, 2].map((v) => pointKey(triangle * 3 + v));
    for (let edge = 0; edge < 3; edge++) {
      const a = points[edge], b = points[(edge + 1) % 3];
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      const previous = edges.get(key);
      if (previous === undefined) edges.set(key, triangle);
      else parent[root(triangle)] = root(previous);
    }
  }
  const groups = new Map<number, number[]>();
  for (let triangle = 0; triangle < count; triangle++) {
    const key = root(triangle);
    const values = groups.get(key) || [];
    for (let vertex = 0; vertex < 3; vertex++) {
      const i = triangle * 3 + vertex;
      values.push(position.getX(i), position.getY(i), position.getZ(i));
    }
    groups.set(key, values);
  }
  if (source !== geometry) source.dispose();
  return [...groups.values()].map((values) => {
    const part = new THREE.BufferGeometry();
    part.setAttribute('position', new THREE.Float32BufferAttribute(values, 3));
    part.computeVertexNormals();
    part.computeBoundingBox();
    return part;
  });
}

/** Ground each object after its instance rotation/scale has been applied. */
export function groundMesh(mesh: THREE.Mesh): void {
  mesh.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(mesh, true);
  if (!box.isEmpty() && Number.isFinite(box.min.y)) mesh.position.y -= box.min.y;
  mesh.updateMatrixWorld(true);
}

/** Bake exactly the visible mesh triangles into printer coordinates (Z up).
 * The viewport looks toward +Y on screen; its positive Z points toward the front.
 * Rotation (x,y,z) -> (x,-z,y), plus bed-depth translation, preserves winding.
 */
export function exportMeshesAsStl(meshes: THREE.Mesh[], bedDepth: number): ArrayBuffer {
  const printable = meshes.filter((mesh) => mesh.geometry?.getAttribute('position'));
  const count = printable.reduce((total, mesh) => total + Math.floor(
    (mesh.geometry.index?.count ?? mesh.geometry.getAttribute('position').count) / 3), 0);
  if (!count) throw new Error('The plate has no printable triangles.');
  const buffer = new ArrayBuffer(84 + count * 50);
  const data = new DataView(buffer);
  data.setUint32(80, count, true);
  const points = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const normal = new THREE.Vector3(), edge = new THREE.Vector3();
  let offset = 84;
  const writeVector = (value: THREE.Vector3) => {
    for (const component of [value.x, value.y, value.z]) {
      if (!Number.isFinite(component)) throw new Error('The model contains invalid coordinates.');
      data.setFloat32(offset, component, true); offset += 4;
    }
  };
  for (const mesh of printable) {
    mesh.updateMatrixWorld(true);
    const position = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index;
    const triangles = Math.floor((index?.count ?? position.count) / 3);
    for (let triangle = 0; triangle < triangles; triangle++) {
      for (let vertex = 0; vertex < 3; vertex++) {
        const i = index ? index.getX(triangle * 3 + vertex) : triangle * 3 + vertex;
        const point = points[vertex].fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
        point.set(point.x, bedDepth - point.z, point.y);
      }
      // Negative scales reverse the orientation; serialize a valid outward winding.
      if (mesh.matrixWorld.determinant() < 0) {
        const hold = points[1].clone(); points[1].copy(points[2]); points[2].copy(hold);
      }
      normal.subVectors(points[1], points[0]);
      edge.subVectors(points[2], points[0]);
      normal.cross(edge).normalize();
      writeVector(normal);
      points.forEach(writeVector);
      data.setUint16(offset, 0, true); offset += 2;
    }
  }
  return buffer;
}
