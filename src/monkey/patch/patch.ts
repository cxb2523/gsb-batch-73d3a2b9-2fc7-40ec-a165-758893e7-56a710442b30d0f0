import type ChaosOptions from '@config/interfaces/chaosOptions';
import Dispatcher from '@dispatcher/dispatcher';
import type Console from '@logger/interfaces/console';
import Seed from '@seed/seed';

abstract class Patch {
  #active: boolean = false;

  protected seed: Seed;

  constructor(
    protected opt: DeepRequired<ChaosOptions>,
    protected dispatcher: Dispatcher,
    protected console: Console
  ) {
    this.seed = new Seed(opt.seed);
  }

  /**
   * Installs this patch. Calling patch() while it is already active is a no-op,
   * so repeated enable() calls never stack an extra wrapper around browser APIs.
   */
  patch(): void {
    if (this.#active) return;

    this.#active = true;

    this.apply();
  }

  /**
   * Removes this patch. Restoring always puts back the exact original references
   * captured by apply(); it is a no-op when the patch is not active.
   */
  restore(): void {
    if (!this.#active) return;

    this.#active = false;

    this.revert();
  }

  protected abstract apply(): void;

  protected abstract revert(): void;
}

export default Patch;
