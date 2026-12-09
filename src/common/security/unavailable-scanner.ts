import {
  ScannerUnavailableError,
  type ScanVerdict,
  type VirusScanner,
} from './virus-scanner.port.js';

/** Used when no scanner is configured. It fails closed, so uploads never become AVAILABLE. */
export class UnavailableScanner implements VirusScanner {
  async scan(): Promise<ScanVerdict> {
    throw new ScannerUnavailableError(
      'No malware scanner is configured (CLAMAV_HOST)',
    );
  }
}
