import type { Provider } from '@nestjs/common';
import { appConfig, type AppConfigType } from '../../config/app.config.js';
import { ClamAvScanner } from './clamav-scanner.js';
import { UnavailableScanner } from './unavailable-scanner.js';
import { VIRUS_SCANNER, type VirusScanner } from './virus-scanner.port.js';
import { LocalObjectStorage } from '../storage/local-object-storage.js';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '../storage/object-storage.port.js';

/** Storage and malware scanning, wired from configuration. Shared by every module that stores files. */
export const fileStorageProviders: Provider[] = [
  {
    provide: OBJECT_STORAGE,
    inject: [appConfig.KEY],
    useFactory: (config: AppConfigType): ObjectStorage =>
      new LocalObjectStorage(config.storage.mediaDir),
  },
  {
    provide: VIRUS_SCANNER,
    inject: [appConfig.KEY],
    useFactory: (config: AppConfigType): VirusScanner =>
      config.clamav
        ? new ClamAvScanner(config.clamav.host, config.clamav.port)
        : new UnavailableScanner(),
  },
];
