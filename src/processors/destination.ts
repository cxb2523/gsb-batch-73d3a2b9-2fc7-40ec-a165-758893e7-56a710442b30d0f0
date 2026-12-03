import { defineProcessor } from '../processor'

export const Destination = defineProcessor(({ context }) => {
  return {
    name: 'destination',
    node: context.destination,
    // `context.destination` is shared by every audio in the context. Calling
    // disconnect() on it would silently unplug every other instance, so the
    // destination is deliberately left connected.
    disconnect() {},
  }
})
