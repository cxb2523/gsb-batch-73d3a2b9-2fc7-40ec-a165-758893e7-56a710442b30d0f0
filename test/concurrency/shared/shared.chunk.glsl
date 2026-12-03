#include "./shared-dep.glsl"

float sharedChunkValue () {
  return sharedDepValue() + 1.0;
}
