// Extension point: feature modules (checkpoints, teams, memory) add items to the session card menu.
import type { Session } from '@shared/types';
import type { MenuItem } from '@/store/dialogs';

type Contributor = (s: Session) => MenuItem[];
const contributors: Contributor[] = [];

export function addCardMenuContributor(c: Contributor): void {
  contributors.push(c);
}

export function cardMenuExtras(s: Session): MenuItem[] {
  return contributors.flatMap((c) => c(s));
}
