export type ScanVerdict =
  { status: 'CLEAN' } | { status: 'INFECTED'; signature: string };

/**
 * Raised when the scanner cannot give a verdict (not configured, unreachable, timed out).
 * The file then stays SCANNING. It is never marked clean by default.
 */
export class ScannerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScannerUnavailableError';
  }
}

export interface VirusScanner {
  scan(body: Buffer): Promise<ScanVerdict>;
}

export const VIRUS_SCANNER = Symbol('VIRUS_SCANNER');
