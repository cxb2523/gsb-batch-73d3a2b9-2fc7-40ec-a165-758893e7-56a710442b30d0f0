#include "./shared/shared.chunk.glsl"
#include "./shared/b-only.glsl"

float entryBValue () {
  return sharedChunkValue() * 3.0 + bOnlyChunkValue();
}
