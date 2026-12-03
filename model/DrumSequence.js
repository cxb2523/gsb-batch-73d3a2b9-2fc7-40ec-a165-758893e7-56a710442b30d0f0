import DrumUniverse from "./DrumUniverse.js";
import MathTools from "../utility/MathTools.js";

class DrumSequence {

    /**
     * Contains various universes and the subdivision.
     *
     * @param drumUniverseList
     */
    constructor(drumUniverseList) {

        this.drumUniverseList = drumUniverseList || [new DrumUniverse()];
        this.timeDivision = "";
        this.index = 0; // current index;

        this.setTimeDivision(this.drumUniverseList.length, 4);
    }

    /**
     * Gets indexed universe.
     * @return {DrumUniverse}
     */
    getCurrentUniverse() {
        return this.drumUniverseList[this.index];
    }


    /**
     * Initialize current universe.
     */
    play() {
        this.reset();
        if (this.drumUniverseList.length !== 0) {
            this.drumUniverseList[this.index].play();
        }
    }

    /**
     * Stops all the simulations.
     */
    reset() {
        this.index = 0;
        this.drumUniverseList.forEach(e => {
            e.stop();
        });
    }

    /**
     * Releases all the universes of this sequence,
     * including every ball's sound module.
     */
    dispose() {
        this.drumUniverseList.forEach(u => {
            u.dispose();
        });
        this.drumUniverseList = [];
        this.index = 0;
    }

    /**
     * Used for animating the sequence.
     */
    next() {
        if (this.drumUniverseList.length === 0) {
            return;
        }

        this.index = ++this.index % this.drumUniverseList.length;
        if (this.index === 0) {
            this.play();
        } else {
            this.getCurrentUniverse().play();
        }
    }

    /**
     * Change sequence position, useful for
     * editing while the sequencer is stopped.
     *
     * @param index
     */
    changeIndex(index) {
        if (this.drumUniverseList.length === 0) {
            this.index = 0;
            return;
        }

        if (index >= 0) {
            this.index = index % this.drumUniverseList.length;
        } else {
            this.index = (this.drumUniverseList.length + index) % this.drumUniverseList.length;
        }
    }

    /**
     * Changes the time division, morphing the
     * data structure in reflection with the numerator.
     *
     * @param num
     * @param den
     */
    setTimeDivision(num, den) {
        this.timeDivision = MathTools.fraction2String(num, den);

        let l = this.drumUniverseList.length;
        let n = l - num;
        if (n < 0) {
            // adding universes according to num
            for (let i = 0; i < -n; i++) {
                this.drumUniverseList.push(new DrumUniverse());
            }
        } else if (n > 0) {
            // removing universes according to num: release their audio
            // nodes instead of leaving them connected to the master bus
            this.drumUniverseList.slice(num).forEach(u => {
                u.dispose();
            });
            this.drumUniverseList.splice(num, n);
            if (this.index >= this.drumUniverseList.length) {
                this.index = 0;
            }
        }
    }

    /**
     * Save deepCopy of the object to be jsonfied.
     *
     * @return {object}
     */
    exportCopy() {
        let copy = {
            universeList: [],
            timeDivision: this.timeDivision
        };

        this.drumUniverseList.forEach(u => {
           copy.universeList.push(u.exportCopy());
        });

        return copy;
    }


}

export default DrumSequence;