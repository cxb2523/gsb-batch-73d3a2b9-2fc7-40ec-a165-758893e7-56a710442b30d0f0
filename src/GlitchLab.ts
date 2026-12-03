import Config from '@config/config';
import ChaosLevel from '@config/enum/chaosLevel';
import type ChaosOptions from '@config/interfaces/chaosOptions';
import Dispatcher from '@dispatcher/dispatcher';
import ChaosEvents from '@dispatcher/interfaces/chaosEvents';
import type Console from '@logger/interfaces/console';
import Logger from '@logger/logger';
import Monkey from '@monkey/monkey';

class GlitchLab {
  #config: Config;
  #dispatcher: Dispatcher;
  #console: Console;
  #monkey: Monkey;
  #enabled: boolean = false;

  constructor(opt: ChaosOptions | ChaosLevel) {
    this.#config = new Config(opt);
    this.#dispatcher = new Dispatcher();
    this.#console = new Logger(this.#config.opt).registerLogger();

    this.#monkey = new Monkey(this.#config, this.#dispatcher, this.#console);

    this.#console.info(`GlitchLab v${this.version}`);
    this.#console.info('GlitchLab config:', this.#config.opt);
  }

  get version(): string {
    return APP_VERSION;
  }

  get config(): DeepRequired<ChaosOptions> {
    // Live configuration: edits made here are picked up by the next enable(),
    // while patches that are already installed keep using their snapshot.
    return this.#config.opt;
  }

  on<K extends keyof ChaosEvents>(evtName: K, callback: (evt: ChaosEvents[K]) => void): void {
    this.#dispatcher.on(evtName, callback);
  }

  off<K extends keyof ChaosEvents>(event: K, callback: (evt: ChaosEvents[K]) => void): void {
    this.#dispatcher.off(event, callback);
  }

  update(opt: ChaosOptions | ChaosLevel): void {
    this.#config.update(opt);
    this.#console.info('GlitchLab config updated:', this.#config.opt);
  }

  setConfig(opt: ChaosOptions | ChaosLevel): void {
    this.update(opt);
  }

  enable(): void {
    // Idempotent: a second enable must never stack another layer of patches on
    // top of the browser APIs that are already wrapped.
    if (this.#enabled) return;

    this.#enabled = true;

    this.#console.info('GlitchLab enabled');

    this.#monkey.patch();
  }

  disable(): void {
    if (!this.#enabled) return;

    this.#enabled = false;

    this.#console.info('GlitchLab disabled');

    this.#monkey.restore();
  }
}

export default GlitchLab;
