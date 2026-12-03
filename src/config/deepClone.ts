const deepClone = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return (value as Array<unknown>).map((item: unknown) => deepClone(item)) as unknown as T;
  }

  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};

    for (const key of Object.keys(value as Record<string, unknown>)) {
      result[key] = deepClone((value as Record<string, unknown>)[key]);
    }

    return result as T;
  }

  return value;
};

export default deepClone;
