// Values read from the address are untrusted: only a listed option gets through.

export function oneOf<T extends string>(value: string | null | undefined, options: readonly T[]): T | null {
  return options.find((option) => option === value) ?? null;
}
