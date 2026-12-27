import type { File as H5File } from 'h5wasm';

export type MedHdf5Runner = <T>(
  bytes: Uint8Array,
  fn: (file: H5File) => T | Promise<T>
) => Promise<T>;

export type MedHdf5MultiRunner = <T>(
  entries: Array<{ name: string; bytes: Uint8Array }>,
  fn: (files: Map<string, H5File>) => T | Promise<T>
) => Promise<T>;

const HDF5_MAGIC = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];

let memCounter = 0;

export function assertHdf5Signature(bytes: Uint8Array, label = 'HDF5 file'): void {
  if (bytes.byteLength < 8) {
    throw new Error(`Invalid ${label}: file is too small (${bytes.byteLength} bytes) to be a valid HDF5 archive.`);
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== HDF5_MAGIC[i]) {
      throw new Error(`Invalid ${label}: missing standard HDF5 signature (corrupt or unsupported file format).`);
    }
  }
}

/**
 * Open an in-memory HDF5 file via WebAssembly libhdf5 (`h5wasm`) and clean up MEMFS afterwards.
 */
export async function withMedHdf5File<T>(
  bytes: Uint8Array,
  fn: (file: H5File) => T | Promise<T>,
  label = 'MED/RMED'
): Promise<T> {
  assertHdf5Signature(bytes, label);
  const { default: h5wasm } = await import('h5wasm');
  const mod = await h5wasm.ready;
  const memPath = `/fwb_med_${++memCounter}_${Date.now()}.h5`;
  let file: H5File | null = null;
  try {
    mod.FS.writeFile(memPath, bytes);
    file = new h5wasm.File(memPath, 'r');
    return await fn(file);
  } finally {
    try {
      file?.close();
    } catch {
      // Ignore HDF5 close error during cleanup
    }
    try {
      mod.FS.unlink(memPath);
    } catch {
      // Ignore MEMFS unlink error during cleanup
    }
  }
}

/**
 * Open multiple named in-memory HDF5 files (e.g. referenced by XDMF) and clean up MEMFS afterwards.
 */
export async function withMedHdf5Files<T>(
  entries: Array<{ name: string; bytes: Uint8Array }>,
  fn: (files: Map<string, H5File>) => T | Promise<T>
): Promise<T> {
  for (const entry of entries) {
    assertHdf5Signature(entry.bytes, entry.name);
  }
  const { default: h5wasm } = await import('h5wasm');
  const mod = await h5wasm.ready;
  const stamp = `${++memCounter}_${Date.now()}`;
  const openMap = new Map<string, H5File>();
  const pathsToUnlink: string[] = [];
  try {
    entries.forEach((entry, idx) => {
      const memPath = `/fwb_multi_${stamp}_${idx}.h5`;
      mod.FS.writeFile(memPath, entry.bytes);
      pathsToUnlink.push(memPath);
      const handle = new h5wasm.File(memPath, 'r');
      openMap.set(entry.name, handle);
    });
    return await fn(openMap);
  } finally {
    for (const handle of openMap.values()) {
      try {
        handle.close();
      } catch {
        // Ignore HDF5 close error during cleanup
      }
    }
    for (const mp of pathsToUnlink) {
      try {
        mod.FS.unlink(mp);
      } catch {
        // Ignore MEMFS unlink error during cleanup
      }
    }
  }
}
