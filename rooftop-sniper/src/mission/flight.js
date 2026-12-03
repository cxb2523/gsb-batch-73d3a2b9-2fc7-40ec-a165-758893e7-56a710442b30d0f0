// Rounds that have been fired but have not landed yet.
//
// Hit detection happens at the moment of firing, but the impact, score and
// kill actually settle after the bullet's flight time. That makes in-flight
// rounds part of the mission state, not a fire-and-forget effect:
//
//  - only a running mission advances them (pause freezes them and resume
//    continues from the remaining flight time),
//  - an ending or restarted mission discards them without settling anything,
//  - every round is handed back to the game exactly once, when it lands.
export class FlightTrack {
  constructor() {
    this.rounds = [];
    // Bumped whenever a fresh mission starts. Rounds carry the epoch they were
    // fired in so a stale round can never settle into a later mission.
    this.epoch = 0;
  }

  get length() {
    return this.rounds.length;
  }

  launch(shot) {
    shot.epoch = this.epoch;
    shot.timeLeft = shot.timeLeft ?? shot.t ?? 0;
    this.rounds.push(shot);
    return shot;
  }

  belongs(shot) {
    return !!shot && shot.epoch === this.epoch;
  }

  // Advance the rounds only while the mission is running. Returns the rounds
  // that landed during this tick, oldest first. While paused (or ending) the
  // rounds keep their remaining flight time and nothing is returned.
  advance(dt, running) {
    if (!running || this.rounds.length === 0) return [];
    const landed = [];
    for (let i = 0; i < this.rounds.length; ) {
      const round = this.rounds[i];
      round.timeLeft -= dt;
      if (round.timeLeft <= 0) {
        this.rounds.splice(i, 1);
        landed.push(round);
      } else {
        i++;
      }
    }
    return landed;
  }

  // Drop every round without settling it (mission ended or was abandoned).
  purge() {
    this.rounds.length = 0;
    return this;
  }

  // Start a fresh mission: discard the previous rounds and invalidate any
  // reference that still points at them.
  reset() {
    this.epoch++;
    this.rounds.length = 0;
    return this;
  }
}
