//
// Shared modulation routing enum.
//
// Extracted from engine.ts so that the per-voice modules can import the
// enum without creating a runtime import cycle (engine -> voice-manager ->
// voice -> mod-type).
//

export enum ModType {
  none,
  gate,
  eg,
  lfo
}
