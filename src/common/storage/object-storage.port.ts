/**
 * Private object storage for uploaded files (architecture 8.1). Keys are relative paths
 * chosen by the server, never by clients. Implementations must reject unsafe keys.
 */
export interface ObjectStorage {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export const OBJECT_STORAGE = Symbol('OBJECT_STORAGE');
