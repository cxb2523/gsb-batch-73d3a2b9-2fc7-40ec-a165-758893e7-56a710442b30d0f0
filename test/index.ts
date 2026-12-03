import { CustomOscillatorType, customOscillatorTypes } from '../lib';
import Reverb from 'soundbank-reverb';
import QwertyHancock from 'qwerty-hancock';
import { DemoVoiceController } from './voice';

if (typeof window !== 'undefined') {
  const context = new AudioContext();

  const oscillatorTypeSelect = document.createElement('select');
  oscillatorTypeSelect.id = 'oscillator-type-select';
  customOscillatorTypes.forEach((oscillatorType) => {
    const option = document.createElement('option');
    option.value = option.text = oscillatorType;
    oscillatorTypeSelect.appendChild(option);
  });
  document.body.appendChild(oscillatorTypeSelect);

  const keyboardDiv = document.createElement('div');
  keyboardDiv.id = 'keyboard';
  document.body.appendChild(keyboardDiv);

  const controller = new DemoVoiceController(context, undefined, Reverb);

  oscillatorTypeSelect.addEventListener('change', () => {
    controller.setType(oscillatorTypeSelect.value as CustomOscillatorType);
  });

  const keyboard = new QwertyHancock({
    id: keyboardDiv.id,
    octaves: 6,
    startNote: 'A1',
  });
  keyboard.keyDown = (note, frequency) => {
    controller.press(frequency);
  };
  keyboard.keyUp = () => {
    controller.release();
  };

  window.addEventListener('pagehide', () => {
    controller.release();
  });
}
