// Start/stop long-lived main-process services. Each feature module registers its services here.
import { logger } from '../log/logger';

const log = logger('lifecycle');

type Service = { name: string; start: () => Promise<void> | void; stop?: () => Promise<void> | void };
const services: Service[] = [];

export function registerService(s: Service): void {
  services.push(s);
}

export async function startServices(): Promise<void> {
  for (const s of services) {
    try {
      await s.start();
      log.info(`Started ${s.name}`);
    } catch (err) {
      log.error(`Failed to start ${s.name}`, err);
    }
  }
}

export async function stopServices(): Promise<void> {
  for (const s of [...services].reverse()) {
    try {
      await s.stop?.();
    } catch (err) {
      log.error(`Failed to stop ${s.name}`, err);
    }
  }
}
