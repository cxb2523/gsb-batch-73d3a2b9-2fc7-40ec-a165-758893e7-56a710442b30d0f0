#include "./shared/shared.chunk.glsl"
#include "./shared/a-only.glsl"

float entryAValue () {
  return sharedChunkValue() * 2.0 + aOnlyChunkValue();
}
