// Scales every fast-check numRuns by FUZZ_MULTIPLIER (default 1) so CI can fuzz longer.
export function runs(n) {
  const raw = process.env.FUZZ_MULTIPLIER ?? "1";
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`FUZZ_MULTIPLIER must be a positive integer, got "${raw}"`);
  }
  return n * Number(raw);
}
