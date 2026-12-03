// Mission-end rules, kept as a pure function so the ordering is easy to test.
//
// `inFlight` is the number of rounds that have been fired but not yet landed.
// The "out of ammunition" failure is only allowed once that count is zero, so
// the last round still counts when it is in the air.
export function missionOutcome({ civHits, hostilesRemaining, timeLeft, ammoLeft, inFlight, maxCivilianHits }) {
  if (civHits >= maxCivilianHits) {
    return { success: false, timeout: false, reason: `${civHits} civilians hit. The operation is compromised.` };
  }
  if (hostilesRemaining === 0) {
    return { success: true, timeout: false, reason: 'All hostiles eliminated before last light.' };
  }
  if (timeLeft <= 0) {
    const plural = hostilesRemaining > 1 ? 's' : '';
    return { success: false, timeout: true, reason: `The sun has set — ${hostilesRemaining} hostile${plural} slipped away in the dark.` };
  }
  if (ammoLeft === 0 && inFlight === 0) {
    const plural = hostilesRemaining > 1 ? 's' : '';
    return { success: false, timeout: false, reason: `Out of ammunition with ${hostilesRemaining} hostile${plural} remaining.` };
  }
  return null;
}
