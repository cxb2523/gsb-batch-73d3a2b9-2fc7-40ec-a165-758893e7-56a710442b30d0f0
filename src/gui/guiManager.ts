import { RoughSVG } from 'roughjs/bin/svg';
import rough from 'roughjs';

import { Button } from './buttons/button';
import { getSize } from '../util/svg';

export class GuiManager {

    width: number;
    height: number;

    btnRadius: number;
    btnMargin: number;

    buttons: Button[];

    rc: RoughSVG;

    constructor(public svg: SVGSVGElement) {
        this.buttons = [];

        const size = getSize(svg, 400, 80);
        this.width = size.width;
        this.height = size.height;
        svg.setAttribute('width', this.width + '');
        svg.setAttribute('height', this.height + '');

        this.btnRadius = 25;
        this.btnMargin = 10;

        this.rc = rough.svg(svg) as any;
    }

    addButton(button: Button, index?: number) {
        if (index == null) {
            index = this.buttons.length;
        }
        this.buttons.splice(index, 0, button);

        this._renderButtons();

        button.setDown(false);
        button.show();
    }

    removeButton(button: Button) {
        if (!button) {
            return;
        }

        for (let i = 0; i < this.buttons.length; ++i) {
            if (this.buttons[i] === button) {
                this.buttons.splice(i, 1);
                button.hide();
                this._renderButtons();
                return;
            }
        }
    }

    /**
     * Declaratively reconcile the visible button group with exactly the
     * given ordered set.  Buttons not in `next` are hidden and removed
     * from layout; buttons in `next` are shown (and appended/inserted in
     * order).  Because the page keeps a single instance of each button,
     * repeated state transitions can never produce duplicate buttons.
     */
    setButtons(next: Button[]) {
        const nextSet = new Set<Button>(next);

        for (const button of this.buttons.slice()) {
            if (!nextSet.has(button)) {
                this.removeButton(button);
            }
        }

        next.forEach((button, index) => {
            const currentIndex = this.buttons.indexOf(button);
            if (currentIndex === -1) {
                this.addButton(button, index);
            }
            else if (currentIndex !== index) {
                this.buttons.splice(currentIndex, 1);
                this.buttons.splice(index, 0, button);
                this._renderButtons();
                button.show();
            }
        });

        // Make sure every requested button is visible and laid out.
        this._renderButtons();
        for (const button of next) {
            button.setDown(false);
            button.show();
        }
    }


    protected _renderButtons() {
        const cnt = this.buttons.length;
        const btnSpan = (this.btnRadius + this.btnMargin) * 2;
        const totalWidth = btnSpan * cnt;
        const marginLeft = (this.width - totalWidth) / 2;

        for (let i = 0; i < cnt; ++i) {
            this.buttons[i].setStyle({
                x: marginLeft + btnSpan * i + this.btnRadius,
                y: this.height / 2
            });
        }
    }

}
