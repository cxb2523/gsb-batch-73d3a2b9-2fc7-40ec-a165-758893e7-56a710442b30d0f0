//@ts-check

/**
 * Easy way of checking whether a bytebeat code is valid
 * @param {string} bytebeat
 * @return {boolean} `true` if the string represents a valid bytebeat code
 */
export function validateBytebeat(bytebeat) {
  try {
    return typeof evaluateBytebeat(bytebeat)() === 'number'
  } catch {
    return false
  }
}

/**
 * Per-sample increments for `t` and `tt`, derived from the playback
 * configuration. Pure so it can be shared by the worklet processor and tests.
 * @param {{ frequency: number, tempo: number, sampleRate: number }} options
 * @return {{ tDelta: number, ttDelta: number }}
 */
export function bytebeatDeltas({ frequency, tempo, sampleRate }) {
  return {
    tDelta: frequency / sampleRate,
    ttDelta: (tempo * 8192) / 120 / sampleRate,
  }
}

/** @param {string} bytebeat */
export function evaluateBytebeat(bytebeat) {
  return new Function(
    't = 0',
    'tt = 0',
    `'strict mode';const {abs,floor,round,sqrt,ceil,sin,cos,tan,sinh,cosh,tanh,
      asin,acos,asinh,acosh,atan,atanh,atan2,cbrt,sign,trunc,log,exp,min,max,
      pow,E,LN2,LN10,LOG10E,PI,SQRT1_2,SQRT2,random} = Math;
      const int=(x,i=0)=>typeof(x)==='number'?floor(x):x.charCodeAt(i);
      return (${bytebeat});`
  )
}
