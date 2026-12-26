import * as THREE from "three/webgpu";

/*
 * Buffers that only shaders write. The graphics chip makes a new one of zeros by
 * itself, so three's own way, which sends it a hundred megabytes of them, is
 * left out; and on the page they all stand on one array, which nobody reads.
 */
let zeros = new ArrayBuffer(0);

/** Lets go of that array once the tab is put away. */
export function clearZeros(): void {
  zeros = new ArrayBuffer(0);
}

/** A buffer of `count` times `size` numbers for shaders to fill. */
export function blank(
  renderer: THREE.WebGPURenderer,
  count: number,
  size: 1 | 2 | 4 = 4,
  Kind: typeof Float32Array | typeof Uint32Array = Float32Array,
): THREE.StorageBufferAttribute {
  const bytes = 4 * size * count;
  if (zeros.byteLength < bytes) zeros = new ArrayBuffer(bytes);
  const made = new THREE.StorageBufferAttribute(new Kind(zeros, 0, size * count), size);
  const { backend } = renderer as unknown as {
    backend: { device: GPUDevice; get(of: object): { buffer?: GPUBuffer } };
  };
  const buffer = backend.device.createBuffer({
    size: bytes,
    usage:
      GPUBufferUsage.STORAGE |
      GPUBufferUsage.VERTEX |
      GPUBufferUsage.COPY_SRC |
      GPUBufferUsage.COPY_DST,
  });
  // Where three finds a buffer, it neither makes nor fills one.
  backend.get(made).buffer = buffer;
  // It gives back only what it has used once, and somebody may leave before that.
  made.addEventListener("dispose", () => buffer.destroy());
  return made;
}
