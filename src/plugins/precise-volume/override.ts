const ignored = {
  id: ['volume-slider', 'expand-volume-slider'],
  types: ['mousewheel', 'keydown', 'keyup'],
} as const;

type CustomElementPrototype = typeof Element.prototype & {
  _addEventListener?: typeof Element.prototype.addEventListener;
};

function overrideAddEventListener() {
  // @ts-expect-error saving native addEventListener temporarily
  // oxlint-disable-next-line typescript/unbound-method
  Element.prototype._addEventListener = Element.prototype.addEventListener;
  Element.prototype.addEventListener = function (
    type: string,
    listener: EventListenerOrEventListenerObject,
    useCapture?: boolean | AddEventListenerOptions,
  ) {
    if (
      !(
        (ignored.id as readonly string[]).includes(this.id) &&
        (ignored.types as readonly string[]).includes(type)
      )
    ) {
      (this as CustomElementPrototype)._addEventListener!(
        type,
        listener,
        useCapture,
      );
    }
  };
}

export const overrideListener = () => {
  overrideAddEventListener();
  window.addEventListener(
    'load',
    () => {
      const proto = Element.prototype as CustomElementPrototype;
      if (proto._addEventListener) {
        Element.prototype.addEventListener = proto._addEventListener;
        proto._addEventListener = undefined;
      }
    },
    { once: true },
  );
};
