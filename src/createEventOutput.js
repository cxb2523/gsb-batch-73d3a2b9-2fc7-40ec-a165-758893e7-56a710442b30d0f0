export default function createEventOutput() {
  const subscribers = [];
  const subscribe = (cb) => {
    subscribers.push(cb);
    let subscribed = true;
    return () => {
      if (!subscribed) {
        return; // already unsubscribed
      }
      subscribed = false;
      const index = subscribers.indexOf(cb);
      if (index !== -1) {
        subscribers.splice(index, 1);
      }
    };
  };
  const emit = (time, value) => {
    for (const subscriber of subscribers.slice()) {
      subscriber(time, value);
    }
  };
  return [subscribe, emit];
}
