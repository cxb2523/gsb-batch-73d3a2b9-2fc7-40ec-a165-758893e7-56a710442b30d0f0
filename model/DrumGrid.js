import DrumSequence from "./DrumSequence.js";
import DrumUniverse from "./DrumUniverse.js";

class DrumGrid {

    /**
     * Contains all the drum sequences.
     * Must be sequenced externally by the Metronome.
     *
     * @param sequenceList
     */
    constructor(sequenceList) {
        this.sequenceList = sequenceList || [];
    }

    /**
     * Adds a new sequence.
     */
    addSequence() {
        let drumUniverseList = [];
        drumUniverseList.push(new DrumUniverse());
        let newSequence = new DrumSequence(drumUniverseList);
        this.sequenceList.push(newSequence);
    }

    /**
     * Removes a sequence, releasing all of its sound modules.
     * @param index
     */
    removeSequence(index) {
        let sequence = this.sequenceList[index];
        if (!sequence) {
            return;
        }

        sequence.dispose();
        this.sequenceList.splice(index, 1);
    }

    /**
     * Resets all the sequences and inits their universes.
     */
    play() {
        this.sequenceList.forEach(s => {
            s.play();
        });
    }

    /**
     * Stop the simulations and resets the sequences.
     */
    stop() {
        this.sequenceList.forEach(s => {
            s.reset();
        });
    }

    /**
     * Releases every sound module owned by the grid.
     * Used when the whole grid is replaced (e.g. loading a galaxy).
     */
    dispose() {
        this.sequenceList.forEach(s => {
            s.dispose();
        });
        this.sequenceList = [];
    }

    /**
     * Calls next of a certain sequence.
     * @param index
     */
    next(index) {
        let sequence = this.sequenceList[index];
        if (!sequence) {
            return;
        }

        sequence.next();
    }

    /**
     * Save copy of the object to be jsonfied.
     *
     * @return {string}
     */
    exportCopy() {
        let copy = {
            sequenceList: []
        };

        this.sequenceList.forEach(s => {
            copy.sequenceList.push(s.exportCopy());
        });

        return copy;
    }
}

export default DrumGrid;