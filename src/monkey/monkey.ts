import Config from '@config/config';
import deepClone from '@config/deepClone';
import type ChaosOptions from '@config/interfaces/chaosOptions';
import Dispatcher from '@dispatcher/dispatcher';
import type Console from '@logger/interfaces/console';

import Eme from './patch/eme';
import Mse from './patch/mse';
import Network from './patch/network';
import Patch from './patch/patch';
import Playback from './patch/playback';
import Timers from './patch/timers';

class Monkey {
  #config: Config;
  #dispatcher: Dispatcher;
  #console: Console;
  #monkeys: Array<Patch> = [];
  #active: boolean = false;

  constructor(config: Config, dispatcher: Dispatcher, console: Console) {
    this.#config = config;
    this.#dispatcher = dispatcher;
    this.#console = console;
  }

  patch(): void {
    if (this.#active) return;

    this.#active = true;

    // Snapshot the configuration at enable time: later updates to Config must not
    // affect the behaviour of the patches that are already installed.
    const opt: DeepRequired<ChaosOptions> = deepClone(this.#config.opt);

    this.#monkeys = [
      new Timers(opt, this.#dispatcher, this.#console),
      new Eme(opt, this.#dispatcher, this.#console),
      new Mse(opt, this.#dispatcher, this.#console),
      new Network(opt, this.#dispatcher, this.#console),
      new Playback(opt, this.#dispatcher, this.#console)
    ];

    for (const monkey of this.#monkeys) {
      monkey.patch();
    }
  }

  restore(): void {
    if (!this.#active) return;

    this.#active = false;

    for (const monkey of this.#monkeys) {
      monkey.restore();
    }

    this.#monkeys = [];
  }
}

export default Monkey;
