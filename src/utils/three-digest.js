import DataBindMapper from 'data-bind-mapper';

import { deallocate } from './three-gc';

class ThreeDigest extends DataBindMapper {
  constructor(scene, {
    dataBindAttr = '__data',
    objBindAttr = '__threeObj',
    deallocateFn = deallocate
  } = {}) {
    super();

    this.scene = scene;
    this.#dataBindAttr = dataBindAttr;
    this.#objBindAttr = objBindAttr;
    this.#deallocateFn = deallocateFn;

    this.onRemoveObj(() => {});
  }

  onCreateObj(fn) {
    super.onCreateObj(d => {
      const obj = fn(d);
      d[this.#objBindAttr] = obj;
      obj[this.#dataBindAttr] = d;
      this.scene.add(obj);

      return obj;
    });
    return this;
  }

  onRemoveObj(fn) {
    super.onRemoveObj((obj, dId) => {
      const d = super.getData(obj);
      fn(obj, dId);

      this.scene.remove(obj);
      // Release (or dispose, with the default strategy) the GPU resources of
      // the leaving object. Shared resources are handled by the injected fn.
      this.#deallocateFn(obj);

      if (d) { delete d[this.#objBindAttr]; }
    });
    return this;
  }

  scene;
  #dataBindAttr;
  #objBindAttr;
  #deallocateFn;
}

export default ThreeDigest;
