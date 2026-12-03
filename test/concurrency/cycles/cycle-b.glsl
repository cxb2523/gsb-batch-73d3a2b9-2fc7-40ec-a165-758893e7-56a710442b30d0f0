#include "./cycle-a.glsl"

float cycleB () {
  return cycleA();
}
